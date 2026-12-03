// Case suite for scripts/disk-cleanup-guard.js and scripts/disk-cleanup-plan.js.
//
// Every guard case exits 0 (a match ASKS, never blocks), so each is classified from stdout:
//   ask   — hook JSON with permissionDecision "ask" and a one-line reason
//   allow — empty stdout and empty stderr
//   bind  — hook JSON with updatedInput and NO permissionDecision
// Both halves are asserted: must-ASK (a rule that stopped matching is a silent regression)
// and must-ALLOW (an over-broad rule trains the operator to click through). The plan and the
// report are synthetic fixtures under a temp XDG_STATE_HOME; no real path is read.
//
// Run:  node --test plugins/disk-cleanup/tests/guard.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const GUARD = path.join(__dirname, "..", "scripts", "disk-cleanup-guard.js");
const PLAN = path.join(__dirname, "..", "scripts", "disk-cleanup-plan.js");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "disk-cleanup-state-"));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "disk-cleanup-home-"));
const SID = "sess-1";
const env = { ...process.env, XDG_STATE_HOME: STATE, HOME };

// A synthetic disk-report --json: paths are $HOME-relative, as the tool prints them.
const report = {
  items: [
    { path: "~/Library/Caches/app one", size: 3e9, reclaim: 3e9, risk: "safe", category: "cache",
      cleaner: `trash '${HOME}/Library/Caches/app one'`, cleaner_null: null },
    { path: "~/.cache/uv", size: 2e9, reclaim: 2e9, risk: "safe", category: "cache",
      cleaner: "uv cache prune", cleaner_null: null },
    { path: "~/.colima", size: 9e9, reclaim: 4e9, risk: "ask", category: "container images",
      cleaner: "docker system prune -f && colima ssh -- sudo fstrim -av", cleaner_null: null },
    { path: "/nix/store", size: 9e10, reclaim: 5e9, risk: "safe", category: "Nix store",
      cleaner: "nh clean all --keep 3 --keep-since 3d", cleaner_null: null },
    { path: "~/Downloads", size: 4e9, reclaim: 4e9, risk: "ask", category: "user data",
      cleaner: `trash '${HOME}/Downloads'`, cleaner_null: null },
    { path: "~/Documents", size: 5e10, reclaim: 0, risk: "keep", category: "user data",
      cleaner: null, cleaner_null: "keep: never offered" },
    { path: "~/Client", size: 2e9, reclaim: 0, risk: "keep", category: "client data",
      cleaner: null, cleaner_null: "keep: never offered" },
  ],
};
const reportFile = path.join(STATE, "report.json");
fs.writeFileSync(reportFile, JSON.stringify(report));

function plan(...args) {
  return spawnSync(process.execPath, [PLAN, ...args], { env, encoding: "utf8" });
}

function guard(command, { sid = SID, cwd = HOME, tool = "Bash" } = {}) {
  const res = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name: tool, session_id: sid, cwd, tool_input: { command } }),
    env,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `guard exited ${res.status}: ${res.stderr}`);
  if (res.stdout === "") {
    assert.equal(res.stderr, "");
    return { kind: "allow" };
  }
  const h = JSON.parse(res.stdout).hookSpecificOutput;
  assert.equal(h.hookEventName, "PreToolUse");
  if (h.updatedInput) {
    assert.equal(h.permissionDecision, undefined, "binding must not decide permission");
    return { kind: "bind", command: h.updatedInput.command };
  }
  assert.equal(h.permissionDecision, "ask");
  assert.ok(!/[\r\n]/.test(h.permissionDecisionReason), "reason is one line");
  return { kind: "ask", reason: h.permissionDecisionReason };
}

test("inactive without a plan for this session: every removal allowed", () => {
  assert.equal(guard(`rm -rf ${HOME}/Documents`).kind, "allow");
  assert.equal(guard("docker system prune -a --volumes").kind, "allow");
});

test("session binding: --session is appended, nothing else changes", () => {
  const r = guard(`node /x/scripts/disk-cleanup-plan.js save --report ${reportFile}`);
  assert.equal(r.kind, "bind");
  assert.equal(r.command, `node /x/scripts/disk-cleanup-plan.js save --report ${reportFile} --session ${SID}`);
  assert.equal(guard("node /x/disk-cleanup-plan.js show --session other").kind, "allow", "already named");
  assert.equal(guard("grep -n 'disk-cleanup-plan save' README.md").kind, "allow", "mentioned as data");
  assert.equal(guard("node /x/disk-cleanup-plan.js save --report r.json", { sid: "bad id!" }).kind, "allow");
});

test("plan script: refuses without a session, refuses an old report", () => {
  assert.equal(plan("save", "--report", reportFile).status, 2);
  const old = path.join(STATE, "old.json");
  fs.writeFileSync(old, JSON.stringify({ items: [{ path: "~/x", risk: "safe" }] }));
  assert.equal(plan("save", "--report", old, "--session", "o").status, 3);
  const red = path.join(STATE, "red.json");
  fs.writeFileSync(red, JSON.stringify({ items: [{ path: "<user data #1>", risk: "ask", cleaner: null }] }));
  assert.equal(plan("save", "--report", red, "--session", "o").status, 2);
});

test("plan script: save, approve (KEEP and null-cleaner refused)", () => {
  const s = plan("save", "--report", reportFile, "--session", SID);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(plan("approve", "--items", "6", "--session", SID).status, 2, "KEEP is never approved");
  const a = plan("approve", "--items", "1,2,4,5", "--session", SID);
  assert.equal(a.status, 0, a.stderr);
  const p = JSON.parse(fs.readFileSync(path.join(STATE, "disk-cleanup", `plan-${SID}.json`), "utf8"));
  assert.deepEqual(p.approved, [1, 2, 4, 5]);
  assert.deepEqual(p.keep, [path.join(HOME, "Documents"), path.join(HOME, "Client")]);
});

test("must ALLOW: approved cleaners, removals inside approved items, reads", () => {
  assert.equal(guard(`trash '${HOME}/Library/Caches/app one'`).kind, "allow");
  assert.equal(guard("uv cache prune").kind, "allow");
  assert.equal(guard(`rm -rf "${HOME}/Downloads/old.iso"`).kind, "allow", "inside an approved item");
  assert.equal(guard("cd ~/Downloads && trash big.dmg").kind, "allow", "relative to cwd is resolved");
  assert.equal(guard("ls -la ~/Documents").kind, "allow");
  assert.equal(guard("grep -rn 'rm -rf' scripts/").kind, "allow", "words as data");
  assert.equal(guard("echo trash it later").kind, "allow");
  assert.equal(guard("rm /tmp/x.json").kind, "allow", "a non-recursive rm outside KEEP");
  assert.equal(guard("docker system df").kind, "allow", "a read is not the cleaner");
  assert.equal(guard("find ~/Downloads -name '*.dmg' -print").kind, "allow");
});

test("must ASK: KEEP, outside the plan, unresolvable, unapproved cleaner", () => {
  assert.match(guard(`rm -rf ${HOME}/Documents/old`).reason, /KEEP/);
  assert.match(guard("trash ~/Client/report.pdf").reason, /KEEP/);
  assert.match(guard("rm ~/Documents/a.txt").reason, /KEEP/, "even non-recursive");
  assert.match(guard("rm -rf ~").reason, /KEEP/, "an ancestor of KEEP");
  assert.match(guard("rm -rf ~/Library/Caches").reason, /outside every item approved for removal/, "the parent of an approved item");
  assert.match(guard("rmdir ~/somewhere").reason, /outside/);
  assert.match(guard("srm -r ~/old").reason, /outside/);
  assert.match(guard("find ~/Projects -name node_modules -delete").reason, /outside/);
  assert.match(guard("find ~/Projects -type f -exec rm {} +").reason, /outside/);
  assert.match(guard('rm -rf "$HOME/x"').reason, /cannot be resolved/);
  assert.match(guard("rm -rf ~/Downloads/*").reason, /cannot be resolved/);
  assert.match(guard("ls ~/Downloads | xargs rm").reason, /stdin/);
  assert.match(guard("ls | xargs -n 1 rm").reason, /stdin/, "a flag value before the remover");
  assert.match(guard("ls | xargs -I{} trash {}").reason, /stdin/);
  assert.match(guard("rm -rf ~/.cache/uv/x").reason, /outside/, "approving `uv cache prune` is not approving rm there");
  assert.match(guard("sudo rm -rf /nix/store/abc-foo").reason, /outside/, "nor is the Nix store's nh command");
  assert.match(guard("docker system prune -f").reason, /not an approved/, "item 3 (ASK) not approved");
  assert.match(guard("nh clean all --keep 1").reason, /not an approved/);
  assert.match(guard("sudo rm -rf /nix/var").reason, /outside/, "under sudo");
  assert.match(guard("bash -c 'rm -rf ~/Documents'").reason, /KEEP/, "inside bash -c");
  assert.match(guard("echo $(rm -rf ~/Documents)").reason, /KEEP/, "inside $( )");
  assert.match(guard("uv cache prune; rm -rf ~/Movies").reason, /outside/, "second command of a list");
  assert.match(guard('cd "$D" && rm -rf old').reason, /cannot be resolved/, "relative to an unknown cd");
  assert.match(guard('cd "$D" && rm -rf ~/Documents').reason, /KEEP/, "absolute after an unknown cd");
});

test("halt: every removal and cleaner asks; end: the guard goes quiet", () => {
  assert.equal(plan("halt", "--session", SID).status, 0);
  assert.match(guard("uv cache prune").reason, /halted/);
  assert.match(guard(`rm -rf "${HOME}/Downloads/old.iso"`).reason, /halted/);
  assert.equal(plan("approve", "--items", "1", "--session", SID).status, 2, "no approvals after a halt");
  assert.equal(plan("end", "--session", SID).status, 0);
  assert.equal(guard("rm -rf ~/Documents/old").kind, "allow");
});

test("never throws: garbage stdin, other tools, deep nesting", () => {
  for (const input of ["", "not json", "{}", '{"tool_name":"Bash"}']) {
    const r = spawnSync(process.execPath, [GUARD], { input, env, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  assert.equal(guard("rm -rf ~", { tool: "Write" }).kind, "allow");
  plan("save", "--report", reportFile, "--session", "deep");
  const deep = "$(".repeat(40) + "rm -rf ~/Documents" + ")".repeat(40);
  assert.equal(guard(deep, { sid: "deep" }).kind, "ask", "too deep to parse asks when it names a removal");
  fs.writeFileSync(path.join(STATE, "disk-cleanup", "plan-bad.json"), "{nope");
  assert.match(guard("rm -rf ~/x", { sid: "bad" }).reason, /unreadable/);
});
