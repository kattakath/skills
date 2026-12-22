#!/usr/bin/env bash
# The launcher runs $OPERA_BOOKMARKS_NODE when set, and the PATH `node` otherwise. Stubs record
# which one ran and with what argv, so no Node version is needed for this check.
#
# Host-independent: no leg reads /usr/bin. The launcher needs only shell builtins, plus
# `readlink` when it is reached through a symlink (POSIX sh cannot read a link's target), so
# the symlink leg borrows readlink from wherever the caller's PATH has it (macOS /usr/bin, or
# coreutils in a Nix build sandbox, which has no /usr/bin). The caller's OPERA_BOOKMARKS_NODE
# is cleared here, so no leg depends on the calling environment.
set -uo pipefail
unset OPERA_BOOKMARKS_NODE
bin="$1"
readlink_bin=$(command -v readlink) || { echo "FAIL: no readlink on PATH for the symlink leg"; exit 1; }
S=$(mktemp -d "${TMPDIR:-/tmp}/ob-launcher.XXXX")
mkdir -p "$S/path" "$S/tools"
printf '#!/bin/sh\necho "pinned $*"\n' >"$S/pinned-node"
printf '#!/bin/sh\necho "path $*"\n' >"$S/path/node"
chmod +x "$S/pinned-node" "$S/path/node"
ln -s "$readlink_bin" "$S/tools/readlink"
fail=0
out=$(PATH="$S/path" OPERA_BOOKMARKS_NODE="$S/pinned-node" /bin/sh "$bin" version)
case "$out" in "pinned "*"/lib/cli.mjs version") ;; *) echo "FAIL pinned: $out"; fail=1 ;; esac
out=$(PATH="$S/path" /bin/sh "$bin" version)
case "$out" in "path "*"/lib/cli.mjs version") ;; *) echo "FAIL unset: $out"; fail=1 ;; esac
out=$(PATH="$S/path" OPERA_BOOKMARKS_NODE='' /bin/sh "$bin" version)
case "$out" in "path "*) ;; *) echo "FAIL empty: $out"; fail=1 ;; esac
# Builtins only: PATH holds nothing but the stub node (no dirname, readlink or coreutils).
out=$(PATH="$S/path" /bin/sh "$bin" version)
case "$out" in "path "*"/lib/cli.mjs version") ;; *) echo "FAIL no coreutils: $out"; fail=1 ;; esac
# A symlinked launcher (how a packager installs it) still finds the real ../lib.
mkdir -p "$S/elsewhere"
ln -s "$(cd "${bin%/*}" && pwd)/${bin##*/}" "$S/elsewhere/opera-bookmarks"
out=$(PATH="$S/path:$S/tools" /bin/sh "$S/elsewhere/opera-bookmarks" version)
real_lib="$(cd "${bin%/*}/../lib" && pwd)"
case "$out" in "path ${real_lib%/lib}/scripts/../lib/cli.mjs version") ;; *) echo "FAIL symlink: $out"; fail=1 ;; esac
[ "$fail" = 0 ] && echo "5/5 launcher node cases pass"
exit "$fail"
