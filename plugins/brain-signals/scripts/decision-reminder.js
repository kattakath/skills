#!/usr/bin/env node
// @ts-check
/**
 * decision-reminder: one factual line, every turn, that decisions are click-to-select.
 * Runs on UserPromptSubmit (which also fires on peer, cron and subagent-relay turns) and
 * on SessionStart with source `compact`, so the rule survives a compaction.
 *
 * WHY A REMINDER AND NOT ONLY THE STOP BLOCK: CLAUDE.md is "not enforced configuration"
 * (Claude Code docs, memory), and Claude Code's own AskUserQuestion prompt tells the
 * model to "reserve" the tool. The Stop hook (stop-limbo) catches a miss after the fact;
 * this line puts the operator's override in front of the model before it writes.
 *
 * THE LINE IS NOT HARD-CODED. It is read from the rule's one home, the user CLAUDE.md
 * (`~/.claude/CLAUDE.md`): the first non-empty line AFTER a line holding the marker
 * `<!-- decision-reminder -->`. Edit the rule there and the reminder follows.
 *
 * FAIL OPEN, SILENTLY. No file, no marker, an empty line after it, or any error: no
 * output, exit 0. A reminder that guesses its text would be a second copy of the rule.
 *
 * Output: `hookSpecificOutput.additionalContext` (it must be nested; top-level is ignored,
 * hooks reference). Cost: one line, capped at MAX characters.
 *
 * Env:
 *   BRAIN_SIGNALS_DECISION_REMINDER=0   kill switch
 *   BRAIN_SIGNALS_CLAUDE_MD=<path>      read this file instead (tests)
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const MARKER = "<!-- decision-reminder -->";
const MAX = 600;

/** @param {string} text @returns {string | null} */
function reminderLine(text) {
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes(MARKER));
  if (i < 0) return null;
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j].trim();
    if (!l) continue;
    if (l.includes(MARKER) || /^<!--/.test(l)) return null;
    return l.length > MAX ? l.slice(0, MAX) : l;
  }
  return null;
}

function main() {
  if (process.env.BRAIN_SIGNALS_DECISION_REMINDER === "0") return;
  /** @type {any} */
  let input = {};
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    input = {};
  }
  const event = input && typeof input.hook_event_name === "string" ? input.hook_event_name : "UserPromptSubmit";
  if (event !== "UserPromptSubmit" && event !== "SessionStart") return;
  if (event === "SessionStart" && input.source !== undefined && input.source !== "compact") return;

  const file = process.env.BRAIN_SIGNALS_CLAUDE_MD || path.join(os.homedir(), ".claude", "CLAUDE.md");
  const line = reminderLine(fs.readFileSync(file, "utf8"));
  if (!line) return;
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: `decision-reminder: ${line}` } }),
  );
}

try {
  main();
} catch {
  // fail open: no output
}
process.exitCode = 0;
