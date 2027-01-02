#!/bin/sh
# Offline fixture tests for scripts/install.sh. Never touches the real HOME.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/eikasia-install-test.XXXXXXXX")
trap 'rm -rf "$work"' 0

version=9.9.9
tag=v$version
fixture=$work/fixture
fakebin=$work/bin
mkdir -p "$fixture/eikasia-$version" "$fakebin"

real_eka=${EIKASIA_TEST_REAL_EKA:-}
if [ -z "$real_eka" ] && [ -x "$root/target/debug/eka" ]; then
	real_eka=$root/target/debug/eka
fi
if [ -n "$real_eka" ]; then
	[ -x "$real_eka" ] || { printf 'test-install: real eka not executable: %s\n' "$real_eka" >&2; exit 1; }
fi

# Fixture client: --version always succeeds; when a real build is provided
# (EIKASIA_TEST_REAL_EKA or target/debug/eka), delegate to it so config-upgrade
# runs the actual Rust implementation offline.
cat >"$fixture/eikasia-$version/eka" <<'INNER'
#!/bin/sh
[ "$1" = "--version" ] && exit 0
if [ -n "${EIKASIA_TEST_REAL_EKA:-}" ] && [ -x "$EIKASIA_TEST_REAL_EKA" ]; then
	exec "$EIKASIA_TEST_REAL_EKA" "$@"
fi
exit 1
INNER
cat >"$fixture/eikasia-$version/eikasiad" <<'INNER'
#!/bin/sh
[ "$1" = "--version" ] && exit 0
exit 1
INNER
chmod +x "$fixture/eikasia-$version/eka" "$fixture/eikasia-$version/eikasiad"
tar -czf "$fixture/eikasia-$version-linux-x86_64.tar.gz" -C "$fixture" "eikasia-$version"
cat >"$fixture/config.tmpl.toml" <<'TMPL'
# fixture default config
[providers.local]
default = true
base_url = "http://127.0.0.1:1/v1"
model = "fixture"
[tools]
approval = "auto"
max_output_bytes = 20000
TMPL
(cd "$fixture" && sha256sum "eikasia-$version-linux-x86_64.tar.gz" config.tmpl.toml >SHA256SUMS)

cat >"$fakebin/uname" <<'INNER'
#!/bin/sh
case "$1" in
-s) echo Linux ;;
-m) echo x86_64 ;;
-o) echo GNU/Linux ;;
*) echo Linux ;;
esac
INNER
cat >"$fakebin/curl" <<'INNER'
#!/bin/sh
out=''
url=''
while [ $# -gt 0 ]; do
	case "$1" in
	-o) out=$2; shift 2 ;;
	--proto|--proto-redir|-w|--retry) shift 2 ;;
	-*) shift ;;
	*) url=$1; shift ;;
	esac
done
if [ "${url##*/}" = latest ]; then
	printf '%s\n' "https://github.com/zetatez/eikasia/releases/tag/v9.9.9"
	exit 0
fi
name=${url##*/}
if [ "${FAIL_CONFIG_DL:-no}" = yes ] && [ "$name" = config.tmpl.toml ]; then
	printf 'simulated download failure\n' >&2
	exit 22
fi
[ -n "$out" ] || out=/dev/null
cp "$FIXTURE_DIR/$name" "$out"
INNER
chmod +x "$fakebin/uname" "$fakebin/curl"

run_install() {
	PATH="$fakebin:$PATH" FIXTURE_DIR="$fixture" HOME="$1" \
		EIKASIA_INSTALL_DIR="$1/bin" EIKASIA_CONFIG_DIR="$2" \
		EIKASIA_TEST_REAL_EKA="${real_eka:-}" \
		sh "$root/scripts/install.sh"
}

fail() {
	printf 'test-install: %s\n' "$*" >&2
	exit 1
}

# 1. Fresh install creates config and base directories, including paths with spaces.
home1="$work/home one"
cfg1="$work/config one"
run_install "$home1" "$cfg1" >/dev/null
[ -f "$cfg1/config.toml" ] || fail 'fresh install did not create config.toml'
cmp -s "$fixture/config.tmpl.toml" "$cfg1/config.toml" || fail 'fresh config differs from template'
for dir in skills commands agents; do
	[ -d "$cfg1/$dir" ] || fail "fresh install did not create $dir"
done
[ -x "$home1/bin/eka" ] || fail 'fresh install did not install eka'

# 2. Existing config is preserved byte-for-byte on repeat install (same template => unchanged).
printf '[providers.local]\ndefault = true\nbase_url = "http://127.0.0.1:1/v1"\nmodel = "mine"\n[tools]\napproval = "auto"\nmax_output_bytes = 20000\n' >"$cfg1/config.toml"
rmdir "$cfg1/skills" "$cfg1/commands" "$cfg1/agents"
run_install "$home1" "$cfg1" >/dev/null
[ "$(cat "$cfg1/config.toml")" = "$(printf '[providers.local]\ndefault = true\nbase_url = "http://127.0.0.1:1/v1"\nmodel = "mine"\n[tools]\napproval = "auto"\nmax_output_bytes = 20000\n')" ] || fail 'in-sync config was rewritten'
for dir in skills commands agents; do
	[ -d "$cfg1/$dir" ] || fail "reinstall did not create $dir"
done
ls "$cfg1"/config.toml.bak.* >/dev/null 2>&1 && fail 'unchanged config created a backup'

# 3. Existing config symlink is left alone.
home3="$work/home three"
cfg3="$work/config three"
mkdir -p "$cfg3"
target="$work/linked-config.toml"
printf 'linked = true\n' >"$target"
ln -s "$target" "$cfg3/config.toml"
run_install "$home3" "$cfg3" >/dev/null 2>&1 || true
[ -L "$cfg3/config.toml" ] || fail 'config symlink was replaced'
[ "$(cat "$target")" = 'linked = true' ] || fail 'symlink target was changed'

# 4. Failed template download leaves no empty config behind.
home2="$work/home two"
cfg2="$work/config two"
if PATH="$fakebin:$PATH" FIXTURE_DIR="$fixture" FAIL_CONFIG_DL=yes HOME="$home2" \
	EIKASIA_INSTALL_DIR="$home2/bin" EIKASIA_CONFIG_DIR="$cfg2" \
	EIKASIA_TEST_REAL_EKA="${real_eka:-}" \
	sh "$root/scripts/install.sh" >/dev/null 2>&1; then
	fail 'install succeeded despite template download failure'
fi
[ ! -e "$cfg2/config.toml" ] || fail 'failed download left a config file behind'

# 4b. Installed client without config-upgrade support: clear message, original kept.
home7="$work/home seven"
cfg7="$work/config seven"
mkdir -p "$cfg7"
printf '[providers.local]\ndefault = true\nbase_url = "http://127.0.0.1:1/v1"\nmodel = "legacy"\n[tools]\n' >"$cfg7/config.toml"
cp "$cfg7/config.toml" "$work/legacy-orig"
if PATH="$fakebin:$PATH" FIXTURE_DIR="$fixture" HOME="$home7" \
	EIKASIA_INSTALL_DIR="$home7/bin" EIKASIA_CONFIG_DIR="$cfg7" \
	EIKASIA_TEST_REAL_EKA="" \
	sh "$root/scripts/install.sh" >/dev/null 2>"$work/legacy.err"; then
	fail 'install succeeded although client lacks config-upgrade'
fi
cmp -s "$cfg7/config.toml" "$work/legacy-orig" || fail 'legacy config was modified'
grep -q 'does not support config-upgrade' "$work/legacy.err" || fail 'missing legacy client message'
[ -x "$home7/bin/eka" ] || fail 'binary install should still have completed'

# The remaining tests exercise the real Rust merger through the installed eka.
if [ -z "$real_eka" ]; then
	printf 'test-install: no real eka build; skipping config-upgrade e2e (run cargo build -p eikasia-tui)\n' >&2
	echo 'install.sh offline tests ok (partial)'
	exit 0
fi

# 5. Upgrade old config: custom/unknown keys and array tables kept, new defaults added,
#    backup is byte-identical and 0600, live file is 0600.
home4="$work/home four"
cfg4="$work/config four"
mkdir -p "$cfg4"
old_cfg="$work/old-config.toml"
cat >"$old_cfg" <<'OLD'
# my own comment
[providers.local]
default = true
base_url = "http://127.0.0.1:1/v1"
model = "custom-model"

[extension]
key = "keep"
nums = [1, 2, 3]

[[custom]]
name = "mine"
OLD
cp "$old_cfg" "$cfg4/config.toml"
chmod 600 "$cfg4/config.toml"
run_install "$home4" "$cfg4" >/dev/null
merged=$(cat "$cfg4/config.toml")
printf '%s\n' "$merged" | grep -q 'custom-model' || fail 'user value lost'
printf '%s\n' "$merged" | grep -q '# my own comment' || fail 'user comment lost'
printf '%s\n' "$merged" | grep -q '\[extension\]' || fail 'unknown table lost'
printf '%s\n' "$merged" | grep -q 'nums = \[1, 2, 3\]' || fail 'array lost'
printf '%s\n' "$merged" | grep -q 'name = "mine"' || fail 'array-of-tables lost'
printf '%s\n' "$merged" | grep -q 'max_output_bytes = 20000' || fail 'new default not added'
bak=$(ls "$cfg4"/config.toml.bak.* 2>/dev/null | head -n 1)
[ -n "$bak" ] || fail 'no backup created'
cmp -s "$bak" "$old_cfg" || fail 'backup differs from original'
perm=$(ls -l "$bak" | awk '{print $1}')
case "$perm" in -rw-------) ;; *) fail "backup permissions not 0600: $perm" ;; esac
liveperm=$(ls -l "$cfg4/config.toml" | awk '{print $1}')
case "$liveperm" in -rw-------) ;; *) fail "config permissions not 0600: $liveperm" ;; esac

# 6. Repeat install with same template is idempotent: no new backup, no rewrite.
before=$(cat "$cfg4/config.toml")
baks_before=$(ls "$cfg4"/config.toml.bak.* | wc -l)
run_install "$home4" "$cfg4" >/dev/null
[ "$(cat "$cfg4/config.toml")" = "$before" ] || fail 'repeat install rewrote config'
[ "$(ls "$cfg4"/config.toml.bak.* | wc -l)" -eq "$baks_before" ] || fail 'repeat install piled backups'

# 7. Invalid existing config is kept untouched, backup kept, install exits non-zero.
home5="$work/home five"
cfg5="$work/config five"
mkdir -p "$cfg5"
printf 'not = toml [\n' >"$cfg5/config.toml"
cp "$cfg5/config.toml" "$work/invalid-orig"
if run_install "$home5" "$cfg5" >/dev/null 2>"$work/invalid.err"; then
	fail 'install succeeded despite invalid existing config'
fi
cmp -s "$cfg5/config.toml" "$work/invalid-orig" || fail 'invalid config was modified'
grep -q 'config upgrade failed' "$work/invalid.err" || fail 'missing safe failure message'
{ grep -q 'not = toml' "$work/invalid.err" && fail 'error leaked config content'; } || true
[ -x "$home5/bin/eka" ] || fail 'binary install should have completed before config upgrade failed'

# 8. Type conflict (template table vs user scalar) leaves original untouched.
home6="$work/home six"
cfg6="$work/config six"
mkdir -p "$cfg6"
printf 'tools = 7\n' >"$cfg6/config.toml"
cp "$cfg6/config.toml" "$work/conflict-orig"
if run_install "$home6" "$cfg6" >/dev/null 2>"$work/conflict.err"; then
	fail 'install succeeded despite type conflict'
fi
cmp -s "$cfg6/config.toml" "$work/conflict-orig" || fail 'conflicting config was modified'
grep -q 'config upgrade failed' "$work/conflict.err" || fail 'missing conflict failure message'
{ grep -q 'tools = 7' "$work/conflict.err" && fail 'error leaked config value'; } || true

# 9. No secret/config content in stdout or stderr on failure.
for f in "$work/invalid.err" "$work/conflict.err"; do
	if grep -q 'custom-model\|keep\|mine' "$f"; then fail "config content leaked in $f"; fi
done

echo 'install.sh offline tests ok'
