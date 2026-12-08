#!/usr/bin/env bash
# totp: the guard case table and the sh entry cases.
set -uo pipefail
here=$(dirname "$0")
rc=0
node "$here/guard-cases.js" || rc=1
bash "$here/entry-cases.sh" || rc=1
exit "$rc"
