//! Per-workspace pane state shared by the TUI and the daemon's web RPCs.
//!
//! Only session ids, the focused pane and the pane layout are stored. The
//! daemon owns the sessions themselves, so a stale id is dropped when the next
//! session list arrives.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

const FILE_NAME: &str = "workspaces.json";

/// Bumped when the file format learns a new layout name. Files without the
/// marker predate the grid layout, where `"grid"` meant fibonacci.
const SCHEMA_VERSION: u64 = 1;

/// Pane arrangement persisted with the active sessions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WorkspaceLayout {
    Tabby,
    /// dwm-style cascade of equally sized cards.
    Hacker,
    /// void's centred grid of equally sized cells.
    Grid,
    /// Fibonacci tiling where each pane takes the top-left half.
    #[serde(alias = "dwindle")]
    FibonacciDiagonal,
    /// Rows stacked vertically: one pane fills the height, two split it
    /// evenly, and three or more give the first row half the height while
    /// the rest shrink geometrically. Legacy names `horizontal`, `stack-hori`
    /// and `stack-horizontal` are read as this layout.
    #[serde(alias = "horizontal", alias = "stack-hori", alias = "stack-horizontal")]
    Rows,
    /// One master pane above columns of the remaining panes. Legacy names
    /// `stack-vert` and `stack-vertical` are read as this layout.
    #[serde(alias = "stack-vert", alias = "stack-vertical")]
    StackDown,
    /// One master pane below a row of the remaining panes. Legacy names
    /// `buttom`, `bottom`, `main-bottom` and `bottom-master` are read as this
    /// layout.
    #[serde(
        alias = "buttom",
        alias = "bottom",
        alias = "main-bottom",
        alias = "bottom-master"
    )]
    StackUp,
    /// All panes in one row of columns: one pane fills the width, two split
    /// it evenly, and three or more give the first column half the width
    /// while the rest shrink geometrically.
    Columns,
    #[default]
    Fibonacci,
}

impl WorkspaceLayout {
    /// Canonical kebab-case name used in JSON and `[layout] enabled`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tabby => "tabby",
            Self::Hacker => "hacker",
            Self::Grid => "grid",
            Self::FibonacciDiagonal => "fibonacci-diagonal",
            Self::Rows => "rows",
            Self::StackDown => "stack-down",
            Self::StackUp => "stack-up",
            Self::Columns => "columns",
            Self::Fibonacci => "fibonacci",
        }
    }

    /// Parse a layout name or one of its accepted aliases. Case-insensitive
    /// and tolerant of `_` for `-`, matching `[layout] enabled` parsing.
    pub fn parse_name(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase().replace('_', "-");
        match normalized.as_str() {
            "tabby" => Some(Self::Tabby),
            "hacker" => Some(Self::Hacker),
            "grid" => Some(Self::Grid),
            "fibonacci-diagonal" | "fibonacci-dwindle" | "dwindle" => Some(Self::FibonacciDiagonal),
            "rows" | "horizontal" | "stack-hori" | "stack-horizontal" => Some(Self::Rows),
            "stack-down" | "stack-vert" | "stack-vertical" => Some(Self::StackDown),
            "stack-up" | "buttom" | "bottom" | "main-bottom" | "bottom-master" => {
                Some(Self::StackUp)
            }
            "columns" | "column" | "columns-only" | "col" => Some(Self::Columns),
            "fibonacci" => Some(Self::Fibonacci),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveWorkspace {
    #[serde(default)]
    pub sessions: Vec<String>,
    #[serde(default)]
    pub focused: Option<String>,
    /// The saved layout, when the file records one. `None` lets the client
    /// fall back to the first entry of `[layout] enabled` instead of pinning a
    /// layout the user disabled.
    #[serde(default, deserialize_with = "deserialize_layout")]
    pub layout: Option<WorkspaceLayout>,
}

/// Tolerate a layout name from a newer build instead of failing the whole
/// workspace entry. A string this build does not know becomes `None`, which
/// makes the client use `[layout] enabled[0]`; the other fields still load.
fn deserialize_layout<'de, D>(deserializer: D) -> Result<Option<WorkspaceLayout>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match value {
        Some(serde_json::Value::String(raw)) => WorkspaceLayout::parse_name(&raw),
        _ => None,
    })
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct WorkspaceFile {
    #[serde(default)]
    workspaces: BTreeMap<String, ActiveWorkspace>,
}

/// Load the active pane state for `cwd`, or an empty state when none exists.
pub fn load(data_dir: &Path, cwd: &Path) -> ActiveWorkspace {
    let Ok(file) = read_file(data_dir) else {
        return ActiveWorkspace::default();
    };
    let mut active = file.workspaces.get(&key(cwd)).cloned().unwrap_or_default();
    let mut seen = HashSet::new();
    active
        .sessions
        .retain(|id| !id.is_empty() && seen.insert(id.clone()));
    if active
        .focused
        .as_ref()
        .is_some_and(|focused| !active.sessions.contains(focused))
    {
        active.focused = None;
    }
    active
}

/// Save the active pane state for `cwd`. An empty pane list clears it.
pub fn save(data_dir: &Path, cwd: &Path, active: &ActiveWorkspace) -> Result<()> {
    if active.sessions.is_empty() {
        return clear(data_dir, cwd);
    }
    let mut file = read_file(data_dir)?;
    let mut normalized = active.clone();
    let mut seen = HashSet::new();
    normalized
        .sessions
        .retain(|id| !id.is_empty() && seen.insert(id.clone()));
    if normalized
        .focused
        .as_ref()
        .is_some_and(|focused| !normalized.sessions.contains(focused))
    {
        normalized.focused = None;
    }
    file.workspaces.insert(key(cwd), normalized);
    write_file(data_dir, &file)
}

/// Forget the active pane state for `cwd`.
pub fn clear(data_dir: &Path, cwd: &Path) -> Result<()> {
    let Ok(mut file) = read_file(data_dir) else {
        return Ok(());
    };
    if file.workspaces.remove(&key(cwd)).is_none() {
        return Ok(());
    }
    if file.workspaces.is_empty() {
        let path = state_path(data_dir);
        return match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err).with_context(|| format!("cannot remove {}", path.display())),
        };
    }
    write_file(data_dir, &file)
}

/// Workspace key used in `workspaces.json`.
pub fn key(cwd: &Path) -> String {
    root(cwd).to_string_lossy().into_owned()
}

/// Canonical directory that identifies the workspace containing `cwd`.
///
/// Inside a Git repository every directory maps to the repository root. A
/// linked worktree maps to its main work tree, matching the daemon's project
/// boundary. Outside a repository the canonical directory itself is the
/// workspace.
pub fn root(cwd: &Path) -> PathBuf {
    let canonical = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    match git_repo_root(&canonical) {
        Some(root) => root.canonicalize().unwrap_or(root),
        None => canonical,
    }
}

fn git_repo_root(cwd: &Path) -> Option<PathBuf> {
    for dir in cwd.ancestors() {
        let marker = dir.join(".git");
        if marker.is_dir() {
            return Some(dir.to_path_buf());
        }
        if marker.is_file() {
            return Some(
                main_worktree_for_gitfile(dir, &marker).unwrap_or_else(|| dir.to_path_buf()),
            );
        }
    }
    None
}

/// Resolve a `.git` link file (linked worktree or submodule) to the main
/// checkout. A worktree's git dir has a `commondir` pointing at the main
/// repository's `.git`, whose parent is the main work tree. A submodule git
/// dir lives inside the superproject's `.git/modules/...` without `commondir`,
/// so the submodule keeps its own root.
fn main_worktree_for_gitfile(dir: &Path, marker: &Path) -> Option<PathBuf> {
    let content = std::fs::read_to_string(marker).ok()?;
    let raw = content.trim().strip_prefix("gitdir:")?.trim();
    if raw.is_empty() {
        return None;
    }
    let gitdir = resolve_from(dir, Path::new(raw));
    let gitdir = gitdir.canonicalize().unwrap_or(gitdir);
    let common = std::fs::read_to_string(gitdir.join("commondir")).ok()?;
    let common = common.trim();
    if common.is_empty() {
        return None;
    }
    let common = resolve_from(&gitdir, Path::new(common));
    let common = common.canonicalize().unwrap_or(common);
    let main = common.parent()?;
    main.join(".git").is_dir().then(|| main.to_path_buf())
}

fn resolve_from(base: &Path, path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    }
}

fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE_NAME)
}

fn read_file(data_dir: &Path) -> Result<WorkspaceFile> {
    let path = state_path(data_dir);
    match std::fs::read(&path) {
        Ok(bytes) => {
            let mut value: serde_json::Value = match serde_json::from_slice(&bytes) {
                Ok(value) => value,
                Err(err) => {
                    warn_unreadable(&path, &err);
                    backup_corrupt(&path);
                    return Ok(WorkspaceFile::default());
                }
            };
            migrate_legacy_grid(&mut value);
            match serde_json::from_value(value) {
                Ok(file) => Ok(file),
                Err(err) => {
                    warn_unreadable(&path, &err);
                    backup_corrupt(&path);
                    Ok(WorkspaceFile::default())
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(WorkspaceFile::default()),
        Err(err) => Err(err).with_context(|| format!("cannot read {}", path.display())),
    }
}

/// Read problems must not be silent: a user whose saved panes vanished should
/// see why in the TUI log or service log.
fn warn_unreadable(path: &Path, err: &impl std::fmt::Display) {
    eprintln!(
        "eikasia: cannot parse {}: {err}; keeping the file and starting from an empty workspace",
        path.display()
    );
}

/// Keep a copy of a file that failed to parse before any later `save` can
/// replace it, so a newer build's data is never silently overwritten.
fn backup_corrupt(path: &Path) {
    if let Some(parent) = path.parent() {
        let backup = parent.join(format!("{FILE_NAME}.bak"));
        let _ = std::fs::copy(path, backup);
    }
}

fn migrate_legacy_grid(value: &mut serde_json::Value) {
    if value
        .get("schema")
        .and_then(|schema| schema.as_u64())
        .unwrap_or(0)
        >= SCHEMA_VERSION
    {
        return;
    }
    let Some(workspaces) = value
        .get_mut("workspaces")
        .and_then(|value| value.as_object_mut())
    else {
        return;
    };
    for active in workspaces.values_mut() {
        if active.get("layout").and_then(|layout| layout.as_str()) == Some("grid") {
            active["layout"] = serde_json::Value::String("fibonacci".into());
        }
    }
}

fn write_file(data_dir: &Path, file: &WorkspaceFile) -> Result<()> {
    std::fs::create_dir_all(data_dir)
        .with_context(|| format!("cannot create {}", data_dir.display()))?;
    let path = state_path(data_dir);
    let temp = data_dir.join(format!(".{FILE_NAME}.{}.tmp", std::process::id()));
    let mut value = serde_json::to_value(file).context("cannot encode workspace state")?;
    value["schema"] = serde_json::Value::from(SCHEMA_VERSION);
    let bytes = serde_json::to_vec_pretty(&value).context("cannot encode workspace state")?;
    std::fs::write(&temp, bytes).with_context(|| format!("cannot write {}", temp.display()))?;
    std::fs::rename(&temp, &path).with_context(|| format!("cannot replace {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "eikasia-workspace-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn layout_names_accept_tui_aliases_and_round_trip() {
        for (raw, expected) in [
            ("dwindle", WorkspaceLayout::FibonacciDiagonal),
            ("fibonacci-dwindle", WorkspaceLayout::FibonacciDiagonal),
            ("stack-up", WorkspaceLayout::StackUp),
            ("buttom", WorkspaceLayout::StackUp),
            ("bottom", WorkspaceLayout::StackUp),
            ("main-bottom", WorkspaceLayout::StackUp),
            ("bottom-master", WorkspaceLayout::StackUp),
            ("stack-horizontal", WorkspaceLayout::Rows),
            ("rows", WorkspaceLayout::Rows),
            ("horizontal", WorkspaceLayout::Rows),
            ("stack-hori", WorkspaceLayout::Rows),
            ("stack_hori", WorkspaceLayout::Rows),
            ("stack-down", WorkspaceLayout::StackDown),
            ("stack-vert", WorkspaceLayout::StackDown),
            ("stack-vertical", WorkspaceLayout::StackDown),
            ("stack_vertical", WorkspaceLayout::StackDown),
            ("column", WorkspaceLayout::Columns),
            ("COL", WorkspaceLayout::Columns),
            ("GRID", WorkspaceLayout::Grid),
        ] {
            let parsed = WorkspaceLayout::parse_name(raw).expect(raw);
            assert_eq!(parsed, expected, "{raw}");
            assert_eq!(
                WorkspaceLayout::parse_name(parsed.as_str()),
                Some(expected),
                "{raw}"
            );
        }
        assert!(WorkspaceLayout::parse_name("nope").is_none());
    }

    #[test]
    fn rows_is_canonical_and_legacy_names_deserialize_as_rows() {
        assert_eq!(WorkspaceLayout::Rows.as_str(), "rows");
        assert_eq!(
            serde_json::to_string(&WorkspaceLayout::Rows).unwrap(),
            "\"rows\""
        );
        for legacy in ["horizontal", "stack-hori", "stack-horizontal"] {
            let parsed: WorkspaceLayout =
                serde_json::from_str(&format!("\"{legacy}\"")).expect(legacy);
            assert_eq!(parsed, WorkspaceLayout::Rows, "{legacy}");
            assert_eq!(
                WorkspaceLayout::parse_name(legacy),
                Some(WorkspaceLayout::Rows)
            );
            // Write-back always uses the canonical name.
            assert_eq!(
                serde_json::to_string(&parsed).unwrap(),
                "\"rows\"",
                "{legacy}"
            );
        }
        assert!(WorkspaceLayout::parse_name("horizontal-split").is_none());
    }

    #[test]
    fn stack_layouts_are_canonical_and_legacy_names_deserialize_to_them() {
        for (canonical, variant, legacy) in [
            (
                "stack-up",
                WorkspaceLayout::StackUp,
                &["buttom", "bottom", "main-bottom", "bottom-master"][..],
            ),
            (
                "stack-down",
                WorkspaceLayout::StackDown,
                &["stack-vert", "stack-vertical"][..],
            ),
        ] {
            assert_eq!(variant.as_str(), canonical);
            assert_eq!(
                serde_json::to_string(&variant).unwrap(),
                format!("\"{canonical}\"")
            );
            let parsed: WorkspaceLayout =
                serde_json::from_str(&format!("\"{canonical}\"")).expect(canonical);
            assert_eq!(parsed, variant, "{canonical}");
            for raw in legacy {
                let parsed: WorkspaceLayout =
                    serde_json::from_str(&format!("\"{raw}\"")).expect(raw);
                assert_eq!(parsed, variant, "{raw}");
                assert_eq!(
                    serde_json::to_string(&parsed).unwrap(),
                    format!("\"{canonical}\""),
                    "{raw} must write back as {canonical}"
                );
            }
        }
    }

    #[test]
    fn save_dedupes_validates_focus_and_empty_clears() {
        let data = scratch("data");
        let cwd = scratch("cwd");
        let active = ActiveWorkspace {
            sessions: vec!["b".into(), "a".into(), "b".into(), "".into()],
            focused: Some("zzz".into()),
            layout: Some(WorkspaceLayout::Grid),
        };
        save(&data, &cwd, &active).unwrap();
        let loaded = load(&data, &cwd);
        assert_eq!(loaded.sessions, vec!["b", "a"]);
        assert_eq!(loaded.focused, None);
        assert_eq!(loaded.layout, Some(WorkspaceLayout::Grid));

        let focused = ActiveWorkspace {
            sessions: vec!["b".into(), "a".into()],
            focused: Some("a".into()),
            layout: Some(WorkspaceLayout::Fibonacci),
        };
        save(&data, &cwd, &focused).unwrap();
        assert_eq!(load(&data, &cwd), focused);

        save(&data, &cwd, &ActiveWorkspace::default()).unwrap();
        assert_eq!(load(&data, &cwd), ActiveWorkspace::default());
        assert!(!data.join("workspaces.json").exists());
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&cwd);
    }

    #[test]
    fn legacy_grid_records_migrate_to_fibonacci_on_read() {
        let data = scratch("legacy-data");
        let cwd = scratch("legacy-cwd");
        let file = WorkspaceFile {
            workspaces: BTreeMap::from([(
                key(&cwd),
                ActiveWorkspace {
                    sessions: vec!["s1".into()],
                    focused: Some("s1".into()),
                    layout: Some(WorkspaceLayout::Grid),
                },
            )]),
        };
        // Write the schema-less legacy shape: grid meant fibonacci before schema 1.
        let mut value = serde_json::to_value(&file).unwrap();
        value["workspaces"][key(&cwd)]["layout"] = serde_json::Value::String("grid".into());
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(
            data.join("workspaces.json"),
            serde_json::to_vec_pretty(&value).unwrap(),
        )
        .unwrap();
        let loaded = load(&data, &cwd);
        assert_eq!(loaded.sessions, vec!["s1"]);
        assert_eq!(loaded.layout, Some(WorkspaceLayout::Fibonacci));
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&cwd);
    }

    #[test]
    fn unknown_layout_keeps_sessions_and_focus_with_layout_none() {
        let data = scratch("unknown-layout-data");
        let cwd = scratch("unknown-layout-cwd");
        let key = key(&cwd);
        let raw = serde_json::json!({
            "schema": 1,
            "workspaces": {
                key.clone(): {
                    "sessions": ["s1", "s2"],
                    "focused": "s2",
                    "layout": "spiral",
                    "future_field": {"x": 1}
                }
            },
            "top_level_future": true
        });
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(
            data.join("workspaces.json"),
            serde_json::to_vec_pretty(&raw).unwrap(),
        )
        .unwrap();
        let loaded = load(&data, &cwd);
        assert_eq!(loaded.sessions, vec!["s1", "s2"]);
        assert_eq!(loaded.focused.as_deref(), Some("s2"));
        assert_eq!(loaded.layout, None);
        // A later save with a known layout overwrites the entry normally.
        save(
            &data,
            &cwd,
            &ActiveWorkspace {
                sessions: vec!["s1".into()],
                focused: Some("s1".into()),
                layout: Some(WorkspaceLayout::Rows),
            },
        )
        .unwrap();
        assert_eq!(load(&data, &cwd).layout, Some(WorkspaceLayout::Rows));
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&cwd);
    }

    #[test]
    fn corrupt_file_is_backed_up_and_not_silently_emptied() {
        let data = scratch("corrupt-data");
        let cwd = scratch("corrupt-cwd");
        std::fs::create_dir_all(&data).unwrap();
        let path = data.join("workspaces.json");
        std::fs::write(&path, "{not valid json").unwrap();
        let loaded = load(&data, &cwd);
        assert_eq!(loaded, ActiveWorkspace::default());
        assert!(path.is_file(), "corrupt file must stay in place");
        assert_eq!(
            std::fs::read_to_string(data.join("workspaces.json.bak")).unwrap(),
            "{not valid json"
        );
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&cwd);
    }
}
