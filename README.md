# eikasia

A local coding agent with persistent sessions.

The agent runs in a long-lived daemon, so a turn keeps going after you close the terminal. The
terminal UI and other frontends attach to that same state.

Website: <https://eikasia.space/>

<p align="center"><img src="assets/20261227020958.png" alt="eikasia TUI with two panes and rendered math" width="70%"></p>

## Why eikasia

- Local first: sessions, transcripts, approvals and context live in `eikasiad` on your machine.
- Approvable execution: shell commands can run in a `bubblewrap` sandbox gated by
  `allow`/`ask`/`deny`/`sandbox` rules ([docs/permissions.md](docs/permissions.md)).
- One daemon, several frontends: `eka`, HTTP/TCP, the browser client, the Rust SDK and Neovim all
  attach to the same state, so a turn survives switching clients.
- Many sessions at once: a coordinator dispatches worker sessions while you keep working
  ([docs/subagents.md](docs/subagents.md)).
- Any OpenAI-compatible endpoint, or a native Anthropic, Gemini or DeepSeek protocol.

## Install

Install or update to the latest stable [GitHub release](https://github.com/zetatez/eikasia/releases)
with the install script:

```sh
curl -fsSL https://raw.githubusercontent.com/zetatez/eikasia/master/scripts/install.sh | sh
```

The script picks the build for Linux or macOS (x86-64 or ARM64), or Windows (x86-64; run it from
Git Bash). On Termux it builds the tagged source after `pkg install git rust clang`. It installs
`eka` and `eikasiad` into `~/.local/bin` (`$PREFIX/bin` on Termux);
add that directory to `PATH` if needed. Set `EIKASIA_INSTALL_DIR` for a different directory. Run the same command to update; a
running daemon keeps serving until it is restarted. On first install it also writes the release's
default `config.toml` and creates the `skills`, `commands` and `agents` directories under the config
directory. On later installs an existing `config.toml` is backed up byte-for-byte (mode 0600,
never clobbering an older backup) and missing defaults from the release template are merged under
the user's values; the merged file is validated and replaces the original atomically only when
unchanged, otherwise the original and backup are kept. If a package manager installed eikasia, update
it through that manager.

To build from a local checkout (requires Rust 1.90+):

```sh
make install   # optimized build; installs eka and eikasiad to ~/.local/bin
```

Local packaging: `make package-deb`, `make package-rpm`, or the `PKGBUILD`. Prebuilt binaries need
glibc 2.35+ on Linux (Ubuntu 22.04/24.04, Debian 12/13, Fedora 36+, Arch) and macOS 11+; releases
also ship `linux-glibc231` tar/deb assets (x86-64 only) for older hosts with glibc 2.31–2.34
(Debian 11, Ubuntu 20.04, Rocky/AlmaLinux 9), which the install script picks automatically.
Optional runtime tools: `bwrap` (sandbox) and `git` (worktrees and the git changes window).

## Quick start

```sh
eka      # terminal UI (starts eikasiad on demand)
eka doctor # config, paths, daemon and sandbox diagnostics
```

The config file is `~/.config/eikasia/config.toml`; without one, the built-in defaults apply. Set
exactly one provider as `default = true` with its `base_url`, `model` and `api_key_env`. With no
provider configured, eikasia falls back to the OpenAI-compatible `https://api.openai.com/v1` with
`gpt-4o-mini` and `OPENAI_API_KEY`. The daemon starts on demand in its own process group.

## Commands

| Command                           | Purpose                                                  |
| ---                               | ---                                                      |
| `eka`                             | full-screen TUI (default; `eka chat` is the non-TUI chat)  |
| `eka send TEXT`                     | one prompt, streamed answer (reads stdin when piped)     |
| `eka exec PROMPT`                   | one-shot run: final answer on stdout, progress on stderr |
| `eka ls`                            | list sessions (`--archived` includes hidden ones)        |
| `eka new`                           | create a session (`--worktree` for `.worktrees/<name>`)  |
| `eka mode MODE`                     | chat / plan / build / auto / full                        |
| `eka approve`, `eka deny`, `eka answer` | answer the pending tool call or question                 |
| `eka log`                           | print the persisted transcript                           |
| `eka doctor`                        | exits non-zero when a check needs attention              |

`eka help` lists every subcommand (auth, provider, model, plugin, worktree, approvals, pairing and
more). In the TUI, `Ctrl-p` opens the
command palette and `F1` the searchable help.

## Configuration

| Platform | Path                                        |
| ---      | ---                                         |
| Linux    | `~/.config/eikasia/config.toml`             |
| macOS    | `~/.config/eikasia/config.toml`             |
| Windows  | `%USERPROFILE%\.config\eikasia\config.toml` |

`EIKASIA_CONFIG` overrides the path. Layers merge in order: the global file, then `.eikasia/config.toml`
from the workspace root downwards, nearer files winning. `[tools] sandbox_network` defaults to
`true`; every key is in [config.tmpl.toml](config.tmpl.toml) and [docs/config.md](docs/config.md).

The browser client is configured under `[server]` with `http`, `web_password` and `web_dir`. Build
it with `make web` (Node 20+) into `web/dist`; `make install` copies it to
`~/.local/share/eikasia/web`. See [docs/DESIGN-web.md](docs/DESIGN-web.md).

## Platforms

|                  | TUI                    | Daemon       | Sandbox isolation                                    |
| ---              | ---                    | ---          | ---                                                  |
| Linux            | supported              | supported    | `bwrap`: files and network                           |
| macOS            | supported              | supported    | none, `bwrap` is Linux-only                          |
| Windows          | experimental           | experimental | none: no file or network isolation, `eka doctor` warns |
| Android (Termux) | supported, no graphics | supported    | none, `bwrap` is Linux-only                          |

Service install, named-pipe transport and the remaining limits: [docs/platform.md](docs/platform.md).

Termux reports Linux but has no X11/Wayland session. The TUI still builds
there without `ratatui-image` (its shared-memory path uses `rustix::shm`, absent
on Android), which leaves display math, `mermaid` diagrams and image
attachments on the character-grid fallback. `/math status` reports
`ASCII fallback`.

## Documentation

Grouped by topic:

- **Start here**: [usage](docs/usage.md) · [config](docs/config.md) · [permissions](docs/permissions.md) ·
  [platform](docs/platform.md) · [eval](docs/eval.md)
- **Agent features**: [context](docs/context.md) · [skills](docs/skills.md) · [subagents](docs/subagents.md) ·
  [mcp](docs/mcp.md) · [lsp](docs/lsp.md) · [worktree](docs/worktree.md) · [voice](docs/voice.md) ·
  [voice-setup](docs/voice-setup.md)
- **Frontends & API**: [nvim](docs/nvim.md) · [http-api](docs/http-api.md) · [api-reference](docs/api-reference.md)
- **Plugins**: [plugins-guide](docs/plugins-guide.md) · [plugins](docs/plugins.md) ·
  [plugin-composability](docs/plugin-composability.md) · [plugin-dylib](docs/plugin-dylib.md)
- **Design**: [DESIGN](docs/DESIGN.md) · [DESIGN-projects](docs/DESIGN-projects.md) ·
  [DESIGN-web](docs/DESIGN-web.md) · [codex-comparison](docs/codex-comparison.md)

The Rust SDK is in [crates/eikasia-sdk](crates/eikasia-sdk). Resources written for Claude Code,
OpenCode, Codex CLI, Gemini CLI or Pi load only when compatibility is switched on in
`[compations]`.

## Build and test

```sh
make build                     # eka, eikasiad
make web                       # browser client into web/dist (Node 20+)
cargo test --offline           # no network once dependencies are cached
cargo fmt --check && cargo clippy --workspace --all-targets
```

## License

Proprietary, all rights reserved. Copyright (c) 2026 shiyi <zetatez@icloud.com>. See [LICENSE](LICENSE).
