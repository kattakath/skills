#!/usr/bin/env node
// Golden cases for scripts/guard.js through the real hook entry (stdin JSON -> exit + stderr):
// the table in fixtures/guard-cases.tsv, then the PostToolUse recorder end to end.
"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const GUARD = path.join(__dirname, "..", "scripts", "guard.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ob-guard-"));
const env = {
  PATH: process.env.PATH,
  HOME: path.join(tmp, "home"),
  XDG_CONFIG_HOME: path.join(tmp, "config"),
  XDG_STATE_HOME: path.join(tmp, "state"),
  CLAUDE_PLUGIN_DATA: path.join(tmp, "data"),
};
const sessions = path.join(env.CLAUDE_PLUGIN_DATA, "sessions");

/** @param {string} mode @param {object} input @param {Record<string,string>} [extra] */
function run(mode, input, extra = {}) {
  const r = spawnSync(process.execPath, [GUARD, mode], { input: JSON.stringify(input), encoding: "utf8", env: { ...env, ...extra } });
  return { got: r.status === 2 ? "deny" : r.status === 0 ? "allow" : `exit ${r.status}`, r };
}

let fail = 0;
let n = 0;
/** @param {string} name @param {string} want @param {ReturnType<typeof run>} res */
function expect(name, want, { got, r }) {
  n++;
  const quiet = got === "deny" ? /^opera-bookmarks guard: /.test(r.stderr) && r.stdout === "" : r.stderr === "" && r.stdout === "";
  if (got !== want || !quiet) {
    fail++;
    console.log(`FAIL ${name}: want ${want}, got ${got}; stderr=${JSON.stringify(r.stderr)}`);
  }
}

let i = 0;
for (const line of fs.readFileSync(path.join(__dirname, "fixtures", "guard-cases.tsv"), "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [want, name, tool, input, state] = line.split("\t");
  const sid = `case${++i}`;
  fs.rmSync(sessions, { recursive: true, force: true });
  if (state && state !== "-") {
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(path.join(sessions, `${sid}.json`), state);
  }
  expect(name, want, run("pre", { session_id: sid, tool_name: tool, tool_input: JSON.parse(input) }));
}

// The recorder: a --json preview makes the same rm / dedupe pass in the same session only.
fs.rmSync(sessions, { recursive: true, force: true });
const rm6 = { tool_name: "Bash", tool_input: { command: "opera-bookmarks rm 31 32 33 34 35 36" } };
expect("post: rm of 6 denied before preview", "deny", run("pre", { session_id: "s1", ...rm6 }));
const lsOut = JSON.stringify([31, 32, 33, 34, 35, 36].map((id) => ({ id: String(id), parentId: "1", title: "T", url: "https://x.example.invalid/" })));
expect("post: recorder is silent", "allow", run("post", { session_id: "s1", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls bar --json" }, tool_response: { stdout: lsOut, stderr: "" } }));
expect("post: rm of 6 allowed after preview", "allow", run("pre", { session_id: "s1", ...rm6 }));
expect("post: other session still denied", "deny", run("pre", { session_id: "s2", ...rm6 }));
const dd = { groups: [[{ id: "40", url: "https://a.example.invalid/" }, { id: "41", url: "https://a.example.invalid/" }]], extras: 1 };
run("post", { session_id: "s3", tool_name: "Bash", tool_input: { command: "opera-bookmarks dedupe bar --json" }, tool_response: { stdout: JSON.stringify(dd) } });
expect("post: dedupe bar --apply after its preview", "allow", run("pre", { session_id: "s3", tool_name: "Bash", tool_input: { command: "opera-bookmarks dedupe bar --apply" } }));
run("post", { session_id: "s6", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls 21 --json | jq -r '[.[].id] | join(\" \")'" }, tool_response: { stdout: "31 32 33 34 35 36\n" } });
expect("post: ids shown through jq count as previewed", "allow", run("pre", { session_id: "s6", ...rm6 }));
// A lone id is itself valid JSON (a number, or a "string" from jq without -r): the scalar
// must still count as shown, not be walked for `.id` fields and dropped.
const rm6b = { tool_name: "Bash", tool_input: { command: "opera-bookmarks rm 31 32 33 34 35 1001" } };
run("post", { session_id: "s8", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls 21 --json | jq -r '.[].id'" }, tool_response: { stdout: "31\n32\n33\n34\n35\n" } });
run("post", { session_id: "s8", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls 21 --json | jq -r '.[] | select(.id==\"1001\") | .id'" }, tool_response: { stdout: "1001\n" } });
expect("post: a single bare id printed alone counts as previewed", "allow", run("pre", { session_id: "s8", ...rm6b }));
run("post", { session_id: "s9", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls 21 --json | jq -r '.[].id'" }, tool_response: { stdout: "31\n32\n33\n34\n35\n" } });
run("post", { session_id: "s9", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls 21 --json | jq '.[5].id'" }, tool_response: { stdout: "\"1001\"\n" } });
expect("post: a single quoted id printed alone counts as previewed", "allow", run("pre", { session_id: "s9", ...rm6b }));
run("post", { session_id: "s7", tool_name: "Bash", tool_input: { command: "opera-bookmarks dedupe bar --json | jq .extras" }, tool_response: { stdout: "1\n" } });
expect("post: a jq-summarised dedupe preview does not unlock --apply", "deny", run("pre", { session_id: "s7", tool_name: "Bash", tool_input: { command: "opera-bookmarks dedupe bar --apply" } }));
expect("post: non-JSON stdout is silent", "allow", run("post", { session_id: "s4", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls bar --json" }, tool_response: { stdout: "oops" } }));
expect("post: two CLI runs on one line record nothing", "deny", (run("post", { session_id: "s5", tool_name: "Bash", tool_input: { command: "opera-bookmarks ls bar --json; opera-bookmarks ls 2 --json" }, tool_response: { stdout: lsOut } }), run("pre", { session_id: "s5", ...rm6 })));

// Settings: guard.enable=false lets everything through; a lower threshold gates smaller rms.
expect("config: guard off", "allow", run("pre", { session_id: "x", tool_name: "Bash", tool_input: { command: "opera-bookmarks dedupe --apply" } }, { OPERA_BOOKMARKS_GUARD_ENABLE: "false" }));
expect("config: threshold 2", "deny", run("pre", { session_id: "x", tool_name: "Bash", tool_input: { command: "opera-bookmarks rm 1 2 3" } }, { OPERA_BOOKMARKS_PREVIEW_THRESHOLD: "2" }));
expect("config: bad threshold falls back to 5", "allow", run("pre", { session_id: "x", tool_name: "Bash", tool_input: { command: "opera-bookmarks rm 1 2 3" } }, { OPERA_BOOKMARKS_PREVIEW_THRESHOLD: "many" }));
expect("garbage input passes", "allow", (() => {
  const r = spawnSync(process.execPath, [GUARD, "pre"], { input: "not json", encoding: "utf8", env });
  return { got: r.status === 0 ? "allow" : `exit ${r.status}`, r };
})());

console.log(`${n - fail}/${n} opera-bookmarks guard cases pass`);
process.exit(fail ? 1 : 0);
