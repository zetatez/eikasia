#!/bin/sh
# Install or update eikasia from the latest stable GitHub release.
set -eu

fail() {
	printf 'eikasia install: %s\n' "$*" >&2
	exit 1
}

download() {
	curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 "$@"
}

cleanup() {
	if [ -n "$stage" ]; then
		if [ "$installed" = no ]; then
			if [ "$client_replaced" = yes ]; then
				if [ -e "$stage/old-client" ] || [ -L "$stage/old-client" ]; then
					mv -f "$stage/old-client" "$bin/$client" || {
						printf 'eikasia install: could not restore %s; backup: %s\n' \
							"$bin/$client" "$stage/old-client" >&2
						return
					}
				else
					rm -f "$bin/$client" || printf 'eikasia install: could not remove %s\n' "$bin/$client" >&2
				fi
			fi
		fi
		rm -rf "$stage"
	fi
	rm -rf "$tmp"
}

main() {
	repo=https://github.com/zetatez/eikasia
	suffix=''
	case $(uname -s) in
	Linux)
		platform=linux
		if [ -n "${TERMUX_VERSION:-}" ] || [ "$(uname -o 2>/dev/null || true)" = Android ]; then
			platform=termux
		fi
		;;
	Darwin) platform=macos ;;
	MINGW* | MSYS* | CYGWIN*)
		platform=windows
		suffix=.exe
		;;
	*) fail "unsupported operating system: $(uname -s)" ;;
	esac
	machine=$(uname -m)
	case "$machine" in
	x86_64 | amd64) arch=x86_64 ;;
	aarch64 | arm64) arch=arm64 ;;
	*) arch=$machine ;;
	esac
	case "$platform/$arch" in
	linux/x86_64 | linux/arm64 | macos/x86_64 | macos/arm64 | windows/x86_64 | termux/*) ;;
	*) fail "no release build for $platform/$arch" ;;
	esac

	bin=${EIKASIA_INSTALL_DIR:-"$HOME/.local/bin"}
	if [ "$platform" = termux ]; then
		bin=${EIKASIA_INSTALL_DIR:-"${PREFIX:?Termux PREFIX is required}/bin"}
		for tool in git cargo clang; do
			command -v "$tool" >/dev/null 2>&1 || fail 'on Termux, run: pkg install git rust clang'
		done
	fi
	client=eka$suffix
	daemon=eikasiad$suffix

	# Release assets are built against glibc 2.35. On older hosts (Debian 11,
	# Ubuntu 20.04: glibc 2.31) prefer the `linux-glibc231` asset and fall
	# back to the normal one when the release does not ship it.
	host_glibc=''
	if [ "$platform" = linux ]; then
		host_glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')
		if [ -z "$host_glibc" ]; then
			host_glibc=$(ldd --version 2>/dev/null | head -n 1 | awk '{print $NF}')
		fi
	fi
	legacy=no
	if [ -n "$host_glibc" ]; then
		case $(printf '%s\n%s\n' "$host_glibc" 2.35 | sort -V | head -n 1) in
		"$host_glibc")
			[ "$host_glibc" != 2.35 ] && legacy=yes
			;;
		esac
	fi

	release=$(download -o /dev/null -w '%{url_effective}' "$repo/releases/latest") ||
		fail 'could not find the latest GitHub release; check https://github.com/zetatez/eikasia/releases'
	tag=${release##*/}
	case "$release" in
	"$repo/releases/tag/v"*) ;;
	*) fail 'no stable GitHub release is available yet' ;;
	esac
	version=${tag#v}
	printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' ||
		fail "unexpected release version: $tag"

	tmp=$(mktemp -d "${TMPDIR:-/tmp}/eikasia-install.XXXXXXXX")
	stage=''
	client_replaced=no
	installed=no
	trap cleanup 0
	trap 'exit 1' HUP INT TERM

	if [ "$platform" = termux ]; then
		printf 'Building eikasia %s from source for Termux…\n' "$version"
		git clone --quiet --depth 1 --branch "$tag" "$repo.git" "$tmp/source"
		(cd "$tmp/source" && cargo build --locked --release -p eikasia-tui -p eikasiad --target-dir "$tmp/target")
		source_dir=$tmp/target/release
	else
		asset=eikasia-$version-$platform-$arch.tar.gz
		legacy_asset=eikasia-$version-linux-glibc231-$arch.tar.gz
		if [ "$platform" = windows ]; then
			asset=eikasia-$version-x86_64-pc-windows-msvc.zip
		fi
		base=$repo/releases/download/$tag
		printf 'Downloading eikasia %s for %s/%s…\n' "$version" "$platform" "$arch"
		download -o "$tmp/SHA256SUMS" "$base/SHA256SUMS"
		if [ "$legacy" = yes ]; then
			expected=$(awk -v asset="$legacy_asset" '$2 == asset { print $1 }' "$tmp/SHA256SUMS")
			if [ "${#expected}" -eq 64 ]; then
				asset=$legacy_asset
			fi
		fi
		expected=$(awk -v asset="$asset" '$2 == asset { print $1 }' "$tmp/SHA256SUMS")
		[ "${#expected}" -eq 64 ] || fail "missing checksum for $asset"
		download -o "$tmp/$asset" "$base/$asset"
		if command -v sha256sum >/dev/null 2>&1; then
			checksum=$(sha256sum <"$tmp/$asset")
		else
			checksum=$(shasum -a 256 <"$tmp/$asset")
		fi
		[ "${checksum%% *}" = "$expected" ] || fail "checksum mismatch for $asset"
		if [ "$platform" = windows ]; then
			unzip -q "$tmp/$asset" "$client" "$daemon" -d "$tmp"
			source_dir=$tmp
		else
			source_dir=$tmp/eikasia-$version
			tar -xzf "$tmp/$asset" -C "$tmp" "eikasia-$version/$client" "eikasia-$version/$daemon"
		fi
	fi

	mkdir -p "$bin"
	bin=$(cd "$bin" && pwd -P)
	lock=$bin/.eikasia-install.lock
	mkdir "$lock" 2>/dev/null || fail "cannot lock $bin (another install may be running)"
	stage=$lock
	install -m 0755 "$source_dir/$client" "$stage/$client"
	install -m 0755 "$source_dir/$daemon" "$stage/$daemon"
	"$stage/$client" --version >/dev/null || fail 'the downloaded eka cannot run on this system'
	"$stage/$daemon" --version >/dev/null || fail 'the downloaded eikasiad cannot run on this system'

	same=no
	if cmp -s "$stage/$client" "$bin/$client" && cmp -s "$stage/$daemon" "$bin/$daemon"; then
		same=yes
	fi
	if [ "$same" = yes ]; then
		printf 'eikasia %s is already installed in %s\n' "$version" "$bin"
	else
		for file in "$client" "$daemon"; do
			[ ! -d "$bin/$file" ] || fail "$bin/$file is a directory"
		done
		if [ -e "$bin/$client" ] || [ -L "$bin/$client" ]; then
			cp -pP "$bin/$client" "$stage/old-client"
		fi
		# Keep the old client available for rollback if replacing the daemon fails.
		trap '' HUP INT TERM
		mv -f "$stage/$client" "$bin/$client"
		client_replaced=yes
		mv -f "$stage/$daemon" "$bin/$daemon"
		installed=yes
		trap 'exit 1' HUP INT TERM
		# Drop a stale legacy alias left by an older install, but only when it
		# is a symlink to eka; never touch an unrelated file named e.
		if [ -L "$bin/e$suffix" ]; then
			legacy=$(readlink "$bin/e$suffix" || true)
			case "$legacy" in
			eka | eka.exe) rm -f "$bin/e$suffix" ;;
			esac
		fi
		printf 'Installed eikasia %s (eka and eikasiad) in %s\n' "$version" "$bin"
		printf 'A running daemon keeps its current version until restarted.\n'
	fi
	if [ "$(command -v eka || true)" != "$bin/$client" ]; then
		printf 'Run %s/%s directly, or put %s first on PATH.\n' "$bin" "$client" "$bin"
	fi
}

main "$@"
