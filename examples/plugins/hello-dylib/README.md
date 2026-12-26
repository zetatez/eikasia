# hello-dylib

Minimal dylib plugin for ABI v1. It is a workspace member, so
`cargo check --workspace --all-targets` compiles the boundary code.

```bash
cargo build -p eikasia-plugin-hello-dylib --release
```

This produces `target/release/libeikasia_plugin_hello_dylib.so` on Linux
(`.dylib` on macOS, `.dll` on Windows). Build the debug variant when running
the ignored host test:

```bash
cargo build -p eikasia-plugin-hello-dylib
cargo test -p eikasiad --lib -- --ignored dylib
```

## Load it

The daemon can point at the library directly:

```toml
[plugins.hello-dylib]
enabled = true
library = "/absolute/path/to/libeikasia_plugin_hello_dylib.so"
capabilities = ["tools", "commands"]
timeout_secs = 30
```

Or install the manifest next to the library and reference it:

```toml
[plugins.hello-dylib]
enabled = true
manifest = "/absolute/path/to/eikasia-plugin.toml"
```

`eikasia-plugin.toml` in this directory uses
`[components.dylib] path = "libeikasia_plugin_hello_dylib.so"`, resolved relative
to the manifest. Copy the `.so` next to the manifest when installing.

`library` and `command` / `[components.server]` are mutually exclusive. The
manifest `abi = 1` and the exported `eikasia_plugin_abi_version` are both checked.

## What it demonstrates

- `describe` registers one tool (`echo`) and one action command (`sync`).
- `tool.call` / `command.run` round-trip through `eikasia_plugin_dispatch`.
- `host.log` goes through the host callback; storage and `host.secrets.get`
  are available when the matching capabilities are granted.

The crate implements the five exported symbols through `eikasia_plugin!`:

```text
eikasia_plugin_abi_version
eikasia_plugin_create
eikasia_plugin_dispatch
eikasia_plugin_free
eikasia_plugin_destroy
```

Everything else is carried over the bidirectional `dispatch` method table, so
new contributions and host methods do not change the ABI. P1 only wires
`describe` / `tool.call` / `command.run`; see
[`docs/plugin-dylib.md`](../../../docs/plugin-dylib.md) for the full design,
trust model, and remaining milestones.
