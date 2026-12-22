#!/usr/bin/env node
// diagram: render a mermaid flowchart with the spec's fixed mermaid-ascii flags, then FAIL
// unless the result fits the surface it is for. The spec is ../diagram-spec.json (the one
// source: house-style's Doc gate reads its doc row and glyph set from there too).
//
//   node diagram.js --surface terminal|doc|pdf [file | -]      (default: stdin)
//
// Exit 0: stdout is the rendered diagram (trailing spaces trimmed), ready to show as is.
// Exit 1: stderr lists every reason, then the rendering (if any) for reference.
// Exit 2: usage, or mermaid-ascii missing / failing: nothing was checked (fail closed).
//
// Checks, in order:
//   source  - a `graph|flowchart TD|TB|LR` header; only plain `-->` edges (`-.->`, `==>` and
//             friends turn the whole line into a literal node label); LR only for <= 3 nodes;
//             every other line parses as a node chain or a known keyword (an unparsed line
//             would leave its labels unchecked).
//   width   - every line <= surfaces.<surface>.max_cols, counted in code points (each glyph
//             here is one column wide).
//   glyphs  - printable ASCII plus the spec's glyph set only.
//   labels  - every node and edge label appears intact in the output. mermaid-ascii has a
//             back-edge bug that draws a line THROUGH a box ("output" became "outpu├",
//             measured on A-->B, A-->C, B-->D, C-->D, D-->A, 2026-12-22): borders and widths
//             can all pass while a label is corrupt.
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const SPEC_PATH = path.join(__dirname, "..", "diagram-spec.json");
const SPEC = JSON.parse(fs.readFileSync(SPEC_PATH, "utf8"));

const KEYWORDS = /^(subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|%%)/;
const BAD_EDGE = /-\.+-|==+>?|--[ox]\b|<--|---(?!>)|~~~/;
const ID = String.raw`[A-Za-z0-9_][A-Za-z0-9_]*`;
const SHAPE = String.raw`(?:\(\("([^"]*)"\)\)|\(\(([^)]*)\)\)|\["([^"]*)"\]|\[([^\]]*)\]|\("([^"]*)"\)|\(([^)]*)\)|\{"([^"]*)"\}|\{([^}]*)\})?`;
const NODE = new RegExp(`^\\s*(${ID})${SHAPE}\\s*`);
const EDGE = /^\s*-->\s*(?:\|([^|]*)\|\s*)?/;

/** @param {string} src */
function parse(src) {
  const reasons = [];
  /** @type {Map<string,string>} */
  const labels = new Map();
  const edgeLabels = [];
  const lines = src.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  const head = /^(graph|flowchart)\s+(TD|TB|LR|RL|BT)\s*;?$/.exec(lines[0] || "");
  if (!head) reasons.push(`source line 1: expected 'graph TD' (or flowchart TD/LR), got '${lines[0] || ""}'`);
  const dir = head ? head[2] : "TD";
  if (head && (dir === "RL" || dir === "BT")) reasons.push(`source: direction ${dir} is not in the spec; use TD (or LR for 2-3 nodes)`);
  for (const [i, raw] of lines.slice(head ? 1 : 0).entries()) {
    for (const stmt of raw.split(";").map((s) => s.trim()).filter(Boolean)) {
      if (KEYWORDS.test(stmt)) continue;
      if (BAD_EDGE.test(stmt.replace(/"[^"]*"/g, '""'))) {
        reasons.push(`source: '${stmt}': only plain --> edges render (${SPEC.source.edges_why})`);
        continue;
      }
      let rest = stmt;
      let ok = true;
      for (let first = true; rest.length; first = false) {
        if (!first) {
          const e = EDGE.exec(rest);
          if (!e) { ok = false; break; }
          if (e[1] !== undefined && e[1].trim()) edgeLabels.push(e[1].trim());
          rest = rest.slice(e[0].length);
        }
        const m = NODE.exec(rest);
        if (!m) { ok = false; break; }
        const label = m.slice(2).find((x) => x !== undefined);
        if (label !== undefined) labels.set(m[1], label.trim());
        else if (!labels.has(m[1])) labels.set(m[1], m[1]);
        rest = rest.slice(m[0].length);
      }
      if (!ok) reasons.push(`source line ${i + 2}: cannot parse '${stmt}' (node chains joined by --> only)`);
    }
  }
  if (dir === "LR" && labels.size > 3) reasons.push(`source: LR with ${labels.size} nodes; ${SPEC.source.direction_why}`);
  return { reasons, labels, edgeLabels };
}

/** @param {string} hay @param {string} needle */
function count(hay, needle) {
  if (!needle) return Infinity;
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** @param {string} out @param {ReturnType<typeof parse>} parsed @param {number} max */
function checkOutput(out, parsed, max) {
  const reasons = [];
  const glyphs = new Set([...SPEC.glyphs]);
  out.split("\n").forEach((l, i) => {
    const w = [...l].length;
    if (w > max) reasons.push(`width: line ${i + 1} is ${w} columns; the limit is ${max}. Shorten labels, use TD, or split the diagram`);
    for (const ch of new Set([...l])) {
      if (!(ch >= " " && ch <= "~") && !glyphs.has(ch)) {
        reasons.push(`glyph: line ${i + 1} has '${ch}' (U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}); only printable ASCII and ${SPEC.glyphs}`);
      }
    }
  });
  /** @type {Map<string,number>} */
  const need = new Map();
  for (const l of [...parsed.labels.values(), ...parsed.edgeLabels]) need.set(l, (need.get(l) || 0) + 1);
  for (const [l, n] of need) {
    const got = count(out, l);
    if (got < n) reasons.push(`label: '${l}' is not intact in the output (${got} of ${n}); a line crosses its box (a back edge?). Reorder or split the diagram`);
  }
  return reasons;
}

function main() {
  const argv = process.argv.slice(2);
  let surface = "";
  let file = "-";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--surface") surface = argv[++i] || "";
    else if (argv[i].startsWith("--surface=")) surface = argv[i].slice(10);
    else if (argv[i] === "-h" || argv[i] === "--help") {
      process.stdout.write(`usage: diagram.js --surface ${Object.keys(SPEC.surfaces).join("|")} [file | -]\n`);
      return 0;
    } else file = argv[i];
  }
  const s = SPEC.surfaces[surface];
  if (!s) {
    process.stderr.write(`diagram: --surface must be one of ${Object.keys(SPEC.surfaces).join(", ")}\n`);
    return 2;
  }
  let src;
  try {
    src = fs.readFileSync(file === "-" ? 0 : file, "utf8");
  } catch (e) {
    process.stderr.write(`diagram: cannot read ${file}: ${/** @type {Error} */ (e).message}\n`);
    return 2;
  }
  const parsed = parse(src);
  if (parsed.reasons.length) {
    process.stderr.write(parsed.reasons.map((r) => `- ${r}\n`).join(""));
    return 1;
  }
  const r = spawnSync(SPEC.renderer.command, SPEC.renderer.args, { input: src, encoding: "utf8", timeout: 30000 });
  if (r.error || r.status !== 0 || !r.stdout.trim()) {
    const why = r.error ? r.error.message : (r.stderr || r.stdout || `exit ${r.status}`).trim();
    process.stderr.write(`diagram: ${SPEC.renderer.command} failed, nothing was checked: ${why}\n`);
    return 2;
  }
  const out = r.stdout.split("\n").map((l) => l.trimEnd()).join("\n").replace(/\n+$/, "");
  const reasons = checkOutput(out, parsed, s.max_cols);
  if (reasons.length) {
    process.stderr.write(reasons.map((x) => `- ${x}\n`).join("") + "\n" + out + "\n");
    return 1;
  }
  process.stdout.write(out + "\n");
  return 0;
}

module.exports = { parse, checkOutput, SPEC };
if (require.main === module) process.exitCode = main();
