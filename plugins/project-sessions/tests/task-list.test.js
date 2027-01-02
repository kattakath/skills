// Cases for hooks/task-list.js and the conduct.md one-source rule. Synthetic fixtures only:
// no real transcript text enters this repo.
// Run: node --test plugins/project-sessions/tests/task-list.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const HOOK = path.join(ROOT, "hooks", "task-list.js");
const CONDUCT = path.join(ROOT, "conduct.md");
const tl = require(HOOK);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "task-list-test-"));
let n = 0;
const sid = () => `sess-${process.pid}-${++n}`;

/** Run the hook as Claude Code does: stdin JSON, argv event. */
function hook(event, input, env = {}) {
  const r = spawnSync(process.execPath, [HOOK, event], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    // The host's runner words are cleared, so a machine that sets them sees the same cases.
    env: { ...process.env, TMPDIR: TMP, XDG_STATE_HOME: path.join(TMP, "state"), CLAUDE_PLUGIN_DATA: "", PROJECT_SESSIONS_RUNNER: "", PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX: "", PROJECT_SESSIONS_SANDBOX_ROOTS: "", ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const ctx = (r) => (r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : "");
const silent = (r, why) => {
  assert.strictEqual(r.code, 0, why);
  assert.strictEqual(r.out, "", why);
  assert.strictEqual(r.err, "", why);
};

// ── transcript fixtures ───────────────────────────────────────────────────────────
const user = (text) => ({ type: "user", message: { role: "user", content: text } });
const toolResult = () => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] } });
const call = (name, input = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name, input }] } });
const say = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const boundary = () => ({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "manual" } });
function transcript(entries) {
  const f = path.join(TMP, `t-${++n}.jsonl`);
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return f;
}
const LEDGER = "/w/.claude/plans/2026-01-01-ledger.md";

// ── conduct.md: the one source ────────────────────────────────────────────────────

test("conduct.md carries every section a hook or the launch prompt reads", () => {
  for (const k of ["core", "task-list-ask", "plan-file", "stop-warn", "precompact", "project-session", "coordinator", "delegation", "hub"]) {
    assert.ok(tl.section(k).length > 40, k);
  }
  assert.throws(() => tl.section("no-such-section"));
});

test("drift: no sentence of conduct.md appears anywhere else in the repo", () => {
  const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: ROOT, encoding: "utf8" }).trim();
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8" })
    .split("\0")
    .filter((f) => f && ![CONDUCT, __filename].includes(path.resolve(repo, f)) && /\.(md|sh|js|json|txt|ya?ml)$|^[^.]*$/.test(path.basename(f)));
  const text = fs.readFileSync(CONDUCT, "utf8");
  const sentences = text
    .split(/^## /m)
    .slice(1)
    .flatMap((p) => p.slice(p.indexOf("\n") + 1).replace(/\s+/g, " ").split(/(?<=[.:])\s+/))
    .map((s) => s.trim())
    .filter((s) => s.length >= 40);
  assert.ok(sentences.length >= 10, "sentences extracted");
  // The pre-1.7 copies, retired into conduct.md; they must not creep back.
  const retired = ["track each step with **TaskCreate**", "TaskCreate per step, plus a one-line progress message"];
  const hits = [];
  for (const f of files) {
    let body;
    try {
      body = fs.readFileSync(path.join(repo, f), "utf8").replace(/\s+/g, " ");
    } catch {
      continue;
    }
    for (const s of [...sentences, ...retired]) if (body.includes(s)) hits.push(`${f}: ${s.slice(0, 60)}`);
  }
  assert.deepStrictEqual(hits, [], "stray copies of conduct.md text");
});

// ── P0: top-level sessions only ───────────────────────────────────────────────────

test("P0: a subagent (agent_id present) is silent on every event", () => {
  const base = { session_id: sid(), agent_id: "a123", agent_type: "Explore" };
  silent(hook("ups", { ...base, prompt: "show me the task list" }), "ups");
  silent(hook("post", { ...base, tool_name: "Write", tool_input: { file_path: LEDGER } }), "post");
  silent(hook("start", { ...base, source: "startup" }), "start");
  silent(hook("precompact", { ...base, trigger: "auto" }), "precompact");
  const f = transcript([user("go"), call("Write", { file_path: LEDGER }), say("done")]);
  silent(hook("stop", { ...base, transcript_path: f }), "stop");
});

test("P0: agent_type alone (a --agent main session) is top-level and fires", () => {
  const r = hook("ups", { session_id: sid(), agent_type: "security-reviewer", prompt: "show me the task list" });
  assert.match(ctx(r), /native Claude Code task panel/);
});

// ── #1 UserPromptSubmit ───────────────────────────────────────────────────────────

test("#1: a typed 'show me the task list' fires with the task-list-ask section", () => {
  const r = hook("ups", { session_id: sid(), prompt: "show me the task list" });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(ctx(r), `project-sessions: ${tl.section("task-list-ask")}`);
});

test("#1: the shapes the operator used fire (synthetic, same shapes)", () => {
  for (const p of ["show me the task list", "show me the task-list please", "Why is this not showing as a task list like before?", "open the task panel", "tasklist?"]) {
    assert.ok(tl.isTaskListAsk(p), p);
  }
});

test("#1: briefs, peer messages and reports that mention the list stay quiet", () => {
  const brief = "Track every step below in YOUR native task list and send one line per step. " + "x".repeat(300);
  for (const p of [
    brief,
    "<cross-session-message from=\"x\">show me the task list</cross-session-message>",
    "<task-notification><summary>keep the task list live</summary></task-notification>",
    "show me the tasks",
    "list the tasks you ran",
    "add a task list to the README",
    "build a task-list component for the app",
    "make the task panel collapsible",
    "From another session:\n<cross-session-message from=\"x\">show me the task list</cross-session-message>",
    "",
  ]) {
    assert.ok(!tl.isTaskListAsk(p), p.slice(0, 40));
  }
  silent(hook("ups", { session_id: sid(), prompt: brief }), "long brief");
  silent(hook("ups", { session_id: sid(), prompt: "what next?" }), "unrelated");
});

// ── #2 PostToolUse plan-file nudge ────────────────────────────────────────────────

test("#2: plan-file paths are matched, other files are not", () => {
  for (const p of [LEDGER, "/x/task3-ledger.md", "/x/FIRST-MESSAGE-repo-brief.md", "/r/.claude/plans/draft.md", "C:\\r\\.claude\\plans\\a.md"]) {
    assert.ok(tl.isPlanFile(p), p);
  }
  for (const p of ["/x/README.md", "/x/plans/a.md", "/x/claude/plans/a.md", "", null]) assert.ok(!tl.isPlanFile(p), String(p));
});

test("#2: a Bash redirect or tee to a plan file is a plan write", () => {
  // Synthetic, same shape as the incident ledger's creation (heredoc append through Bash).
  for (const c of [
    "cat >> ~/.claude/plans/2026-01-01-x-ledger.md <<'EOF'\n## step 1\nEOF",
    'echo "- done" >> "$HOME/.claude/plans/x-ledger.md"',
    "printf '%s\\n' a > /w/FIRST-MESSAGE-repo.md",
    "some-cmd | tee -a ~/.claude/plans/notes.md >/dev/null",
    "tee /tmp/run-ledger.txt < in",
    "cd /w && cat <<'EOF' > .claude/plans/draft.md\nx\nEOF",
  ]) {
    assert.ok(tl.bashWritesPlan(c), c.slice(0, 50));
  }
  for (const c of [
    "cat ~/.claude/plans/x-ledger.md",
    "grep -c ledger file.md > /tmp/count.txt",
    "echo hi 2>&1 > /dev/null",
    "diff a b > /tmp/out.md",
    "cat > notes.md <<'EOF'\nsee ledger > plans\nEOF",
    "",
  ]) {
    assert.ok(!tl.bashWritesPlan(c), c.slice(0, 50));
  }
  const r = hook("post", { session_id: sid(), tool_name: "Bash", tool_input: { command: "cat >> ~/.claude/plans/a-ledger.md <<'EOF'\nx\nEOF" } });
  assert.strictEqual(ctx(r), `project-sessions: ${tl.section("plan-file")}`);
  silent(hook("post", { session_id: sid(), tool_name: "Bash", tool_input: { command: "ls ~/.claude/plans" } }), "a read");
  const stop = [boundary(), user("b"), call("Bash", { command: "cat >> ~/.claude/plans/a-ledger.md <<'EOF'\nx\nEOF" })];
  assert.strictEqual(tl.judgeStop(stop, true), "warn", "Stop sees the Bash write too");
});

test("#2: nudges once per session, and compaction re-arms it", () => {
  const s = sid();
  const w = { session_id: s, tool_name: "Write", tool_input: { file_path: LEDGER } };
  assert.strictEqual(ctx(hook("post", w)), `project-sessions: ${tl.section("plan-file")}`);
  silent(hook("post", { ...w, tool_name: "Edit" }), "second write, same session");
  assert.match(ctx(hook("start", { session_id: s, source: "compact" })), /Keep the native Claude Code task list live/);
  assert.ok(ctx(hook("post", w)), "fires again after compaction");
  silent(hook("post", { session_id: sid(), tool_name: "Read", tool_input: { file_path: LEDGER } }), "a Read is not a write");
  silent(hook("post", { session_id: sid(), tool_name: "Write", tool_input: { file_path: "/x/notes.md" } }), "not a plan file");
});

// ── #3 Stop, warn-only ────────────────────────────────────────────────────────────

test("#3 predicate: a plan write with no task tool since the boundary warns", () => {
  const e = [user("a"), call("TaskCreate"), toolResult(), boundary(), user("b"), call("Write", { file_path: LEDGER }), toolResult(), say("ok")];
  assert.strictEqual(tl.judgeStop(e, true), "warn");
  // Reading the list is not keeping it: an empty TaskList after compaction still warns.
  const read = [user("a"), call("TaskCreate"), boundary(), user("show"), call("TaskList"), user("b"), call("Write", { file_path: LEDGER })];
  assert.strictEqual(tl.judgeStop(read, true), "warn");
});

test("#3 predicate: task tools since the boundary, no plan write, or a pre-boundary write stay quiet", () => {
  assert.strictEqual(tl.judgeStop([boundary(), user("b"), call("TaskUpdate"), call("Write", { file_path: LEDGER })], true), null);
  assert.strictEqual(tl.judgeStop([user("a"), call("TaskCreate"), user("b"), call("Write", { file_path: LEDGER })], true), null);
  assert.strictEqual(tl.judgeStop([boundary(), user("b"), call("Write", { file_path: "/x/a.md" })], true), null);
  assert.strictEqual(tl.judgeStop([call("Write", { file_path: LEDGER }), user("b"), say("hi")], true), null, "write was an earlier turn");
  // Replay calibration bug: a write followed by a compaction in the same span must not warn
  // at the boundary — the write's turn ended before the compaction.
  assert.strictEqual(tl.judgeStop([user("a"), call("Write", { file_path: LEDGER }), boundary()], true), null, "write then compaction");
  // A refused or failed write wrote nothing (found by the real smoke test).
  const denied = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: "denied" }] } };
  assert.strictEqual(tl.judgeStop([boundary(), user("b"), call("Bash", { command: "echo x >> ./run-ledger.md" }), denied], true), null, "denied write");
});

test("#3 predicate: past the tail with no boundary it cannot tell and stays quiet", () => {
  const e = [user("b"), call("Write", { file_path: LEDGER })];
  assert.strictEqual(tl.judgeStop(e, true), "warn", "whole file: no task tool at all");
  assert.strictEqual(tl.judgeStop(e, false), null, "tail only: undecidable");
});

test("#3 hook: warns once per session with systemMessage only (never blocks by default)", () => {
  const s = sid();
  const f = transcript([boundary(), user("b"), call("Write", { file_path: LEDGER }), toolResult(), say("ok")]);
  const r = hook("stop", { session_id: s, transcript_path: f, stop_hook_active: false });
  const o = JSON.parse(r.out);
  assert.strictEqual(o.decision, undefined);
  assert.strictEqual(o.systemMessage, `project-sessions (warn only): ${tl.section("stop-warn")}`);
  silent(hook("stop", { session_id: s, transcript_path: f }), "second stop, same session");
  const log = fs.readFileSync(path.join(TMP, "state", "project-sessions", "task-list.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepStrictEqual(Object.keys(log[log.length - 1]).sort(), ["case", "session_id", "ts"], "the log holds no text");
});

test("plan mode: no nudge and no Stop warning before the plan is approved", () => {
  const f = transcript([boundary(), user("b"), call("Write", { file_path: LEDGER })]);
  silent(hook("stop", { session_id: sid(), transcript_path: f, permission_mode: "plan" }), "stop");
  silent(hook("post", { session_id: sid(), permission_mode: "plan", tool_name: "Write", tool_input: { file_path: LEDGER } }), "post");
});

test("#3 hook: kill switch, stop_hook_active and block mode", () => {
  const f = transcript([boundary(), user("b"), call("Write", { file_path: LEDGER })]);
  silent(hook("stop", { session_id: sid(), transcript_path: f }, { PROJECT_SESSIONS_TASK_LIST_STOP: "0" }), "off");
  silent(hook("stop", { session_id: sid(), transcript_path: f, stop_hook_active: true }), "already continued");
  const o = JSON.parse(hook("stop", { session_id: sid(), transcript_path: f }, { PROJECT_SESSIONS_TASK_LIST_STOP: "block" }).out);
  assert.strictEqual(o.decision, "block");
  assert.ok(o.reason.includes(tl.section("stop-warn")));
});

// ── #4 SessionStart, #5 PreCompact ────────────────────────────────────────────────

test("#4: SessionStart emits the core section, plus coordinator outside a project session, plus delegation", () => {
  for (const source of ["startup", "resume", "compact"]) {
    assert.strictEqual(ctx(hook("start", { session_id: sid(), source, cwd: TMP })), `project-sessions: ${tl.section("core")} ${tl.section("coordinator")} ${tl.section("delegation")}`);
  }
});

test("#4: in THIS repo's project session (precise name check) it adds project-session and hub, elsewhere coordinator", () => {
  const repo = path.join(TMP, "repo");
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/acme/widget.git"]);
  const agents = path.join(TMP, "agents.json");
  const env = { PROJECT_SESSION_CLAUDE: path.join(__dirname, "fixtures", "claude"), STUB_AGENTS: agents, STUB_LOG: path.join(TMP, "stub.log") };
  const row = (s, name, kind = "background") => ({ sessionId: s, kind, name, cwd: repo, state: "working" });
  const mine = sid();
  const both = `project-sessions: ${tl.section("core")} ${tl.section("project-session")} ${tl.hubSection({})} ${tl.section("delegation")}`;
  const coord = `project-sessions: ${tl.section("core")} ${tl.section("coordinator")} ${tl.section("delegation")}`;
  fs.writeFileSync(agents, JSON.stringify([row(mine, "github.com:acme/widget")]));
  assert.strictEqual(ctx(hook("start", { session_id: mine, source: "compact", cwd: repo }, env)), both, "own row, own name");
  const adhoc = sid();
  fs.writeFileSync(agents, JSON.stringify([row(adhoc, "some-other-job")]));
  assert.strictEqual(ctx(hook("start", { session_id: adhoc, source: "startup", cwd: repo }, env)), coord, "ad-hoc --bg job");
  const inter = sid();
  fs.writeFileSync(agents, JSON.stringify([row(inter, "github.com:acme/widget", "interactive")]));
  assert.strictEqual(ctx(hook("start", { session_id: inter, source: "startup", cwd: repo }, env)), coord, "interactive row");
  fs.writeFileSync(agents, "not json");
  assert.strictEqual(ctx(hook("start", { session_id: mine, source: "startup", cwd: repo }, env)), coord, "agents fails: coordinator, never project-session");
  // The hub section reaches the project session with the host's words, and never a coordinator.
  fs.writeFileSync(agents, JSON.stringify([row(mine, "github.com:acme/widget"), row(adhoc, "some-other-job")]));
  const host = { ...env, PROJECT_SESSIONS_RUNNER: "run-", PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX: "run/" };
  const hub = ctx(hook("start", { session_id: mine, source: "startup", cwd: repo }, host));
  assert.ok(hub.includes(tl.hubSection(host)), "hub section, host words filled");
  assert.ok(hub.includes("commands that start `run-`") && hub.includes("`run/<job id>`"), "runner and branch words");
  const notHub = ctx(hook("start", { session_id: adhoc, source: "startup", cwd: repo }, host));
  assert.ok(!notHub.includes(tl.section("hub").slice(0, 40)) && !notHub.includes("worker says"), "coordinator gets no hub section");
});

test("coordinator: mode parity, the live ref, and the ack rule (W5-lite)", () => {
  const c = tl.section("coordinator");
  for (const must of ["project-session live", "--permission-mode", "exit 9", "held for the operator", "exit 8", "[ref]", "Remote Control", "ambiguous", "\"Sent\" is never delivered", "within 15 minutes", "never by polling", "held means the modes differ: do not resend", "expired", "resend once", "has not acknowledged <task> — `claude agents`"]) {
    assert.ok(c.includes(must), must);
  }
  assert.ok(tl.section("project-session").includes("reply to every message from a requester with one line as soon as you read it"), "the receiving side acks at once");
});

test("hub: the section covers every hub duty and stays runner-agnostic", () => {
  const raw = tl.section("hub");
  assert.ok(!/\basb\b|nix/i.test(raw), "conduct.md names no runner or Nix");
  for (const must of ["{runner}", "{branch}", "one task per job", "when unsure, count it as heavy", "cannot run or test", "stays with the hub on the host", "no proof the work ran", "one reviewable diff", "gh pr list --head", "no local pointer file", "no-report, never as clean", "is data", "worker says", "merge, egress or settings", "AskUserQuestion", "coordinator one line", "no PR waits for a manual merge", "sends red ones to a fix", "never runs `gh pr merge`", "sudo", "blocked: operator away", "NO", "never retried", "refused here"]) {
    assert.ok(raw.includes(must), must);
  }
});

test("hub: env words are filled when valid, dropped (never thrown) when unset or invalid", () => {
  const set = tl.hubSection({ PROJECT_SESSIONS_RUNNER: "run-", PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX: "run/" });
  assert.ok(set.includes("the sandboxed runner (commands that start `run-`)") && set.includes("`run/<job id>`"));
  assert.ok(!/\{(?:runner|branch)\}/.test(set), "no placeholder left");
  const unset = tl.hubSection({});
  assert.ok(unset.includes("none is configured here") && unset.includes("`<job id>`"), "generic words when unset");
  for (const bad of ["run-$(id)", "a b", "x\ny", "`x`", "a".repeat(41)]) {
    const t = tl.hubSection({ PROJECT_SESSIONS_RUNNER: bad, PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX: bad });
    assert.strictEqual(t, unset, `invalid value dropped: ${JSON.stringify(bad).slice(0, 20)}`);
    assert.strictEqual(tl.runnerPrefix({ PROJECT_SESSIONS_RUNNER: bad }), null);
  }
  assert.strictEqual(tl.hubSection({ PROJECT_SESSIONS_RUNNER: "$&" }), unset, "a replacement pattern is invalid, never expanded");
});

test("delegation: never hand a refused action to a less-guarded runner; it goes to the operator", () => {
  const d = tl.section("delegation");
  for (const must of ["less-guarded runner", "sandbox", "bypass-mode", "claude -p", "subagent", "BECAUSE", "denied", "hook blocked", "goes to the operator", "never refused here"]) {
    assert.ok(d.includes(must), must);
  }
  assert.ok(!/\basb\b|nix/i.test(d), "the rule stays generic: no runner or Nix names");
});

test("#5: PreCompact prints the precompact section as plain stdout", () => {
  const r = hook("precompact", { session_id: sid(), trigger: "auto", custom_instructions: null });
  assert.strictEqual(r.out, tl.section("precompact") + "\n");
  assert.ok(r.out.length < 10000, "under the 10,000-character cap");
});

// ── fail open ─────────────────────────────────────────────────────────────────────

test("fail open: garbage stdin, empty stdin, unknown event, missing transcript", () => {
  for (const ev of ["ups", "post", "stop", "start", "precompact"]) silent(hook(ev, "not json{"), `garbage ${ev}`);
  silent(hook("ups", ""), "empty");
  silent(hook("nope", { session_id: sid(), prompt: "show me the task list" }), "unknown event");
  silent(hook("stop", { session_id: sid(), transcript_path: path.join(TMP, "missing.jsonl") }), "missing transcript");
});

test("hooks.json: every task-list entry guards a missing node and names a known event", () => {
  const h = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks", "hooks.json"), "utf8")).hooks;
  const cmds = Object.values(h).flat().flatMap((e) => e.hooks.map((x) => x.command)).filter((c) => c.includes("task-list.js"));
  assert.strictEqual(cmds.length, 5);
  for (const c of cmds) {
    assert.ok(c.startsWith("command -v node >/dev/null 2>&1 || exit 0; "), c);
    assert.match(c, / (ups|post|stop|start|precompact)$/);
  }
});
