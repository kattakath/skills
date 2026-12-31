#!/usr/bin/env node
// Golden cases for scripts/guard.js through the real hook entry (stdin JSON -> exit, stdout,
// stderr): the table in fixtures/guard-cases.tsv, then config-driven and robustness cases.
// Hermetic (R9): HOME and XDG_CONFIG_HOME are fresh temp dirs and no TORRENT_OPS_* is inherited.
"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const GUARD = path.join(__dirname, "..", "scripts", "guard.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "to-guard-"));
const HOME = path.join(tmp, "home");
fs.mkdirSync(HOME, { recursive: true });
/** @type {Record<string, string>} */
const env = { PATH: process.env.PATH || "/usr/bin:/bin", HOME, XDG_CONFIG_HOME: path.join(tmp, "config") };

/** @param {string} raw @param {Record<string, string>} [extra] */
function runRaw(raw, extra = {}) {
  const r = spawnSync(process.execPath, [GUARD], { input: raw, encoding: "utf8", env: { ...env, ...extra } });
  /** @type {string} */
  let got = `exit ${r.status}`;
  if (r.status === 2 && /^torrent-ops guard: /.test(r.stderr) && r.stdout === "") got = "deny";
  else if (r.status === 0 && r.stdout === "" && r.stderr === "") got = "allow";
  else if (r.status === 0 && r.stderr === "") {
    try {
      const o = JSON.parse(r.stdout);
      const h = o.hookSpecificOutput || {};
      if (h.hookEventName === "PreToolUse" && h.permissionDecision === "ask" && typeof h.permissionDecisionReason === "string") got = "ask";
    } catch {
      /* not hook JSON: reported as exit 0 below */
    }
  }
  return { got, r };
}
/** @param {string} tool @param {object} input @param {Record<string, string>} [extra] */
const run = (tool, input, extra) => runRaw(JSON.stringify({ session_id: "s", cwd: tmp, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input }), extra);

let fail = 0;
let n = 0;
/** @type {string[]} */
const table = [];
/** @param {string} name @param {string} want @param {ReturnType<typeof run>} res @param {string} [shown] */
function expect(name, want, { got, r }, shown = "") {
  n++;
  table.push(`| ${want} | ${got === want ? "ok" : "FAIL"} | ${name} | ${shown.replace(/\|/g, "\\|").replace(/\n/g, "\\n")} |`);
  if (got !== want) {
    fail++;
    console.log(`FAIL ${name}: want ${want}, got ${got}; stdout=${JSON.stringify(r.stdout)} stderr=${JSON.stringify(r.stderr)}`);
  }
}

for (const line of fs.readFileSync(path.join(__dirname, "fixtures", "guard-cases.tsv"), "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [want, name, tool, input] = line.split("\t");
  const ti = JSON.parse(input.split("@HOME@").join(HOME));
  expect(name, want, run(tool, ti), `${tool} ${ti.command ?? ti.file_path}`);
}

// Config drives the targets (R2, R8): the ports come from the configured URLs, the ini path
// from qbittorrent.ini (env, then the config file, then the schema default).
const q18 = { TORRENT_OPS_QBT_URL: "http://127.0.0.1:18080" };
expect("config: qBittorrent on 18080 denies 18080", "deny", run("Bash", { command: "curl 127.0.0.1:18080/api/v2/app/version" }, q18));
expect("config: qBittorrent on 18080 lets 8080 through", "allow", run("Bash", { command: "curl 127.0.0.1:8080/x" }, q18));
expect("config: Prowlarr on [::1]:19696", "deny", run("Bash", { command: "curl localhost:19696/api/v1/search" }, { TORRENT_OPS_PROWLARR_URL: "http://[::1]:19696" }));
const ini = path.join(tmp, "elsewhere", "q.ini");
expect("config: TORRENT_OPS_QBT_INI absolute, Write denied", "deny", run("Write", { file_path: ini, content: "x" }, { TORRENT_OPS_QBT_INI: ini }));
expect("config: TORRENT_OPS_QBT_INI moves the target off the default", "allow", run("Write", { file_path: path.join(HOME, ".config/qBittorrent/qBittorrent.ini"), content: "x" }, { TORRENT_OPS_QBT_INI: ini }));
expect("config: TORRENT_OPS_QBT_INI with ~/ is expanded", "deny", run("Bash", { command: `echo x > ${HOME}/custom.ini` }, { TORRENT_OPS_QBT_INI: "~/custom.ini" }));
fs.mkdirSync(path.join(tmp, "config", "torrent-ops"), { recursive: true });
fs.writeFileSync(path.join(tmp, "config", "torrent-ops", "config.json"), JSON.stringify({ qbittorrent: { url: "http://127.0.0.1:28080" } }));
expect("config: the config file sets the qBittorrent port", "deny", run("Bash", { command: "curl 127.0.0.1:28080/api/v2/app/version" }));
fs.rmSync(path.join(tmp, "config", "torrent-ops"), { recursive: true, force: true });

// Never echo the command back (it may carry a key).
{
  const res = run("Bash", { command: "curl 'http://127.0.0.1:9696/api/v1/search?apikey=SEKRET123&query=x'" });
  expect("no echo: deny reason omits the command", "deny", res);
  if (/SEKRET123/.test(res.r.stderr + res.r.stdout)) {
    fail++;
    console.log("FAIL no echo: the key reached the output");
  }
  const ask = run("Bash", { command: "torrent-ops remove abcd1234 # SEKRET123" });
  expect("no echo: ask reason omits the command", "ask", ask);
  if (/SEKRET123/.test(ask.r.stderr + ask.r.stdout)) {
    fail++;
    console.log("FAIL no echo: the ask reason echoed the command");
  }
}

// Reasons name the rule and the CLI verb to use instead.
{
  const r1 = run("Bash", { command: "curl 127.0.0.1:9696/api/v1/search" }).r.stderr;
  const r2 = run("Bash", { command: "curl 127.0.0.1:8080/api/v2/torrents/info" }).r.stderr;
  const r4 = run("Write", { file_path: path.join(HOME, ".config/qBittorrent/qBittorrent.ini"), content: "x" }).r.stderr;
  for (const [name, text, re] of /** @type {[string, string, RegExp][]} */ ([
    ["reason: Prowlarr points to search", r1, /`torrent-ops search`/],
    ["reason: qBittorrent points to the verbs", r2, /`torrent-ops (status|list)/],
    ["reason: ini points to doctor", r4, /`torrent-ops doctor`/],
  ])) {
    n++;
    if (!re.test(text)) {
      fail++;
      console.log(`FAIL ${name}: ${JSON.stringify(text)}`);
    }
  }
}

// Unparseable or unexpected input fails open, silently (a lane-keeper, not a sandbox).
expect("input: not JSON", "allow", runRaw("not json"));
expect("input: empty", "allow", runRaw(""));
expect("input: JSON null", "allow", runRaw("null"));
expect("input: Bash without a command", "allow", run("Bash", {}));
expect("input: command not a string", "allow", run("Bash", { command: 42 }));
expect("input: Write without a file_path", "allow", run("Write", { content: "x" }));
// A configured URL that does not parse drops that target only; the other rules still hold.
expect("input: unparseable qBittorrent URL drops its target", "allow", run("Bash", { command: "curl 127.0.0.1:8080/x" }, { TORRENT_OPS_QBT_URL: "::not a url::" }));
expect("input: unparseable qBittorrent URL keeps Prowlarr", "deny", run("Bash", { command: "curl 127.0.0.1:9696/x" }, { TORRENT_OPS_QBT_URL: "::not a url::" }));
// Hostile sizes stay linear: a 100k-character word must not take the hook near its 10 s timeout.
for (const [name, command] of [
  ["size: long dotted host", `curl ${"a.".repeat(50000)}x`],
  ["size: long host and port", `curl ${"a".repeat(100000)}:${"1".repeat(50000)}!`],
  ["size: long /dev/tcp-like word", `/dev/tcp/${"a".repeat(100000)}`],
]) {
  const t0 = Date.now();
  expect(name, "allow", run("Bash", { command }));
  const ms = Date.now() - t0;
  n++;
  if (ms > 2000) {
    fail++;
    console.log(`FAIL ${name}: took ${ms} ms`);
  }
}

// Nesting past the depth cap (8) denies rather than going unchecked; shallow nesting passes.
expect("depth: nine evals deny at the cap", "deny", run("Bash", { command: `${"eval ".repeat(9)}true` }));
expect("depth: three evals of a harmless command pass", "allow", run("Bash", { command: `${"eval ".repeat(3)}true` }));
expect("depth: unquoted bash -c chain stays bounded", "allow", run("Bash", { command: `${"bash -c ".repeat(40)}true` }));

if (process.argv.includes("--table")) console.log(["| want | result | case | input |", "|---|---|---|---|", ...table].join("\n"));
console.log(`${n - fail}/${n} torrent-ops guard cases pass`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
