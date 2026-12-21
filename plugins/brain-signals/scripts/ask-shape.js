#!/usr/bin/env node
// @ts-check
/**
 * ask-shape: a PreToolUse(AskUserQuestion) check that every question carries the shape
 * the operator's decision rule asks for — at least 2 options, and one option whose label
 * ends in "(Recommended)", placed FIRST.
 *
 * WARN FIRST (2026-12-21). A finding prints `hookSpecificOutput.additionalContext` and NO
 * permissionDecision, so the question still goes out and the model reads the advice next
 * to the result (the same contract as tool-habits' edit-habit). Once the warn count shows
 * the rule is met, `BRAIN_SIGNALS_ASK_SHAPE=deny` turns a finding into a
 * `permissionDecision: "deny"` with the reason, so the model re-asks in shape. A deny never
 * widens anything; it only refuses this one call.
 *
 * Matcher-scoped to AskUserQuestion in hooks.json, so no process starts for other tools.
 *
 * FAIL OPEN: unparseable input, or a payload with no `questions` array, prints nothing.
 *
 * Env: BRAIN_SIGNALS_ASK_SHAPE = warn (default) | deny | 0 (off)
 */

"use strict";

const fs = require("fs");

const RECOMMENDED = /\(Recommended\)\s*$/i;

/**
 * The problems with one questions payload, one string each; [] when it is in shape.
 * @param {unknown} questions
 * @returns {string[]}
 */
function problems(questions) {
  if (!Array.isArray(questions)) return [];
  /** @type {string[]} */
  const out = [];
  questions.forEach((q, i) => {
    const name = q && typeof q.header === "string" && q.header ? `"${q.header}"` : `question ${i + 1}`;
    const opts = q && Array.isArray(q.options) ? q.options : [];
    if (opts.length < 2) out.push(`${name} has ${opts.length} option(s); give at least 2`);
    const labels = opts.map((/** @type {any} */ o) => (o && typeof o.label === "string" ? o.label : ""));
    const rec = labels.findIndex((/** @type {string} */ l) => RECOMMENDED.test(l));
    if (rec < 0) out.push(`${name} has no option labelled "… (Recommended)"`);
    else if (rec > 0) out.push(`${name} puts its "(Recommended)" option at position ${rec + 1}; put it first`);
  });
  return out;
}

function main() {
  const mode = process.env.BRAIN_SIGNALS_ASK_SHAPE || "warn";
  if (mode === "0") return;
  /** @type {any} */
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!input || input.tool_name !== "AskUserQuestion") return;
  const found = problems(input.tool_input && input.tool_input.questions);
  if (!found.length) return;
  const text =
    `brain-signals ask-shape: ${found.join("; ")}. ` +
    "Decisions are click-to-select: each option a short label plus a description, the recommended option first with its label ending in \"(Recommended)\".";
  /** @type {Record<string, unknown>} */
  const hso = { hookEventName: "PreToolUse" };
  if (mode === "deny") {
    hso.permissionDecision = "deny";
    hso.permissionDecisionReason = text;
  } else {
    hso.additionalContext = text;
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: hso }));
}

try {
  main();
} catch {
  // fail open: no output
}
process.exitCode = 0;
