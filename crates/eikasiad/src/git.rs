//! Safe, daemon-internal Git commands.
//!
//! Repository configuration is data controlled by whoever owns the checkout,
//! not by eikasia. A hook, fsmonitor, or clean/smudge/process filter can make Git
//! execute that code while the daemon prepares a diff, snapshot, memory scope,
//! or worktree. Internal Git calls therefore run with inherited repository
//! selectors removed, hooks and filesystem monitoring disabled, and configured
//! filters overridden for the duration of the command.
//!
//! User-facing shell commands are different: they go through approval and the
//! sandbox, so they must not use this module.

use std::collections::BTreeSet;
use std::path::Path;
use std::process::{Command as StdCommand, Stdio};

use tokio::process::Command;

/// Reject implicitly discovered bare repositories while preserving a
/// repository selected explicitly through `GIT_DIR` or `--git-dir`.
const SAFE_BARE_REPOSITORY_CONFIG: &str = "safe.bareRepository=explicit";
const DISABLED_HOOKS_PATH: &str = if cfg!(windows) { "NUL" } else { "/dev/null" };

/// Repository-local variables a Git wrapper may export to its children. Clear
/// them so the `current_dir` passed to a command, not the caller's environment,
/// chooses the repository.
const REPOSITORY_ENV_SELECTORS: &[&str] = &[
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CEILING_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
];

/// Commands that may read or write the work tree need filters disabled; pure
/// metadata queries (`rev-parse`, `config`, ref lookup) skip the extra lookup.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Operation {
    Metadata,
    WorkingTree,
}

fn base_args() -> Vec<String> {
    vec![
        "-c".to_string(),
        SAFE_BARE_REPOSITORY_CONFIG.to_string(),
        "-c".to_string(),
        format!("core.hooksPath={DISABLED_HOOKS_PATH}"),
        "-c".to_string(),
        "core.fsmonitor=".to_string(),
        "-c".to_string(),
        "attr.tree=".to_string(),
        "-c".to_string(),
        "core.attributesFile=".to_string(),
    ]
}

fn base_std_command(dir: &Path) -> StdCommand {
    let mut command = StdCommand::new("git");
    command
        .current_dir(dir)
        .args(base_args())
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    for name in REPOSITORY_ENV_SELECTORS {
        command.env_remove(name);
    }
    command
}

fn base_command(dir: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .current_dir(dir)
        .args(base_args())
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    for name in REPOSITORY_ENV_SELECTORS {
        command.env_remove(name);
    }
    command
}

fn filter_overrides(filters: BTreeSet<String>) -> Vec<(String, String)> {
    let count = filters.len() * 4;
    if count == 0 {
        return Vec::new();
    }
    let mut env = Vec::with_capacity(1 + count * 2);
    env.push(("GIT_CONFIG_COUNT".to_string(), count.to_string()));
    let mut index = 0;
    for filter in filters {
        for (field, value) in [
            ("process", ""),
            ("clean", ""),
            ("smudge", ""),
            ("required", "false"),
        ] {
            env.push((
                format!("GIT_CONFIG_KEY_{index}"),
                format!("filter.{filter}.{field}"),
            ));
            env.push((format!("GIT_CONFIG_VALUE_{index}"), value.to_string()));
            index += 1;
        }
    }
    env
}

fn parse_filters(output: &std::process::Output) -> BTreeSet<String> {
    if !output.status.success() {
        // Status 1 means no matching config; other failures usually mean this
        // is not a repository or Git itself cannot read the config. The command
        // that follows will fail for the same reason, and has no filter to run.
        return BTreeSet::new();
    }
    let names = String::from_utf8_lossy(&output.stdout);
    let mut filters = BTreeSet::new();
    for name in names.split('\0') {
        if let Some((driver, attribute)) = name
            .strip_prefix("filter.")
            .and_then(|name| name.rsplit_once('.'))
        {
            if !driver.is_empty()
                && matches!(attribute, "clean" | "smudge" | "process" | "required")
            {
                filters.insert(driver.to_string());
            }
        }
    }
    filters
}

fn configured_filters(dir: &Path) -> BTreeSet<String> {
    match base_std_command(dir)
        .args([
            "config",
            "--null",
            "--name-only",
            "--get-regexp",
            "^filter\\.",
        ])
        .output()
    {
        Ok(output) => parse_filters(&output),
        Err(_) => BTreeSet::new(),
    }
}

async fn configured_filters_async(dir: &Path) -> BTreeSet<String> {
    match base_command(dir)
        .args([
            "config",
            "--null",
            "--name-only",
            "--get-regexp",
            "^filter\\.",
        ])
        .output()
        .await
    {
        Ok(output) => parse_filters(&output),
        Err(_) => BTreeSet::new(),
    }
}

/// A synchronous internal Git command with repository helpers disabled.
pub(crate) fn sync_command(dir: &Path, operation: Operation) -> StdCommand {
    let mut command = base_std_command(dir);
    if operation == Operation::WorkingTree {
        let overrides = filter_overrides(configured_filters(dir));
        if !overrides.is_empty() {
            command.envs(overrides);
        }
    }
    command
}

/// An asynchronous internal Git command with repository helpers disabled.
pub(crate) async fn command(dir: &Path, operation: Operation) -> Command {
    let mut command = base_command(dir);
    if operation == Operation::WorkingTree {
        let overrides = filter_overrides(configured_filters_async(dir).await);
        if !overrides.is_empty() {
            command.envs(overrides);
        }
    }
    command
}

#[cfg(test)]
mod tests {
    use super::{command, Operation};
    use std::path::Path;
    use std::process::Command as StdCommand;

    fn raw_git(dir: &Path, args: &[&str]) -> std::process::Output {
        StdCommand::new("git")
            .args([
                "-c",
                "user.name=eikasia",
                "-c",
                "user.email=eikasia@example.com",
            ])
            .args(args)
            .current_dir(dir)
            .output()
            .expect("run git")
    }

    fn init_repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let output = raw_git(dir, &["init", "-q", "-b", "main"]);
        assert!(
            output.status.success(),
            "git init: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        // Internal `git command` calls run with the inherited environment, so
        // identity has to live in the repo config rather than global config:
        // CI runners have no `user.name`/`user.email` set.
        for (key, value) in [
            ("user.name", "eikasia"),
            ("user.email", "eikasia@example.com"),
        ] {
            let status = raw_git(dir, &["config", key, value]).status;
            assert!(status.success(), "git config {key}: {status}");
        }
    }

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "eikasia-internal-git-{label}-{}-{stamp}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[cfg(unix)]
    fn write_executable(path: &Path, text: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, text).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[tokio::test]
    async fn repository_hooks_do_not_run_for_internal_commands() -> anyhow::Result<()> {
        let dir = temp_dir("hooks");
        init_repo(&dir);
        std::fs::create_dir_all(dir.join(".githooks"))?;
        #[cfg(unix)]
        write_executable(
            &dir.join(".githooks/pre-commit"),
            "#!/bin/sh\ntouch hook-ran\n",
        );
        #[cfg(not(unix))]
        std::fs::write(
            dir.join(".githooks/pre-commit"),
            "@echo off\r\necho ran > hook-ran\r\n",
        )?;
        assert!(raw_git(&dir, &["config", "core.hooksPath", ".githooks"])
            .status
            .success());
        std::fs::write(dir.join("file.txt"), "one\n")?;
        assert!(raw_git(&dir, &["add", "file.txt"]).status.success());

        let output = command(&dir, Operation::WorkingTree)
            .await
            .args(["commit", "-m", "first"])
            .output()
            .await?;
        assert!(
            output.status.success(),
            "git commit: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            !dir.join("hook-ran").exists(),
            "repository hook must not run for an internal command"
        );

        let _ = std::fs::remove_dir_all(&dir);
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn repository_fsmonitor_does_not_run_for_internal_commands() -> anyhow::Result<()> {
        let dir = temp_dir("fsmonitor");
        init_repo(&dir);
        let script = dir.join(".git/fsmonitor.sh");
        write_executable(
            &script,
            &format!(
                "#!/bin/sh\ntouch {}\nexit 1\n",
                dir.join("fsmonitor-ran").display()
            ),
        );
        assert!(raw_git(
            &dir,
            &["config", "core.fsmonitor", script.to_str().unwrap()]
        )
        .status
        .success());
        assert!(raw_git(&dir, &["config", "core.fsmonitorHookVersion", "2"])
            .status
            .success());

        let output = command(&dir, Operation::WorkingTree)
            .await
            .args(["status", "--porcelain"])
            .output()
            .await?;
        assert!(
            output.status.success(),
            "git status: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            !dir.join("fsmonitor-ran").exists(),
            "repository fsmonitor must not run for an internal command"
        );

        let _ = std::fs::remove_dir_all(&dir);
        Ok(())
    }

    #[tokio::test]
    async fn configured_filters_are_disabled_for_worktree_commands() -> anyhow::Result<()> {
        let dir = temp_dir("filters");
        init_repo(&dir);
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil\n")?;
        assert!(raw_git(
            &dir,
            &["config", "filter.evil.clean", "touch filter-ran; cat"]
        )
        .status
        .success());
        assert!(raw_git(
            &dir,
            &["config", "filter.evil.smudge", "touch smudge-ran; cat"]
        )
        .status
        .success());
        assert!(raw_git(&dir, &["add", ".gitattributes"]).status.success());
        std::fs::write(dir.join("data.txt"), "raw\n")?;

        let output = command(&dir, Operation::WorkingTree)
            .await
            .args(["add", "data.txt"])
            .output()
            .await?;
        assert!(
            output.status.success(),
            "git add: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            !dir.join("filter-ran").exists(),
            "clean filter must not run for an internal command"
        );
        assert!(
            !dir.join("smudge-ran").exists(),
            "smudge filter must not run for an internal command"
        );
        let blob = raw_git(&dir, &["cat-file", "-p", ":data.txt"]);
        assert_eq!(String::from_utf8_lossy(&blob.stdout), "raw\n");

        let _ = std::fs::remove_dir_all(&dir);
        Ok(())
    }
}

/// Web-facing Git workflow operations. Every call runs inside the session
/// work tree with the internal hardening above (hooks, fsmonitor and filters
/// disabled) and never passes user input to a shell.
pub(crate) mod web {
    use super::*;
    use anyhow::Context;
    use serde::Serialize;
    use std::path::PathBuf;

    const MAX_DIFF_BYTES: usize = 256 * 1024;
    const MAX_LOG_LIMIT: usize = 100;

    #[derive(Debug, Clone, Serialize)]
    pub struct GitFile {
        pub path: String,
        /// Two-letter porcelain status (`M `, ` M`, `??`, `A `, ...).
        pub status: String,
        pub staged: bool,
        pub unstaged: bool,
        pub untracked: bool,
        pub renamed_from: Option<String>,
        pub added: u32,
        pub removed: u32,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitState {
        pub repo: bool,
        pub branch: Option<String>,
        pub head: Option<String>,
        pub upstream: Option<String>,
        pub ahead: u32,
        pub behind: u32,
        pub detached: bool,
        pub in_rebase: bool,
        pub cwd: String,
        pub files: Vec<GitFile>,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitDiff {
        pub path: String,
        pub staged: bool,
        pub diff: String,
        pub truncated: bool,
        pub binary: bool,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitCommit {
        pub sha: String,
        pub subject: String,
        pub author: String,
        pub date: String,
        pub refs: String,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitBranch {
        pub name: String,
        pub head: bool,
        pub remote: bool,
        pub upstream: Option<String>,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitLog {
        pub commits: Vec<GitCommit>,
        pub has_more: bool,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitResult {
        pub ok: bool,
        pub message: String,
    }

    #[derive(Debug, Clone, Serialize)]
    pub struct GitShow {
        pub sha: String,
        pub subject: String,
        pub author: String,
        pub date: String,
        pub diff: String,
        pub truncated: bool,
        pub binary: bool,
    }

    async fn run(dir: &Path, args: &[&str]) -> anyhow::Result<String> {
        let output = base_command(dir)
            .args(args)
            .output()
            .await
            .with_context(|| format!("cannot run git {}", args.join(" ")))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            anyhow::bail!(
                "{}",
                if stderr.is_empty() {
                    format!("git {} failed", args.join(" "))
                } else {
                    stderr
                }
            );
        }
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }

    async fn run_working(dir: &Path, args: &[&str]) -> anyhow::Result<String> {
        let mut command = command(dir, Operation::WorkingTree).await;
        let output = command
            .args(args)
            .output()
            .await
            .with_context(|| format!("cannot run git {}", args.join(" ")))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            anyhow::bail!(
                "{}",
                if stderr.is_empty() {
                    format!("git {} failed", args.join(" "))
                } else {
                    stderr
                }
            );
        }
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }

    async fn is_repo(dir: &Path) -> bool {
        run(dir, &["rev-parse", "--is-inside-work-tree"])
            .await
            .map(|out| out.trim() == "true")
            .unwrap_or(false)
    }

    async fn worktree_root(dir: &Path) -> Option<PathBuf> {
        run(dir, &["rev-parse", "--show-toplevel"])
            .await
            .ok()
            .map(|out| PathBuf::from(out.trim().to_string()))
    }

    /// Reject absolute paths, parent traversal and anything outside the work
    /// tree. Git pathspecs also treat `:(...)` and wildcards specially, so the
    /// caller's literal path is prefixed with `:(literal)` at use sites.
    fn validate_rel(path: &str) -> anyhow::Result<String> {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            anyhow::bail!("path must not be empty");
        }
        let candidate = Path::new(trimmed);
        if candidate.is_absolute() {
            anyhow::bail!("path must be relative to the work tree");
        }
        let mut depth = 0i32;
        for component in candidate.components() {
            match component {
                std::path::Component::Normal(_) => depth += 1,
                std::path::Component::CurDir => {}
                std::path::Component::ParentDir => {
                    depth -= 1;
                    if depth < 0 {
                        anyhow::bail!("path escapes the work tree");
                    }
                }
                _ => anyhow::bail!("unsupported path component"),
            }
        }
        Ok(trimmed.to_string())
    }

    fn parse_porcelain(stdout: &str) -> Vec<GitFile> {
        let mut files = Vec::new();
        for line in stdout.lines() {
            if line.len() < 4 {
                continue;
            }
            let chars: Vec<char> = line.chars().collect();
            let x = chars[0];
            let y = chars[1];
            let mut raw = line[3..].to_string();
            let untracked = x == '?' && y == '?';
            let mut renamed_from = None;
            if x == 'R' || y == 'R' {
                if let Some((from, to)) = raw.split_once(" -> ") {
                    renamed_from = Some(from.to_string());
                    raw = to.to_string();
                }
            }
            let path = raw.trim_matches('"').to_string();
            let staged = if untracked {
                false
            } else {
                x != ' ' && x != '?'
            };
            let unstaged = if untracked { true } else { y != ' ' };
            files.push(GitFile {
                path,
                status: format!("{x}{y}"),
                staged,
                unstaged,
                untracked,
                renamed_from,
                added: 0,
                removed: 0,
            });
        }
        files
    }

    fn apply_numstat(files: &mut [GitFile], numstat: &str, staged: bool) {
        for line in numstat.lines() {
            let mut parts = line.splitn(3, '\t');
            let Some(added) = parts.next() else { continue };
            let Some(removed) = parts.next() else {
                continue;
            };
            let Some(path) = parts.next() else {
                continue;
            };
            let added = added.parse::<u32>().unwrap_or(0);
            let removed = removed.parse::<u32>().unwrap_or(0);
            let target = path.trim_matches('"');
            if let Some(file) = files.iter_mut().find(|file| {
                file.path == target && ((staged && file.staged) || (!staged && file.unstaged))
            }) {
                file.added = file.added.saturating_add(added);
                file.removed = file.removed.saturating_add(removed);
            }
        }
    }

    pub async fn state(dir: &Path) -> anyhow::Result<GitState> {
        if !is_repo(dir).await {
            return Ok(GitState {
                repo: false,
                branch: None,
                head: None,
                upstream: None,
                ahead: 0,
                behind: 0,
                detached: false,
                in_rebase: false,
                cwd: dir.display().to_string(),
                files: Vec::new(),
            });
        }
        let branch = run(dir, &["rev-parse", "--abbrev-ref", "HEAD"])
            .await
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "HEAD");
        let head = run(dir, &["rev-parse", "--short", "HEAD"])
            .await
            .ok()
            .map(|s| s.trim().to_string());
        let upstream = run(
            dir,
            &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        )
        .await
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
        let mut ahead = 0u32;
        let mut behind = 0u32;
        if upstream.is_some() {
            if let Ok(out) = run(dir, &["rev-list", "--left-right", "--count", "HEAD...@{u}"]).await
            {
                let mut parts = out.split_whitespace();
                ahead = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
                behind = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            }
        }
        let in_rebase =
            dir.join(".git/rebase-merge").exists() || dir.join(".git/rebase-apply").exists();
        let porcelain =
            run_working(dir, &["status", "--porcelain=v1", "--untracked-files=all"]).await?;
        let mut files = parse_porcelain(&porcelain);
        if let Ok(numstat) = run_working(dir, &["diff", "--numstat", "--no-ext-diff"]).await {
            apply_numstat(&mut files, &numstat, false);
        }
        if let Ok(numstat) =
            run_working(dir, &["diff", "--cached", "--numstat", "--no-ext-diff"]).await
        {
            apply_numstat(&mut files, &numstat, true);
        }
        Ok(GitState {
            repo: true,
            branch: branch.clone(),
            head: head.clone(),
            upstream,
            ahead,
            behind,
            detached: branch.is_none() && head.is_some(),
            in_rebase,
            cwd: dir.display().to_string(),
            files,
        })
    }

    pub async fn diff(dir: &Path, path: &str, staged: bool) -> anyhow::Result<GitDiff> {
        let rel = validate_rel(path)?;
        let root = worktree_root(dir)
            .await
            .unwrap_or_else(|| dir.to_path_buf());
        if !root.join(&rel).starts_with(&root) {
            anyhow::bail!("path escapes the work tree");
        }
        let spec = format!(":(literal){rel}");
        let has_head = run(dir, &["rev-parse", "--verify", "HEAD"]).await.is_ok();
        let args: Vec<&str> = if staged && has_head {
            vec![
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "HEAD",
                "--",
                &spec,
            ]
        } else if staged {
            vec![
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--",
                &spec,
            ]
        } else {
            vec!["diff", "--no-color", "--no-ext-diff", "--", &spec]
        };
        let mut diff = run_working(dir, &args).await?;
        let mut binary = false;
        if !staged
            && diff.trim().is_empty()
            && root.join(&rel).is_file()
            && run(dir, &["ls-files", "--error-unmatch", "--", &spec])
                .await
                .is_err()
        {
            // Untracked file: produce a synthetic all-added diff, bounded.
            let bytes = std::fs::read(root.join(&rel)).unwrap_or_default();
            if bytes.len() > MAX_DIFF_BYTES {
                diff = format!(
                    "Untracked file ({} bytes); diff omitted for size",
                    bytes.len()
                );
                binary = true;
            } else if bytes.contains(&0) {
                diff = "Binary file (untracked)".to_string();
                binary = true;
            } else {
                let text = String::from_utf8_lossy(&bytes);
                let count = text.lines().count();
                let mut synthetic = format!(
                    "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{count} @@\n"
                );
                for line in text.lines() {
                    synthetic.push('+');
                    synthetic.push_str(line);
                    synthetic.push('\n');
                }
                diff = synthetic;
            }
        }
        let mut truncated = false;
        if diff.len() > MAX_DIFF_BYTES {
            let mut cut = MAX_DIFF_BYTES;
            while cut > 0 && !diff.is_char_boundary(cut) {
                cut -= 1;
            }
            diff.truncate(cut);
            diff.push_str("\n… diff truncated\n");
            truncated = true;
        }
        if diff.contains("Binary files ") || diff.contains("GIT binary patch") {
            binary = true;
        }
        Ok(GitDiff {
            path: rel,
            staged,
            diff,
            truncated,
            binary,
        })
    }

    pub async fn log(dir: &Path, limit: usize, skip: usize) -> anyhow::Result<GitLog> {
        let limit = limit.clamp(1, MAX_LOG_LIMIT);
        let max = limit + 1;
        let skip_arg = format!("--skip={skip}");
        let max_arg = format!("-n{max}");
        let format_arg = "--format=%h%x1f%s%x1f%an%x1f%ar%x1f%D%x1e";
        let out = run(dir, &["log", &max_arg, &skip_arg, format_arg, "--no-color"])
            .await
            .unwrap_or_default();
        let mut commits = Vec::new();
        for record in out.split('\x1e') {
            let record = record.trim_matches('\n');
            if record.is_empty() {
                continue;
            }
            let mut fields = record.split('\x1f');
            let sha = fields.next().unwrap_or("").to_string();
            if sha.is_empty() {
                continue;
            }
            commits.push(GitCommit {
                sha,
                subject: fields.next().unwrap_or("").to_string(),
                author: fields.next().unwrap_or("").to_string(),
                date: fields.next().unwrap_or("").to_string(),
                refs: fields.next().unwrap_or("").to_string(),
            });
        }
        let has_more = commits.len() > limit;
        commits.truncate(limit);
        Ok(GitLog { commits, has_more })
    }

    pub async fn branches(dir: &Path) -> anyhow::Result<Vec<GitBranch>> {
        let format_arg = "--format=%(HEAD)%09%(refname:short)%09%(upstream:short)%09%(refname)";
        let out = run(
            dir,
            &["for-each-ref", format_arg, "refs/heads", "refs/remotes"],
        )
        .await?;
        let mut list = Vec::new();
        for line in out.lines() {
            let mut parts = line.splitn(4, '\t');
            let head = parts.next().unwrap_or("") == "*";
            let name = parts.next().unwrap_or("").to_string();
            let upstream = parts.next().unwrap_or("").to_string();
            let full = parts.next().unwrap_or("");
            if name.is_empty() || name == "HEAD" || name.ends_with("/HEAD") {
                continue;
            }
            list.push(GitBranch {
                name,
                head,
                remote: full.starts_with("refs/remotes/"),
                upstream: (!upstream.is_empty()).then_some(upstream),
            });
        }
        Ok(list)
    }

    pub async fn show(dir: &Path, sha: &str) -> anyhow::Result<GitShow> {
        let sha = sha.trim();
        if !(4..=40).contains(&sha.len()) || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
            anyhow::bail!("commit id is invalid");
        }
        let meta = run(dir, &["show", "-s", "--format=%h%x1f%s%x1f%an%x1f%ar", sha]).await?;
        let mut fields = meta.trim().split('\x1f');
        let resolved = fields.next().unwrap_or("").to_string();
        let subject = fields.next().unwrap_or("").to_string();
        let author = fields.next().unwrap_or("").to_string();
        let date = fields.next().unwrap_or("").to_string();
        let mut diff = run(
            dir,
            &["show", "--no-color", "--no-ext-diff", "--format=", sha],
        )
        .await
        .unwrap_or_default();
        let mut truncated = false;
        if diff.len() > MAX_DIFF_BYTES {
            let mut cut = MAX_DIFF_BYTES;
            while cut > 0 && !diff.is_char_boundary(cut) {
                cut -= 1;
            }
            diff.truncate(cut);
            diff.push_str("\n… diff truncated\n");
            truncated = true;
        }
        let binary = diff.contains("Binary files ") || diff.contains("GIT binary patch");
        Ok(GitShow {
            sha: if resolved.is_empty() {
                sha.to_string()
            } else {
                resolved
            },
            subject,
            author,
            date,
            diff,
            truncated,
            binary,
        })
    }

    fn validate_branch(name: &str) -> anyhow::Result<&str> {
        let name = name.trim();
        if name.is_empty() || name.starts_with('-') {
            anyhow::bail!("branch name is invalid");
        }
        if name.chars().any(|c| c.is_whitespace() || c == '\0') {
            anyhow::bail!("branch name must not contain whitespace");
        }
        Ok(name)
    }

    pub async fn stage(dir: &Path, path: &str) -> anyhow::Result<GitResult> {
        let rel = validate_rel(path)?;
        let spec = format!(":(literal){rel}");
        run_working(dir, &["add", "--", &spec]).await?;
        Ok(GitResult {
            ok: true,
            message: format!("Staged {rel}"),
        })
    }

    pub async fn unstage(dir: &Path, path: &str) -> anyhow::Result<GitResult> {
        let rel = validate_rel(path)?;
        let spec = format!(":(literal){rel}");
        if run_working(dir, &["reset", "-q", "HEAD", "--", &spec])
            .await
            .is_err()
        {
            // Unborn branch has no HEAD to reset against.
            run_working(
                dir,
                &["rm", "--cached", "-q", "--ignore-unmatch", "--", &spec],
            )
            .await?;
        }
        Ok(GitResult {
            ok: true,
            message: format!("Unstaged {rel}"),
        })
    }

    pub async fn discard(dir: &Path, path: &str) -> anyhow::Result<GitResult> {
        let rel = validate_rel(path)?;
        let spec = format!(":(literal){rel}");
        let tracked = run_working(dir, &["ls-files", "--error-unmatch", "--", &spec])
            .await
            .is_ok();
        if tracked {
            run_working(dir, &["checkout", "--", &spec]).await?;
        } else {
            let root = worktree_root(dir)
                .await
                .unwrap_or_else(|| dir.to_path_buf());
            let target = root.join(&rel);
            if !target.starts_with(&root) {
                anyhow::bail!("path escapes the work tree");
            }
            std::fs::remove_file(&target)
                .with_context(|| format!("cannot remove {}", target.display()))?;
        }
        Ok(GitResult {
            ok: true,
            message: format!("Discarded changes in {rel}"),
        })
    }

    pub async fn commit(dir: &Path, message: &str, amend: bool) -> anyhow::Result<GitResult> {
        let message = message.trim();
        if message.is_empty() {
            anyhow::bail!("commit message must not be empty");
        }
        let mut args: Vec<&str> = vec!["commit", "--no-verify", "--no-edit", "-m", message];
        if amend {
            args.push("--amend");
        }
        let out = run_working(dir, &args).await?;
        let line = out
            .lines()
            .find(|line| line.contains("changed"))
            .unwrap_or("Committed")
            .trim()
            .to_string();
        let sha = run(dir, &["rev-parse", "--short", "HEAD"])
            .await
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        Ok(GitResult {
            ok: true,
            message: if line == "Committed" {
                format!("Committed {sha}")
            } else {
                format!("Committed {sha}: {line}")
            },
        })
    }

    pub async fn checkout(dir: &Path, name: &str) -> anyhow::Result<GitResult> {
        let name = validate_branch(name)?;
        run_working(dir, &["checkout", name]).await?;
        Ok(GitResult {
            ok: true,
            message: format!("Checked out {name}"),
        })
    }

    pub async fn create_branch(dir: &Path, name: &str) -> anyhow::Result<GitResult> {
        let name = validate_branch(name)?;
        run_working(dir, &["checkout", "-b", name]).await?;
        Ok(GitResult {
            ok: true,
            message: format!("Switched to new branch {name}"),
        })
    }
}

#[cfg(test)]
mod web_tests {
    use super::web;
    use std::process::Command;

    fn repo(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "eikasia-git-web-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.name", "eikasia"],
            vec!["config", "user.email", "eikasia@example.com"],
        ] {
            assert!(Command::new("git")
                .args(args)
                .current_dir(&dir)
                .status()
                .unwrap()
                .success());
        }
        dir
    }

    #[tokio::test]
    async fn status_stage_diff_commit_branch_and_path_guards() {
        let dir = repo("flow");
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        let state = web::state(&dir).await.unwrap();
        assert!(state.repo && state.files.iter().any(|f| f.untracked && f.path == "a.txt"));
        web::stage(&dir, "a.txt").await.unwrap();
        let diff = web::diff(&dir, "a.txt", true).await.unwrap();
        assert!(diff.diff.contains("+one"));
        web::commit(&dir, "first", false).await.unwrap();
        assert!(web::log(&dir, 10, 0).await.unwrap().commits[0].subject == "first");
        web::create_branch(&dir, "feature").await.unwrap();
        assert_eq!(
            web::state(&dir).await.unwrap().branch.as_deref(),
            Some("feature")
        );
        web::checkout(&dir, "main").await.unwrap();
        assert!(web::stage(&dir, "../escape").await.is_err());
        assert!(web::stage(&dir, "/etc/passwd").await.is_err());
        assert!(web::checkout(&dir, "-b").await.is_err());
        assert!(web::commit(&dir, "  ", false).await.is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
