// The diagram spec and its render-and-check command (skills/diagram/scripts/diagram.js).
// Needs mermaid-ascii on PATH: CI installs the pinned release; without it the live cases fail
// (never skip: a skipped check is how a broken diagram ships green).
//
//   node --test plugins/brain-signals/tests/diagram.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { spawnSync } = require("child_process");

const CMD = path.join(__dirname, "..", "skills", "diagram", "scripts", "diagram.js");
const { SPEC, parse } = require(CMD);

/** @param {string} surface @param {string} src @param {NodeJS.ProcessEnv} [env] */
function run(surface, src, env) {
  return spawnSync(process.execPath, [CMD, "--surface", surface], { input: src, encoding: "utf8", env: env || process.env });
}
const cols = (/** @type {string} */ s) => Math.max(...s.split("\n").map((l) => [...l].length));

test("spec: the flags, the glyph set and the surface widths", () => {
  assert.deepEqual(SPEC.renderer.args, ["-p", "0", "-x", "1", "-y", "2"]);
  assert.ok(!SPEC.renderer.args.some((/** @type {string} */ a) => SPEC.renderer.never.includes(a)), "never -a");
  assert.equal([...SPEC.glyphs].length, 17);
  assert.equal(new Set([...SPEC.glyphs]).size, 17, "no glyph twice");
  assert.deepEqual(Object.fromEntries(Object.entries(SPEC.surfaces).map(([k, v]) => [k, /** @type {any} */ (v).max_cols])), { terminal: 80, doc: 78, pdf: 97 });
  for (const v of Object.values(SPEC.surfaces)) assert.match(/** @type {any} */ (v).evidence, /\S/, "every width carries its evidence");
});

test("a small TD diagram passes on every surface; stdout is the trimmed rendering", () => {
  for (const s of Object.keys(SPEC.surfaces)) {
    const r = run(s, 'graph TD\n  A["step one"] --> B["step two"]\n  B -->|yes| C["done"]\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.match(r.stdout, /│step one│/);
    assert.ok(r.stdout.split("\n").every((l) => l === l.trimEnd()), "no trailing spaces");
    assert.ok(!/[+]-|\bv\b/.test(r.stdout), "box glyphs, not the -a ASCII downgrade");
  }
});

test("label corruption: the back-edge case fails and names the label", () => {
  const r = run("terminal", 'graph TD\n  A["input"] --> B["weights"]\n  A --> C["bias"]\n  B --> D["output"]\n  C --> D\n  D --> A\n');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /label: '\w+' is not intact/);
  assert.equal(r.stdout, "", "a failed diagram is never on stdout");
});

test("width: one rendering, judged per surface (79 columns: terminal yes, doc no, pdf yes)", () => {
  const label = "x".repeat(77); // box = label + 2 borders
  const src = `graph TD\n  A["${label}"] --> B["end"]\n`;
  const t = run("terminal", src);
  assert.equal(t.status, 0, t.stderr);
  assert.equal(cols(t.stdout), 79);
  const d = run("doc", src);
  assert.equal(d.status, 1);
  assert.match(d.stderr, /width: line 1 is 79 columns; the limit is 78/);
  assert.equal(run("pdf", src).status, 0);
  const wide = run("pdf", `graph TD\n  A["${"y".repeat(96)}"] --> B\n`);
  assert.match(wide.stderr, /98 columns; the limit is 97/);
});

test("glyphs: a character outside ASCII + the set fails", () => {
  const r = run("terminal", 'graph TD\n  A["café"] --> B\n');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /'é' \(U\+00E9\)/);
});

test("source: dotted and thick edges, a long LR chain, RL, an unparsed line, no header", () => {
  for (const [src, want] of [
    ["graph TD\n  A -.-> B\n", /only plain --> edges/],
    ["graph TD\n  A ==> B\n", /only plain --> edges/],
    ["graph LR\n  A --> B --> C --> D\n", /LR with 4 nodes/],
    ["graph RL\n  A --> B\n", /direction RL/],
    ["graph TD\n  A --> B\n  A & B --> C\n", /cannot parse/],
    ["A --> B\n", /expected 'graph TD'/],
  ]) {
    const r = run("terminal", /** @type {string} */ (src));
    assert.equal(r.status, 1, String(src));
    assert.match(r.stderr, /** @type {RegExp} */ (want));
  }
  assert.equal(run("terminal", "graph LR\n  A --> B --> C\n").status, 0, "LR is fine for 3 nodes");
});

test("parse: labels from every shape; a later bare reference keeps the label", () => {
  const p = parse('graph TD\n  A["one"] --> B(two)\n  B --> C{three}\n  C -->|edge text| A\n  D\n');
  assert.deepEqual([...p.labels], [["A", "one"], ["B", "two"], ["C", "three"], ["D", "D"]]);
  assert.deepEqual(p.edgeLabels, ["edge text"]);
});

test("usage and a missing renderer fail closed with exit 2", () => {
  assert.equal(spawnSync(process.execPath, [CMD, "--surface", "slides"], { input: "", encoding: "utf8" }).status, 2);
  const r = run("terminal", "graph TD\n  A --> B\n", { ...process.env, PATH: "/nonexistent" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /mermaid-ascii failed, nothing was checked/);
});
