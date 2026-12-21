#!/usr/bin/env bash
# opera-bookmarks: every suite, on the node first on PATH (CI: Node 22 from setup-node).
#   file-mode.sh     the 22 synthetic-fixture asserts moved from nix-config 44dc5a97
#   doctor-audit.sh  settings loader, audit log, doctor, the WebSocket feature check
#   pipe-drain.sh    a >1 MiB export through a slow pipe arrives whole; EPIPE is quiet
#   launcher-node.sh the launcher runs $OPERA_BOOKMARKS_NODE when set, PATH node otherwise
#   live-cdp.mjs     the live write verbs against a stub CDP server: idempotent mkdir/add,
#                    rm to Trash, mv, a socket dropped mid-write and a call never answered
#   guard-cases.js   golden PreToolUse/PostToolUse cases (fixtures/guard-cases.tsv)
#   settings-doc.js  README settings table matches config.schema.json (--check)
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$here/../scripts/opera-bookmarks"
rc=0
bash "$here/file-mode.sh" "$bin" || rc=1
bash "$here/doctor-audit.sh" "$bin" || rc=1
bash "$here/pipe-drain.sh" "$bin" || rc=1
bash "$here/launcher-node.sh" "$bin" || rc=1
node "$here/live-cdp.mjs" "$bin" || rc=1
node "$here/guard-cases.js" || rc=1
node "$here/../scripts/settings-doc.js" --check || rc=1
exit "$rc"
