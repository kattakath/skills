#!/usr/bin/env node
// @ts-check
/**
 * Stop hook: a terminal diagram that does not fit is caught BEFORE the turn ends.
 *
 * It scans the final assistant message (`last_assistant_message`) for diagrams, inside or
 * outside a fence, and checks each against diagram-spec.json's `terminal` surface, the one
 * source (skills/diagram/diagram-spec.json): every line at most `max_cols` columns, counted
 * in code points after trailing spaces (the same count `LC_ALL=C.UTF-8 wc -mL` and
 * diagram.js use; every glyph here is one column), and every non-ASCII character in the
 * spec's glyph set.
 *
 * WHAT COUNTS AS A DIAGRAM:
 *   - a BLOCK is a run of consecutive lines that each hold a box-drawing character
 *     (U+2500-U+257F), a triangle arrow (▲▼►◄) or an arrow (→←);
 *   - a block is a DIAGRAM only if it holds at least one CORNER (┌┐└┘ and their heavy,
 *     double and rounded forms; every mermaid-ascii box has four). A table ruled with only
 *     ─ and │, and prose with an → in it, have no corner, so they are never checked.
 *
 * NOT CHECKED: label corruption (a back edge drawn through a box). It needs the mermaid
 * source, which the message no longer carries: render with diagram.js, which checks it.
 *
 * OUTPUT: on a finding, `{"decision":"block","reason":…}`. On Stop that continues the turn
 * and hands `reason` to the model (hooks reference, "Stop decision control"), so the model
 * redraws. NEVER BLOCKS TWICE: a turn a Stop hook already continued arrives with
 * `stop_hook_active: true`, and this hook then exits silently.
 * FAIL OPEN (the house contract for an advisory Stop hook, as stop-limbo.js): any error,
 * an unparseable input, no `last_assistant_message`, a missing spec, exits 0 with no
 * output. A Stop hook that throws must never trap the session.
 * Kill switch: BRAIN_SIGNALS_DIAGRAM_GATE=0.
 */
"use strict";

const fs = require("fs");
const path = require("path");

/** @typedef {import('@anthropic-ai/claude-agent-sdk').StopHookInput} StopHookInput */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').SyncHookJSONOutput} SyncHookJSONOutput */
/** @typedef {{ glyphs: string, surfaces: Record<string, { max_cols: number }> }} Spec */

const SPEC_PATH = path.join(__dirname, "..", "skills", "diagram", "diagram-spec.json");
const DRAWN = /[─-╿▲►▼◄←→]/;
const CORNER = /[┌┍┎┏┐┑┒┓└┕┖┗┘┙┚┛╒╓╔╕╖╗╘╙╚╛╜╝╭╮╯╰]/;

/**
 * Every diagram in `text` and what is wrong with it.
 * @param {string} text
 * @param {Spec} spec
 * @returns {string[]}
 */
function scan(text, spec) {
  const max = spec.surfaces.terminal.max_cols;
  const glyphs = new Set([...spec.glyphs]);
  const lines = text.split(/\r?\n/);
  /** @type {string[]} */
  const reasons = [];
  let n = 0;
  for (let i = 0; i < lines.length; ) {
    if (!DRAWN.test(lines[i])) { i++; continue; }
    let j = i;
    while (j < lines.length && DRAWN.test(lines[j])) j++;
    const block = lines.slice(i, j);
    if (block.some((l) => CORNER.test(l))) {
      n++;
      const where = `diagram ${n} (message lines ${i + 1}-${j})`;
      const widest = Math.max(...block.map((l) => [...l.trimEnd()].length));
      if (widest > max) reasons.push(`${where}: ${widest} columns wide; the terminal limit is ${max}`);
      const bad = [...new Set(block.join("").split(""))].filter((c) => !(c >= " " && c <= "~") && !glyphs.has(c));
      if (bad.length) reasons.push(`${where}: ${bad.map((c) => `'${c}' (U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")})`).join(", ")} outside the measured glyph set ${spec.glyphs}`);
    }
    i = j;
  }
  return reasons;
}

function main() {
  if (process.env.BRAIN_SIGNALS_DIAGRAM_GATE === "0") return;
  /** @type {StopHookInput} */
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (input.stop_hook_active === true) return;
  const text = input.last_assistant_message;
  if (typeof text !== "string" || !text) return;
  /** @type {Spec} */
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, "utf8"));
  const reasons = scan(text, spec);
  if (!reasons.length) return;
  /** @type {SyncHookJSONOutput} */
  const out = {
    decision: "block",
    reason:
      "brain-signals diagram gate: a diagram in your reply does not fit the terminal.\n" +
      reasons.map((r) => `- ${r}`).join("\n") +
      "\nRedraw it with the diagram skill's `node <skill>/scripts/diagram.js --surface terminal` " +
      "(shorten labels, use TD, or split it), then resend the reply with the checked diagram.",
  };
  process.stdout.write(JSON.stringify(out));
}

module.exports = { scan };
if (require.main === module) {
  try {
    main();
  } catch {
    /* fail open: an advisory Stop hook must never trap the session */
  }
}
