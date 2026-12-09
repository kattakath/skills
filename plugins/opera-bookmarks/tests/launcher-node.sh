#!/usr/bin/env bash
# The launcher runs $OPERA_BOOKMARKS_NODE when set, and the PATH `node` otherwise. Stubs record
# which one ran and with what argv, so no Node version is needed for this check.
set -uo pipefail
bin="$1"
S=$(mktemp -d "${TMPDIR:-/tmp}/ob-launcher.XXXX")
mkdir -p "$S/path"
printf '#!/bin/sh\necho "pinned $*"\n' >"$S/pinned-node"
printf '#!/bin/sh\necho "path $*"\n' >"$S/path/node"
chmod +x "$S/pinned-node" "$S/path/node"
fail=0
out=$(PATH="$S/path:/usr/bin:/bin" OPERA_BOOKMARKS_NODE="$S/pinned-node" /bin/sh "$bin" version)
case "$out" in "pinned "*"/lib/cli.mjs version") ;; *) echo "FAIL pinned: $out"; fail=1 ;; esac
out=$(PATH="$S/path:/usr/bin:/bin" /bin/sh "$bin" version)
case "$out" in "path "*"/lib/cli.mjs version") ;; *) echo "FAIL unset: $out"; fail=1 ;; esac
out=$(PATH="$S/path:/usr/bin:/bin" OPERA_BOOKMARKS_NODE='' /bin/sh "$bin" version)
case "$out" in "path "*) ;; *) echo "FAIL empty: $out"; fail=1 ;; esac
[ "$fail" = 0 ] && echo "3/3 launcher node cases pass"
exit "$fail"
