# eikasia on Gentoo

Gentoo is supported by building from source; there is no binary package,
because eikasia is installed into a rolling glibc that any prebuilt artifact would
lag behind.

## From source

```sh
git clone https://github.com/zetatez/eikasia.git
cd eikasia
cargo build --release
install -Dm0755 target/release/eka ~/.local/bin/eka
ln -sf eka ~/.local/bin/e
install -Dm0755 target/release/eikasiad ~/.local/bin/eikasiad
```

Only `>=virtual/rust-1.89.0` and a C compiler are needed: SQLite is bundled and
TLS uses rustls, so there are no `dev-db/sqlite` or `dev-libs/openssl` build
dependencies.

Optional runtime helpers (not required for the agent loop):

- `dev-vcs/git` for worktrees and `ready`
- `sys-apps/bubblewrap` for the command sandbox
- `app-misc/jq` for reading `eka status --json` in scripts

## As a package

Copy the live ebuild into a local overlay:

```sh
mkdir -p /var/db/repos/local/app-misc/eikasia
cp packaging/gentoo/eikasia-9999.ebuild /var/db/repos/local/app-misc/eikasia/
emerge --ask app-misc/eikasia
```

The ebuild tracks `main` (`EGIT_REPO_URI`), so `emerge --sync` plus
`emerge -1 app-misc/eikasia` picks up new commits. It is a live ebuild: it needs
network access during `src_unpack`, and it is not covered by upstream CI.
