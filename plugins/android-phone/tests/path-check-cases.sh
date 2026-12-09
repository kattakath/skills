#!/usr/bin/env bash
# android-phone: the SessionStart path check, with PATH controlled by stub dirs.
#   with `android-phone` on PATH: silent, exit 0.  without: exit 0 and one JSON line whose
#   systemMessage names the CLI and `activate`, and hookEventName is SessionStart.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
check="$here/../scripts/path-check.sh"
S=$(mktemp -d "${TMPDIR:-/tmp}/android-phone-path.XXXX")
mkdir -p "$S/with" "$S/without"
printf '#!/bin/sh\nexit 0\n' >"$S/with/android-phone"
chmod +x "$S/with/android-phone"
fail=0
out=$(PATH="$S/with" /bin/sh "$check"); rc=$?
if [ "$rc" = 0 ] && [ -z "$out" ]; then :; else echo "FAIL with android-phone: rc=$rc out=$out"; fail=1; fi
out=$(PATH="$S/without" /bin/sh "$check"); rc=$?
if [ "$rc" = 0 ] && printf '%s' "$out" | python3 -I -c '
import json, sys
d = json.load(sys.stdin)
m = d["systemMessage"]
assert "`android-phone`" in m and "activate" in m, m
assert d["hookSpecificOutput"]["hookEventName"] == "SessionStart"
assert "activate" in d["hookSpecificOutput"]["additionalContext"]
'; then :; else echo "FAIL without android-phone: rc=$rc out=$out"; fail=1; fi
[ "$fail" = 0 ] && echo "2/2 android-phone path-check cases pass"
exit "$fail"
