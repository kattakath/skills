#!/usr/bin/env bash
# totp: the two POSIX sh entries, with PATH controlled by stub dirs.
#   path-check.sh   silent with `totp` on PATH; one JSON line naming `activate` without it.
#   guard-entry.sh  without node: blocks on-topic commands (exit 2), passes the rest (exit 0).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scripts="$here/../scripts"
S=$(mktemp -d "${TMPDIR:-/tmp}/totp-entry.XXXX")
mkdir -p "$S/with" "$S/without"
printf '#!/bin/sh\nexit 0\n' >"$S/with/totp"
chmod +x "$S/with/totp"
fail=0; n=0
ok() { n=$((n+1)); }
bad() { n=$((n+1)); fail=$((fail+1)); echo "FAIL $*"; }

out=$(PATH="$S/with" /bin/sh "$scripts/path-check.sh"); rc=$?
[ "$rc" = 0 ] && [ -z "$out" ] && ok || bad "path-check with totp: rc=$rc out=$out"

out=$(PATH="$S/without" /bin/sh "$scripts/path-check.sh"); rc=$?
if [ "$rc" = 0 ] && printf '%s' "$out" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); assert "activate" in d["systemMessage"]; assert d["hookSpecificOutput"]["hookEventName"]=="SessionStart"'; then ok; else bad "path-check without totp: rc=$rc out=$out"; fi

# guard-entry.sh with no node on PATH. It needs cat and readlink; the "fleet" dir holds a
# `secret` symlink into /nix/store (any store executable: nix's own binary).
for t in cat readlink; do ln -s "$(command -v $t)" "$S/without/$t"; done
mkdir -p "$S/fleet"
store_exe=$(readlink -f "$(command -v nix)")
case "$store_exe" in /nix/store/*) ;; *) echo "SKIP: nix not in /nix/store ($store_exe)"; exit 1 ;; esac
ln -s "$store_exe" "$S/fleet/secret"
printf '#!/bin/sh\nexit 0\n' >"$S/without/secret-elsewhere"
j() { printf '{"tool_name":"Bash","tool_input":{"command":"%s"}}' "$1"; }
j 'totp code a b --print' | PATH="$S/without:$S/fleet" /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 2 ] && ok || bad "no-node fleet on-topic: rc=$rc"
j 'ls -la' | PATH="$S/without:$S/fleet" /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 0 ] && ok || bad "no-node fleet off-topic: rc=$rc"
j 'totp code a b --print' | PATH="$S/without" /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 0 ] && ok || bad "no-node off-fleet on-topic passes: rc=$rc"

# guard-entry.sh with node: execs the real guard. PATH is explicit so the result does not
# depend on the machine running the test (a fleet Mac vs a CI runner).
nodedir=$(dirname "$(command -v node)")
# Fleet (a store `secret` whose contract is absent): on-topic denies.
j 'totp code a b --print' | PATH="$nodedir:$S/fleet:/usr/bin:/bin" /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 2 ] && ok || bad "node fleet on-topic: rc=$rc"
j 'ls -la' | PATH="$nodedir:$S/fleet:/usr/bin:/bin" /bin/sh "$scripts/guard-entry.sh"; rc=$?
[ "$rc" = 0 ] && ok || bad "node fleet allow: rc=$rc"
# Off the fleet (no store `secret`): on-topic passes.
j 'totp code a b --print' | PATH="$nodedir:/usr/bin:/bin" /bin/sh "$scripts/guard-entry.sh"; rc=$?
[ "$rc" = 0 ] && ok || bad "node off-fleet on-topic passes: rc=$rc"

echo "$((n-fail))/$n totp entry cases pass"
[ "$fail" = 0 ]
