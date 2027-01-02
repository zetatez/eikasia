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

checksum_file() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum <"$1"
	else
		shasum -a 256 <"$1"
	fi
}

fetch_config_template() {
	base=$1
	tag=$2
	dest=$3
	if [ "$platform" = termux ]; then
		[ -s "$tmp/source/config.tmpl.toml" ] || return 1
		cp "$tmp/source/config.tmpl.toml" "$dest" || return 1
		return 0
	fi
	expected=$(awk -v asset='config.tmpl.toml' '$2 == asset { print $1 }' "$tmp/SHA256SUMS" 2>/dev/null || true)
	if [ "${#expected}" -eq 64 ]; then
		download -o "$dest" "$base/config.tmpl.toml" || return 1
		got=$(checksum_file "$dest")
		[ "${got%% *}" = "$expected" ] || return 1
	else
		download -o "$dest" \
			"https://raw.githubusercontent.com/zetatez/eikasia/$tag/config.tmpl.toml" || return 1
	fi
	[ -s "$dest" ]
}

# Upgrade an existing config onto the release's template. The original is
# copied to a private, never-clobbered backup first; failures keep both the
# live config and its backup and report only paths and safe reasons.
upgrade_config() {
	config_path=$1
	base=$2
	tag=$3
	if [ -L "$config_path" ]; then
		printf 'eikasia install: config %s is a symlink; leaving it unchanged\n' "$config_path" >&2
		return 0
	fi
	if [ ! -f "$config_path" ]; then
		printf 'eikasia install: config %s is not a regular file; leaving it unchanged\n' "$config_path" >&2
		return 0
	fi
	parent=${config_path%/*}
	[ "$parent" != "$config_path" ] || parent=.
	backup=''
	n=0
	now=$(date +%s)
	while [ "$n" -lt 100 ]; do
		candidate=$parent/config.toml.bak.$now.$$.$n
		if (
			umask 077
			set -C
			cat "$config_path" >"$candidate"
		) 2>/dev/null; then
			backup=$candidate
			break
		fi
		n=$((n + 1))
	done
	if [ -z "$backup" ] || ! cmp -s "$config_path" "$backup"; then
		[ -z "$backup" ] || rm -f "$backup"
		printf 'eikasia install: could not create a private backup for %s; config upgrade skipped\n' "$config_path" >&2
		return 2
	fi
	chmod 600 "$backup" 2>/dev/null || true
	eka_bin=$bin/$client
	if [ ! -x "$eka_bin" ]; then
		printf 'eikasia install: %s not found; config %s kept unchanged (backup: %s)\n' "$eka_bin" "$config_path" "$backup" >&2
		return 2
	fi
	if ! "$eka_bin" --help 2>/dev/null | grep -q 'config-upgrade'; then
		printf 'eikasia install: installed eka does not support config-upgrade; config %s kept unchanged (backup: %s)\n' "$config_path" "$backup" >&2
		return 2
	fi
	tmpl=$tmp/config.tmpl.toml
	if ! fetch_config_template "$base" "$tag" "$tmpl"; then
		printf 'eikasia install: could not obtain the %s config template; config %s kept unchanged (backup: %s)\n' "$tag" "$config_path" "$backup" >&2
		return 2
	fi
	if "$eka_bin" --config "$config_path" config-upgrade --template "$tmpl" >"$tmp/upgrade.out" 2>"$tmp/upgrade.err"; then
		if grep -q '^config unchanged' "$tmp/upgrade.out"; then
			rm -f "$backup"
			printf 'Config %s is current; no changes made\n' "$config_path"
		else
			printf 'Upgraded config %s (backup: %s)\n' "$config_path" "$backup"
		fi
		return 0
	fi
	printf 'eikasia install: config upgrade failed for %s; original kept (backup: %s)\n' "$config_path" "$backup" >&2
	# Only the application's own path+reason line is safe to repeat; parser
	# excerpts or values are never echoed.
	safe=$(grep -m 1 '^error: config not upgraded at ' "$tmp/upgrade.err" 2>/dev/null || true)
	[ -z "$safe" ] || printf '%s\n' "$safe" >&2
	return 2
}

init_config() {
	base=$1
	tag=$2
	config_dir=${EIKASIA_CONFIG_DIR:-}
	if [ -z "$config_dir" ]; then
		if [ -n "${XDG_CONFIG_HOME:-}" ]; then
			config_dir=$XDG_CONFIG_HOME/eikasia
		else
			config_dir=$HOME/.config/eikasia
		fi
	fi
	config_path=${EIKASIA_CONFIG:-"$config_dir/config.toml"}

	if ! mkdir -p "$config_dir/skills" "$config_dir/commands" "$config_dir/agents"; then
		printf 'eikasia install: cannot create config directories under %s\n' "$config_dir" >&2
		return 1
	fi
	if [ -e "$config_path" ] || [ -L "$config_path" ]; then
		upgrade_config "$config_path" "$base" "$tag"
		return $?
	fi

	src=''
	if [ "$platform" = termux ]; then
		src=$tmp/source/config.tmpl.toml
		if [ ! -s "$src" ]; then
			printf 'eikasia install: %s has no config.tmpl.toml\n' "$tag" >&2
			return 1
		fi
	else
		expected=$(awk -v asset='config.tmpl.toml' '$2 == asset { print $1 }' "$tmp/SHA256SUMS" 2>/dev/null || true)
		if [ "${#expected}" -eq 64 ]; then
			if ! download -o "$tmp/config.tmpl.toml" "$base/config.tmpl.toml"; then
				printf 'eikasia install: could not download config.tmpl.toml from %s\n' "$tag" >&2
				return 1
			fi
			got=$(checksum_file "$tmp/config.tmpl.toml")
			if [ "${got%% *}" != "$expected" ]; then
				printf 'eikasia install: checksum mismatch for config.tmpl.toml\n' >&2
				return 1
			fi
		else
			# Older releases predate the release asset. Use the template from
			# the same tag rather than an embedded copy that can drift.
			if ! download -o "$tmp/config.tmpl.toml" \
				"https://raw.githubusercontent.com/zetatez/eikasia/$tag/config.tmpl.toml"; then
				printf 'eikasia install: %s ships no config.tmpl.toml asset and the tag-matched template could not be fetched\n' "$tag" >&2
				return 1
			fi
		fi
		src=$tmp/config.tmpl.toml
		if [ ! -s "$src" ]; then
			printf 'eikasia install: config.tmpl.toml for %s is empty\n' "$tag" >&2
			return 1
		fi
	fi

	parent=${config_path%/*}
	[ "$parent" != "$config_path" ] || parent=.
	mkdir -p "$parent" || {
		printf 'eikasia install: cannot create %s\n' "$parent" >&2
		return 1
	}
	tmpcfg=$parent/.config.toml.$$.tmp
	if ! (
		umask 022
		cat "$src" >"$tmpcfg"
	); then
		rm -f "$tmpcfg"
		printf 'eikasia install: cannot stage config in %s\n' "$parent" >&2
		return 1
	fi
	# Atomic no-clobber publish. A hard link fails when the destination exists;
	# filesystems without hard links fall back to an exclusive redirection.
	if ln "$tmpcfg" "$config_path" 2>/dev/null; then
		rm -f "$tmpcfg"
	else
		rm -f "$tmpcfg"
		if [ -e "$config_path" ] || [ -L "$config_path" ]; then
			printf 'Keeping existing config %s\n' "$config_path"
			return 0
		fi
		if ! (
			set -C
			cat "$src" >"$config_path"
		) 2>/dev/null; then
			if [ -e "$config_path" ] || [ -L "$config_path" ]; then
				printf 'Keeping existing config %s\n' "$config_path"
				return 0
			fi
			printf 'eikasia install: cannot create %s\n' "$config_path" >&2
			return 1
		fi
	fi
	printf 'Initialized default config %s\n' "$config_path"
	return 0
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
	base=$repo/releases/download/$tag

	tmp=$(mktemp -d "${TMPDIR:-/tmp}/eikasia-install.XXXXXXXX")
	stage=''
	client_replaced=no
	installed=no
	init_failed=no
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
		checksum=$(checksum_file "$tmp/$asset")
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

	init_rc=0
	init_config "$base" "$tag" || init_rc=$?
	if [ "$init_rc" -eq 2 ]; then
		printf 'eikasia install: binaries installed in %s, but the config upgrade did not complete; existing config and backup were kept\n' "$bin" >&2
		exit 1
	elif [ "$init_rc" -ne 0 ]; then
		printf 'eikasia install: binaries installed in %s, but default config and folders were not initialized\n' "$bin" >&2
		exit 1
	fi
}

main "$@"
