// Cases for hooks/launch-guard.js. `claude` is the fixture stub (tests/fixtures/claude), so no
// session starts and `claude agents` returns the rows a case writes.
// Run: node --test plugins/project-sessions/tests/launch-guard.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const HOOK = path.join(__dirname, "..", "hooks", "launch-guard.js");
const { runsRunner } = require(HOOK);
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "launch-guard-test-")));
const REPO = path.join(TMP, "repo");
fs.mkdirSync(REPO);
execFileSync("git", ["init", "-q", REPO]);
execFileSync("git", ["-C", REPO, "remote", "add", "origin", "https://github.com/acme/widget.git"]);
const AGENTS = path.join(TMP, "agents.json");
const NAME = "github.com:acme/widget";
const MINE = "11111111-2222-3333-4444-555555555555";
const OTHER = "66666666-7777-8888-9999-000000000000";
const rows = (...r) => fs.writeFileSync(AGENTS, JSON.stringify(r.map(([sessionId, name, kind = "background"]) => ({ sessionId, kind, name, cwd: REPO, state: "working" }))));

/** @param {object} input @param {object} [env] */
function hook(input, env = {}) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: {
      ...process.env,
      PROJECT_SESSION_CLAUDE: path.join(__dirname, "fixtures", "claude"),
      STUB_AGENTS: AGENTS,
      STUB_LOG: path.join(TMP, "stub.log"),
      STUB_SLEEP: "",
      PROJECT_SESSIONS_SANDBOX_ROOTS: "",
      PROJECT_SESSIONS_RUNNER: "run-",
      ...env,
    },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const bash = (command, session_id = MINE) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, session_id, cwd: REPO });
const asks = (r, why) => {
  assert.strictEqual(r.code, 0, why);
  const o = JSON.parse(r.out).hookSpecificOutput;
  assert.strictEqual(o.hookEventName, "PreToolUse", why);
  assert.strictEqual(o.permissionDecision, "ask", why);
  assert.ok(o.permissionDecisionReason.includes("`run-…`"), why);
  return o.permissionDecisionReason;
};
const silent = (r, why) => {
  assert.strictEqual(r.code, 0, why);
  assert.strictEqual(r.out, "", why);
  assert.strictEqual(r.err, "", why);
};

test("the confirmed project session passes (no decision)", () => {
  rows([MINE, NAME]);
  silent(hook(bash("run-widget --job j1 -p 'do it'")), "own project session");
});

test("a non-project session gets ask", () => {
  rows([MINE, NAME], [OTHER, "some-other-job"]);
  assert.match(asks(hook(bash("run-widget --job j1 -p x", OTHER)), "ad-hoc bg job"), /not this repo's project session/);
  rows([MINE, NAME, "interactive"]);
  asks(hook(bash("run-widget -p x")), "interactive row with the repo's name");
  asks(hook({ ...bash("run-widget -p x"), session_id: undefined }), "no session id");
});

test("a failed status check gets ask", () => {
  fs.writeFileSync(AGENTS, "not json");
  assert.match(asks(hook(bash("run-widget -p x")), "agents unparseable"), /check failed/);
  asks(hook(bash("run-widget -p x"), { PROJECT_SESSION_CLAUDE: "/nonexistent/claude" }), "no claude");
  asks(hook({ ...bash("run-widget -p x"), cwd: path.join(TMP, "no-such-dir") }), "cwd gone");
});

test("a timed-out status check gets ask", () => {
  rows([MINE, NAME]);
  const t0 = Date.now();
  const r = hook(bash("run-widget -p x"), { STUB_SLEEP: "3", PROJECT_SESSIONS_LAUNCH_GUARD_TIMEOUT_MS: "300" });
  assert.match(asks(r, "slow agents"), /timed out after 300 ms/);
  assert.ok(Date.now() - t0 < 2500, "bounded, not waiting on the stub");
});

test("a non-runner command is untouched", () => {
  rows([OTHER, "some-other-job"]);
  for (const c of ["ls -la", "grep run- log.txt", "echo 'run-widget -p'", "git log --grep=run-x", "rerun-widget", "my-run-widget -p"]) {
    silent(hook(bash(c, OTHER)), c);
  }
  silent(hook({ ...bash("x"), tool_name: "Write", tool_input: { file_path: "/tmp/run-x" } }), "not Bash");
  silent(hook(bash("run-widget -p x", OTHER), { PROJECT_SESSIONS_RUNNER: "" }), "runner unset: the hook does nothing");
  silent(hook(bash("run-widget -p x", OTHER), { PROJECT_SESSIONS_RUNNER: "run-$(id)" }), "runner invalid: does nothing");
  silent(hook("not json{"), "garbage stdin");
});

test("runner match: command positions, wrappers, assignments and paths", () => {
  for (const c of ["run-x", "  run-x -p", "cd /r && run-x --job a -p b", "a; run-x", "a | run-x", "(run-x)", "$(run-x)", "`run-x`", "env FOO=1 run-x", "FOO=1 BAR=2 run-x", "sudo -E run-x", "nohup run-x &", "/nix/store/abc/bin/run-x", "echo a\nrun-x"]) {
    assert.ok(runsRunner(c, "run-"), c);
  }
  for (const c of ["", "grep run- f", "echo run-x", "cat ./notes/run-x.md", "rerun-x", "x-run-y"]) {
    assert.ok(!runsRunner(c, "run-"), c);
  }
});

test("hooks.json: the guard is a PreToolUse Bash entry that guards a missing node", () => {
  const h = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8")).hooks;
  const cmds = h.PreToolUse.filter((e) => e.matcher === "Bash").flatMap((e) => e.hooks.map((x) => x.command)).filter((c) => c.includes("launch-guard.js"));
  assert.strictEqual(cmds.length, 1);
  assert.ok(cmds[0].startsWith("command -v node >/dev/null 2>&1 || exit 0; "));
});
