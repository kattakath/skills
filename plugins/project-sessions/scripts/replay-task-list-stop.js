#!/usr/bin/env node
// @ts-check
/**
 * Replay hooks/task-list.js's Stop predicate over whole transcripts, to count how often it
 * would warn before anyone lets it block. It calls the SAME `judgeStop` the hook ships, at
 * every turn end, with the hook's once-per-session rule (re-armed by each compaction).
 *
 * Prints counts and timestamps only, never transcript text, so its output can go in a report.
 * Per warn it also prints how many native tasks were open then (TaskCreate seen, minus
 * TaskUpdate to completed/deleted): a warn while tasks were open is a likely FALSE warn,
 * because the panel was not empty.
 *
 * Usage: node replay-task-list-stop.js <transcript.jsonl>...
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { judgeStop, startsTurn } = require(path.join(__dirname, "..", "hooks", "task-list.js"));

/** @param {string} file */
function load(file) {
  /** @type {any[]} */
  const out = [];
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const o = JSON.parse(l);
      if (o && typeof o === "object") out.push(o);
    } catch {
      // a torn line is skipped, as the hook skips it
    }
  }
  return out;
}

/** @param {any} e */
function toolUses(e) {
  const c = e && e.type === "assistant" && e.isSidechain !== true && e.message && e.message.content;
  return Array.isArray(c) ? c.filter((b) => b && b.type === "tool_use") : [];
}

/** @param {string} file */
function replay(file) {
  const entries = load(file);
  const ends = [];
  // A Stop fires at the end of each model turn: before the next turn-starting entry, and
  // before a compaction (which is not part of the model's turn).
  for (let i = 1; i < entries.length; i++) {
    const boundary = entries[i].type === "system" && entries[i].subtype === "compact_boundary";
    if (startsTurn(entries[i]) || boundary) ends.push(i - 1);
  }
  ends.push(entries.length - 1);
  let armed = true;
  let open = 0;
  let next = 0;
  const warns = [];
  let turns = 0;
  let mode = null; // the hook skips plan mode; the transcript records each mode change
  for (const end of ends) {
    for (; next <= end; next++) {
      const e = entries[next];
      if (e.type === "permission-mode") mode = e.permissionMode || e.mode || mode;
      if (e.type === "user" && e.permissionMode) mode = e.permissionMode;
      if (e.type === "system" && e.subtype === "compact_boundary") armed = true;
      for (const b of toolUses(e)) {
        if (b.name === "TaskCreate") open++;
        if (b.name === "TaskUpdate" && b.input && /^(completed|deleted)$/.test(String(b.input.status))) open = Math.max(0, open - 1);
      }
    }
    turns++;
    if (!armed || mode === "plan") continue;
    if (judgeStop(entries.slice(0, end + 1), true) === "warn") {
      armed = false;
      let ts = null; // the turn's last timestamped entry (bookkeeping records carry none)
      for (let i = end; i >= 0 && !ts; i--) ts = entries[i].timestamp || null;
      warns.push({ ts, open_tasks: open });
    }
  }
  return { file: path.basename(file), turns, warns };
}

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("usage: replay-task-list-stop.js <transcript.jsonl>...");
    process.exit(64);
  }
  let total = 0;
  let likelyFalse = 0;
  for (const f of files) {
    const r = replay(f);
    total += r.warns.length;
    likelyFalse += r.warns.filter((w) => w.open_tasks > 0).length;
    console.log(JSON.stringify(r));
  }
  console.log(JSON.stringify({ transcripts: files.length, warns: total, warns_with_open_tasks: likelyFalse }));
}

module.exports = { replay };
