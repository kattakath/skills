#!/usr/bin/env bash
# torrent-ops: every suite, on the node first on PATH (CI: Node 22 from setup-node).
#   *.test.mjs         node:test suites (an explicit glob; zero found is a failure)
#   launcher-node.sh   the launcher runs $TORRENT_OPS_NODE when set, PATH node otherwise;
#                      the CLI refuses Node < 22 with exit 1
#   settings-doc.js    README settings table matches config.schema.json (--check)
#   guard-cases.js     the PreToolUse guard's golden cases (fixtures/guard-cases.tsv)
# Hermetic: XDG_CONFIG_HOME and HOME point at an empty temp dir for every suite, so a seeded
# ~/.config/torrent-ops/config.json cannot leak in.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$here/../scripts/torrent-ops"
rc=0
H=$(mktemp -d "${TMPDIR:-/tmp}/to-run.XXXX")
export HOME="$H" XDG_CONFIG_HOME="$H/.config"
for v in $(env | sed -n 's/^\(TORRENT_OPS_[A-Z_]*\)=.*/\1/p'); do unset "$v"; done
shopt -s nullglob
tests=("$here"/*.test.mjs)
[ "${#tests[@]}" -gt 0 ] || { echo "FAIL: no *.test.mjs found"; exit 1; }
node --test "${tests[@]}" || rc=1
bash "$here/launcher-node.sh" "$bin" || rc=1
node "$here/../scripts/settings-doc.js" --check || rc=1
node "$here/guard-cases.js" || rc=1
exit "$rc"
