// Cases for scripts/decision-reminder.js and scripts/ask-shape.js.
// Run: node --test plugins/brain-signals/tests/reminder-ask.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SCRIPTS = path.join(__dirname, "..", "scripts");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bs-reminder-"));

/** @param {string} script @param {unknown} input @param {Record<string,string>} env */
function run(script, input, env = {}) {
  const r = cp.spawnSync(process.execPath, [path.join(SCRIPTS, script)], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    env: { ...process.env, BRAIN_SIGNALS_DECISION_REMINDER: "", BRAIN_SIGNALS_ASK_SHAPE: "", ...env },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** @param {string} body */
function claudeMd(body) {
  const f = path.join(tmp, `claude-${Math.random().toString(36).slice(2)}.md`);
  fs.writeFileSync(f, body);
  return f;
}

const RULE = "Decisions go to the user as AskUserQuestion options, recommended first; this overrides the built-in advice to reserve the tool.";
const WITH_MARKER = `# Global\n\n## Decisions\n\n<!-- decision-reminder -->\n${RULE}\n\nMore prose.\n`;

// ── decision-reminder ────────────────────────────────────────────────────────────

test("reminder: UserPromptSubmit emits the line after the marker, nested", () => {
  const r = run("decision-reminder.js", { hook_event_name: "UserPromptSubmit", prompt: "hi" }, { BRAIN_SIGNALS_CLAUDE_MD: claudeMd(WITH_MARKER) });
  assert.equal(r.code, 0);
  const d = JSON.parse(r.out);
  assert.deepEqual(Object.keys(d), ["hookSpecificOutput"]);
  assert.equal(d.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.equal(d.hookSpecificOutput.additionalContext, `decision-reminder: ${RULE}`);
});

test("reminder: SessionStart compact emits it; startup/resume do not", () => {
  const f = claudeMd(WITH_MARKER);
  const c = run("decision-reminder.js", { hook_event_name: "SessionStart", source: "compact" }, { BRAIN_SIGNALS_CLAUDE_MD: f });
  assert.equal(JSON.parse(c.out).hookSpecificOutput.hookEventName, "SessionStart");
  for (const source of ["startup", "resume", "clear"]) {
    const r = run("decision-reminder.js", { hook_event_name: "SessionStart", source }, { BRAIN_SIGNALS_CLAUDE_MD: f });
    assert.equal(r.out, "", source);
  }
});

test("reminder: fails open and silent", () => {
  const cases = {
    "marker missing": claudeMd("# Global\n\nNo marker here.\n"),
    "marker is the last line": claudeMd("text\n<!-- decision-reminder -->\n\n"),
    "marker followed by another comment": claudeMd("<!-- decision-reminder -->\n<!-- other -->\nline\n"),
    "file missing": path.join(tmp, "does-not-exist.md"),
  };
  for (const [label, f] of Object.entries(cases)) {
    const r = run("decision-reminder.js", { hook_event_name: "UserPromptSubmit" }, { BRAIN_SIGNALS_CLAUDE_MD: f });
    assert.equal(r.code, 0, label);
    assert.equal(r.out, "", label);
    assert.equal(r.err, "", label);
  }
  const bad = run("decision-reminder.js", "not json", { BRAIN_SIGNALS_CLAUDE_MD: claudeMd(WITH_MARKER) });
  assert.equal(bad.code, 0);
});

test("reminder: kill switch =0 prints nothing", () => {
  const r = run("decision-reminder.js", { hook_event_name: "UserPromptSubmit" }, { BRAIN_SIGNALS_CLAUDE_MD: claudeMd(WITH_MARKER), BRAIN_SIGNALS_DECISION_REMINDER: "0" });
  assert.equal(r.out, "");
});

test("reminder: an over-long line is capped at 600 chars", () => {
  const r = run("decision-reminder.js", { hook_event_name: "UserPromptSubmit" }, { BRAIN_SIGNALS_CLAUDE_MD: claudeMd(`<!-- decision-reminder -->\n${"x".repeat(5000)}\n`) });
  assert.equal(JSON.parse(r.out).hookSpecificOutput.additionalContext.length, "decision-reminder: ".length + 600);
});

// ── ask-shape ────────────────────────────────────────────────────────────────────

/** @param {any[]} questions */
const ask = (questions) => ({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions } });
const opt = (/** @type {string} */ label) => ({ label, description: "d" });

test("ask-shape: in shape is quiet", () => {
  const r = run("ask-shape.js", ask([{ header: "Plan", question: "Which?", options: [opt("Ship it (Recommended)"), opt("Wait")] }]));
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
});

test("ask-shape: no (Recommended) warns via additionalContext, never a decision", () => {
  const r = run("ask-shape.js", ask([{ header: "Plan", question: "Which?", options: [opt("Ship it"), opt("Wait")] }]));
  const d = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(d.hookEventName, "PreToolUse");
  assert.match(d.additionalContext, /"Plan" has no option labelled/);
  assert.equal(d.permissionDecision, undefined);
});

test("ask-shape: (Recommended) not first, and a single option, are both named", () => {
  const r = run("ask-shape.js", ask([
    { header: "A", question: "?", options: [opt("Wait"), opt("Ship (Recommended)")] },
    { header: "B", question: "?", options: [opt("Only (Recommended)")] },
  ]));
  const t = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(t, /"A" puts its "\(Recommended\)" option at position 2/);
  assert.match(t, /"B" has 1 option\(s\)/);
});

test("ask-shape: deny mode denies with the reason", () => {
  const r = run("ask-shape.js", ask([{ header: "Plan", question: "?", options: [opt("a"), opt("b")] }]), { BRAIN_SIGNALS_ASK_SHAPE: "deny" });
  const d = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(d.permissionDecision, "deny");
  assert.match(d.permissionDecisionReason, /Recommended/);
  assert.equal(d.additionalContext, undefined);
});

test("ask-shape: off, other tools, and bad input are quiet", () => {
  assert.equal(run("ask-shape.js", ask([{ options: [] }]), { BRAIN_SIGNALS_ASK_SHAPE: "0" }).out, "");
  assert.equal(run("ask-shape.js", { tool_name: "Bash", tool_input: { command: "ls" } }).out, "");
  for (const bad of ["", "not json", "[1,2]", JSON.stringify({ tool_name: "AskUserQuestion", tool_input: {} })]) {
    const r = run("ask-shape.js", bad);
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(r.err, "");
  }
});
