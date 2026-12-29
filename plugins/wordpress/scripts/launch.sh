#!/bin/sh
# Plugin MCP launcher: start the MCP server the operator NAMED, never a built-in default.
# ONE FILE, SHARED BY COPY: rag and wordpress ship it byte-identical, and
# scripts/check-shared-code.py (validate's `shared-code parity` step) pins the copies. The
# per-plugin facts live next to it in launcher.env: NAME, KIND, SETTING_VAR (the variable
# .mcp.json fills from the `launcher` setting), FALLBACK_VAR, and NEEDS (what the command must
# start). The setting wins, the fallback env var is next, neither fails loud. This marketplace
# ships no binary, so a default would only work on one fleet.
set -eu
# shellcheck source=/dev/null # per-plugin data file, next to this script
. "$(dirname "$0")/launcher.env"
for v in "$SETTING_VAR" "$FALLBACK_VAR"; do
  case $v in
    '' | [!A-Z_]* | *[!A-Z0-9_]*) printf '%s: launcher.env names a bad variable: %s\n' "$NAME" "$v" >&2; exit 64 ;;
  esac
done
eval "cmd=\${$SETTING_VAR:-\${$FALLBACK_VAR:-}}"
if [ -z "$cmd" ]; then
  printf '%s: no %s MCP launcher. Set the launcher setting (/plugin configure %s) or export %s. It must start %s.\n' \
    "$NAME" "$KIND" "$NAME" "$FALLBACK_VAR" "$NEEDS" >&2
  exit 1
fi
unset "$SETTING_VAR"
set -f
# shellcheck disable=SC2086 # word-splitting the launcher string is the documented contract
exec $cmd "$@"
