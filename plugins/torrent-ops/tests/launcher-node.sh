#!/usr/bin/env bash
# The launcher runs $TORRENT_OPS_NODE when set and the PATH `node` otherwise (stubs record which
# one ran), follows a symlink to the real ../lib, and the CLI refuses Node < 22 with exit 1
# (a real node, with a preload that fakes process.versions.node).
#
# Host-independent: no stub leg reads /usr/bin. The launcher needs only shell builtins, plus
# `readlink` when reached through a symlink, so that leg borrows readlink from the caller's PATH.
set -uo pipefail
unset TORRENT_OPS_NODE
bin="$1"
here="$(cd "$(dirname "$0")" && pwd)"
readlink_bin=$(command -v readlink) || { echo "FAIL: no readlink on PATH for the symlink leg"; exit 1; }
S=$(mktemp -d "${TMPDIR:-/tmp}/to-launcher.XXXX")
mkdir -p "$S/path" "$S/tools"
printf '#!/bin/sh\necho "pinned $*"\n' >"$S/pinned-node"
printf '#!/bin/sh\necho "path $*"\n' >"$S/path/node"
chmod +x "$S/pinned-node" "$S/path/node"
ln -s "$readlink_bin" "$S/tools/readlink"
fail=0
out=$(PATH="$S/path" TORRENT_OPS_NODE="$S/pinned-node" /bin/sh "$bin" version)
case "$out" in "pinned "*"/lib/cli.mjs version") ;; *) echo "FAIL pinned: $out"; fail=1 ;; esac
out=$(PATH="$S/path" /bin/sh "$bin" version)
case "$out" in "path "*"/lib/cli.mjs version") ;; *) echo "FAIL unset: $out"; fail=1 ;; esac
out=$(PATH="$S/path" TORRENT_OPS_NODE='' /bin/sh "$bin" version)
case "$out" in "path "*) ;; *) echo "FAIL empty: $out"; fail=1 ;; esac
mkdir -p "$S/elsewhere"
ln -s "$(cd "${bin%/*}" && pwd)/${bin##*/}" "$S/elsewhere/torrent-ops"
out=$(PATH="$S/path:$S/tools" /bin/sh "$S/elsewhere/torrent-ops" version)
real_lib="$(cd "${bin%/*}/../lib" && pwd)"
case "$out" in "path ${real_lib%/lib}/scripts/../lib/cli.mjs version") ;; *) echo "FAIL symlink: $out"; fail=1 ;; esac
# Node < 22: the real CLI on a node that reports v20 exits 1 with one line naming the version.
err=$(NODE_OPTIONS="--require $here/fake-node20.cjs" /bin/sh "$bin" --help 2>&1 >/dev/null)
rc=$?
[ "$rc" = 1 ] || { echo "FAIL old node: exit $rc, want 1"; fail=1; }
case "$err" in "torrent-ops: needs Node >= 22 (found 20.0.0)") ;; *) echo "FAIL old node message: $err"; fail=1 ;; esac
# Executable bit: ${CLAUDE_PLUGIN_ROOT}/scripts/torrent-ops is run directly, not via sh.
[ -x "$bin" ] || { echo "FAIL: $bin is not executable"; fail=1; }
out=$(PATH="$S/path" "$bin" version)
case "$out" in "path "*"/lib/cli.mjs version") ;; *) echo "FAIL direct exec: $out"; fail=1 ;; esac
[ "$fail" = 0 ] && echo "7/7 launcher node cases pass"
exit "$fail"
