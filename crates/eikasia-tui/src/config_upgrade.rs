//! Upgrade an existing config file onto a newer default template.
//!
//! The user's file is the base: existing values, comments, unknown keys,
//! explicit settings and whole arrays win. Only keys missing from the user
//! document are copied from the template. The merged result is staged
//! privately (0600) beside the live file, validated with the application's
//! real loader and compared semantically against the original, backed up
//! byte-for-byte, and replaced atomically only when the live file is still
//! unchanged. Failures never echo config values or parser text.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Merged config equals the live config; no write, no backup.
    Unchanged,
    /// Merged config was installed after backup.
    Applied,
}

/// Merge `template` under `live`, validate, back up, and atomically replace.
pub fn upgrade(
    live: &Path,
    template: &Path,
    validator: &dyn Fn(&Path) -> bool,
) -> Result<Outcome, &'static str> {
    reject_unsafe(live)?;
    let original = fs::read_to_string(live).map_err(|_| "cannot read live config")?;
    if !validator(live) {
        return Err("existing config does not match the application schema");
    }
    if !validator(template) {
        return Err("template is not valid config");
    }
    let template_text = fs::read_to_string(template).map_err(|_| "cannot read template")?;
    let merged = merge_if_valid(&original, &template_text).ok_or("merged config is invalid")?;
    if merged == original || eikasia_core::config::config_values_equal(&original, &merged) {
        return Ok(Outcome::Unchanged);
    }
    let dir = live.parent().ok_or("live config has no parent directory")?;
    let staged = write_private(dir, ".config.toml.upgrade", merged.as_bytes())?;
    if let Err(err) = verify_candidate(&staged, &original, validator) {
        let _ = fs::remove_file(&staged);
        return Err(err);
    }
    if fs::read(live)
        .map(|bytes| bytes != original.as_bytes())
        .unwrap_or(true)
    {
        let _ = fs::remove_file(&staged);
        return Err("live config changed during upgrade; nothing replaced");
    }
    let backup = match create_backup(dir, original.as_bytes()) {
        Ok(backup) => backup,
        Err(err) => {
            let _ = fs::remove_file(&staged);
            return Err(err);
        }
    };
    if fs::read(&backup)
        .map(|bytes| bytes != original.as_bytes())
        .unwrap_or(true)
    {
        let _ = fs::remove_file(&backup);
        let _ = fs::remove_file(&staged);
        return Err("backup verification failed; nothing replaced");
    }
    if fs::read(live)
        .map(|bytes| bytes != original.as_bytes())
        .unwrap_or(true)
    {
        let _ = fs::remove_file(&staged);
        return Err("live config changed during upgrade; nothing replaced");
    }
    if fs::rename(&staged, live).is_err() {
        let _ = fs::remove_file(&staged);
        return Err("could not replace live config; original kept");
    }
    if let Ok(dir_handle) = fs::File::open(dir) {
        let _ = dir_handle.sync_all();
    }
    Ok(Outcome::Applied)
}

fn merge_if_valid(original: &str, template: &str) -> Option<String> {
    let merged = eikasia_core::config::merge_config_template(original, template).ok()?;
    if !eikasia_core::config::config_values_preserved(original, &merged) {
        return None;
    }
    Some(merged)
}

fn verify_candidate(
    staged: &Path,
    original: &str,
    validator: &dyn Fn(&Path) -> bool,
) -> Result<(), &'static str> {
    let text = fs::read_to_string(staged).map_err(|_| "cannot read staged config")?;
    if !eikasia_core::config::config_values_preserved(original, &text) {
        return Err("merged config lost user values");
    }
    if !validator(staged) {
        return Err("merged config failed validation");
    }
    Ok(())
}

fn reject_unsafe(live: &Path) -> Result<(), &'static str> {
    let meta = fs::symlink_metadata(live).map_err(|_| "cannot stat live config")?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("live config is a symlink or not a regular file");
    }
    let dir = live.parent().ok_or("live config has no parent directory")?;
    let dir_meta = fs::symlink_metadata(dir).map_err(|_| "cannot stat config directory")?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("config directory is a symlink or not a directory");
    }
    Ok(())
}

fn open_private(path: &Path) -> std::io::Result<fs::File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(path)
    }
    #[cfg(not(unix))]
    {
        OpenOptions::new().create_new(true).write(true).open(path)
    }
}

fn lock_private(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

fn write_private(dir: &Path, stem: &str, contents: &[u8]) -> Result<PathBuf, &'static str> {
    for attempt in 0..1000u32 {
        let path = dir.join(format!("{stem}.{}.{}", std::process::id(), attempt));
        match open_private(&path) {
            Ok(mut file) => {
                lock_private(&path);
                file.write_all(contents)
                    .map_err(|_| "cannot write staged file")?;
                file.sync_all().map_err(|_| "cannot sync staged file")?;
                return Ok(path);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("cannot create staged file beside live config"),
        }
    }
    Err("cannot create staged file beside live config")
}

fn create_backup(dir: &Path, contents: &[u8]) -> Result<PathBuf, &'static str> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_secs())
        .unwrap_or_default();
    for attempt in 0..1000u32 {
        let path = dir.join(format!(
            "config.toml.bak.{stamp}.{}.{}",
            std::process::id(),
            attempt
        ));
        match open_private(&path) {
            Ok(mut file) => {
                lock_private(&path);
                file.write_all(contents)
                    .map_err(|_| "cannot write backup")?;
                file.sync_all().map_err(|_| "cannot sync backup")?;
                return Ok(path);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("cannot create backup beside live config"),
        }
    }
    Err("cannot create backup beside live config")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static SERIAL: Mutex<()> = Mutex::new(());

    fn dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "eikasia-upgrade-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|t| t.as_nanos())
                .unwrap_or_default()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn validator(path: &Path) -> bool {
        fs::read_to_string(path)
            .map(|text| eikasia_core::config::validate_config_text(&text).is_ok())
            .unwrap_or(false)
    }

    fn backups(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("config.toml.bak."))
            })
            .collect()
    }

    const TEMPLATE: &str = "[providers.local]\ndefault = true\nbase_url = \"http://127.0.0.1:1/v1\"\nmodel = \"m\"\n\n[tools]\napproval = \"auto\"\nmax_output_bytes = 20000\n\n[[custom]]\nname = \"default\"\n";

    #[test]
    fn upgrade_merges_defaults_keeps_customs_and_backs_up_exactly() {
        let _guard = SERIAL.lock().unwrap();
        let root = dir("merge");
        let live = root.join("config.toml");
        let template = root.join("template.toml");
        fs::write(&template, TEMPLATE).unwrap();
        let original = "# my comment\n[providers.local]\ndefault = true\nbase_url = \"http://127.0.0.1:1/v1\"\nmodel = \"custom-model\"\n\n# unknown stays\n[extension]\nkey = \"value\"\nnumbers = [1, 2, 3]\n\n[[custom]]\nname = \"mine\"\n\n[tools]\napproval = \"ask\"\n";
        fs::write(&live, original).unwrap();
        fs::set_permissions(&live, fs::Permissions::from_mode(0o600)).unwrap();

        assert_eq!(
            upgrade(&live, &template, &validator).unwrap(),
            Outcome::Applied
        );
        let merged = fs::read_to_string(&live).unwrap();
        assert!(merged.contains("# my comment"), "user comments preserved");
        assert!(
            merged.contains("model = \"custom-model\""),
            "user value wins"
        );
        assert!(
            merged.contains("approval = \"ask\""),
            "explicit user value wins"
        );
        assert!(merged.contains("[extension]"), "unknown table kept");
        assert!(merged.contains("numbers = [1, 2, 3]"), "arrays kept whole");
        assert!(
            merged.contains("[[custom]]\nname = \"mine\""),
            "array of tables kept"
        );
        assert!(
            !merged.contains("name = \"default\""),
            "no array merge/append"
        );
        assert!(
            merged.contains("max_output_bytes = 20000"),
            "new default added"
        );

        let saved = backups(&root);
        assert_eq!(saved.len(), 1);
        assert_eq!(fs::read_to_string(&saved[0]).unwrap(), original);
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&saved[0]).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "backup is private");
        let live_mode = fs::metadata(&live).unwrap().permissions().mode() & 0o777;
        assert_eq!(live_mode, 0o600, "replaced config is private");

        // Second run: unchanged, no extra backup, file not rewritten.
        let before = fs::read_to_string(&live).unwrap();
        assert_eq!(
            upgrade(&live, &template, &validator).unwrap(),
            Outcome::Unchanged
        );
        assert_eq!(fs::read_to_string(&live).unwrap(), before);
        assert_eq!(backups(&root).len(), 1, "no backup accumulation");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn invalid_or_conflicting_configs_are_left_untouched() {
        let _guard = SERIAL.lock().unwrap();
        let root = dir("invalid");
        let template = root.join("template.toml");
        fs::write(&template, TEMPLATE).unwrap();

        // Type conflict: user sets [providers.local] as a string.
        let live = root.join("config.toml");
        let original = "providers = 7\n";
        fs::write(&live, original).unwrap();
        assert!(upgrade(&live, &template, &validator).is_err());
        assert_eq!(fs::read_to_string(&live).unwrap(), original);
        assert!(backups(&root).is_empty());
        assert!(
            !fs::read_dir(&root)
                .unwrap()
                .filter_map(|e| e.ok())
                .any(|e| e.file_name().to_string_lossy().contains(".upgrade")),
            "staged file cleaned up"
        );

        // Invalid existing TOML: preserved, no backup.
        fs::write(&live, "this is = not toml [").unwrap();
        assert!(upgrade(&live, &template, &validator).is_err());
        assert_eq!(fs::read_to_string(&live).unwrap(), "this is = not toml [");
        assert!(backups(&root).is_empty());

        // Schema-invalid template: refused before touching live.
        fs::write(&live, "keep = 1\n").unwrap();
        fs::write(
            &template,
            "[providers.local]\ndefault = true\nmodel = \"\"\nbase_url = \"http://x\"\n",
        )
        .unwrap();
        assert!(upgrade(&live, &template, &validator).is_err());
        assert_eq!(fs::read_to_string(&live).unwrap(), "keep = 1\n");
        assert!(backups(&root).is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn symlink_config_is_not_followed_or_replaced() {
        let _guard = SERIAL.lock().unwrap();
        let root = dir("symlink");
        let target = root.join("real.toml");
        fs::write(&target, "[providers.local]\ndefault = true\nbase_url = \"http://127.0.0.1:1/v1\"\nmodel = \"m\"\n").unwrap();
        let live = root.join("config.toml");
        std::os::unix::fs::symlink(&target, &live).unwrap();
        let template = root.join("template.toml");
        fs::write(&template, TEMPLATE).unwrap();
        let err = upgrade(&live, &template, &validator).unwrap_err();
        assert!(err.contains("symlink"));
        assert!(fs::symlink_metadata(&live)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(backups(&root).is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn edit_before_commit_skips_replacement_and_keeps_original() {
        let _guard = SERIAL.lock().unwrap();
        let root = dir("concurrent");
        let live = root.join("config.toml");
        let template = root.join("template.toml");
        fs::write(&template, TEMPLATE).unwrap();
        let original = "[providers.local]\ndefault = true\nbase_url = \"http://127.0.0.1:1/v1\"\nmodel = \"m\"\n";
        fs::write(&live, original).unwrap();
        let edited = format!("{original}# edited elsewhere\n");
        let edited_clone = edited.clone();
        let live_clone = live.clone();
        let changed = std::cell::Cell::new(false);
        let template_dir = template.clone();
        let hook = |path: &Path| {
            if !changed.get() && path != template_dir.as_path() {
                changed.set(true);
                fs::write(&live_clone, &edited_clone).unwrap();
            }
            validator(path)
        };
        let err = upgrade(&live, &template, &hook).unwrap_err();
        assert!(err.contains("changed"), "{err}");
        assert_eq!(fs::read_to_string(&live).unwrap(), edited);
        assert!(backups(&root).is_empty(), "no backup when nothing replaced");
        let _ = fs::remove_dir_all(&root);
    }
}
