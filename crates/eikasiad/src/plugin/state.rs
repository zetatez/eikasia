//! Versioned persistent plugin state on top of `plugin_kv`.
//!
//! The namespace is always the host-verified plugin name and the scope is the
//! existing `global` / `workspace:<path>` partition. One document lives under
//! the reserved key `state`, in the exact shape `{"schema_version": n,
//! "data": ...}`. Any other stored shape is rejected without overwriting it;
//! storage quota and CAS semantics are shared with `plugin_kv`.
//!
//! Only one current document format is supported: writes keep the stored
//! schema version or create state at a positive version. Older or newer
//! schema versions are refused rather than migrated or guessed, so data is
//! never silently dropped. Clearing state is an explicit administrator action.

use anyhow::{bail, Result};
use eikasia_core::plugin::PluginStateDoc;
use serde_json::Value;

use crate::store::Store;

const MAX_CAS_RETRIES: usize = 8;

fn decode(plugin: &str, raw: &str) -> Result<PluginStateDoc> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|_| anyhow::anyhow!("plugin {plugin} state is not a recognized state document"))?;
    let Some(object) = value.as_object() else {
        bail!("plugin {plugin} state is not a recognized state document");
    };
    if object.len() != 2 || !object.contains_key("schema_version") || !object.contains_key("data") {
        bail!("plugin {plugin} state must contain exactly `schema_version` and `data`");
    }
    let version = object
        .get("schema_version")
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|version| *version >= 1)
        .ok_or_else(|| {
            anyhow::anyhow!("plugin {plugin} state schema_version must be a positive integer")
        })?;
    Ok(PluginStateDoc {
        schema_version: version,
        data: object.get("data").cloned().unwrap_or(Value::Null),
    })
}

fn encode(plugin: &str, schema_version: u32, data: &Value) -> Result<String> {
    if schema_version == 0 {
        bail!("plugin {plugin} state schema_version must be at least 1");
    }
    Ok(serde_json::to_string(&PluginStateDoc {
        schema_version,
        data: data.clone(),
    })?)
}

pub(super) fn get(store: &Store, plugin: &str, scope: &str) -> Result<Option<PluginStateDoc>> {
    match store.plugin_state_read(plugin, scope)? {
        Some(raw) => decode(plugin, &raw).map(Some),
        None => Ok(None),
    }
}

/// Commit a state document at `schema_version`.
///
/// A missing row is created at any positive schema version. An existing row
/// must already be in the current document format and must carry the same
/// schema version; mismatches and unrecognized formats are rejected and the
/// stored value is left untouched. Commits use compare-and-swap so concurrent
/// writers never clobber each other.
pub(super) fn set(
    store: &Store,
    plugin: &str,
    scope: &str,
    schema_version: u32,
    data: Value,
) -> Result<PluginStateDoc> {
    let next = encode(plugin, schema_version, &data)?;
    for _ in 0..MAX_CAS_RETRIES {
        let raw = store.plugin_state_read(plugin, scope)?;
        if let Some(raw) = raw.as_deref() {
            let current = decode(plugin, raw)?;
            if current.schema_version != schema_version {
                bail!(
                    "plugin {plugin} state uses schema {} and cannot be overwritten with schema {schema_version}; \
                     clear it explicitly before changing format",
                    current.schema_version
                );
            }
        }
        if store
            .plugin_state_compare_and_swap(plugin, scope, raw.as_deref(), &next)?
            .is_some()
        {
            return Ok(PluginStateDoc {
                schema_version,
                data,
            });
        }
    }
    bail!("plugin {plugin} state changed concurrently; retry the write")
}

/// Remove all stored state for one plugin. Only an explicit administrator
/// action calls this; disable and uninstall keep the data.
pub(super) fn clear(store: &Store, plugin: &str) -> Result<usize> {
    store.plugin_kv_purge(plugin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_db(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "eikasia-state-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        (dir.clone(), dir.join("data.db"))
    }

    #[test]
    fn current_document_round_trips_and_survives_reopen() {
        let (dir, path) = temp_db("roundtrip");
        {
            let store = Store::open(&path).unwrap();
            assert!(get(&store, "acme", "global").unwrap().is_none());
            let written = set(&store, "acme", "global", 1, json!({"count": 3})).unwrap();
            assert_eq!(written.schema_version, 1);
            assert_eq!(written.data["count"], 3);
        }
        let reopened = Store::open(&path).unwrap();
        let after = get(&reopened, "acme", "global").unwrap().unwrap();
        assert_eq!(after.schema_version, 1);
        assert_eq!(after.data["count"], 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bare_legacy_value_is_rejected_and_preserved() {
        let store = Store::in_memory().unwrap();
        store
            .plugin_kv_set("acme", "global", "state", r#"{"count":3}"#)
            .unwrap();
        let err = get(&store, "acme", "global").unwrap_err();
        assert!(err.to_string().contains("schema_version"));
        let err = set(&store, "acme", "global", 1, json!({"count": 4})).unwrap_err();
        assert!(err.to_string().contains("schema_version"));
        assert_eq!(
            store
                .plugin_state_read("acme", "global")
                .unwrap()
                .as_deref(),
            Some(r#"{"count":3}"#)
        );
    }

    #[test]
    fn schema_mismatch_is_rejected_and_preserves_data() {
        let store = Store::in_memory().unwrap();
        set(&store, "acme", "global", 2, json!({"v": 2})).unwrap();
        assert!(set(&store, "acme", "global", 1, json!({"v": 1})).is_err());
        assert!(set(&store, "acme", "global", 3, json!({"v": 3})).is_err());
        let stored = get(&store, "acme", "global").unwrap().unwrap();
        assert_eq!(stored.schema_version, 2);
        assert_eq!(stored.data["v"], 2);
    }

    #[test]
    fn namespaces_and_scopes_are_isolated() {
        let store = Store::in_memory().unwrap();
        set(&store, "acme", "global", 1, json!({"owner": "acme"})).unwrap();
        set(&store, "beta", "global", 1, json!({"owner": "beta"})).unwrap();
        set(
            &store,
            "acme",
            "workspace:/tmp/a",
            1,
            json!({"owner": "acme-ws"}),
        )
        .unwrap();
        assert_eq!(
            get(&store, "acme", "global").unwrap().unwrap().data["owner"],
            "acme"
        );
        assert_eq!(
            get(&store, "beta", "global").unwrap().unwrap().data["owner"],
            "beta"
        );
        assert_eq!(
            get(&store, "acme", "workspace:/tmp/a")
                .unwrap()
                .unwrap()
                .data["owner"],
            "acme-ws"
        );
        assert!(get(&store, "gamma", "global").unwrap().is_none());
        assert_eq!(clear(&store, "acme").unwrap(), 2);
        assert!(get(&store, "acme", "global").unwrap().is_none());
        assert_eq!(
            get(&store, "beta", "global").unwrap().unwrap().data["owner"],
            "beta"
        );
    }

    #[test]
    fn stale_compare_and_swap_writes_nothing() {
        let store = Store::in_memory().unwrap();
        let first = store
            .plugin_state_compare_and_swap(
                "acme",
                "global",
                None,
                r#"{"schema_version":1,"data":{"n":1}}"#,
            )
            .unwrap();
        assert!(first.is_some());
        let stale = store
            .plugin_state_compare_and_swap(
                "acme",
                "global",
                Some(r#"{"schema_version":1,"data":{"n":0}}"#),
                r#"{"schema_version":1,"data":{"n":2}}"#,
            )
            .unwrap();
        assert!(stale.is_none());
        let stored = get(&store, "acme", "global").unwrap().unwrap();
        assert_eq!(stored.data["n"], 1);
    }
}
