// hooks.json matcher cases: the LIVE hook must fire on the tools mac-send-guard.js judges.
//
// guard-cases.sh feeds the guard directly, so it passes even when Claude Code never calls
// the guard. That is how `Bash|app_type|request_access` shipped: under the documented
// matcher rule (https://code.claude.com/docs/en/hooks § Matcher patterns) a value made only
// of letters, digits, `_`, `-`, spaces, `,` and `|` is an EXACT-name list, and the tools
// are named `mcp__<server>__app_type`, so the guard never ran on them. Any other character
// makes the value an UNANCHORED JavaScript regex, hence the ^...$ in the fix. This file
// evaluates the matcher by that rule, against the real tool names.
//
// Run: node plugins/mac-app-send/tests/matcher-cases.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const hooks = JSON.parse(readFileSync(join(here, "..", "hooks", "hooks.json"), "utf8"));

/** Claude Code's documented matcher semantics. */
function matches(matcher, tool) {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) {
    return matcher.split(/[|,]/).map((s) => s.trim()).includes(tool);
  }
  return new RegExp(matcher).test(tool);
}

const entries = hooks.hooks.PreToolUse.filter((e) =>
  e.hooks.some((h) => /mac-send-guard\.js/.test(h.command)),
);
const fire = (tool) => entries.some((e) => matches(e.matcher, tool));

const must = [
  "Bash",
  "mcp__computer-use__app_type", // the desktop app's computer-use server
  "mcp__computer-use__request_access",
  "mcp__remote-devices__computer_app_type", // a cloud session linked to the Mac
  "mcp__remote-devices__computer_request_access",
];
const mustNot = ["BashOutput", "Monitor", "mcp__computer-use__app_click", "mcp__x__app_type_extra", "app_type", "Write"];

let pass = 0;
let fail = 0;
const check = (ok, label) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};
check(entries.length === 1, "exactly one PreToolUse entry runs the guard");
for (const t of must) check(fire(t), `fires on ${t}`);
for (const t of mustNot) check(!fire(t), `quiet on ${t}`);
check(!matches("Bash|app_type|request_access", "mcp__computer-use__app_type"), "rule: a plain |-list is exact-name (the old bug)");
console.log(`matcher-cases: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
