# Maintainer: eikasia contributors
pkgname=eikasia
pkgver=$(cd "${startdir:-$(dirname "${BASH_SOURCE[0]}")}" && git describe --tags --abbrev=0 2>/dev/null | sed 's/^v//' | grep . || sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -n 1)
pkgrel=1
pkgdesc='Coding agent with a multi-session TUI and editor plugin support'
arch=('x86_64' 'aarch64')
url='https://github.com/zetatez/eikasia'
license=('custom')
# makepkg's -flto=auto breaks the bundled SQLite static link.
options=('!lto' '!debug')
depends=('gcc-libs' 'glibc')
# Arch has no upper-bound syntax for makedepends and `rust` is a rolling
# package; the toolchain version is pinned by rust-toolchain.toml instead of
# a PKGBUILD constraint.
makedepends=('cargo' 'rust')
optdepends=(
  'git: worktree support'
)
source=()
sha256sums=()

build() {
  cd "$startdir"
  # `make package-arch` builds the release binaries before invoking makepkg;
  # reuse them instead of compiling twice.
  if [ -x "$startdir/target/release/eka" ] && [ -x "$startdir/target/release/eikasiad" ]; then
    return 0
  fi
  CARGO_TARGET_DIR="$startdir/target" cargo build --workspace --release --locked
}

package() {
  cd "$startdir"
  install -Dm755 "$startdir/target/release/eka" "$pkgdir/usr/bin/eka"
  install -Dm755 "$startdir/target/release/eikasiad" "$pkgdir/usr/bin/eikasiad"
  install -Dm644 README.md "$pkgdir/usr/share/doc/$pkgname/README.md"
  install -Dm644 LICENSE "$pkgdir/usr/share/licenses/$pkgname/LICENSE"
  install -Dm644 docs/DESIGN.md "$pkgdir/usr/share/doc/$pkgname/DESIGN.md"
  install -Dm644 docs/nvim.md "$pkgdir/usr/share/doc/$pkgname/docs/nvim.md"
  if [ -d web/dist ]; then
    install -d "$pkgdir/usr/share/eikasia/web"
    cp -R web/dist/. "$pkgdir/usr/share/eikasia/web/"
  fi
}
