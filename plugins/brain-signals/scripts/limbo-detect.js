// @ts-check
/**
 * The ONE home of brain-signals' limbo detectors and transcript-turn helpers.
 * `stop-limbo.js` (the Stop hook) and `hook-cost.js` (the instrument that measures it)
 * both require this file, so the number the instrument reports is the rule the hook
 * enforces, not a re-implementation of it.
 *
 *   isOpenQuestion  LEGACY (1.x): the last paragraph ends in `?` or holds one of eight
 *                   offer phrases. Kept so the instrument can replay what the hook did.
 *   isOpenDecision  CURRENT: the reply hands a decision back as prose anywhere in its
 *                   last 700 characters — a question, an offer, a "your call", an
 *                   options list, or a Follow-ups / Still open list. A superset of
 *                   isOpenQuestion by construction (it calls it first).
 *
 * Precedents for the open-decision phrase and list shapes: xLZDx `question_policy.py`
 * and three-pillars `prose_question.py` (both match offer phrases and option lists in
 * the reply tail, not only a trailing `?`).
 *
 * Code is never read: fenced blocks and inline spans are removed first, because a regex
 * or a shell glob ending in `?` is not a question.
 */

"use strict";

/** @typedef {{ type?: string, text?: unknown, name?: string, id?: string, tool_use_id?: string, input?: any }} Block */
/** @typedef {{ type?: string, isMeta?: boolean, isSidechain?: boolean, toolUseResult?: any, message?: { content?: unknown }, attachment?: any, timestamp?: string, uuid?: string, agentId?: string, sessionId?: string }} Entry */

// Prose offers that hand a decision back as free text. Checked on the last paragraph.
const OFFER =
  /\b(?:let me know|want me to|should I|shall I|say the word|tell me if|would you like|do you want)\b/i;

// Open-decision phrases, checked on the prose tail. Each is shaped by the 2026-12-21
// hand-check of 56 corpus hits:
//   - "your call" only when it OPENS a clause ("— your call.", "Your call."); "is your
//     call", "wait for your call" and "would be your call" were statements;
//   - "I can <verb>" only at the start of a sentence, bullet or parenthesis ("I can re-run
//     it later."), an OFFER of work; "before I can land", "so I can send", "I could read"
//     were statements of fact;
//   - "please confirm" but not "please confirm with Touch ID" (a physical step, not a choice);
//   - GO / NO-GO dropped: all 3 hits were "waiting for the reviewer's GO / NO-GO".
const CLAUSE = String.raw`(?:^|[.!;:—–(]\s*|\n\s*(?:[-*]\s+)?|\s-\s)`;
const DECISION_PHRASE = new RegExp(
  [
    CLAUSE + String.raw`your call\b`,
    String.raw`\bplease confirm\b(?! with)`,
    String.raw`\bif you(?:'d)? (?:like|want|prefer)\b`,
    String.raw`\bup to you\b`,
    String.raw`\bhappy to\b`,
    String.raw`\bI can also\b`,
    String.raw`\bI could also\b`,
    CLAUSE + String.raw`I can (?:add|do|make|open|write|run|send|land|push|switch|turn|draft|file|wire|extend|build|set up|take|fix|change|start|try|follow up|dig|look|re-?run|split|revert|update|remove|drop)\b`,
    String.raw`\b(?:which|what) (?:would you|do you) (?:prefer|want|like)\b`,
  ].join("|"),
  "im",
);

// A heading or label that introduces items the user is meant to pick from or decide.
// A single `Next:` FYI line is allowed by the operator's rule; it counts only when it
// offers a choice (handled by the phrase and `?` checks). "Still open" is NOT here: on
// the 2026-12-21 corpus 7 of 8 hand-checked "Still open" lists were status (a watcher
// running, a step the user already owns), not a decision.
const DECISION_HEADING =
  /^(?:#{1,6}\s*|[-*]\s*)?(?:\*\*|__)?(?:(?:suggested |possible |optional )?follow[- ]?ups?|open (?:decisions?|questions?)|options?|choices?|your options|decisions? (?:needed|for you|to make)|pick one|which (?:one|way))\b[^\n]*$/im;

// An option item: "Option A", "(a)", "A)", "1) Do X" — three or more in the tail, or two
// with a heading, read as an options list.
const OPTION_ITEM = /^\s*(?:[-*]\s*)?(?:\*\*|__)?(?:option\s+(?:[A-Z]|\d+)\b|\(?[a-dA-D]\)\s|[A-D][.:]\s)/gm;

const TAIL = 700;

/** @param {unknown} text */
function normalize(text) {
  return String(text || "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

// A markdown thematic break (`---`, `***`, `___`): layout, not a paragraph of prose.
const RULE = /^(?:[-*_][ \t]*){3,}$/;

/** @param {string | undefined} text */
function prose(text) {
  return normalize(text)
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/`[^`\n]*`/g, "CODE");
}

// The last paragraph of prose; a trailing thematic break is skipped.
/** @param {string | undefined} text */
function lastParagraph(text) {
  const paras = prose(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !RULE.test(p));
  return paras.length ? paras[paras.length - 1] : "";
}

/** @param {string | undefined} text */
function isOpenQuestion(text) {
  const p = lastParagraph(text);
  if (!p) return false;
  const end = p.replace(/[\s*_)\]"'`’”]+$/u, "");
  return end.endsWith("?") || OFFER.test(p);
}

/**
 * Why the reply reads as an open decision, or null. Returned as a short label so the
 * instrument can break misses down by shape.
 * @param {string | undefined} text
 * @returns {string | null}
 */
function openDecisionReason(text) {
  if (isOpenQuestion(text)) return "question";
  const all = prose(text).trimEnd();
  if (!all) return null;
  const tail = all.slice(-TAIL);
  if (DECISION_PHRASE.test(tail)) return "phrase";
  // A `?` ending any line of the tail (not only the last): a buried question. Headings
  // (`## Why?`, a bold-only `**Why?**` line) and `>` quotes are skipped: the output style
  // asks for Q&A re-entry headings, and a quoted question is not one being asked.
  const asks = tail
    .split("\n")
    .filter((l) => !/^\s*(?:#{1,6}\s|>|(?:\*\*|__)[^*_]+(?:\*\*|__)\s*$)/.test(l));
  if (asks.some((l) => /\?[\s*_)\]"']*$/.test(l))) return "buried-question";
  const items = (tail.match(OPTION_ITEM) || []).length;
  const heading = DECISION_HEADING.test(tail);
  if (items >= 3 || (heading && items >= 2)) return "options";
  if (heading && /^\s*(?:[-*]|\d+[.)])\s+\S/m.test(tail.slice(tail.search(DECISION_HEADING)))) return "follow-ups";
  return null;
}

/** @param {string | undefined} text */
function isOpenDecision(text) {
  return openDecisionReason(text) !== null;
}

// ── transcript helpers ───────────────────────────────────────────────────────────

/** @param {Entry | undefined} entry @returns {Block[]} */
function blocks(entry) {
  const c = entry && entry.message && entry.message.content;
  if (Array.isArray(c)) return c;
  if (typeof c === "string") return [{ type: "text", text: c }];
  return [];
}

/** @param {Entry} entry */
function userText(entry) {
  return blocks(entry)
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

// A user entry that STARTS a turn: a prompt, a task-notification or a peer message —
// anything but a tool result or a meta/system injection.
/** @param {Entry | undefined} entry */
function startsTurn(entry) {
  if (!entry || entry.type !== "user" || entry.isMeta === true) return false;
  return !blocks(entry).some((b) => b && b.type === "tool_result");
}

// Assistant content blocks of the current (last) turn, in order.
/** @param {Entry[]} entries @returns {Block[]} */
function currentTurnBlocks(entries) {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (startsTurn(entries[i])) {
      start = i + 1;
      break;
    }
  }
  return turnBlocks(entries.slice(start));
}

/** @param {Entry[]} entries @returns {Block[]} */
function turnBlocks(entries) {
  const out = [];
  for (const e of entries) {
    if (e.type === "assistant" && e.isSidechain !== true) out.push(...blocks(e));
  }
  return out;
}

/** @param {Block[]} turn @returns {string} */
function finalTextFrom(turn) {
  for (let i = turn.length - 1; i >= 0; i--) {
    const b = turn[i];
    if (b && b.type === "text" && typeof b.text === "string" && b.text.trim()) return b.text;
  }
  return "";
}

// True when an AskUserQuestion call came after the turn's last text block (or the
// turn has no text at all and asked one).
/** @param {Block[]} turn */
function askedAfterText(turn) {
  let lastText = -1;
  for (let i = 0; i < turn.length; i++) {
    const b = turn[i];
    if (b && b.type === "text" && typeof b.text === "string" && b.text.trim()) lastText = i;
  }
  for (let i = lastText + 1; i < turn.length; i++) {
    const b = turn[i];
    if (b && b.type === "tool_use" && b.name === "AskUserQuestion") return true;
  }
  return false;
}

module.exports = {
  OFFER,
  DECISION_PHRASE,
  normalize,
  lastParagraph,
  isOpenQuestion,
  isOpenDecision,
  openDecisionReason,
  blocks,
  userText,
  startsTurn,
  currentTurnBlocks,
  turnBlocks,
  finalTextFrom,
  askedAfterText,
};
