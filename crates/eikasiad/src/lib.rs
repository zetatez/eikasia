//! `eikasiad`: the persistent eikasia daemon.
//!
//! It owns sessions, the SQLite event log and the provider turn loop. Frontends
//! talk to it over a Unix socket using the protocol in `eikasia-core`.
// The OpenAPI document is one large `json!` literal; the macro expands one
// recursive layer per nesting level and overruns the default limit of 128.
#![recursion_limit = "512"]

pub mod api_catalog;
pub mod asr;
pub mod blob;
pub mod cancel;
pub mod classifier;
pub mod context;
pub mod context_limits;
pub mod endpoint;
pub mod fsutil;
mod git;
pub mod http;
pub mod integration;
pub mod lsp;
mod lsp_install;
pub mod mcp;
pub mod memory;
pub mod model_catalog;
pub mod permissions;
pub mod picker;
pub mod plugin;
pub mod process;
pub mod provider;
pub mod retention;
pub mod revert;
pub mod server;
pub mod snapshot;
pub mod staging;
pub mod store;
#[cfg(unix)]
pub mod terminal;
pub mod tools;
pub mod winservice;
pub mod worktree;

// Credential storage and leveled logging live in `eikasia-core` so a frontend can
// read them without linking the daemon. Re-exported here so the daemon's own
// `crate::auth` / `crate::oauth` / `crate::log_info!` paths keep working and
// there is exactly one implementation.
pub use eikasia_core::auth;
pub use eikasia_core::log;
pub use eikasia_core::oauth;
pub use eikasia_core::{log_debug, log_error, log_info, log_warn};

pub use server::{run, run_with_options, RunOptions};

#[cfg(test)]
mod tests {
    /// The string `eikasiad --version` and the `hello` reply carry. A placeholder
    /// version must never come back, because it cannot tell two installs apart.
    #[test]
    fn build_identity_combines_the_version_commit_and_date() {
        let build = eikasia_core::build_version!();
        assert!(
            build.starts_with(concat!(env!("CARGO_PKG_VERSION"), "+")),
            "{build}"
        );
        assert_ne!(build, env!("CARGO_PKG_VERSION"), "{build}");
        let date = eikasia_core::version::date(&build).expect("build date");
        assert_eq!(date.len(), 10, "{build}");
        assert_eq!(&date[4..5], "-", "{build}");
        assert_eq!(&date[7..8], "-", "{build}");
        // A checkout records a short sha; a source tarball records `unknown`.
        if let Some(sha) = eikasia_core::version::sha(&build) {
            assert!(
                sha.len() >= 4 && sha.chars().all(|c| c.is_ascii_hexdigit()),
                "{build}"
            );
        }
    }
}
