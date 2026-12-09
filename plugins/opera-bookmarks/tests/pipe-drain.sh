#!/usr/bin/env bash
# Regression (1.1.1): piped output must not be cut short. Before the fix, process.exit() ran
# before Node drained its async pipe writes, so a slow reader got exactly one pipe buffer
# (65,536 bytes on macOS, 8 of 8 runs). A ~2 MiB SYNTHETIC tree (*.example.invalid) is piped
# through a slow reader repeatedly and must arrive byte-for-byte equal to a file redirect.
# $1 = the binary under test.
# shellcheck disable=SC2015 # `test && ok || no`: ok() only echoes, so `|| no` never fires after a pass
set -uo pipefail
bin="$1"
here="$(cd "$(dirname "$0")" && pwd)"
dir="$(mktemp -d)"
export OPERA_PROFILE="$dir" OPERA_CDP_PORT=1 XDG_STATE_HOME="$dir/state" XDG_CONFIG_HOME="$dir/config"
node "$here/fixtures/big-tree.js" "$dir/Bookmarks"
fail=0
no() { echo "FAIL $*" >&2; fail=1; }
ok() { echo "ok   $*"; }

for fmt in json html; do
  "$bin" export --format "$fmt" >"$dir/full.$fmt"
  want="$(wc -c <"$dir/full.$fmt" | tr -d ' ')"
  [ "$want" -gt 1048576 ] && ok "export $fmt is > 1 MiB ($want bytes)" || no "fixture too small: $want"
  bad=0
  for _ in 1 2 3 4 5; do
    got="$("$bin" export --format "$fmt" | (sleep 0.2; wc -c) | tr -d ' ')"
    [ "$got" = "$want" ] || bad=$((bad + 1))
  done
  [ "$bad" = 0 ] && ok "export $fmt through a slow pipe: 5/5 complete" || no "export $fmt truncated in $bad/5 runs"
  "$bin" export --format "$fmt" | (sleep 0.2; cat) | cmp -s - "$dir/full.$fmt" && ok "export $fmt piped equals the file byte for byte" || no "export $fmt bytes differ"
done

# A reader that stops early is not an error: no stack trace, the exit code stays 0.
"$bin" export 2>"$dir/err" | head -c 100 >/dev/null
rc="${PIPESTATUS[0]}"
[ ! -s "$dir/err" ] && ok "head -c closes the pipe quietly (EPIPE)" || no "EPIPE noise: $(head -c 300 "$dir/err")"
[ "$rc" = 0 ] && ok "exit 0 when the reader stops early" || no "exit $rc on EPIPE"

exit "$fail"
