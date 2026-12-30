//! Dynamically discovered context budgets, cached per endpoint and model.
//!
//! Providers often report no window at all: some gateways list only model ids.
//! Pinning an unknown endpoint to a conservative 32k makes the model re-read
//! files every time trimming drops an earlier result. Instead of probing with a
//! separate request, the daemon learns from the task's own traffic:
//!
//! - a successful request reports the prompt size that actually fit; when it
//!   approaches the current budget, the budget grows one 1.5x step for the next
//!   round (so a small task never grows and pays nothing);
//! - a context-length error records the request size that failed and sets a
//!   smaller budget, which the existing compact-and-retry path then uses;
//! - the result is persisted beside the database, so a restart keeps what
//!   earlier turns learned. Context-length failures write immediately; cheap
//!   success growth stays in memory until the turn ends (`flush`) or a failure
//!   forces a write, so a hot session does not rewrite the file per request.
//!
//! The file is keyed by `endpoint|model`, pruned by age, and bounded in size.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Upper bound for upward growth. A misreported success cannot expand the
/// budget without limit.
pub const PROBE_MAX_TOKENS: usize = 4_194_304;
/// Never shrink below this; a tiny budget cannot hold the system prompt.
///
/// The floor for a learned budget depends on what the model actually accepts:
/// a 128k model that keeps failing stays at half its window instead of being
/// driven down to this handful of tokens. A model with no known window (the
/// conservative 32k fallback in `ContextConfig`) keeps the old floor so the
/// learned value can still shrink toward something that fits.
pub const MIN_BUDGET_TOKENS: usize = 4_096;
/// A known model window never learns a budget below this fraction of it. Half
/// the window still holds the system prompt, the instruction sector and a few
/// tool rounds; anything lower made a 128k route behave like an 8k one after
/// one misreported error.
const FLOOR_WINDOW_SHARE: f64 = 0.5;
/// Grow only when the untrimmed context reaches this share of the budget.
const GROW_AT: f64 = 0.85;
/// Multiplier for the next budget after a near-full success.
const GROWTH: f64 = 1.5;
/// Fall back to this share of the failed prompt when the provider does not
/// name its limit. Leaves room for the completion and estimation error.
const FAILURE_SHARE: f64 = 0.75;
/// Records older than this are irrelevant: the endpoint or model is gone.
const MAX_AGE_SECS: u64 = 90 * 24 * 60 * 60;
/// Bound the cache so a user who tries many gateways keeps a small file.
const MAX_ENTRIES: usize = 256;
const FILE_VERSION: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Limit {
    /// Largest untrimmed context seen to succeed.
    #[serde(default)]
    ok: u64,
    /// Smallest prompt that hit a context-length error.
    #[serde(default)]
    fail: u64,
    /// Prompt-budget ceiling confirmed by a provider-reported window. Zero when
    /// the provider never named one.
    #[serde(default)]
    cap: usize,
    /// Prompt budget currently used for this route.
    budget: usize,
    /// Context window the route advertised when this entry was last observed.
    /// Zero for entries written before the field existed.
    #[serde(default)]
    window: usize,
    #[serde(default)]
    updated_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct LimitsFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    models: HashMap<String, Limit>,
}

pub struct ContextLimits {
    path: PathBuf,
    inner: Mutex<LimitsState>,
}

/// In-memory state plus the bookkeeping the persistence throttle needs: the
/// file as last written and how many saves happened in this process. Counters
/// let the tests assert throttling without touching mtimes or sleeping.
#[derive(Default)]
struct LimitsState {
    file: LimitsFile,
    written: HashMap<String, usize>,
    saves: usize,
}

impl ContextLimits {
    /// Load the cache from `data_dir`, ignoring a missing or corrupt file.
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("model_limits.json");
        let mut file = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<LimitsFile>(&bytes).ok())
            .filter(|file| file.version == 0 || file.version == FILE_VERSION)
            .unwrap_or_default();
        // Older builds could drive a known-window route down to the absolute
        // floor. Lift those entries to the current window-relative floor on
        // load so a restart is not still stuck on the obsolete value.
        let mut migrated = false;
        let now = now_secs();
        for (entry_key, limit) in &mut file.models {
            let inferred = (limit.window == 0)
                .then(|| window_for_key(entry_key))
                .flatten();
            let window = (limit.window > 0).then_some(limit.window).or(inferred);
            if let Some(window) = window {
                if limit.window == 0 {
                    limit.window = window;
                    migrated = true;
                }
            }
            let floor = Self::floor_for_window(window);
            if limit.budget > 0 && limit.budget < floor {
                limit.budget = floor;
                limit.updated_at = now;
                migrated = true;
            }
            // Older builds grew a route past its advertised window (probing
            // only knew `PROBE_MAX_TOKENS` as a ceiling), which made the next
            // request exceed the model limit. Bring any such entry back inside
            // the window that the route itself reported.
            if let Some(window) = window {
                if limit.budget > window {
                    limit.budget = window;
                    limit.updated_at = now;
                    migrated = true;
                }
            }
        }
        let written = file
            .models
            .iter()
            .map(|(key, limit)| (key.clone(), limit.budget))
            .collect();
        let mut state = LimitsState {
            file,
            written,
            saves: 0,
        };
        let limits = Self {
            path,
            inner: Mutex::new(LimitsState::default()),
        };
        if migrated {
            limits.save_locked(&mut state, now);
        }
        *limits.inner.lock().expect("context limit mutex poisoned") = state;
        limits
    }

    /// Smallest budget a route with this model window may learn. A known
    /// window sets a relative floor; an unknown one keeps the conservative
    /// absolute floor so probing can still converge.
    pub fn floor_for_window(window: Option<usize>) -> usize {
        match window {
            Some(window) if window > MIN_BUDGET_TOKENS => {
                ((window as f64) * FLOOR_WINDOW_SHARE) as usize
            }
            _ => MIN_BUDGET_TOKENS,
        }
        .max(MIN_BUDGET_TOKENS)
    }

    /// Learned budget for one route, if a previous turn needed more or less.
    pub fn budget(&self, key: &str) -> Option<usize> {
        self.inner
            .lock()
            .expect("context limit mutex poisoned")
            .file
            .models
            .get(key)
            .map(|limit| limit.budget)
            .filter(|budget| *budget >= MIN_BUDGET_TOKENS)
    }

    /// Budget proven necessary by a failed request. Unlike [`budget`], this
    /// never reflects upward probing: it is `Some` only after a real
    /// context-length error, so a known (but misreported) model window can
    /// still be lowered to what the endpoint actually accepts.
    pub fn failure_budget(&self, key: &str) -> Option<usize> {
        self.inner
            .lock()
            .expect("context limit mutex poisoned")
            .file
            .models
            .get(key)
            .filter(|limit| limit.fail > 0)
            .map(|limit| limit.budget)
            .filter(|budget| *budget >= MIN_BUDGET_TOKENS)
    }

    /// Record a request that succeeded. `demand` is the untrimmed context size
    /// the task wanted. Returns a larger budget when the context is close to
    /// the current one; a small task therefore never grows. `window` is the
    /// model's context window when known; it sets the floor (and nothing else
    /// changes here).
    pub fn observe_success(
        &self,
        key: &str,
        demand: u64,
        current_budget: usize,
        window: Option<usize>,
    ) -> Option<usize> {
        if demand == 0 || current_budget == 0 {
            return None;
        }
        if (demand as f64) < current_budget as f64 * GROW_AT {
            return None;
        }
        let mut state = self.inner.lock().expect("context limit mutex poisoned");
        let now = now_secs();
        let limit = state.file.models.entry(key.to_string()).or_insert(Limit {
            ok: demand,
            fail: 0,
            cap: 0,
            budget: current_budget,
            window: window.unwrap_or(0),
            updated_at: now,
        });
        if let Some(window) = window {
            limit.window = window;
        }
        let known_window = (limit.window > 0).then_some(limit.window).or(window);
        let floor = Self::floor_for_window(known_window);
        limit.updated_at = now;
        limit.ok = limit.ok.max(demand);
        if limit.budget < floor {
            limit.budget = floor;
        }
        // A prior failure, a provider-reported cap and a known model window
        // are all hard ceilings: never grow past any of them. The window is
        // the model's real limit, so a route that succeeds near the current
        // budget must stay inside it instead of probing toward
        // `PROBE_MAX_TOKENS`.
        let mut ceiling = if limit.fail > 0 {
            limit.fail.saturating_sub(1) as usize
        } else {
            PROBE_MAX_TOKENS
        };
        if limit.cap > 0 {
            ceiling = ceiling.min(limit.cap);
        }
        if let Some(window) = known_window.filter(|window| *window > 0) {
            ceiling = ceiling.min(window);
            if limit.budget > ceiling {
                limit.budget = ceiling;
            }
        }
        let wanted = (limit.budget as f64 * GROWTH) as usize;
        // One step per successful request, never a jump straight to `demand`.
        // `demand` is the prompt that actually fit; a backlog larger than the
        // budget must not drag the next budget past the model window in one
        // step, or the next request pays for the overflow.
        let next = wanted
            .max(limit.budget + 1)
            .min(ceiling)
            .min(PROBE_MAX_TOKENS);
        if next <= limit.budget {
            return None;
        }
        limit.budget = next;
        // Successes only update memory: growth is a cheap probe hint, and the
        // turn-end `flush` (or the next real failure) persists it. A hot
        // session no longer rewrites the file on every near-full request.
        Some(next)
    }

    /// Record a context-length error. `hint` is the window named in the error,
    /// when the provider reports one; `reserve` is the completion headroom to
    /// subtract from it. Returns the new budget.
    pub fn observe_failure(
        &self,
        key: &str,
        prompt_tokens: u64,
        hint: Option<usize>,
        reserve: usize,
        window: Option<usize>,
    ) -> Option<usize> {
        if prompt_tokens == 0 && hint.is_none() {
            return None;
        }
        let mut state = self.inner.lock().expect("context limit mutex poisoned");
        let now = now_secs();
        let limit = state.file.models.entry(key.to_string()).or_insert(Limit {
            ok: 0,
            fail: 0,
            cap: 0,
            budget: Self::floor_for_window(window),
            window: window.unwrap_or(0),
            updated_at: now,
        });
        if let Some(window) = window {
            limit.window = window;
        }
        let floor = Self::floor_for_window((limit.window > 0).then_some(limit.window).or(window));
        // Only an already-learned budget counts as the previous ceiling; a
        // brand-new entry starts at the floor but must not cap the first
        // failure below `FAILURE_SHARE` of the request that failed.
        let previous_budget =
            (limit.fail > 0 || limit.ok > 0 || limit.cap > 0 || limit.budget > floor)
                .then_some(limit.budget);
        limit.updated_at = now;
        if prompt_tokens > 0 {
            limit.fail = if limit.fail == 0 {
                prompt_tokens
            } else {
                limit.fail.min(prompt_tokens)
            };
        }
        let observed_fail = if prompt_tokens > 0 {
            prompt_tokens
        } else {
            limit.fail
        };
        let next = if let Some(hint) = hint.filter(|hint| *hint > reserve) {
            // Remember the provider's own ceiling so later successes cannot
            // grow the budget past what the model actually accepts.
            limit.cap = hint - reserve;
            hint - reserve
        } else {
            // No numeric limit in the error: fall back to a conservative share
            // of the request that just failed, and at least halve the previous
            // budget. Midpoint bisection against `ok` barely shrank a prompt
            // near the ceiling, so two recoveries still exceeded the real
            // window; repeated failures therefore guarantee convergence.
            let share = (observed_fail as f64 * FAILURE_SHARE) as usize;
            match previous_budget {
                Some(previous) => share.min(previous / 2),
                _ => share,
            }
        };
        let ceiling = observed_fail.saturating_sub(1) as usize;
        let next = next
            .max(floor)
            .min(ceiling.max(floor))
            .min(PROBE_MAX_TOKENS);
        if next != limit.budget {
            limit.budget = next;
        }
        let budget = limit.budget;
        // A real context-length failure is the state worth paying a write for:
        // the next daemon restart must remember the reduced budget even if the
        // process dies right after this turn.
        self.save_locked(&mut state, now);
        Some(budget)
    }

    fn save_locked(&self, state: &mut LimitsState, now: u64) {
        let file = &mut state.file;
        file.version = FILE_VERSION;
        file.models
            .retain(|_, limit| now.saturating_sub(limit.updated_at) <= MAX_AGE_SECS);
        if file.models.len() > MAX_ENTRIES {
            let mut entries: Vec<(String, u64)> = file
                .models
                .iter()
                .map(|(key, limit)| (key.clone(), limit.updated_at))
                .collect();
            entries.sort_by_key(|(_, updated)| *updated);
            let drop_count = file.models.len() - MAX_ENTRIES;
            for (key, _) in entries.into_iter().take(drop_count) {
                file.models.remove(&key);
            }
        }
        let Ok(bytes) = serde_json::to_vec_pretty(file) else {
            return;
        };
        let tmp = self.path.with_extension("json.tmp");
        if fs::write(&tmp, bytes).is_ok() && fs::rename(&tmp, &self.path).is_ok() {
            state.written = file
                .models
                .iter()
                .map(|(key, limit)| (key.clone(), limit.budget))
                .collect();
            state.saves += 1;
        }
    }

    /// Write any in-memory budget that has not been persisted yet. Called when
    /// a turn ends, so a value kept in memory by the throttle reaches the disk
    /// even when no later request touches the route.
    pub fn flush(&self) {
        let mut state = self.inner.lock().expect("context limit mutex poisoned");
        let dirty = state
            .file
            .models
            .iter()
            .any(|(key, limit)| state.written.get(key).copied().unwrap_or(0) != limit.budget);
        if dirty {
            self.save_locked(&mut state, now_secs());
        }
    }

    /// Number of saves this process performed. Test hook for the throttle.
    #[cfg(test)]
    pub fn saves(&self) -> usize {
        self.inner
            .lock()
            .expect("context limit mutex poisoned")
            .saves
    }
}

/// Cache key for one route: the same model behind two gateways can have a
/// different window.
pub fn key(endpoint: &str, model: &str) -> String {
    let base = model
        .rsplit_once('#')
        .map_or(model, |(model, _)| model)
        .trim();
    format!("{}|{}", endpoint.trim_end_matches('/'), base)
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

/// Model context window hinted by the cache key's `endpoint|model` suffix.
/// Only a load-time migration hint; live routes pass the window explicitly.
fn window_for_key(entry_key: &str) -> Option<usize> {
    let model = entry_key
        .rsplit_once('|')
        .map_or(entry_key, |(_, model)| model);
    eikasia_core::model_meta::metadata_for(model).map(|meta| meta.context_tokens)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "eikasia-context-limits-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn a_small_task_does_not_grow_the_budget() {
        let dir = temp_dir("small");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        assert_eq!(limits.observe_success(&key, 1_000, 32_000, None), None);
        assert_eq!(limits.budget(&key), None);
        assert_eq!(limits.observe_success(&key, 20_000, 32_000, None), None);
        assert_eq!(limits.budget(&key), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_full_context_grows_only_after_real_demand() {
        let dir = temp_dir("grow");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        let next = limits
            .observe_success(&key, 30_000, 32_000, None)
            .expect("growth");
        assert!(next > 32_000);
        assert_eq!(limits.budget(&key), Some(next));
        // The demand grew with the budget; a later success can grow again.
        let next = limits
            .observe_success(&key, next as u64 - 1, next, None)
            .expect("second growth");
        assert!(next > 32_000);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_huge_backlog_grows_the_budget_one_step_at_a_time() {
        let dir = temp_dir("jump");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        // The untrimmed backlog can be far larger than the request that just
        // succeeded. Growth must still be a single 1.5x step so it cannot
        // overshoot the model window in one jump.
        assert_eq!(
            limits.observe_success(&key, 4_000_000, 32_000, None),
            Some(48_000)
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn failure_bisects_between_success_and_limit() {
        let dir = temp_dir("fail");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        limits
            .observe_success(&key, 30_000, 32_000, None)
            .expect("growth");
        let window = limits
            .observe_failure(&key, 80_000, None, 16_384, None)
            .expect("budget");
        assert!(window < 80_000);
        assert!(window >= MIN_BUDGET_TOKENS);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_reported_limit_wins_over_an_estimate() {
        let dir = temp_dir("hint");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        let budget = limits
            .observe_failure(&key, 900_000, Some(131_072), 16_384, None)
            .expect("budget");
        assert_eq!(budget, 131_072 - 16_384);
        // A prior failure stops upward growth.
        assert_eq!(limits.observe_success(&key, 130_000, budget, None), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failure_budget_is_kept_separate_from_probe_growth() {
        let dir = temp_dir("failure-budget");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        // Growth alone is not evidence that a known window is wrong.
        let grown = limits
            .observe_success(&key, 30_000, 32_000, None)
            .expect("growth");
        assert_eq!(limits.budget(&key), Some(grown));
        assert_eq!(limits.failure_budget(&key), None);
        // A real context-length error creates a ceiling that callers can apply
        // even when the provider advertised a larger window.
        let lowered = limits
            .observe_failure(&key, 80_000, None, 16_384, None)
            .expect("budget");
        assert_eq!(limits.failure_budget(&key), Some(lowered));
        assert!(lowered < 80_000);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn learned_limits_survive_a_restart_and_ignore_corruption() {
        let dir = temp_dir("persist");
        let key = key("http://localhost:1/v1", "model");
        {
            let limits = ContextLimits::load(&dir);
            limits.observe_failure(&key, 100_000, None, 16_384, None);
        }
        let limits = ContextLimits::load(&dir);
        assert!(limits.budget(&key).is_some_and(|budget| budget < 100_000));

        fs::write(dir.join("model_limits.json"), "{not json").expect("write");
        let limits = ContextLimits::load(&dir);
        assert_eq!(limits.budget(&key), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn failures_without_a_hint_keep_halving_until_the_floor() {
        let dir = temp_dir("halve");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "deepseek-v4.1-flash");
        // A gateway advertises 128k, but its real ceiling is lower and it
        // reports no number. Each failure must shrink the budget, even when
        // the observed prompt is close to the previous budget, but never
        // below half the advertised window.
        let first = limits
            .observe_failure(&key, 120_000, None, 16_384, Some(128_000))
            .expect("first budget");
        assert_eq!(first, 90_000); // 75% of the failed prompt
        let second = limits
            .observe_failure(&key, 120_000, None, 16_384, Some(128_000))
            .expect("second budget");
        assert_eq!(second, 64_000, "the floor is half of the 128k window");
        let third = limits
            .observe_failure(&key, 120_000, None, 16_384, Some(128_000))
            .expect("third budget");
        assert_eq!(third, 64_000);
        let mut previous = third;
        for _ in 0..16 {
            let next = limits
                .observe_failure(&key, 120_000, None, 16_384, Some(128_000))
                .expect("budget");
            assert!(next <= previous, "{next} <= {previous}");
            previous = next;
        }
        assert_eq!(previous, 64_000);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unknown_window_failures_converge_to_the_absolute_floor() {
        let dir = temp_dir("halve-unknown");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "private-endpoint-model");
        let mut previous = limits
            .observe_failure(&key, 120_000, None, 16_384, None)
            .expect("first budget");
        for _ in 0..16 {
            let next = limits
                .observe_failure(&key, 120_000, None, 16_384, None)
                .expect("budget");
            assert!(next <= previous, "{next} <= {previous}");
            previous = next;
        }
        assert_eq!(previous, MIN_BUDGET_TOKENS);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failure_near_a_previous_budget_still_shrinks() {
        let dir = temp_dir("near");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "deepseek-v4.1-flash");
        let grown = limits
            .observe_success(&key, 120_000, 110_000, Some(128_000))
            .expect("growth");
        assert!(grown >= 128_000);
        let lowered = limits
            .observe_failure(&key, 128_000, None, 16_384, Some(128_000))
            .expect("budget");
        assert!(
            lowered <= grown / 2,
            "{lowered} must be at most half of {grown}"
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_legacy_budget_below_the_window_floor_is_lifted_on_load() {
        let dir = temp_dir("migrate");
        let key = key("http://localhost:1/v1", "deepseek-v4.1-flash");
        // An old file: no `window` field, and a budget learned before the
        // floor was tied to the window.
        fs::write(
            dir.join("model_limits.json"),
            r#"{"version":1,"models":{"http://localhost:1/v1|deepseek-v4.1-flash":{"ok":0,"fail":120000,"cap":0,"budget":4096,"updated_at":1}}}"#,
        )
        .expect("write");
        let limits = ContextLimits::load(&dir);
        assert_eq!(limits.budget(&key), Some(64_000));
        let saved = fs::read_to_string(dir.join("model_limits.json")).expect("read");
        assert!(saved.contains("64000"), "{saved}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn success_never_learns_a_budget_past_the_known_window() {
        let dir = temp_dir("window-cap");
        let limits = ContextLimits::load(&dir);
        let route_key = key(
            "https://llmstack.eikasia.space/v1/chat/completions",
            "deepseek/deepseek-v4.1-flash",
        );
        // Repeated near-full successes on a known 128k route: the budget may
        // grow up to the window but must never cross it, no matter how much
        // demand each success reports.
        let mut budget = 32_000usize;
        let mut steps = 0;
        while let Some(next) = limits.observe_success(&route_key, 4_194_304, budget, Some(128_000))
        {
            assert!(next <= 128_000, "growth past the window: {next} > 128000");
            assert!(next > budget, "growth {next} must exceed {budget}");
            budget = next;
            steps += 1;
            assert!(steps < 32, "growth did not converge: {budget}");
        }
        assert_eq!(budget, 128_000, "the budget stops at the window");
        assert_eq!(limits.budget(&route_key), Some(128_000));
        // A persisted entry whose window is known keeps that ceiling even when
        // a later success does not pass the window argument again.
        assert_eq!(
            limits.observe_success(&route_key, 4_194_304, 128_000, None),
            None
        );
        // A lower provider-reported cap still wins over the window.
        let capped_key = super::key("http://localhost:1/v1", "other-model");
        limits
            .observe_failure(&capped_key, 200_000, Some(100_000), 16_384, Some(128_000))
            .expect("cap");
        assert_eq!(
            limits.observe_success(&capped_key, 100_000, 83_616, Some(128_000)),
            None
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_legacy_budget_above_the_window_is_clamped_on_load() {
        let dir = temp_dir("migrate-down");
        let route_key = key(
            "https://llmstack.eikasia.space/v1/chat/completions",
            "deepseek/deepseek-v4.1-flash",
        );
        // The incident shape: 727k successes grew the budget to the probe
        // ceiling while the entry's own window stayed at 128k.
        fs::write(
            dir.join("model_limits.json"),
            r#"{"version":1,"models":{"https://llmstack.eikasia.space/v1/chat/completions|deepseek/deepseek-v4.1-flash":{"ok":727369,"fail":0,"cap":0,"budget":4194304,"window":128000,"updated_at":1}}}"#,
        )
        .expect("write");
        let limits = ContextLimits::load(&dir);
        assert_eq!(limits.budget(&route_key), Some(128_000));
        let saved = fs::read_to_string(dir.join("model_limits.json")).expect("read");
        assert!(saved.contains("128000"), "{saved}");
        assert!(!saved.contains("4194304"), "{saved}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn successes_stay_in_memory_until_the_turn_flushes() {
        let dir = temp_dir("throttle");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        let first = limits
            .observe_success(&key, 30_000, 32_000, None)
            .expect("growth");
        let second = limits
            .observe_success(&key, first as u64, first, None)
            .expect("second growth");
        assert!(second > first);
        assert_eq!(limits.saves(), 0, "successes must not write the file");
        assert!(!dir.join("model_limits.json").exists());
        limits.flush();
        assert_eq!(limits.saves(), 1, "the turn-end flush writes once");
        limits.flush();
        assert_eq!(limits.saves(), 1, "a clean flush is a no-op");
        let reloaded = ContextLimits::load(&dir);
        assert_eq!(reloaded.budget(&key), Some(second));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failure_is_written_immediately() {
        let dir = temp_dir("failure-write");
        let limits = ContextLimits::load(&dir);
        let key = key("http://localhost:1/v1", "model");
        limits.observe_failure(&key, 100_000, None, 16_384, None);
        assert_eq!(limits.saves(), 1);
        assert!(dir.join("model_limits.json").exists());
        let reloaded = ContextLimits::load(&dir);
        assert!(reloaded.failure_budget(&key).is_some());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_floor_follows_a_known_window_and_keeps_the_absolute_minimum() {
        assert_eq!(ContextLimits::floor_for_window(None), MIN_BUDGET_TOKENS);
        assert_eq!(ContextLimits::floor_for_window(Some(128_000)), 64_000);
        assert_eq!(ContextLimits::floor_for_window(Some(1_048_576)), 524_288);
        // A tiny advertised window cannot push the floor below what the
        // system prompt and one tool round need.
        assert_eq!(
            ContextLimits::floor_for_window(Some(8_192)),
            MIN_BUDGET_TOKENS
        );
    }
}
