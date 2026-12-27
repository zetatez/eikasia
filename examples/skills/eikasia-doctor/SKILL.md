---
name: eikasia-doctor
description: Audit eikasia environment, config, daemon and feature dependencies without changing settings.
---

# eikasia health check

Use for an overall environment/configuration audit or missing dependencies. Supplement the built-in
`eka doctor`; this skill does not add a CLI command. Execute available checks and report evidence.

## Boundaries

- Diagnose only: no installs, config edits, reloads, restarts, database repairs, cache deletion or
  permission changes. No secret/config/log dumps; report sanitized paths, key names and presence.
- `eka doctor` and `eka status --json` can start a daemon and its configured services. Explain and
  ask before using them unless a daemon is already known to be running. Active provider/MCP/plugin,
  LSP or microphone tests need separate permission for execution, downloads, recording or billing.
- Keep client capture/terminal checks separate from daemon LSP/models/tools. For remote daemons,
  unavailable host checks are unknown; do not SSH automatically or infer health from local files.

## Locate and validate

1. Record OS/architecture, workspace, terminal and `command -v e eikasiad git`. Check installed
   `eka help`; do not assume workspace source matches the binary. Inspect PATH differences.
2. Resolve config: `--config`/`EIKASIA_CONFIG`, then `EIKASIA_CONFIG_DIR/config.toml`, then
   `${XDG_CONFIG_HOME:-$HOME/.config}/eikasia/config.toml`. Explicit config bypasses project merging;
   otherwise inspect ancestor `.eikasia/config.toml` layers: nearer wins, tables merge, arrays replace.
3. Resolve data from `EIKASIA_DATA_DIR` or platform local data directory plus `e` (Linux honours
   `XDG_DATA_HOME`, macOS uses `~/Library/Application Support/eikasia`). Resolve socket from active
   overrides and installed help. Check metadata, access and free space; no write probes.
4. Parse TOML with an existing parser; check duplicate tables, key placement, types and relevant
   paths. Syntax is not semantic validation: use matching-version docs/native warnings, marking
   strict validation unknown if unavailable. Missing config can mean valid defaults.
5. When permitted, run `eka doctor` with the intended workspace/config/socket. Inspect warnings:
   relaxed loading can return zero despite errors. `eka status --json` adds daemon status; neither
   proves all dependencies work. Do not invent `eka config check` or `eka doctor --json`.

## Feature checklist

| Area | Check |
| --- | --- |
| Providers | Default/model routing, URL scheme, credential-source presence, timeouts; distinguish file settings from loaded daemon state. No paid request. |
| Config policy | Flag ignored project settings: providers/models, MCP/LSP, plugins/formatters, executable policy, `math.preamble` and widened isolation. Project permissions only tighten. |
| LSP | Relevant project languages plus custom enabled entries; extensions, language ID, direct-exec command/args, server-visible PATH and project toolchain. |
| LSP install | Check `auto_install` and actual-version recipes: npm for web/Python servers, pip for clangd, Go for Go/SQL, rustup for Rust, releases for Markdown/TOML; Lua has no recipe. Custom commands are not replaced. |
| Formatters/MCP | Executables, args, referenced env/file presence, stdio versus HTTP and tool filters; no shell pipes in direct-exec commands, no `npx -y` discovery during a passive audit. |
| Plugins | Registration, manifests/files and integrity metadata; no plugin execution or dylib loading. Static integrity is not runtime health. |
| Sandbox | Configured auto/required/off versus availability, network/writable roots, snapshots and broad rules. `bwrap` presence alone proves nothing; auto may run unisolated. |
| Voice | Client recorder, daemon helper/runtime/model/tokens, backend/refinement. `--list-engines` is not installation proof; model size is not integrity. No recording. |
| Math | TeX/converters, mandatory packages, CJK fonts as needed, images/overrides and terminal capability; `/math status` if accessible. No scratch compile or cache clearing. |
| Optional integrations | Editor/worktree requirements only if used; no branches, commits, rebases or editor changes. |

Prioritize project languages; exclude generated/dependency trees from inspection. Check managed
`<data>/lsp/bin` (Windows `<data>/lsp`) as well as daemon PATH; configured `env.PATH` may override it.
Do not run custom servers or package managers for a version check. With active-test permission,
`lsp` with `action=diagnostics` on an existing source file may start/install a server; an empty
result is not proof of health. eikasia LSP supplies diagnostics and read-only navigation, not
completion/rename.

## Report

Use `Area | Status | Evidence | Next action`: `FAIL` confirmed core/requested-feature blocker;
`WARN` degraded or unsafe fallback; `PASS` verified within stated scope; `SKIP` unused/disabled;
`UNKNOWN` inaccessible or untested. Missing unused LSP servers or ASCII terminal fallback is not
failure. Lead with blockers and security warnings, then dependencies; name commands run and pending
active checks. Repair needs a separate request; use `eikasia-config-voice`/`eikasia-config-latex` as relevant.
