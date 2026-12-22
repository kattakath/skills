// The terminal diagram gate (scripts/diagram-gate.js), a Stop hook: hook JSON in, stdout out.
//   node --test plugins/brain-signals/tests/diagram-gate.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { spawnSync } = require("child_process");

const HOOK = path.join(__dirname, "..", "scripts", "diagram-gate.js");

/** @param {any} input @param {NodeJS.ProcessEnv} [env] */
function run(input, env) {
  const r = spawnSync(process.execPath, [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...(env || {}) } });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stdout: r.stdout, stderr: r.stderr };
}
/** @param {string} msg @param {boolean} [active] */
const stop = (msg, active = false) => ({ hook_event_name: "Stop", session_id: "t", transcript_path: "/nonexistent", cwd: "/", stop_hook_active: active, last_assistant_message: msg });
/** @param {number} w the box's total width */
const box = (w, label = "step one") => ["┌" + "─".repeat(w - 2) + "┐", "│" + label.padEnd(w - 2) + "│", "└" + "─".repeat(w - 2) + "┘"].join("\n");

const OK = `Verdict first.\n\n\`\`\`text\n${box(80)}\n    │\n    ▼\n${box(12, "next")}\n\`\`\`\n`;

test("pass: an 80-column diagram in a fence, silent", () => {
  const r = run(stop(OK));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

test("over-width: 81 columns blocks, outside a fence too, trailing spaces not counted", () => {
  const r = run(stop(`Here:\n${box(81)}\nDone.`));
  assert.equal(r.status, 0);
  assert.equal(r.out.decision, "block");
  assert.match(r.out.reason, /diagram 1 \(message lines 2-4\): 81 columns wide; the terminal limit is 80/);
  assert.match(r.out.reason, /diagram\.js --surface terminal/);
  assert.equal(run(stop(box(80).split("\n").map((l) => l + "     ").join("\n"))).stdout, "", "trailing spaces are not columns");
});

test("bad glyph: a double-line corner or an emoji in a diagram blocks", () => {
  const r = run(stop("╔════╗\n║ x  ║\n╚════╝"));
  assert.equal(r.out.decision, "block");
  assert.match(r.out.reason, /'╔' \(U\+2554\)/);
  const e = run(stop("┌──────┐\n│ ok ✅ │\n└──────┘"));
  assert.match(e.out.reason, /U\+2705/);
});

test("non-diagram: a ─│ table without corners and prose arrows never block", () => {
  const table = ["│ name │ value │", "│──────│───────│", "│ " + "a".repeat(120) + " │ ✅ │"].join("\n");
  assert.equal(run(stop(`Table:\n${table}\n\nA → B → C, with ═ in prose and ✅ too.`)).stdout, "");
});

test("each diagram is judged alone, and numbered", () => {
  const r = run(stop(`${box(20)}\n\ntext\n\n${box(90)}`));
  assert.match(r.out.reason, /diagram 2 \(message lines 7-9\): 90 columns/);
  assert.doesNotMatch(r.out.reason, /diagram 1/);
});

test("stop_hook_active: never blocks twice", () => {
  assert.equal(run(stop(box(120), true)).stdout, "");
});

test("fail open: bad input, no message, kill switch", () => {
  for (const input of ["not json", { hook_event_name: "Stop" }, stop("")]) {
    const r = run(input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  assert.equal(run(stop(box(120)), { BRAIN_SIGNALS_DIAGRAM_GATE: "0" }).stdout, "");
});

test("the limits come from the spec (terminal 80)", () => {
  const spec = require(path.join(__dirname, "..", "skills", "diagram", "diagram-spec.json"));
  assert.equal(spec.surfaces.terminal.max_cols, 80);
});
