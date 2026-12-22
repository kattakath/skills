#!/usr/bin/env bash
# Golden cases for scripts/opera-focus-guard.js through its real stdin entry, plus a check
# that hooks.json's matcher selects exactly the opera server's two focus tools.
# shellcheck disable=SC2015
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
guard="$here/../scripts/opera-focus-guard.js"
hooks="$here/../hooks/hooks.json"
fail=0
n=0
P=mcp__plugin_page-tools_opera__

case_() { # want name input-json
  local want="$1" name="$2" input="$3" out err rc
  n=$((n + 1))
  err="$(mktemp)"
  set +e
  out="$(printf '%s' "$input" | node "$guard" 2>"$err")"
  rc=$?
  set -e
  local got=allow
  [[ $rc -eq 2 ]] && got=deny
  [[ $rc -ne 0 && $rc -ne 2 ]] && got="exit $rc"
  local quiet=1
  if [[ $got == deny ]]; then grep -q '^page-tools opera guard: ' "$err" || quiet=0; else [[ -s "$err" ]] && quiet=0; fi
  [[ -n "$out" ]] && quiet=0
  if [[ $got != "$want" || $quiet -ne 1 ]]; then
    echo "FAIL $name: want $want, got $got; stderr=$(cat "$err")"
    fail=1
  fi
}

case_ deny  "new_page, no background (upstream default: foreground)" "{\"tool_name\":\"${P}new_page\",\"tool_input\":{\"url\":\"https://a.example.invalid/\"}}"
case_ deny  "new_page, background false"                            "{\"tool_name\":\"${P}new_page\",\"tool_input\":{\"url\":\"https://a.example.invalid/\",\"background\":false}}"
case_ deny  "new_page, background \"true\" (a string is not true)"  "{\"tool_name\":\"${P}new_page\",\"tool_input\":{\"url\":\"https://a.example.invalid/\",\"background\":\"true\"}}"
case_ allow "new_page, background true"                             "{\"tool_name\":\"${P}new_page\",\"tool_input\":{\"url\":\"https://a.example.invalid/\",\"background\":true}}"
case_ allow "new_page, background true, isolatedContext"            "{\"tool_name\":\"${P}new_page\",\"tool_input\":{\"url\":\"https://a.example.invalid/\",\"background\":true,\"isolatedContext\":\"x\"}}"
case_ deny  "select_page, bringToFront true"                        "{\"tool_name\":\"${P}select_page\",\"tool_input\":{\"pageId\":3,\"bringToFront\":true}}"
case_ allow "select_page, no bringToFront"                          "{\"tool_name\":\"${P}select_page\",\"tool_input\":{\"pageId\":3}}"
case_ allow "select_page, bringToFront false"                       "{\"tool_name\":\"${P}select_page\",\"tool_input\":{\"pageId\":3,\"bringToFront\":false}}"
case_ allow "another tool (click) passes"                           "{\"tool_name\":\"${P}click\",\"tool_input\":{\"pageId\":3,\"uid\":\"1_2\"}}"
case_ deny  "unreadable input fails closed"                         "not json"

# The matcher: the opera server's new_page/select_page, nothing else.
node - "$hooks" <<'JS' || fail=1
const [file] = process.argv.slice(2);
const m = require(file).hooks.PreToolUse[0].matcher;
const re = new RegExp(`^(?:${m})$`);
const want = {
  "mcp__plugin_page-tools_opera__new_page": true,
  "mcp__plugin_page-tools_opera__select_page": true,
  "mcp__plugin_page-tools_opera__click": false,
  "mcp__plugin_page-tools_chrome-devtools__new_page": false,
  "mcp__claude_ai_Opera__go-to-page": false,
};
let bad = 0;
for (const [t, w] of Object.entries(want)) if (re.test(t) !== w) { console.log(`FAIL matcher: ${t} should ${w ? "" : "not "}match`); bad = 1; }
process.exit(bad);
JS
n=$((n + 1))

[[ $fail -eq 0 ]] && echo "$n/$n page-tools opera guard cases pass" || exit 1
