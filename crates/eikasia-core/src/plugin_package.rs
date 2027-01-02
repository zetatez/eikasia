//! Plugin packaging, checksum verification and installation.
//!
//! A distributable plugin is a directory with `eikasia-plugin.toml`, an
//! `eikasia-plugin.sums` file and, optionally, a detached Ed25519 signature
//! declared in the manifest:
//!
//! ```toml
//! [package]
//! publisher = "acme"
//! signature = "base64..."
//! ```
//!
//! The signature covers the exact bytes of the checksum file. The checksum
//! file lists every other file in the package, so a signature plus a complete
//! file walk rejects both modified and added files. Unsigned packages are only
//! installed when the caller explicitly opts in.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use ring::signature;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::plugin::{PluginCapability, PluginError, PluginManifest};

pub const DEFAULT_CHECKSUMS: &str = "eikasia-plugin.sums";
pub const DEFAULT_SIGNATURE: &str = "eikasia-plugin.sig";
/// Installed-package lockfile, stored next to the installed plugin
/// directories. It records the version and checksums that were verified at
/// install time so drift is visible later.
pub const DEFAULT_LOCKFILE: &str = "plugins.lock";
const MAX_CHECKSUMS: u64 = 1024 * 1024;

/// One installed plugin entry in `plugins.lock`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LockedPlugin {
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    /// Canonical source directory recorded when the package was verified.
    pub source: String,
    /// Manifest + checksum-file digest: exact identity with `version`.
    pub package_digest: String,
    /// Signature outcome verified at install time (verified/unsigned).
    pub signature: String,
    /// Declared dependencies at install time.
    pub inject: Vec<String>,
    /// Relative path -> sha256, copied from the package checksum file.
    pub checksums: BTreeMap<String, String>,
}

/// `plugins.lock` contents.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PluginLock {
    pub plugins: BTreeMap<String, LockedPlugin>,
}

impl PluginLock {
    pub fn load(path: &Path) -> Result<Self, PluginError> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let text = std::fs::read_to_string(path).map_err(|source| PluginError::Read {
            path: path.to_path_buf(),
            source,
        })?;
        toml::from_str(&text).map_err(|source| PluginError::Parse {
            path: path.to_path_buf(),
            source,
        })
    }

    pub fn save(&self, path: &Path) -> Result<(), PluginError> {
        let text = toml::to_string_pretty(self)
            .map_err(|err| PluginError::Invalid(format!("cannot encode lockfile: {err}")))?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|source| PluginError::Read {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let temp = path.with_extension("lock.tmp");
        std::fs::write(&temp, text).map_err(|source| PluginError::Read {
            path: temp.clone(),
            source,
        })?;
        std::fs::rename(&temp, path).map_err(|source| PluginError::Read {
            path: path.to_path_buf(),
            source,
        })?;
        Ok(())
    }
}

pub fn lockfile_path(plugins_root: &Path) -> PathBuf {
    plugins_root.join(DEFAULT_LOCKFILE)
}

/// Trusted publisher keys. Stored in `plugin-trust.toml`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PluginTrustStore {
    /// Publisher name -> base64 Ed25519 public key (32 bytes).
    pub keys: BTreeMap<String, String>,
}

impl PluginTrustStore {
    pub fn load(path: &Path) -> Result<Self, PluginError> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let text = std::fs::read_to_string(path).map_err(|source| PluginError::Read {
            path: path.to_path_buf(),
            source,
        })?;
        toml::from_str(&text).map_err(|source| PluginError::Parse {
            path: path.to_path_buf(),
            source,
        })
    }

    pub fn save(&self, path: &Path) -> Result<(), PluginError> {
        let text = toml::to_string_pretty(self)
            .map_err(|error| PluginError::Invalid(format!("cannot encode trust store: {error}")))?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|source| PluginError::Read {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        std::fs::write(path, text).map_err(|source| PluginError::Read {
            path: path.to_path_buf(),
            source,
        })
    }

    pub fn insert(&mut self, publisher: impl Into<String>, public_key: impl Into<String>) {
        self.keys.insert(publisher.into(), public_key.into());
    }
}

/// Result of a successful installation.
#[derive(Debug, Clone)]
pub struct InstalledPlugin {
    pub name: String,
    pub path: PathBuf,
    pub manifest: PluginManifest,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct InstallPlanOptions {
    pub update: bool,
    pub allow_unsigned: bool,
    pub signature_required: bool,
    pub allow_source_change: bool,
    /// Explicit, independent approval for an update that widens effective
    /// permissions. Signatures and generic confirmation never imply this.
    pub approve_expansion: bool,
    /// Config grant for this plugin; empty means the manifest's request.
    pub config_capabilities: Vec<PluginCapability>,
    /// Effective capabilities before an update; derived from the installed
    /// manifest when omitted.
    pub current_capabilities: Option<Vec<PluginCapability>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlannedDependency {
    pub name: String,
    pub version: String,
    pub source: String,
    pub package_digest: String,
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionChange {
    pub capability: PluginCapability,
    pub area: String,
    pub before: bool,
    pub after: bool,
    pub expansion: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallPlan {
    pub action: String,
    pub name: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    pub source: String,
    pub package_digest: String,
    pub signature: String,
    pub dependencies: Vec<PlannedDependency>,
    pub permission_changes: Vec<PermissionChange>,
    pub requires_approval: bool,
    pub allowed: bool,
    pub reasons: Vec<String>,
    pub blocking_reasons: Vec<String>,
    pub approval_reasons: Vec<String>,
    pub installed_before: Option<String>,
    pub plan_digest: String,
}

fn capability_area(capability: PluginCapability) -> &'static str {
    match capability {
        PluginCapability::Network => "network",
        PluginCapability::Secrets => "secrets",
        PluginCapability::WorkspaceRead | PluginCapability::WorkspaceWrite => "filesystem",
        _ => "host_api",
    }
}

fn package_digest(directory: &Path, manifest: &PluginManifest) -> Result<String, PluginError> {
    let manifest_bytes =
        std::fs::read(directory.join("eikasia-plugin.toml")).map_err(|source| {
            PluginError::Read {
                path: directory.join("eikasia-plugin.toml"),
                source,
            }
        })?;
    let checksums_path = manifest
        .package
        .as_ref()
        .and_then(|package| package.checksums.clone())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CHECKSUMS));
    validate_relative(&checksums_path)?;
    let checksum_bytes =
        std::fs::read(directory.join(&checksums_path)).map_err(|source| PluginError::Read {
            path: directory.join(&checksums_path),
            source,
        })?;
    let mut material = Vec::with_capacity(manifest_bytes.len() + checksum_bytes.len() + 1);
    material.extend_from_slice(&manifest_bytes);
    material.push(0);
    material.extend_from_slice(&checksum_bytes);
    Ok(hex_digest(&material))
}

fn effective_capabilities(
    manifest: &PluginManifest,
    config_grant: &[PluginCapability],
) -> BTreeSet<PluginCapability> {
    let requested: BTreeSet<_> = manifest.capabilities.iter().copied().collect();
    if config_grant.is_empty() {
        requested
    } else {
        requested
            .into_iter()
            .filter(|capability| config_grant.contains(capability))
            .collect()
    }
}

fn verify_locked_entry(
    name: &str,
    entry: &LockedPlugin,
    directory: &Path,
) -> Result<PluginManifest, PluginError> {
    let manifest_path = directory.join("eikasia-plugin.toml");
    if !manifest_path.exists() {
        return Err(PluginError::Invalid(format!(
            "{name} is locked but {} is missing",
            directory.display()
        )));
    }
    let manifest = PluginManifest::load(&manifest_path)?;
    if manifest.version != entry.version {
        return Err(PluginError::Invalid(format!(
            "{name}: lockfile pins {} but installed version is {}",
            entry.version, manifest.version
        )));
    }
    if entry.package_digest.is_empty() || entry.source.is_empty() {
        return Err(PluginError::Invalid(format!(
            "{name}: lock entry is missing source or package digest"
        )));
    }
    if entry.signature != "verified" && entry.signature != "unsigned" {
        return Err(PluginError::Invalid(format!(
            "{name}: lock entry has an unrecognized signature state"
        )));
    }
    if manifest.inject != entry.inject {
        return Err(PluginError::Invalid(format!(
            "{name}: installed dependencies do not match the locked dependency list"
        )));
    }
    if package_digest(directory, &manifest)? != entry.package_digest {
        return Err(PluginError::Invalid(format!(
            "{name}: installed package does not match the locked digest"
        )));
    }
    for (relative, expected) in &entry.checksums {
        let path = directory.join(relative);
        let bytes = std::fs::read(&path).map_err(|source| PluginError::Read {
            path: path.clone(),
            source,
        })?;
        if &hex_digest(&bytes) != expected {
            return Err(PluginError::Invalid(format!(
                "{name}: {relative} does not match the locked checksum"
            )));
        }
    }
    Ok(manifest)
}

fn signature_status(directory: &Path, manifest: &PluginManifest) -> Result<String, PluginError> {
    let package = manifest
        .package
        .as_ref()
        .ok_or_else(|| PluginError::Invalid("plugin has no [package] table".into()))?;
    let signature_path = package
        .signature
        .clone()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SIGNATURE));
    validate_relative(&signature_path)?;
    Ok(if directory.join(signature_path).exists() {
        "verified".to_string()
    } else {
        "unsigned".to_string()
    })
}

fn resolve_dependencies(
    name: &str,
    inject: &[String],
    plugins_root: &Path,
    lock: &PluginLock,
) -> Result<Vec<PlannedDependency>, PluginError> {
    fn visit(
        name: &str,
        inject: &[String],
        plugins_root: &Path,
        lock: &PluginLock,
        visiting: &mut BTreeSet<String>,
        done: &mut BTreeSet<String>,
        out: &mut Vec<PlannedDependency>,
    ) -> Result<(), PluginError> {
        if !visiting.insert(name.to_string()) {
            return Err(PluginError::Invalid(format!(
                "dependency cycle at {name:?}"
            )));
        }
        for dependency in inject {
            if dependency == name {
                return Err(PluginError::Invalid(format!(
                    "plugin {name} depends on itself"
                )));
            }
            if done.contains(dependency) {
                continue;
            }
            let Some(entry) = lock.plugins.get(dependency) else {
                return Err(PluginError::Invalid(format!(
                    "dependency {dependency:?} has no trusted source in the lockfile; install it first"
                )));
            };
            let directory = plugins_root.join(dependency);
            let manifest = verify_locked_entry(dependency, entry, &directory)?;
            visit(
                dependency,
                &manifest.inject,
                plugins_root,
                lock,
                visiting,
                done,
                out,
            )?;
            if done.insert(dependency.clone()) {
                out.push(PlannedDependency {
                    name: dependency.clone(),
                    version: entry.version.clone(),
                    source: entry.source.clone(),
                    package_digest: entry.package_digest.clone(),
                    signature: entry.signature.clone(),
                });
            }
        }
        visiting.remove(name);
        Ok(())
    }
    let mut out = Vec::new();
    visit(
        name,
        inject,
        plugins_root,
        lock,
        &mut BTreeSet::new(),
        &mut BTreeSet::new(),
        &mut out,
    )?;
    Ok(out)
}

/// Read-only install/update plan: verifies the candidate, resolves pinned
/// dependencies from the lockfile, compares identity/source and effective
/// permissions, and computes a digest that execution must match.
pub fn plan_install(
    source: &Path,
    plugins_root: &Path,
    trust: &PluginTrustStore,
    options: &InstallPlanOptions,
) -> Result<InstallPlan, PluginError> {
    let source = source.canonicalize().map_err(|err| PluginError::Read {
        path: source.to_path_buf(),
        source: err,
    })?;
    let manifest = PluginManifest::load(&source.join("eikasia-plugin.toml"))?;
    let effective_allow_unsigned = options.allow_unsigned && !options.signature_required;
    verify(&source, &manifest, trust, effective_allow_unsigned)?;
    let signature = signature_status(&source, &manifest)?;
    let digest = package_digest(&source, &manifest)?;
    let source_text = source.to_string_lossy().to_string();
    let lock = PluginLock::load(&lockfile_path(plugins_root))?;
    let existing = lock.plugins.get(&manifest.name).cloned();
    let installed = plugins_root.join(&manifest.name);
    let installed_before = existing.as_ref().map(|entry| entry.package_digest.clone());
    let mut dependency_names = manifest.inject.clone();
    let unique: BTreeSet<_> = dependency_names.iter().cloned().collect();
    if unique.len() != dependency_names.len() {
        return Err(PluginError::Invalid(
            "duplicate dependency entries in manifest inject".into(),
        ));
    }
    dependency_names.sort();
    let dependencies =
        resolve_dependencies(&manifest.name, &dependency_names, plugins_root, &lock)?;

    let mut blocking_reasons = Vec::new();
    let mut approval_reasons = Vec::new();
    if options.update && existing.is_none() && !installed.exists() {
        blocking_reasons.push("update target is not installed".into());
    }
    if installed.exists() && existing.is_none() {
        blocking_reasons.push(format!(
            "{} exists without a lock entry; remove it or install a fresh package, legacy directories are not updated in place",
            installed.display()
        ));
    }
    if !options.update && existing.is_some() {
        blocking_reasons.push("plugin is already installed; use update".into());
    }
    if let Some(previous) = &existing {
        // The installed copy must still match its lock pin before its manifest
        // is trusted as the "before" permission baseline. A drifted manifest
        // could otherwise shrink `before` and hide an update's expansion.
        verify_locked_entry(&manifest.name, previous, &installed)?;
        if previous.source != source_text && !options.allow_source_change {
            blocking_reasons.push(format!(
                "source changed from {:?} to {:?}; pass allow_source_change explicitly",
                previous.source, source_text
            ));
        }
    }
    for (other, entry) in &lock.plugins {
        if other != &manifest.name && entry.source == source_text {
            blocking_reasons.push(format!("package source is already installed as {other:?}"));
        }
    }
    let mut claimed: BTreeSet<String> = manifest.provides.iter().cloned().collect();
    claimed.insert(manifest.name.clone());
    for other in lock.plugins.keys() {
        if other == &manifest.name {
            continue;
        }
        let directory = plugins_root.join(other);
        let other_manifest = PluginManifest::load(&directory.join("eikasia-plugin.toml")).ok();
        if claimed.contains(other)
            || other_manifest.as_ref().is_some_and(|m| {
                m.provides
                    .iter()
                    .any(|key| claimed.contains(key) || key == &manifest.name)
            })
        {
            blocking_reasons.push(format!(
                "identity conflict between {:?} and installed plugin {other:?}",
                manifest.name
            ));
        }
    }

    let before: BTreeSet<PluginCapability> = if let Some(current) = &options.current_capabilities {
        current.iter().copied().collect()
    } else if let Some(previous) = &installed_manifest_for(&installed) {
        effective_capabilities(previous, &options.config_capabilities)
    } else {
        BTreeSet::new()
    };
    let after = effective_capabilities(&manifest, &options.config_capabilities);
    let mut permission_changes = Vec::new();
    for capability in before.union(&after).copied() {
        let was = before.contains(&capability);
        let now = after.contains(&capability);
        if was == now {
            continue;
        }
        let expansion = options.update && now && !was;
        permission_changes.push(PermissionChange {
            capability,
            area: capability_area(capability).into(),
            before: was,
            after: now,
            expansion,
        });
    }
    if permission_changes.iter().any(|change| change.expansion) {
        approval_reasons.push("update expands effective permissions".into());
    }
    let mut reasons = blocking_reasons.clone();
    reasons.extend(approval_reasons.clone());
    let requires_approval = !approval_reasons.is_empty();
    let allowed = blocking_reasons.is_empty() && (!requires_approval || options.approve_expansion);
    let mut plan = InstallPlan {
        action: if options.update { "update" } else { "install" }.into(),
        name: manifest.name.clone(),
        version: manifest.version.clone(),
        publisher: manifest
            .package
            .as_ref()
            .and_then(|package| package.publisher.clone()),
        source: source_text,
        package_digest: digest,
        signature,
        dependencies,
        permission_changes,
        requires_approval,
        allowed,
        reasons,
        blocking_reasons,
        approval_reasons,
        installed_before,
        plan_digest: String::new(),
    };
    let bytes = serde_json::to_vec(&plan)
        .map_err(|err| PluginError::Invalid(format!("cannot digest plan: {err}")))?;
    plan.plan_digest = hex_digest(&bytes);
    Ok(plan)
}

fn installed_manifest_for(directory: &Path) -> Option<PluginManifest> {
    PluginManifest::load(&directory.join("eikasia-plugin.toml")).ok()
}

/// Compute checksums for every package file and write `eikasia-plugin.sums`.
/// Returns the sorted `(path, sha256)` pairs.
pub fn pack(directory: &Path) -> Result<Vec<(String, String)>, PluginError> {
    let directory = directory
        .canonicalize()
        .map_err(|source| PluginError::Read {
            path: directory.to_path_buf(),
            source,
        })?;
    let manifest = PluginManifest::load(&directory.join("eikasia-plugin.toml")).ok();
    let checksums_relative = manifest
        .as_ref()
        .and_then(|manifest| manifest.package.as_ref())
        .and_then(|package| package.checksums.clone())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CHECKSUMS));
    let signature_relative = manifest
        .as_ref()
        .and_then(|manifest| manifest.package.as_ref())
        .and_then(|package| package.signature.clone())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SIGNATURE));
    let checksums = directory.join(&checksums_relative);
    let signature_relative = signature_relative.to_string_lossy().replace('\\', "/");
    let mut files = Vec::new();
    walk_files(&directory, &directory, &mut files)?;
    files.sort();
    let mut lines = String::new();
    let mut entries = Vec::new();
    for (relative, absolute) in files {
        if relative == checksums_relative.to_string_lossy()
            || relative == signature_relative
            || relative.ends_with(".sig")
        {
            continue;
        }
        let bytes = std::fs::read(&absolute).map_err(|source| PluginError::Read {
            path: absolute.clone(),
            source,
        })?;
        let hash = hex_digest(&bytes);
        lines.push_str(&format!("{hash}\t{relative}\n"));
        entries.push((relative, hash));
    }
    std::fs::write(&checksums, lines).map_err(|source| PluginError::Read {
        path: checksums.clone(),
        source,
    })?;
    Ok(entries)
}

/// Verify checksums and, when declared, the detached signature.
pub fn verify(
    directory: &Path,
    manifest: &PluginManifest,
    trust: &PluginTrustStore,
    allow_unsigned: bool,
) -> Result<(), PluginError> {
    let directory = directory
        .canonicalize()
        .map_err(|source| PluginError::Read {
            path: directory.to_path_buf(),
            source,
        })?;
    let package = manifest.package.as_ref().ok_or_else(|| {
        PluginError::Invalid(format!(
            "{} has no [package] table; run `eka plugin pack` first",
            directory.display()
        ))
    })?;
    let checksum_path = package
        .checksums
        .clone()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CHECKSUMS));
    validate_relative(&checksum_path)?;
    let checksum_path = directory.join(&checksum_path);
    let meta = std::fs::metadata(&checksum_path).map_err(|source| PluginError::Read {
        path: checksum_path.clone(),
        source,
    })?;
    if meta.len() > MAX_CHECKSUMS {
        return Err(PluginError::Invalid(format!(
            "{} is larger than {MAX_CHECKSUMS} bytes",
            checksum_path.display()
        )));
    }
    let checksum_bytes = std::fs::read(&checksum_path).map_err(|source| PluginError::Read {
        path: checksum_path.clone(),
        source,
    })?;
    let checksums = parse_checksums(&checksum_bytes, &checksum_path)?;

    // Signature first: verifying a tampered checksum file against a trusted
    // key avoids hashing untrusted package files for no reason.
    let signature_path = package
        .signature
        .clone()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SIGNATURE));
    validate_relative(&signature_path)?;
    let signature_path = directory.join(signature_path);
    if signature_path.exists() {
        let publisher = package.publisher.as_deref().ok_or_else(|| {
            PluginError::Invalid("a signed package needs package.publisher".into())
        })?;
        let encoded_key = trust.keys.get(publisher).ok_or_else(|| {
            PluginError::Invalid(format!(
                "publisher {publisher:?} is not trusted; add it to plugin-trust.toml"
            ))
        })?;
        let encoded =
            std::fs::read_to_string(&signature_path).map_err(|source| PluginError::Read {
                path: signature_path.clone(),
                source,
            })?;
        let key = base64::engine::general_purpose::STANDARD
            .decode(encoded_key.trim())
            .map_err(|error| PluginError::Invalid(format!("invalid public key: {error}")))?;
        let signature = base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .map_err(|error| PluginError::Invalid(format!("invalid signature: {error}")))?;
        signature::UnparsedPublicKey::new(&signature::ED25519, &key)
            .verify(&checksum_bytes, &signature)
            .map_err(|_| {
                PluginError::Invalid(format!(
                    "signature by publisher {publisher:?} does not match the checksum file"
                ))
            })?;
    } else if !allow_unsigned {
        return Err(PluginError::Invalid(
            "plugin is not signed; pass --allow-unsigned to install it anyway".into(),
        ));
    }

    let mut files = Vec::new();
    walk_files(&directory, &directory, &mut files)?;
    let expected_paths: BTreeSet<_> = checksums.keys().cloned().collect();
    let mut seen = BTreeSet::new();
    for (relative, absolute) in files {
        if is_checksum_path(&relative, package.checksums.as_deref())
            || is_signature_path(&relative, package.signature.as_deref())
            || relative.ends_with(".sig")
        {
            continue;
        }
        if !expected_paths.contains(&relative) {
            return Err(PluginError::Invalid(format!(
                "unlisted file {relative:?}; rerun `eka plugin pack` and re-sign"
            )));
        }
        if !seen.insert(relative.clone()) {
            return Err(PluginError::Invalid(format!("duplicate file {relative:?}")));
        }
        let expected = &checksums[&relative];
        let bytes = std::fs::read(&absolute).map_err(|source| PluginError::Read {
            path: absolute.clone(),
            source,
        })?;
        let actual = hex_digest(&bytes);
        if &actual != expected {
            return Err(PluginError::Invalid(format!(
                "checksum mismatch for {relative:?}: expected {expected}, got {actual}"
            )));
        }
    }
    let missing: Vec<_> = expected_paths.difference(&seen).cloned().collect();
    if !missing.is_empty() {
        return Err(PluginError::Invalid(format!(
            "checksum file lists missing file(s): {}",
            missing.join(", ")
        )));
    }
    Ok(())
}

fn stage_and_commit(
    source: &Path,
    plugins_root: &Path,
    trust: &PluginTrustStore,
    options: &InstallPlanOptions,
    fresh: &InstallPlan,
) -> Result<InstalledPlugin, PluginError> {
    let source = source
        .canonicalize()
        .map_err(|source_err| PluginError::Read {
            path: source.to_path_buf(),
            source: source_err,
        })?;
    std::fs::create_dir_all(plugins_root).map_err(|source| PluginError::Read {
        path: plugins_root.to_path_buf(),
        source,
    })?;
    let temp = plugins_root.join(format!(
        ".install-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_nanos())
            .unwrap_or_default()
    ));
    std::fs::create_dir_all(&temp).map_err(|source| PluginError::Read {
        path: temp.clone(),
        source,
    })?;

    let copy_result = copy_tree(&source, &temp);
    if let Err(err) = copy_result {
        let _ = std::fs::remove_dir_all(&temp);
        return Err(err);
    }
    let staged = (|| -> Result<(PluginManifest, LockedPlugin), PluginError> {
        let manifest = PluginManifest::load(&temp.join("eikasia-plugin.toml"))?;
        let allow_unsigned = options.allow_unsigned && !options.signature_required;
        verify(&temp, &manifest, trust, allow_unsigned)?;
        if package_digest(&temp, &manifest)? != fresh.package_digest {
            return Err(PluginError::Invalid(
                "candidate content changed while staging; preview it again".into(),
            ));
        }
        let entry = locked_entry(&manifest, &source, &temp)?;
        Ok((manifest, entry))
    })();
    let (manifest, entry) = match staged {
        Ok(value) => value,
        Err(err) => {
            let _ = std::fs::remove_dir_all(&temp);
            return Err(err);
        }
    };
    // Re-check the whole policy against the untouched source and current lock
    // before the swap. The staged tree is verified separately above.
    let recheck = plan_install(&source, plugins_root, trust, options)?;
    if recheck.plan_digest != fresh.plan_digest || !recheck.allowed {
        let _ = std::fs::remove_dir_all(&temp);
        return Err(PluginError::Invalid(
            "install plan became stale during staging; preview it again".into(),
        ));
    }
    let target = plugins_root.join(&manifest.name);
    let lock_path = lockfile_path(plugins_root);
    let mut lock = PluginLock::load(&lock_path)?;
    lock.plugins.insert(manifest.name.clone(), entry);

    let backup = target.with_extension("installing-backup");
    if target.exists() {
        let _ = std::fs::remove_dir_all(&backup);
        std::fs::rename(&target, &backup).map_err(|source| PluginError::Read {
            path: target.clone(),
            source,
        })?;
    }
    if let Err(source) = std::fs::rename(&temp, &target) {
        if backup.exists() {
            let _ = std::fs::rename(&backup, &target);
        }
        let _ = std::fs::remove_dir_all(&temp);
        return Err(PluginError::Read {
            path: target.clone(),
            source,
        });
    }
    if let Err(err) = lock.save(&lock_path) {
        let _ = std::fs::remove_dir_all(&target);
        if backup.exists() {
            let _ = std::fs::rename(&backup, &target);
        }
        return Err(err);
    }
    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }
    Ok(InstalledPlugin {
        name: manifest.name.clone(),
        path: target,
        manifest,
    })
}

/// Convenience wrapper: plan with the supplied policy and apply that plan.
pub fn install(
    source: &Path,
    plugins_root: &Path,
    trust: &PluginTrustStore,
    allow_unsigned: bool,
    force: bool,
) -> Result<InstalledPlugin, PluginError> {
    let options = InstallPlanOptions {
        update: force,
        allow_unsigned,
        ..Default::default()
    };
    let plan = plan_install(source, plugins_root, trust, &options)?;
    execute_plan(source, plugins_root, trust, &options, &plan.plan_digest)
        .map(|(_, installed)| installed)
}

/// Execute a previewed install/update plan.
///
/// The same rules run again on the current candidate and installed state: the
/// fresh plan must carry the exact `plan_digest` that was previewed, and a
/// blocked or unapproved-expansion plan is refused. A changed candidate,
/// changed lockfile, or permissions that grew since the preview therefore
/// cannot be applied by replaying an old plan.
pub fn execute_plan(
    source: &Path,
    plugins_root: &Path,
    trust: &PluginTrustStore,
    options: &InstallPlanOptions,
    expected_digest: &str,
) -> Result<(InstallPlan, InstalledPlugin), PluginError> {
    if expected_digest.trim().is_empty() {
        return Err(PluginError::Invalid(
            "a plan digest from a read-only preview is required before applying an install or update"
                .into(),
        ));
    }
    let fresh = plan_install(source, plugins_root, trust, options)?;
    if fresh.plan_digest != expected_digest {
        return Err(PluginError::Invalid(format!(
            "install plan for {:?} is stale: the candidate, lockfile or trust state changed since the preview; run the plan again",
            fresh.name
        )));
    }
    if !fresh.allowed {
        let reasons = if fresh.blocking_reasons.is_empty() {
            fresh.approval_reasons.clone()
        } else {
            fresh.blocking_reasons.clone()
        };
        return Err(PluginError::Invalid(format!(
            "{} of {:?} is not allowed: {}",
            fresh.action,
            fresh.name,
            reasons.join("; ")
        )));
    }
    let installed = stage_and_commit(source, plugins_root, trust, options, &fresh)?;
    Ok((fresh, installed))
}

/// Compare installed packages against `plugins.lock`. Returns the checked
/// plugin names.
pub fn verify_lock(plugins_root: &Path) -> Result<Vec<String>, PluginError> {
    let lock_path = lockfile_path(plugins_root);
    let lock = PluginLock::load(&lock_path)?;
    if lock.plugins.is_empty() {
        return Ok(Vec::new());
    }
    let mut names = Vec::new();
    for (name, entry) in &lock.plugins {
        let directory = plugins_root.join(name);
        // Apply the same checks the dependency resolver trusts: version,
        // source/digest pin, signature state and every locked file checksum.
        verify_locked_entry(name, entry, &directory)?;
        names.push(name.clone());
    }
    Ok(names)
}

/// Drop `name` from `plugins.lock` after an uninstall. A missing lockfile or
/// entry is not an error; returns whether an entry was removed.
pub fn forget_locked_plugin(plugins_root: &Path, name: &str) -> Result<bool, PluginError> {
    let path = lockfile_path(plugins_root);
    let mut lock = PluginLock::load(&path)?;
    if lock.plugins.remove(name).is_none() {
        return Ok(false);
    }
    lock.save(&path)?;
    Ok(true)
}

/// Snapshot the package metadata that a lockfile should pin.
fn locked_entry(
    manifest: &PluginManifest,
    source: &Path,
    installed: &Path,
) -> Result<LockedPlugin, PluginError> {
    let package = manifest.package.as_ref();
    let checksums_path = package
        .and_then(|package| package.checksums.clone())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_CHECKSUMS));
    let checksums = std::fs::read(installed.join(&checksums_path))
        .ok()
        .and_then(|bytes| parse_checksums(&bytes, &checksums_path).ok())
        .unwrap_or_default();
    Ok(LockedPlugin {
        version: manifest.version.clone(),
        publisher: package.and_then(|package| package.publisher.clone()),
        source: source.to_string_lossy().to_string(),
        package_digest: package_digest(installed, manifest)?,
        signature: signature_status(installed, manifest)?,
        inject: manifest.inject.clone(),
        checksums,
    })
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), PluginError> {
    for entry in std::fs::read_dir(source).map_err(|source_err| PluginError::Read {
        path: source.to_path_buf(),
        source: source_err,
    })? {
        let entry = entry.map_err(|source_err| PluginError::Read {
            path: source.to_path_buf(),
            source: source_err,
        })?;
        let file_type = entry.file_type().map_err(|source_err| PluginError::Read {
            path: entry.path(),
            source: source_err,
        })?;
        if file_type.is_symlink() {
            return Err(PluginError::Invalid(format!(
                "refusing to install symlink {}",
                entry.path().display()
            )));
        }
        let destination = target.join(entry.file_name());
        if file_type.is_dir() {
            std::fs::create_dir_all(&destination).map_err(|source_err| PluginError::Read {
                path: destination.clone(),
                source: source_err,
            })?;
            copy_tree(&entry.path(), &destination)?;
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), &destination).map_err(|source_err| PluginError::Read {
                path: destination.clone(),
                source: source_err,
            })?;
        }
    }
    Ok(())
}

fn walk_files(
    root: &Path,
    directory: &Path,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), PluginError> {
    for entry in std::fs::read_dir(directory).map_err(|source| PluginError::Read {
        path: directory.to_path_buf(),
        source,
    })? {
        let entry = entry.map_err(|source| PluginError::Read {
            path: directory.to_path_buf(),
            source,
        })?;
        let file_type = entry.file_type().map_err(|source| PluginError::Read {
            path: entry.path(),
            source,
        })?;
        if file_type.is_symlink() {
            return Err(PluginError::Invalid(format!(
                "plugin packages must not contain symlinks: {}",
                entry.path().display()
            )));
        }
        let path = entry.path();
        if file_type.is_dir() {
            // VCS metadata is never part of a package.
            if entry.file_name() == ".git" {
                continue;
            }
            walk_files(root, &path, out)?;
        } else if file_type.is_file() {
            let relative = path.strip_prefix(root).map_err(|_| {
                PluginError::Invalid(format!("{} is outside the package", path.display()))
            })?;
            let relative = relative.to_str().ok_or_else(|| {
                PluginError::Invalid(format!("non-UTF-8 file name {}", relative.display()))
            })?;
            if relative.contains('\n') || relative.contains('\t') {
                return Err(PluginError::Invalid(format!(
                    "file name {relative:?} must not contain tabs or newlines"
                )));
            }
            if relative == ".DS_Store" {
                continue;
            }
            out.push((relative.replace('\\', "/"), path));
        }
    }
    Ok(())
}

fn parse_checksums(bytes: &[u8], path: &Path) -> Result<BTreeMap<String, String>, PluginError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| PluginError::Invalid(format!("{} is not valid UTF-8", path.display())))?;
    let mut out = BTreeMap::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let (hash, relative) = line.split_once('\t').ok_or_else(|| {
            PluginError::Invalid(format!(
                "{}:{}: expected `<sha256>\\t<path>`",
                path.display(),
                index + 1
            ))
        })?;
        if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(PluginError::Invalid(format!(
                "{}:{}: invalid SHA-256 digest",
                path.display(),
                index + 1
            )));
        }
        validate_relative(Path::new(relative))?;
        if out
            .insert(relative.to_string(), hash.to_ascii_lowercase())
            .is_some()
        {
            return Err(PluginError::Invalid(format!(
                "{}:{}: duplicate path {relative:?}",
                path.display(),
                index + 1
            )));
        }
    }
    if out.is_empty() {
        return Err(PluginError::Invalid(format!(
            "{} has no entries",
            path.display()
        )));
    }
    Ok(out)
}

fn validate_relative(path: &Path) -> Result<(), PluginError> {
    if path.is_absolute()
        || path.as_os_str().is_empty()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::RootDir))
    {
        return Err(PluginError::Invalid(format!(
            "package path {} must be relative and stay inside the package",
            path.display()
        )));
    }
    Ok(())
}

fn is_checksum_path(relative: &str, configured: Option<&Path>) -> bool {
    configured
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .as_deref()
        .map(|path| path == relative)
        .unwrap_or(relative == DEFAULT_CHECKSUMS)
}

fn is_signature_path(relative: &str, configured: Option<&Path>) -> bool {
    configured
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .as_deref()
        .map(|path| path == relative)
        .unwrap_or(relative == DEFAULT_SIGNATURE)
}

fn hex_digest(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// Write a checksum file atomically. `pack` is the user-facing wrapper; this
/// helper keeps the write logic testable without a directory walk.
pub fn write_checksums(path: &Path, entries: &[(String, String)]) -> Result<(), PluginError> {
    let mut text = String::new();
    for (relative, hash) in entries {
        text.push_str(&format!("{hash}\t{relative}\n"));
    }
    let temp = path.with_extension("sums.tmp");
    {
        let mut file = std::fs::File::create(&temp).map_err(|source| PluginError::Read {
            path: temp.clone(),
            source,
        })?;
        file.write_all(text.as_bytes())
            .map_err(|source| PluginError::Read {
                path: temp.clone(),
                source,
            })?;
    }
    std::fs::rename(&temp, path).map_err(|source| PluginError::Read {
        path: path.to_path_buf(),
        source,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair as _;

    fn package(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "eikasia-plugin-package-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("eikasia-plugin.toml"),
            format!(
                "schema = 1\nname = \"{name}\"\napi_version = 1\n[package]\n\n[components.server]\ncommand = \"python3\"\nentry = \"plugin.py\"\n"
            ),
        )
        .unwrap();
        std::fs::write(root.join("plugin.py"), "print('hi')\n").unwrap();
        root
    }

    #[test]
    fn pack_then_verify_accepts_an_unchanged_package() {
        let root = package("ok");
        let manifest = PluginManifest::load(&root.join("eikasia-plugin.toml")).unwrap();
        pack(&root).unwrap();
        verify(&root, &manifest, &PluginTrustStore::default(), true).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_rejects_modified_files_and_unlisted_extra_files() {
        let root = package("tamper");
        let manifest = PluginManifest::load(&root.join("eikasia-plugin.toml")).unwrap();
        pack(&root).unwrap();
        std::fs::write(root.join("plugin.py"), "print('tampered')\n").unwrap();
        assert!(verify(&root, &manifest, &PluginTrustStore::default(), true).is_err());
        pack(&root).unwrap();
        std::fs::write(root.join("extra.sh"), "echo hi\n").unwrap();
        assert!(verify(&root, &manifest, &PluginTrustStore::default(), true).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unsigned_packages_need_an_explicit_opt_in() {
        let root = package("unsigned");
        let manifest = PluginManifest::load(&root.join("eikasia-plugin.toml")).unwrap();
        pack(&root).unwrap();
        assert!(verify(&root, &manifest, &PluginTrustStore::default(), false).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn install_copies_the_package_into_the_plugins_root() {
        let root = package("installed");
        pack(&root).unwrap();
        let target = root.with_extension("target");
        let installed = install(&root, &target, &PluginTrustStore::default(), true, false).unwrap();
        assert_eq!(installed.name, "installed");
        assert!(installed.path.join("plugin.py").exists());
        assert!(installed.path.join(DEFAULT_CHECKSUMS).exists());
        assert!(install(&root, &target, &PluginTrustStore::default(), true, false).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn lockfile_records_installs_detects_drift_and_forgets_uninstalls() {
        let root = package("locked");
        pack(&root).unwrap();
        let target = root.with_extension("locked-target");
        let _ = std::fs::remove_dir_all(&target);
        install(&root, &target, &PluginTrustStore::default(), true, false).unwrap();
        assert_eq!(verify_lock(&target).unwrap(), vec!["locked".to_string()]);

        std::fs::write(target.join("locked/plugin.py"), "print('drift')\n").unwrap();
        assert!(verify_lock(&target).is_err());

        assert!(forget_locked_plugin(&target, "locked").unwrap());
        assert!(!forget_locked_plugin(&target, "locked").unwrap());
        assert!(verify_lock(&target).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&target);
    }

    #[test]
    fn paths_cannot_escape_the_package() {
        assert!(validate_relative(Path::new("plugin.py")).is_ok());
        assert!(validate_relative(Path::new("../escape")).is_err());
        assert!(validate_relative(Path::new("/etc/passwd")).is_err());
    }

    #[test]
    fn signed_packages_verify_against_the_trust_store() {
        let root =
            std::env::temp_dir().join(format!("eikasia-plugin-signed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("eikasia-plugin.toml"),
            "schema = 1\nname = \"signed\"\napi_version = 1\n[package]\npublisher = \"acme\"\n\n[components.server]\ncommand = \"python3\"\nentry = \"plugin.py\"\n",
        )
        .unwrap();
        std::fs::write(root.join("plugin.py"), "print('hi')\n").unwrap();
        pack(&root).unwrap();

        let keypair = signature::Ed25519KeyPair::from_seed_unchecked(&[7_u8; 32]).unwrap();
        let checksums = std::fs::read(root.join(DEFAULT_CHECKSUMS)).unwrap();
        let signature = keypair.sign(&checksums);
        std::fs::write(
            root.join(DEFAULT_SIGNATURE),
            base64::engine::general_purpose::STANDARD.encode(signature.as_ref()),
        )
        .unwrap();

        let manifest = PluginManifest::load(&root.join("eikasia-plugin.toml")).unwrap();
        let mut trust = PluginTrustStore::default();
        trust.insert(
            "acme",
            base64::engine::general_purpose::STANDARD.encode(keypair.public_key().as_ref()),
        );
        verify(&root, &manifest, &trust, false).unwrap();

        // A package whose checksum file changed no longer matches the signature.
        std::fs::write(root.join("plugin.py"), "print('tampered')\n").unwrap();
        assert!(verify(&root, &manifest, &trust, false).is_err());

        // An unknown publisher is rejected even when the signature itself is valid.
        let other = signature::Ed25519KeyPair::from_seed_unchecked(&[9_u8; 32]).unwrap();
        std::fs::write(
            root.join(DEFAULT_SIGNATURE),
            base64::engine::general_purpose::STANDARD.encode(other.sign(&checksums).as_ref()),
        )
        .unwrap();
        assert!(verify(&root, &manifest, &PluginTrustStore::default(), false).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    fn signed_package(
        name: &str,
        capabilities: &str,
        seed: [u8; 32],
    ) -> (PathBuf, PluginTrustStore) {
        let root = std::env::temp_dir().join(format!(
            "eikasia-plan-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|t| t.as_nanos())
                .unwrap_or_default()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("eikasia-plugin.toml"),
            format!(
                "schema = 1\nname = \"{name}\"\nversion = \"1.0.0\"\napi_version = 1\ncapabilities = [{capabilities}]\n[package]\npublisher = \"acme\"\n\n[components.server]\ncommand = \"python3\"\nentry = \"plugin.py\"\n"
            ),
        )
        .unwrap();
        std::fs::write(root.join("plugin.py"), "print('hi')\n").unwrap();
        pack(&root).unwrap();
        let keypair = signature::Ed25519KeyPair::from_seed_unchecked(&seed).unwrap();
        let checksums = std::fs::read(root.join(DEFAULT_CHECKSUMS)).unwrap();
        std::fs::write(
            root.join(DEFAULT_SIGNATURE),
            base64::engine::general_purpose::STANDARD.encode(keypair.sign(&checksums).as_ref()),
        )
        .unwrap();
        let mut trust = PluginTrustStore::default();
        trust.insert(
            "acme",
            base64::engine::general_purpose::STANDARD.encode(keypair.public_key().as_ref()),
        );
        (root, trust)
    }

    #[test]
    fn plan_is_read_only_and_execute_matches_previewed_digest() {
        let (root, trust) = signed_package("planread", "\"tools\"", [11; 32]);
        let plugins_root = root.with_extension("planned-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let options = InstallPlanOptions::default();
        let plan = plan_install(&root, &plugins_root, &trust, &options).unwrap();
        assert_eq!(plan.action, "install");
        assert_eq!(plan.signature, "verified");
        assert!(plan.allowed);
        assert!(
            !plugins_root.exists(),
            "planning must not create the plugins root"
        );
        assert!(verify_lock(&plugins_root).unwrap().is_empty());

        let (_, installed) =
            execute_plan(&root, &plugins_root, &trust, &options, &plan.plan_digest).unwrap();
        assert_eq!(installed.name, "planread");
        assert!(verify_lock(&plugins_root)
            .unwrap()
            .contains(&"planread".to_string()));

        // Replaying the same preview after installation is stale: the lockfile changed.
        assert!(execute_plan(&root, &plugins_root, &trust, &options, &plan.plan_digest).is_err());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    #[test]
    fn stale_candidate_changes_are_refused() {
        let (root, trust) = signed_package("planstale", "\"tools\"", [12; 32]);
        let plugins_root = root.with_extension("stale-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let options = InstallPlanOptions::default();
        let plan = plan_install(&root, &plugins_root, &trust, &options).unwrap();
        // Tamper with the candidate after the preview.
        std::fs::write(root.join("plugin.py"), "print('changed')\n").unwrap();
        let err =
            execute_plan(&root, &plugins_root, &trust, &options, &plan.plan_digest).unwrap_err();
        assert!(
            format!("{err}").contains("checksum mismatch")
                || format!("{err}").contains("not match"),
            "{err}"
        );
        assert!(!plugins_root.join("planstale").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    #[test]
    fn update_refuses_permission_expansion_without_independent_approval() {
        let (root, trust) = signed_package("planperm", "\"tools\"", [13; 32]);
        let plugins_root = root.with_extension("perm-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let install_options = InstallPlanOptions::default();
        let plan = plan_install(&root, &plugins_root, &trust, &install_options).unwrap();
        execute_plan(
            &root,
            &plugins_root,
            &trust,
            &install_options,
            &plan.plan_digest,
        )
        .unwrap();

        // Candidate update widens capabilities: tools + network.
        let (next, trust) = signed_package("planperm", "\"tools\", \"network\"", [14; 32]);
        let update_options = InstallPlanOptions {
            update: true,
            allow_source_change: true,
            ..InstallPlanOptions::default()
        };
        let plan = plan_install(&next, &plugins_root, &trust, &update_options).unwrap();
        assert!(plan.requires_approval, "expansion needs approval");
        assert!(!plan.allowed, "expansion is denied by default");
        assert!(plan
            .permission_changes
            .iter()
            .any(|c| c.expansion && c.area == "network"));
        assert!(execute_plan(
            &next,
            &plugins_root,
            &trust,
            &update_options,
            &plan.plan_digest
        )
        .is_err());
        assert!(verify_lock(&plugins_root)
            .unwrap()
            .contains(&"planperm".to_string()));

        // Explicit independent approval allows the same plan.
        let approved = InstallPlanOptions {
            update: true,
            allow_source_change: true,
            approve_expansion: true,
            ..InstallPlanOptions::default()
        };
        let plan = plan_install(&next, &plugins_root, &trust, &approved).unwrap();
        assert!(plan.allowed);
        execute_plan(&next, &plugins_root, &trust, &approved, &plan.plan_digest).unwrap();
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&next);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    #[test]
    fn signature_failure_and_source_change_block_the_plan() {
        let (root, trust) = signed_package("plansig", "\"tools\"", [15; 32]);
        let plugins_root = root.with_extension("sig-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let bad = PluginTrustStore::default();
        let err =
            plan_install(&root, &plugins_root, &bad, &InstallPlanOptions::default()).unwrap_err();
        assert!(
            format!("{err}").contains("not trusted") || format!("{err}").contains("signature"),
            "{err}"
        );

        let options = InstallPlanOptions::default();
        let plan = plan_install(&root, &plugins_root, &trust, &options).unwrap();
        execute_plan(&root, &plugins_root, &trust, &options, &plan.plan_digest).unwrap();

        // A copy of the same package at a different directory is a source change.
        let moved = root.with_extension("moved");
        let _ = std::fs::remove_dir_all(&moved);
        std::fs::create_dir_all(&moved).unwrap();
        for entry in std::fs::read_dir(&root).unwrap() {
            let entry = entry.unwrap();
            std::fs::copy(entry.path(), moved.join(entry.file_name())).unwrap();
        }
        let update = InstallPlanOptions {
            update: true,
            ..InstallPlanOptions::default()
        };
        let plan = plan_install(&moved, &plugins_root, &trust, &update).unwrap();
        assert!(!plan.allowed);
        assert!(plan
            .blocking_reasons
            .iter()
            .any(|r| r.contains("source changed")));
        assert!(execute_plan(&moved, &plugins_root, &trust, &update, &plan.plan_digest).is_err());

        let allowed_change = InstallPlanOptions {
            update: true,
            allow_source_change: true,
            ..InstallPlanOptions::default()
        };
        let plan = plan_install(&moved, &plugins_root, &trust, &allowed_change).unwrap();
        assert!(plan.allowed);
        execute_plan(
            &moved,
            &plugins_root,
            &trust,
            &allowed_change,
            &plan.plan_digest,
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&moved);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    fn package_inject(name: &str, inject: &[&str], seed: [u8; 32]) -> (PathBuf, PluginTrustStore) {
        let root = std::env::temp_dir().join(format!(
            "eikasia-plan-inject-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|t| t.as_nanos())
                .unwrap_or_default()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let inject_literal = inject
            .iter()
            .map(|item| format!("\"{item}\""))
            .collect::<Vec<_>>()
            .join(", ");
        std::fs::write(
            root.join("eikasia-plugin.toml"),
            format!(
                "schema = 1\nname = \"{name}\"\nversion = \"1.0.0\"\napi_version = 1\ncapabilities = [\"tools\"]\ninject = [{inject_literal}]\n[package]\npublisher = \"acme\"\n\n[components.server]\ncommand = \"python3\"\nentry = \"plugin.py\"\n"
            ),
        )
        .unwrap();
        std::fs::write(root.join("plugin.py"), "print('hi')\n").unwrap();
        pack(&root).unwrap();
        let keypair = signature::Ed25519KeyPair::from_seed_unchecked(&seed).unwrap();
        let checksums = std::fs::read(root.join(DEFAULT_CHECKSUMS)).unwrap();
        std::fs::write(
            root.join(DEFAULT_SIGNATURE),
            base64::engine::general_purpose::STANDARD.encode(keypair.sign(&checksums).as_ref()),
        )
        .unwrap();
        let mut trust = PluginTrustStore::default();
        trust.insert(
            "acme",
            base64::engine::general_purpose::STANDARD.encode(keypair.public_key().as_ref()),
        );
        (root, trust)
    }

    fn install_pkg(root: &Path, plugins_root: &Path, trust: &PluginTrustStore) -> InstallPlan {
        let options = InstallPlanOptions::default();
        let plan = plan_install(root, plugins_root, trust, &options).unwrap();
        execute_plan(root, plugins_root, trust, &options, &plan.plan_digest).unwrap();
        plan
    }

    #[test]
    fn plan_resolves_locked_dependencies_and_refuses_missing_cycles_and_duplicates() {
        // One publisher key across the fixture packages so a single trust
        // store verifies every candidate in the dependency graph.
        let seed = [21; 32];
        let (base, merged) = package_inject("base", &[], seed);
        let (middle, _) = package_inject("middle", &["base"], seed);
        let plugins_root = base.with_extension("dep-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        install_pkg(&base, &plugins_root, &merged);

        let plan = plan_install(
            &middle,
            &plugins_root,
            &merged,
            &InstallPlanOptions::default(),
        )
        .unwrap();
        assert!(plan.allowed, "{:?}", plan.blocking_reasons);
        assert_eq!(plan.dependencies.len(), 1);
        assert_eq!(plan.dependencies[0].name, "base");
        assert_eq!(plan.dependencies[0].version, "1.0.0");
        assert_eq!(plan.dependencies[0].signature, "verified");
        assert_eq!(plan.dependencies[0].package_digest.len(), 64);
        install_pkg(&middle, &plugins_root, &merged);

        // Missing dependency: a trusted source is not in the lockfile.
        let (orphan, _) = package_inject("orphan", &["absent"], seed);
        let err = plan_install(
            &orphan,
            &plugins_root,
            &merged,
            &InstallPlanOptions::default(),
        )
        .unwrap_err();
        assert!(format!("{err}").contains("no trusted source"), "{err}");

        // Duplicate dependency entries in inject.
        let (dup, _) = package_inject("dup", &["base", "base"], seed);
        let err =
            plan_install(&dup, &plugins_root, &merged, &InstallPlanOptions::default()).unwrap_err();
        let err = format!("{err}");
        assert!(
            err.contains("duplicate") || err.contains("more than once"),
            "{err}"
        );

        // Cycle: a depends on b, b depends on a. Install b from a's lock entry
        // manually so resolution walks into the cycle.
        let (cycle_a, _) = package_inject("cycle-a", &["cycle-b"], seed);
        let (cycle_b, _) = package_inject("cycle-b", &["cycle-a"], seed);
        // Put both packages and their lock entries in place directly: install
        // refuses the first one because its dependency has no trusted source
        // yet, which is exactly the ordering the test needs to bypass to
        // exercise the cycle check.
        let mut cycle_lock = PluginLock::load(&lockfile_path(&plugins_root)).unwrap();
        for (name, source) in [("cycle-a", &cycle_a), ("cycle-b", &cycle_b)] {
            let directory = plugins_root.join(name);
            let _ = std::fs::remove_dir_all(&directory);
            std::fs::create_dir_all(&directory).unwrap();
            copy_tree(source, &directory).unwrap();
            let manifest = PluginManifest::load(&directory.join("eikasia-plugin.toml")).unwrap();
            cycle_lock.plugins.insert(
                name.to_string(),
                locked_entry(&manifest, source, &directory).unwrap(),
            );
        }
        cycle_lock.save(&lockfile_path(&plugins_root)).unwrap();
        let err = plan_install(
            &cycle_a,
            &plugins_root,
            &merged,
            &InstallPlanOptions::default(),
        )
        .unwrap_err();
        assert!(
            format!("{err}").contains("cycle") || format!("{err}").contains("self"),
            "{err}"
        );
        for path in [&base, &middle, &orphan, &dup, &cycle_a, &cycle_b] {
            let _ = std::fs::remove_dir_all(path);
        }
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    #[test]
    fn normal_update_replaces_the_single_installed_version_and_lock() {
        let (root, trust) = signed_package("planupdate", "\"tools\"", [28; 32]);
        let plugins_root = root.with_extension("update-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let first = install_pkg(&root, &plugins_root, &trust);
        assert_eq!(first.action, "install");

        // New version at the same source path, same capabilities.
        std::fs::write(
            root.join("eikasia-plugin.toml"),
            "schema = 1\nname = \"planupdate\"\nversion = \"2.0.0\"\napi_version = 1\ncapabilities = [\"tools\"]\n[package]\npublisher = \"acme\"\n\n[components.server]\ncommand = \"python3\"\nentry = \"plugin.py\"\n",
        )
        .unwrap();
        std::fs::write(root.join("plugin.py"), "print('v2')\n").unwrap();
        pack(&root).unwrap();
        let keypair = signature::Ed25519KeyPair::from_seed_unchecked(&[28; 32]).unwrap();
        let checksums = std::fs::read(root.join(DEFAULT_CHECKSUMS)).unwrap();
        std::fs::write(
            root.join(DEFAULT_SIGNATURE),
            base64::engine::general_purpose::STANDARD.encode(keypair.sign(&checksums).as_ref()),
        )
        .unwrap();
        let update = InstallPlanOptions {
            update: true,
            ..InstallPlanOptions::default()
        };
        let plan = plan_install(&root, &plugins_root, &trust, &update).unwrap();
        assert_eq!(plan.action, "update");
        assert!(plan.allowed, "{:?}", plan.blocking_reasons);
        assert!(
            !plan.requires_approval,
            "same capabilities need no approval"
        );
        execute_plan(&root, &plugins_root, &trust, &update, &plan.plan_digest).unwrap();

        let lock = PluginLock::load(&lockfile_path(&plugins_root)).unwrap();
        assert_eq!(lock.plugins.len(), 1, "no side-by-side versions");
        assert_eq!(lock.plugins["planupdate"].version, "2.0.0");
        assert_eq!(
            verify_lock(&plugins_root).unwrap(),
            vec!["planupdate".to_string()]
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    #[test]
    fn legacy_unlocked_directory_is_never_updated_in_place() {
        let (root, trust) = signed_package("legacy", "\"tools\"", [31; 32]);
        let plugins_root = root.with_extension("legacy-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let directory = plugins_root.join("legacy");
        std::fs::create_dir_all(&directory).unwrap();
        for entry in std::fs::read_dir(&root).unwrap() {
            let entry = entry.unwrap();
            std::fs::copy(entry.path(), directory.join(entry.file_name())).unwrap();
        }
        assert!(PluginLock::load(&lockfile_path(&plugins_root))
            .unwrap()
            .plugins
            .is_empty());

        let update = InstallPlanOptions {
            update: true,
            ..InstallPlanOptions::default()
        };
        let plan = plan_install(&root, &plugins_root, &trust, &update).unwrap();
        assert!(!plan.allowed, "a legacy directory must not be updated");
        assert!(plan
            .blocking_reasons
            .iter()
            .any(|reason| reason.contains("without a lock entry")));
        assert!(execute_plan(&root, &plugins_root, &trust, &update, &plan.plan_digest).is_err());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }

    #[test]
    fn drifted_installed_manifest_blocks_an_update_plan() {
        let (root, trust) = signed_package("driftbase", "\"tools\", \"network\"", [32; 32]);
        let plugins_root = root.with_extension("drift-root");
        let _ = std::fs::remove_dir_all(&plugins_root);
        let install_options = InstallPlanOptions::default();
        let plan = plan_install(&root, &plugins_root, &trust, &install_options).unwrap();
        execute_plan(
            &root,
            &plugins_root,
            &trust,
            &install_options,
            &plan.plan_digest,
        )
        .unwrap();

        // Rewrite the installed manifest so it claims fewer capabilities than
        // the locked pin. A plan that used this as the "before" baseline would
        // report a narrowing update as harmless.
        let installed_manifest = plugins_root.join("driftbase/eikasia-plugin.toml");
        let text = std::fs::read_to_string(&installed_manifest).unwrap();
        std::fs::write(
            &installed_manifest,
            text.replace(
                "capabilities = [\"tools\", \"network\"]",
                "capabilities = [\"tools\"]",
            ),
        )
        .unwrap();

        let update = InstallPlanOptions {
            update: true,
            ..InstallPlanOptions::default()
        };
        let err = plan_install(&root, &plugins_root, &trust, &update).unwrap_err();
        let message = format!("{err}");
        assert!(
            message.contains("digest") || message.contains("checksum"),
            "drift must fail the baseline check: {message}"
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&plugins_root);
    }
}
