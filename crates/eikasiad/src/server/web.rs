//! Browser owner sessions, uploads, directory browsing and shared workspace
//! state for the built-in web client.
//!
//! The web password is an independent owner credential. It is never accepted
//! as a bearer token, and a bearer token is never accepted as a browser login.

use super::*;
use eikasia_core::workspace::{ActiveWorkspace, WorkspaceLayout};
use serde::{Deserialize, Serialize};

pub(crate) const WEB_SESSION_COOKIE: &str = "eikasia_web_session";
pub(crate) const WEB_SESSION_TTL_MS: i64 = 30 * 24 * 3600 * 1000;
const WEB_LOGIN_WINDOW: Duration = Duration::from_secs(60);
const WEB_LOGIN_MAX_FAILURES: u32 = 10;
const BROWSE_LIMIT: usize = 500;

/// Failed owner logins in the current fixed window. Matches the pairing/share
/// limiter pattern: a restart clears the counter, which is fine for an online
/// password UI.
#[derive(Debug, Default)]
pub(crate) struct WebLoginFailures {
    window: Option<Instant>,
    count: u32,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct WebUpload {
    pub blob: String,
    pub mime: String,
    pub bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub(super) struct FsBrowseParams {
    pub path: Option<String>,
    pub show_hidden: bool,
    pub query: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub(super) struct WorkspaceGetParams {
    pub cwd: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub(super) struct WorkspaceSetParams {
    pub cwd: String,
    pub sessions: Vec<String>,
    pub focused: Option<String>,
    pub layout: Option<String>,
}

#[derive(Debug, Serialize)]
struct BrowsePlace {
    label: String,
    path: String,
}

#[derive(Debug, Serialize)]
struct BrowseEntry {
    name: String,
    path: String,
    kind: &'static str,
    git: bool,
}

#[derive(Debug, Serialize)]
struct BrowseResult {
    path: String,
    parent: Option<String>,
    entries: Vec<BrowseEntry>,
    truncated: bool,
    places: Vec<BrowsePlace>,
}

impl Daemon {
    /// SHA-256 of the currently configured web password. `None` disables all
    /// browser sessions; a changed password produces a new tag so every old
    /// session is revoked on its next request.
    pub(super) fn web_password_tag(&self) -> Option<String> {
        self.config.load().web_password_value().map(hash_token)
    }

    /// Verify the password and mint a browser session. The plaintext token is
    /// returned once; only its hash reaches SQLite.
    pub(crate) fn web_login(&self, password: &str) -> Result<(String, i64)> {
        {
            let mut failures = self
                .web_login_failures
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let now = Instant::now();
            if failures
                .window
                .is_none_or(|start| now.duration_since(start) > WEB_LOGIN_WINDOW)
            {
                failures.window = Some(now);
                failures.count = 0;
            }
            if failures.count >= WEB_LOGIN_MAX_FAILURES {
                return Err(rpc(
                    "rate_limited",
                    "too many login attempts; wait a minute and try again",
                ));
            }
        }
        let config = self.config.load();
        let Some(expected) = config.web_password_value() else {
            return Err(rpc("unauthorized", "invalid web password"));
        };
        if !secret_eq(password, expected) {
            let mut failures = self
                .web_login_failures
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            failures.count = failures.count.saturating_add(1);
            return Err(rpc("unauthorized", "invalid web password"));
        }
        let tag = hash_token(expected);
        if let Ok(mut failures) = self.web_login_failures.lock() {
            failures.count = 0;
            failures.window = None;
        }
        let token = random_token();
        let expires_at = now_ms().saturating_add(WEB_SESSION_TTL_MS);
        self.store
            .create_web_session(&hash_token(&token), &tag, expires_at)?;
        Ok((token, expires_at))
    }

    pub(crate) fn web_authorize(&self, token: &str) -> bool {
        if token.trim().is_empty() {
            return false;
        }
        let Some(tag) = self.web_password_tag() else {
            return false;
        };
        match self
            .store
            .use_web_session(&hash_token(token), &tag, WEB_SESSION_TTL_MS)
        {
            Ok(valid) => valid,
            Err(err) => {
                crate::log_error!("eikasiad: cannot verify web session: {err:#}");
                false
            }
        }
    }

    /// Absolute directory of the built web client, if configured.
    pub(crate) fn web_dir_path(&self) -> Option<PathBuf> {
        self.config.load().web_dir_path()
    }

    /// Configured public base URL, used to validate browser `Origin` behind a
    /// reverse proxy and to decide whether the session cookie needs `Secure`.
    pub(crate) fn web_public_url(&self) -> Option<String> {
        self.config
            .load()
            .server
            .public_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .map(str::to_string)
    }

    /// Resolve the workspace directory for a browser terminal. Only existing
    /// sessions are valid, and the directory must still exist on disk.
    pub(crate) fn terminal_workspace(&self, session_id: &str) -> Result<PathBuf> {
        if session_id.trim().is_empty() {
            anyhow::bail!("session_id is required");
        }
        let session = self
            .store
            .get_session(session_id)?
            .ok_or_else(|| anyhow::anyhow!("unknown session"))?;
        if !session.cwd.is_dir() {
            anyhow::bail!("session workspace is unavailable");
        }
        Ok(session.cwd)
    }

    pub(crate) fn web_cookie_secure(&self) -> bool {
        self.web_public_url().is_some_and(|url| {
            url.get(..8)
                .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
        })
    }

    pub(crate) fn web_upload_limit(&self) -> u64 {
        self.config.load().images.max_image_bytes
    }

    /// Revoke one browser session. The caller clears the cookie.
    pub(crate) fn web_logout(&self, token: &str) {
        if let Err(err) = self.store.delete_web_session(&hash_token(token)) {
            crate::log_error!("eikasiad: cannot delete web session: {err:#}");
        }
    }

    /// Read-only config the web frontend needs at startup.
    pub(crate) fn web_config(&self) -> Value {
        let config = self.config.load();
        let enabled: Vec<String> = config
            .layout
            .enabled
            .iter()
            .filter_map(|raw| WorkspaceLayout::parse_name(raw))
            .map(|layout| layout.as_str().to_string())
            .collect();
        let enabled = if enabled.is_empty() {
            vec!["stack-up".to_string()]
        } else {
            enabled
        };
        let preset_slots = |slots: [(&str, Option<&str>); 10]| {
            let mut map = serde_json::Map::new();
            for (name, value) in slots {
                map.insert(name.to_string(), json!(value));
            }
            Value::Object(map)
        };
        let presets: Vec<Value> = eikasia_core::config::THEME_PRESETS
            .iter()
            .map(|preset| {
                let slots = [
                    ("background", preset.background),
                    ("normal", preset.normal),
                    ("comment", preset.comment),
                    ("string", preset.string),
                    ("function", preset.function),
                    ("error", preset.error),
                    ("diff_add", preset.diff_add),
                    ("diff_delete", preset.diff_delete),
                    ("panel", preset.panel),
                    ("stripe", preset.stripe),
                ];
                json!({
                    "name": preset.name,
                    "description": preset.description,
                    "slots": preset_slots(slots),
                })
            })
            .collect();
        let custom: Vec<Value> = config
            .theme
            .custom
            .iter()
            .map(|(name, palette)| {
                json!({
                    "name": name,
                    "description": "[theme.custom]",
                    "slots": preset_slots(palette.slots()),
                })
            })
            .collect();
        json!({
            "version": env!("CARGO_PKG_VERSION"),
            "config_path": self.config_path.display().to_string(),
            "themes": {
                "current": config.theme.preset.clone().unwrap_or_else(|| "inherit".to_string()),
                "presets": presets,
                "custom": custom,
            },
            "keymap": eikasia_core::keymap::Keymap::from_config(&config.keys),
            "layouts": {
                "enabled": enabled,
                "default": enabled[0],
            },
            "default_model": config
                .role_model(ModelRole::Execute)
                .map(str::to_string)
                .unwrap_or_else(|| self.default_model()),
            "plan_default_model": config.role_model(ModelRole::Plan),
            "images": {
                "max_prompt_images": config.images.max_prompt_images,
                "max_image_bytes": config.images.max_image_bytes,
            },
            "features": {
                "web": true,
                "shell": true,
                "uploads": true,
                "browse": true,
                "workspace": true,
                "pairing": true,
                "shares": true,
                "full_mode": true,
            },
        })
    }

    /// Store one uploaded prompt image. The bytes are sniffed; the client's
    /// Content-Type or filename never decides the MIME type.
    pub(crate) async fn web_upload(&self, bytes: &[u8], name: Option<String>) -> Result<WebUpload> {
        if bytes.is_empty() {
            return Err(rpc("invalid_params", "upload body is empty"));
        }
        let limit = self.config.load().images.max_image_bytes;
        if bytes.len() as u64 > limit {
            return Err(rpc(
                "too_large",
                format!("image is larger than {} MB", limit / (1024 * 1024)),
            ));
        }
        let Some(mime) = crate::blob::prompt_image_mime(bytes) else {
            return Err(rpc(
                "unsupported_media_type",
                "unsupported image type (png, jpg, gif, webp)",
            ));
        };
        let blob = self.blobs.put(bytes).await?;
        let name = name.and_then(|raw| {
            let base = raw
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or_default()
                .trim()
                .chars()
                .take(128)
                .collect::<String>();
            (!base.is_empty()).then_some(base)
        });
        Ok(WebUpload {
            blob,
            mime: mime.to_string(),
            bytes: bytes.len(),
            name,
        })
    }

    /// Server-side directory browser for the web client, replacing the
    /// desktop's local folder picker. The web login is an owner credential, so
    /// no directory fence applies.
    pub(super) fn fs_browse(&self, params: FsBrowseParams) -> Result<Value> {
        let requested = params
            .path
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("/"));
        let expanded = if requested == Path::new("~") {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or(requested)
        } else if let Some(rest) = requested.to_str().and_then(|raw| raw.strip_prefix("~/")) {
            std::env::var_os("HOME")
                .map(|home| PathBuf::from(home).join(rest))
                .unwrap_or(requested)
        } else {
            requested
        };
        let canonical = expanded.canonicalize().map_err(|err| {
            rpc(
                "invalid_params",
                format!("cannot open {}: {err}", expanded.display()),
            )
        })?;
        if !canonical.is_dir() {
            return Err(rpc(
                "invalid_params",
                format!("{} is not a directory", canonical.display()),
            ));
        }
        let query = params
            .query
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_ascii_lowercase);
        let read = std::fs::read_dir(&canonical).map_err(|err| {
            rpc(
                "invalid_params",
                format!("cannot list {}: {err}", canonical.display()),
            )
        })?;
        let mut entries: Vec<BrowseEntry> = Vec::new();
        let mut truncated = false;
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !params.show_hidden && name.starts_with('.') {
                continue;
            }
            if let Some(query) = query.as_deref() {
                if !name.to_ascii_lowercase().contains(query) {
                    continue;
                }
            }
            let path = entry.path();
            let metadata = std::fs::metadata(&path).ok();
            let kind = match metadata.as_ref() {
                Some(meta) if meta.is_dir() => "dir",
                Some(meta) if meta.is_file() => "file",
                _ => continue,
            };
            if entries.len() >= BROWSE_LIMIT {
                truncated = true;
                break;
            }
            let git = kind == "dir" && path.join(".git").exists();
            entries.push(BrowseEntry {
                name,
                path: path.to_string_lossy().into_owned(),
                kind,
                git,
            });
        }
        entries.sort_by(|left, right| {
            (left.kind != "dir")
                .cmp(&(right.kind != "dir"))
                .then_with(|| {
                    left.name
                        .to_ascii_lowercase()
                        .cmp(&right.name.to_ascii_lowercase())
                })
                .then_with(|| left.name.cmp(&right.name))
        });
        let mut places = Vec::new();
        let mut seen = HashSet::new();
        let mut push_place = |label: &str, path: PathBuf| {
            let raw = path.to_string_lossy().into_owned();
            if !raw.is_empty() && seen.insert(raw.clone()) {
                places.push(BrowsePlace {
                    label: label.to_string(),
                    path: raw,
                });
            }
        };
        if let Some(home) = std::env::var_os("HOME") {
            push_place("Home", PathBuf::from(home));
        }
        push_place("Root", PathBuf::from("/"));
        push_place("Current", canonical.clone());
        if let Ok(sessions) = self.store.list_sessions() {
            for session in sessions.into_iter().take(4) {
                push_place(&session.name, session.cwd);
            }
        }
        let parent = canonical
            .parent()
            .filter(|parent| *parent != canonical)
            .map(|parent| parent.to_string_lossy().into_owned());
        Ok(serde_json::to_value(BrowseResult {
            path: canonical.to_string_lossy().into_owned(),
            parent,
            entries,
            truncated,
            places,
        })?)
    }

    pub(super) fn workspace_get(&self, params: WorkspaceGetParams) -> Result<Value> {
        let cwd = params.cwd.trim();
        if cwd.is_empty() {
            return Err(rpc("invalid_params", "cwd must not be empty"));
        }
        let active = eikasia_core::workspace::load(&self.data_dir, Path::new(cwd));
        Ok(serde_json::to_value(active)?)
    }

    pub(super) fn workspace_set(&self, params: WorkspaceSetParams) -> Result<Value> {
        let cwd = params.cwd.trim();
        if cwd.is_empty() {
            return Err(rpc("invalid_params", "cwd must not be empty"));
        }
        let layout = match params
            .layout
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            Some(raw) => Some(WorkspaceLayout::parse_name(raw).ok_or_else(|| {
                rpc(
                    "invalid_params",
                    format!("unknown workspace layout {raw:?}"),
                )
            })?),
            None => None,
        };
        let focused = params
            .focused
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let active = ActiveWorkspace {
            sessions: params.sessions,
            focused,
            layout,
        };
        eikasia_core::workspace::save(&self.data_dir, Path::new(cwd), &active)?;
        let saved = eikasia_core::workspace::load(&self.data_dir, Path::new(cwd));
        Ok(serde_json::to_value(saved)?)
    }
}
