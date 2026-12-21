#!/usr/bin/env node
// @ts-check
/**
 * Stop hook: catch a turn that ends in LIMBO — the reader cannot tell whether Claude is
 * waiting on something or expecting an answer. Two shapes:
 *
 *   open-decision  the reply hands a decision back as prose — a question, an offer ("I can
 *                  also…", "your call"), an options list or a Follow-ups list in its last
 *                  700 characters (limbo-detect.js, isOpenDecision) — and no
 *                  AskUserQuestion call followed it, so the decision has no
 *                  click-to-select options. Widened from 1.x's open-question (a trailing
 *                  `?` or eight offer phrases in the last paragraph) on 2026-12-21.
 *   silent-wait    background work is still in flight and the reply never says it is
 *                  waiting for it, so the session looks finished when it is paused
 *
 * OUTPUT, per case:
 *   open-decision  BLOCKS: `{"decision": "block", "reason": …}`. On Stop that continues the
 *                  turn and hands `reason` to the model (hooks reference, "Stop decision
 *                  control"), so the model re-asks with AskUserQuestion options. The prose
 *                  rule alone had failed; a `systemMessage` reaches only the user.
 *                  (operator decision 2026-12-04)
 *   silent-wait    LOG ONLY: one line in stop-limbo.jsonl, nothing on screen. It sent 717
 *                  display-only warnings in five weeks for almost no value (operator
 *                  decision 2026-12-21); the log keeps it countable.
 * Kill switch: BRAIN_SIGNALS_STOP_LIMBO_BLOCK=0 turns open-decision into a warning.
 *
 * NEVER BLOCKS TWICE IN A ROW. A turn that a Stop hook already continued arrives with
 * `stop_hook_active: true` (hooks reference, "Stop input"), and this hook then exits
 * silently, so a model that answers the block with another question still stops.
 *
 * SOURCES, in order of trust (hooks reference, "Stop input"):
 *   - `last_assistant_message` is the final text. The reference warns the transcript
 *     "isn't guaranteed to include the final message at Stop time", so the transcript
 *     is only a fallback for it.
 *   - `background_tasks` is the native in-flight list. It is "present when the task
 *     registry is reachable", so ABSENT does not mean idle: then, and only then, the
 *     transcript tail is replayed for launches without a terminal task-notification.
 *   - the transcript tail is also the only place an AskUserQuestion call is visible.
 *
 * FAIL OPEN. Any error — unparseable stdin, a missing or malformed transcript — exits 0
 * with no output. An advisory must never wedge a turn, and a guess is worse than silence.
 *
 * The log (one JSON line per warning: ts, case, session_id — never any reply text) is
 * there so the false-positive rate of each case can be counted against its sessions. A
 * silent-wait line also names the tasks it counted (type, status, the first 80 chars of
 * the description), so a false positive can be traced to the task that caused it.
 *
 * NOT COUNTED as in flight:
 *   - teammates (long-lived by design);
 *   - a `paused` task: it is not moving, so nothing is being waited on;
 *   - a deliberate daemon (an SSM tunnel, a log tail) whose description carries the
 *     marker `[daemon]`. It runs on purpose for the whole session, so without the marker
 *     every reply that does not mention it would warn (measured: one 10-hour tunnel
 *     loop drove 19 of 111 warnings across two lab sessions, 2026-11-10).
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

// Types only — erased at run time, so the hook still needs nothing but `node`. They come
// from Anthropic's own SDK (CI installs it as a dev dependency and runs tsc over this file).
/** @typedef {import('@anthropic-ai/claude-agent-sdk').StopHookInput} StopHookInput */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').BackgroundTaskSummary} BackgroundTaskSummary */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').SyncHookJSONOutput} SyncHookJSONOutput */
// The transcript JSONL has no published type; only the fields read here are named.
/** @typedef {{ type?: string, text?: unknown, name?: string, id?: string, tool_use_id?: string, input?: { task_id?: unknown } }} Block */
/** @typedef {{ type?: string, isMeta?: boolean, isSidechain?: boolean, toolUseResult?: any, message?: { content?: unknown } }} Entry */
/** @typedef {"open-decision" | "silent-wait"} Case */

// The detectors and turn helpers live in ONE place, shared with the hook-cost instrument.
const { normalize, isOpenDecision, blocks, userText, currentTurnBlocks, finalTextFrom, askedAfterText } = require("./limbo-detect.js");

const TAIL_BYTES = 1024 * 1024; // transcripts reach 80+ MB; the current turn is at the end
const TERMINAL = /^(?:completed|failed|killed|stopped|cancell?ed|error)$/i;
const IDLE = /^paused$/i;
const DAEMON = /\[daemon\]/i;

// A reply that says it is waiting. Checked against the whole reply.
const WAIT =
  /\b(?:wait(?:ing)?|watch(?:ing|er)?|background|I'll report|I will report|resume|notif(?:y|ied|ications?)|still (?:running|working|building|going)|in (?:flight|progress)|(?:when|once) it (?:finishes|lands|completes|is done|returns))\b|⏳/i;

/** @param {string} s @returns {any} */
function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

// ── transcript tail ──────────────────────────────────────────────────────────────

// Parsed entries from the last TAIL_BYTES. Throws on a missing file; returns [] when
// nothing parses, which the caller treats as "malformed" and goes silent.
/** @param {string} file @returns {Entry[]} */
function readTail(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let lines = buf.toString("utf8").split("\n");
    if (size > len) lines = lines.slice(1); // first line is cut mid-record
    const out = [];
    for (const l of lines) {
      if (!l.trim()) continue;
      const o = safeParse(l);
      if (o && typeof o === "object") out.push(o);
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} s @param {string} name */
function tag(s, name) {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(s);
  return m ? m[1].trim() : null;
}

// Fallback when `background_tasks` is absent: launches confirmed by their tool result
// (Bash `backgroundTaskId`; Agent `isAsync` / `async_launched`), minus any that a
// task-notification reported terminal or TaskStop stopped. Teammates are long-lived by
// design and are not counted.
/** @param {Entry[]} entries */
function pendingFromTranscript(entries) {
  const pending = new Map(); // tool_use id -> task id
  const done = new Set(); // tool_use ids and task ids reported terminal
  const daemons = new Set(); // tool_use ids launched with the [daemon] marker
  for (const e of entries) {
    if (e.type === "assistant") {
      for (const b of blocks(e)) {
        if (b && b.type === "tool_use" && b.name === "TaskStop" && b.input && b.input.task_id) {
          done.add(String(b.input.task_id));
        }
        const desc = b && b.type === "tool_use" && b.input && /** @type {any} */ (b.input).description;
        if (b && b.id && typeof desc === "string" && DAEMON.test(desc)) daemons.add(String(b.id));
      }
      continue;
    }
    if (e.type !== "user") continue;
    const r = e.toolUseResult;
    for (const b of blocks(e)) {
      if (!b || b.type !== "tool_result" || !b.tool_use_id || !r || typeof r !== "object") continue;
      const taskId = r.backgroundTaskId || ((r.isAsync === true || r.status === "async_launched") && r.agentId);
      if (taskId) pending.set(String(b.tool_use_id), String(taskId));
    }
    const text = userText(e);
    if (text.includes("<task-notification>")) {
      const status = tag(text, "status");
      if (status && TERMINAL.test(status)) {
        const tu = tag(text, "tool-use-id");
        const ti = tag(text, "task-id");
        if (tu) done.add(tu);
        if (ti) done.add(ti);
      }
    }
  }
  let n = 0;
  for (const [tu, ti] of pending) if (!done.has(tu) && !done.has(ti) && !daemons.has(tu)) n++;
  return n;
}

// ── output ───────────────────────────────────────────────────────────────────────

function logDir() {
  if (process.env.CLAUDE_PLUGIN_DATA) return process.env.CLAUDE_PLUGIN_DATA;
  const state = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(state, "brain-signals");
}

/** @param {Case[]} cases @param {unknown} sessionId @param {object[] | null} tasks */
function logCases(cases, sessionId, tasks) {
  try {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString();
    const sid = typeof sessionId === "string" ? sessionId : null;
    const lines = cases
      .map((c) => JSON.stringify(c === "silent-wait" && tasks ? { ts, case: c, session_id: sid, tasks } : { ts, case: c, session_id: sid }))
      .join("\n");
    fs.appendFileSync(path.join(dir, "stop-limbo.jsonl"), lines + "\n");
  } catch {
    // a log that cannot be written must not suppress the warning
  }
}

// Shown only when the kill switch turns the block into a warning.
const WARN_OPEN_DECISION =
  "brain-signals stop-limbo (warn only): [open-decision] the reply leaves a decision open in prose, with no AskUserQuestion options after it.";

// What the model reads when open-decision blocks. It says how to finish, not only what
// was wrong, and leaves an exit for a reply that needs no answer at all.
const BLOCK_REASON =
  "brain-signals stop-limbo [open-decision]: your reply leaves a decision open in prose (a question, an offer such as \"I can also…\" or \"your call\", or an options / follow-ups list), with no AskUserQuestion call after it. " +
  "If you need the user's answer, call AskUserQuestion now with click-to-select options: each a short label and a description, " +
  "the recommended option first with a label ending in \"(Recommended)\", multiSelect when choices combine. " +
  "If no answer is needed, end with a plain statement instead. Do not repeat the rest of the reply.";

// A native `background_tasks` entry that means "paused, waiting". Teammates (Agent Teams)
// are long-lived by design, like the transcript fallback's `teammate_spawned`, so a lead
// session would otherwise warn on every reply while its team exists.
// Typed as the SDK's entry, but still guarded: the payload is untrusted JSON.
/** @param {BackgroundTaskSummary} t */
function inFlight(t) {
  if (!t || typeof t !== "object" || t.type === "teammate") return false;
  const status = String(t.status || "");
  if (TERMINAL.test(status) || IDLE.test(status)) return false;
  return !DAEMON.test(String(t.description || ""));
}

/** @param {string} p */
function expandHome(p) {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

function main() {
  /** @type {StopHookInput | undefined} */
  const input = safeParse(fs.readFileSync(0, "utf8"));
  if (!input || typeof input !== "object") return;
  if (input.stop_hook_active === true) return;

  /** @type {Entry[] | null} */
  let entries = null;
  const transcript = () => {
    if (entries === null) {
      if (typeof input.transcript_path !== "string") throw new Error("no transcript");
      entries = readTail(expandHome(input.transcript_path));
      if (!entries.length) throw new Error("malformed transcript");
    }
    return entries;
  };

  const native = typeof input.last_assistant_message === "string";
  const finalText = native ? input.last_assistant_message : finalTextFrom(currentTurnBlocks(transcript()));

  /** @type {Case[]} */
  const cases = [];

  const live = Array.isArray(input.background_tasks) ? input.background_tasks.filter(inFlight) : null;
  const running = live ? live.length : pendingFromTranscript(transcript());
  // What the log names: type, status and a description prefix only, never reply text.
  const tasks = live
    ? live.map((t) => ({ type: String(t.type || ""), status: String(t.status || ""), description: String(t.description || "").slice(0, 80) }))
    : null;
  if (running > 0 && !WAIT.test(normalize(finalText))) cases.push("silent-wait");

  // The AskUserQuestion exemption is only visible in the transcript. When it cannot be
  // read, this case cannot be decided, so it stays silent rather than guess.
  if (isOpenDecision(finalText)) {
    let asked = true;
    try {
      asked = askedAfterText(currentTurnBlocks(transcript()));
    } catch {
      asked = true;
    }
    if (!asked) cases.push("open-decision");
  }

  if (!cases.length) return;
  logCases(cases, input.session_id, tasks);
  // silent-wait is log-only: it never prints.
  if (!cases.includes("open-decision")) return;
  /** @type {SyncHookJSONOutput} */
  const out =
    process.env.BRAIN_SIGNALS_STOP_LIMBO_BLOCK === "0"
      ? { systemMessage: WARN_OPEN_DECISION }
      : { decision: "block", reason: BLOCK_REASON };
  process.stdout.write(JSON.stringify(out));
}

try {
  main();
} catch {
  // fail open: no output, exit 0
}
process.exitCode = 0;
