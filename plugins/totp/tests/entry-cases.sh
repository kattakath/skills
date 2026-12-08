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

# guard-entry.sh with no node on PATH (cat and dirname are absolute-path free, so give them).
for t in cat dirname; do ln -s "$(command -v $t)" "$S/without/$t"; done
j() { printf '{"tool_name":"Bash","tool_input":{"command":"%s"}}' "$1"; }
j 'totp code a b --print' | PATH="$S/without" /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 2 ] && ok || bad "no-node on-topic: rc=$rc"
j 'ls -la' | PATH="$S/without" /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 0 ] && ok || bad "no-node off-topic: rc=$rc"

# guard-entry.sh with node: execs the real guard.
j 'totp code a b --print' | /bin/sh "$scripts/guard-entry.sh" 2>/dev/null; rc=$?
[ "$rc" = 2 ] && ok || bad "node on-topic: rc=$rc"
j 'totp code a b' | /bin/sh "$scripts/guard-entry.sh"; rc=$?
[ "$rc" = 0 ] && ok || bad "node allow: rc=$rc"

echo "$((n-fail))/$n totp entry cases pass"
[ "$fail" = 0 ]
