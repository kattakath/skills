#!/usr/bin/env node
// Golden cases for scripts/guard.js through the real hook entry (stdin JSON -> exit + stderr):
// the table in fixtures/guard-cases.tsv, then the settings that change what it denies.
"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const GUARD = path.join(__dirname, "..", "scripts", "guard.js");
// XDG_STATE_HOME=/STATE puts the default backups dir and audit log under a fixed fake path.
const env = { PATH: process.env.PATH, HOME: "/HOME", XDG_CONFIG_HOME: "/nonexistent-config", XDG_STATE_HOME: "/STATE" };

/** @param {object} input @param {Record<string,string>} [extra] */
function run(input, extra = {}) {
  const r = spawnSync(process.execPath, [GUARD, "pre"], { input: JSON.stringify(input), encoding: "utf8", env: { ...env, ...extra } });
  return { got: r.status === 2 ? "deny" : r.status === 0 ? "allow" : `exit ${r.status}`, r };
}

let fail = 0;
let n = 0;
/** @param {string} name @param {string} want @param {ReturnType<typeof run>} res */
function expect(name, want, { got, r }) {
  n++;
  const quiet = got === "deny" ? /^opera-pinboards guard: /.test(r.stderr) && r.stdout === "" : r.stderr === "" && r.stdout === "";
  if (got !== want || !quiet) {
    fail++;
    console.log(`FAIL ${name}: want ${want}, got ${got}; stderr=${JSON.stringify(r.stderr)}`);
  }
}

for (const line of fs.readFileSync(path.join(__dirname, "fixtures", "guard-cases.tsv"), "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [want, name, tool, input] = line.split("\t");
  expect(name, want, run({ session_id: "s", tool_name: tool, tool_input: JSON.parse(input) }));
}

const curl = { tool_name: "Bash", tool_input: { command: "curl https://pinboard.opera-api.com/v1/boards/x" } };
expect("config: guard off", "allow", run(curl, { OPERA_PINBOARDS_GUARD_ENABLE: "false" }));
expect("config: a custom api.base host is guarded too", "deny", run({ tool_name: "Bash", tool_input: { command: "curl https://pinboards.example.invalid/v1/items" } }, { OPERA_PINBOARDS_API: "https://pinboards.example.invalid/v1" }));
expect("garbage input passes", "allow", (() => {
  const r = spawnSync(process.execPath, [GUARD, "pre"], { input: "not json", encoding: "utf8", env });
  return { got: r.status === 0 ? "allow" : `exit ${r.status}`, r };
})());

console.log(`${n - fail}/${n} opera-pinboards guard cases pass`);
process.exit(fail ? 1 : 0);
