#!/usr/bin/env bash
# opera-pinboards: every offline suite, on the node first on PATH (CI: Node 22 from setup-node).
#   cli-stub.mjs     every verb against a stub Pinboards API, a stub opera-bookmarks and a stub
#                    converter: idempotency, backups 0600, rollback, redaction on every path
#   guard-cases.js   golden PreToolUse allow/deny cases (fixtures/guard-cases.tsv)
#   settings-doc.js  README settings table matches config.schema.json (--check)
#   live.mjs         opt-in (OPERA_PINBOARDS_LIVE=1): one throwaway board on the real service
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$here/../scripts/opera-pinboards"
rc=0
node "$here/cli-stub.mjs" "$bin" || rc=1
node "$here/guard-cases.js" || rc=1
node "$here/../scripts/settings-doc.js" --check || rc=1
node "$here/live.mjs" "$bin" || rc=1
exit "$rc"
