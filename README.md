# eikasia

A local coding agent with persistent sessions.

The agent runs in a long-lived daemon, so a turn keeps going after you close the terminal. The
terminal UI and other frontends attach to that same state.

<p align="center"><img src="assets/20261227020958.png" alt="eikasia TUI with two panes and rendered math" width="70%"></p>

## Why eikasia

- Local first: sessions, transcripts, approvals and context live in `eikasiad` on your machine.
- Approvable execution: shell commands can run in a `bubblewrap` sandbox gated by
`allow`/`ask`/`deny`/`sandbox` rules ([docs/permissions.md](docs/permissions.md)).
- One daemon, several frontends: `e`, HTTP/TCP, the Rust SDK and Neovim all
attach to the same state, so a turn survives switching clients.
- Many sessions at once: a coordinator dispatches worker sessions while you keep working
([docs/subagents.md](docs/subagents.md)).
- Any OpenAI-compatible endpoint, or a native Anthropic, Gemini or DeepSeek protocol.

## Install

Install or update to the latest stable [GitHub release](https://github.com/zetatez/eikasia/releases):

```sh
curl -fsSL https://raw.githubusercontent.com/zetatez/eikasia/master/scripts/install.sh | sh
```

The script selects the build for Linux or macOS (x86-64 and ARM64), or Windows
(x86-64, run the command in Git Bash). On Termux it builds the tagged source
after `pkg install git rust clang`. It installs `e` and `eikasiad` into
`~/.local/bin` (`$PREFIX/bin` on Termux); add that directory to `PATH` if needed.
Run the same command to update, or set `EIKASIA_INSTALL_DIR` for a custom install
directory. Installations managed by a system package manager should be updated
through that package manager. A running daemon keeps serving until it is restarted.

To build from a local checkout:

```sh
make install   # incremental build; installs e and eikasiad to ~/.local/bin
```

Also from this repo: `make package-deb`, `make package-rpm`, or the `PKGBUILD`. Prebuilt binaries
need glibc 2.35+ on Linux, macOS 11+; Rust 1.90+ to build. Optional: `bwrap`, and `git` for worktrees.

## Quick start

```sh
e                   # terminal UI
e doctor            # build, handshake and sandbox diagnostics
```

The config file is `~/.config/eikasia/config.toml`; with no file, the built-in defaults apply. Set
exactly one provider as `default = true` with its `base_url`, `model` and `api_key_env`. With no
provider configured, eikasia falls back to the OpenAI-compatible `https://api.openai.com/v1` with
`gpt-4o-mini` and `OPENAI_API_KEY`. The daemon starts on demand in its own process group.

## Commands

| Command                   | Purpose                                           |
| ---                       | ---                                               |
| `e`                     | full-screen TUI (default)                         |
| `e send TEXT`           | one prompt, streamed answer                       |
| `e ls`                  | list sessions (`--archived` includes hidden ones) |
| `e new --worktree`      | new session in `.worktrees/<name>`                |
| `e mode MODE`           | chat / plan / build / auto / full                 |
| `e approve`, `e deny` | answer the pending tool call                      |
| `e log`                 | print the persisted transcript                    |
| `e doctor`              | exits non-zero when a check needs attention       |

In the TUI, `Ctrl-p` opens the command palette and `F1` the searchable help.

## Configuration

| Platform | Path                                    |
| ---      | ---                                     |
| Linux    | `~/.config/eikasia/config.toml`             |
| macOS    | `~/.config/eikasia/config.toml`             |
| Windows  | `%USERPROFILE%\.config\eikasia\config.toml` |

`EIKASIA_CONFIG` overrides the path. Layers merge in order: the global file, then `.eikasia/config.toml`
from the workspace root downwards, nearer files winning. `[tools] sandbox_network` defaults to
`true`; every key is in [config.tmpl.toml](config.tmpl.toml) and [docs/config.md](docs/config.md).

## Platforms

|                  | TUI                    | Daemon       | Sandbox isolation                                      |
| ---              | ---                    | ---          | ---                                                    |
| Linux            | supported              | supported    | `bwrap`: files and network                             |
| macOS            | supported              | supported    | none, `bwrap` is Linux-only                            |
| Windows          | experimental           | experimental | none: no file or network isolation, `e doctor` warns |
| Android (Termux) | supported, no graphics | supported    | none, `bwrap` is Linux-only                            |

Service install, named-pipe transport and the remaining limits: [docs/platform.md](docs/platform.md).

Termux reports Linux but has no X11/Wayland session. The TUI still builds
there without `ratatui-image` (its shared-memory path uses `rustix::shm`, absent
on Android), which leaves display math, `mermaid` diagrams and image
attachments on the character-grid fallback. `/math status` reports
`ASCII fallback`.

## Documentation

| Document                                                | Contents                          |
| ---                                                     | ---                               |
| [usage.md](docs/usage.md)                               | install, first run, TUI keys, CLI |
| [config.md](docs/config.md)                             | every config key and default      |
| [permissions.md](docs/permissions.md)                   | approvals, sandbox, rules         |
| [platform.md](docs/platform.md)                         | per-platform support and limits   |
| [context.md](docs/context.md)                           | context and context management    |
| [skills.md](docs/skills.md)                             | skills, commands, agents          |
| [subagents.md](docs/subagents.md)                       | sub-agents                        |
| [mcp.md](docs/mcp.md)                                   | MCP servers                       |
| [lsp.md](docs/lsp.md)                                   | language servers                  |
| [worktree.md](docs/worktree.md)                         | worktrees                         |
| [nvim.md](docs/nvim.md)                                 | Neovim frontend                   |
| [voice.md](docs/voice.md)                               | voice input                       |
| [voice-setup.md](docs/voice-setup.md)                   | recording and recognition setup   |
| [plugins-guide.md](docs/plugins-guide.md)               | plugin use and development        |
| [plugins.md](docs/plugins.md)                           | plugin system design              |
| [plugin-composability.md](docs/plugin-composability.md) | plugin composition notes          |
| [plugin-dylib.md](docs/plugin-dylib.md)                 | dylib plugin ABI                  |
| [http-api.md](docs/http-api.md)                         | HTTP API and SDK                  |
| [api-reference.md](docs/api-reference.md)               | JSON-RPC method reference         |
| [DESIGN.md](docs/DESIGN.md)                             | interaction design                |
| [DESIGN-projects.md](docs/DESIGN-projects.md)           | projects design proposal          |
| [codex-comparison.md](docs/codex-comparison.md)         | comparison with Codex CLI         |

The Rust SDK is in [crates/eikasia-sdk](crates/eikasia-sdk). Resources written for Claude Code,
OpenCode, Codex CLI, Gemini CLI or Pi load only when compatibility is switched on.

## Build and test

```sh
make build                     # e, eikasiad
cargo test --offline           # no network once dependencies are cached
cargo fmt --check && cargo clippy --workspace --all-targets
```

## License

Proprietary, all rights reserved. Copyright (c) 2026 shiyi <zetatez@icloud.com>. See [LICENSE](LICENSE).
