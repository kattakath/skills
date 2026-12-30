#!/usr/bin/env node
// @ts-check
/**
 * task-list: keep the native Claude Code task list live in every TOP-LEVEL session.
 * One script, one event per argv[2]. Every line it emits is a section of ../conduct.md,
 * the one home of that rule; nothing here restates it.
 *
 *   ups         UserPromptSubmit. A short prompt that names the task list ("show me the
 *               task list") gets the `task-list-ask` section. Anchored on SHAPE, not only
 *               on the words: at most PROMPT_MAX chars and not starting with `<`, so a
 *               peer's brief or a task-notification that mentions the list stays quiet.
 *   post        PostToolUse(Write|Edit|MultiEdit|Bash). A write to a ledger, a
 *               `.claude/plans/` file or a FIRST-MESSAGE brief (for Bash: a `>`, `>>` or
 *               `tee [-a]` target) gets the `plan-file` section, once per session; the
 *               SessionStart `compact` event re-arms it.
 *   stop        Stop. When THIS turn wrote such a file and no task tool has been used since
 *               the last compaction (or session start), it WARNS: `systemMessage`, shown to
 *               the user, plus a log line. Once per session, re-armed by compaction.
 *               PROJECT_SESSIONS_TASK_LIST_STOP=0 turns it off; =block makes it continue
 *               the turn with `decision: "block"` instead (not the default: switching to
 *               block is the operator's call, after the replay's false-warn count).
 *   start       SessionStart (startup|resume|compact). The `core` section as context, plus
 *               `project-session` and `hub` in this repo's project session and `coordinator`
 *               in any other top-level session, then `delegation`; the per-session markers
 *               cleared on `compact`.
 *   precompact  PreCompact. The `precompact` section on stdout, which Claude Code uses as
 *               instructions for the compaction summary.
 *
 * GATE (P0): top-level sessions only. Hooks also run inside subagents, and then the input
 * carries `agent_id` ("Unique identifier for the subagent or in-process teammate the hook
 * fires in", hooks reference). `agent_type` alone is NOT a subagent: it is also set on a
 * `claude --agent <name>` main session, which is top-level.
 *
 * FAIL OPEN: any error, a missing conduct file or section, unparseable stdin, an unreadable
 * transcript -> exit 0, no output. Nothing it prints comes from a file's contents or the
 * prompt; the log holds ts, case and session_id only.
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const CONDUCT = path.join(__dirname, "..", "conduct.md");
const PROMPT_MAX = 200;
const TAIL_BYTES = 4 * 1024 * 1024; // the current turn and usually the last compaction
const TASK_LIST = /\btask[\s-]?(?:list|panel)s?\b/i;
// Tools that WRITE the list. A read (TaskList, TaskGet) does not count: an empty TaskList is
// the very failure this guards (replay of the incident transcript: the only post-compaction
// task call was a TaskList that returned "No tasks found").
const TASK_TOOLS = new Set(["TaskCreate", "TaskUpdate", "TodoWrite"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);

// The transcript JSONL has no published type; only the fields read here are named.
/** @typedef {{ type?: string, name?: string, input?: any, text?: unknown }} Block */
/** @typedef {{ type?: string, subtype?: string, isMeta?: boolean, isSidechain?: boolean, message?: { content?: unknown } }} Entry */

/** @param {string} s @returns {any} */
function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** The body of `## <key>` in conduct.md, as one line. Throws when absent (fail open upstream). */
/** @param {string} key @param {string} [file] */
function section(key, file = CONDUCT) {
  const text = fs.readFileSync(file, "utf8");
  const parts = text.split(/^## /m);
  for (const p of parts.slice(1)) {
    const nl = p.indexOf("\n");
    if (p.slice(0, nl).trim() === key) {
      const body = p.slice(nl + 1).replace(/\s+/g, " ").trim();
      if (body) return body;
    }
  }
  throw new Error(`conduct.md has no section ${key}`);
}

// ── host words for the `hub` section ─────────────────────────────────────────────
// conduct.md names no runner: these come from the host's env (CLAUDE.md § Conventions, per-host
// values by env), validated because they land in model context. Unset or invalid drops only
// these words, never the section: the generic wording below stands in.
//   PROJECT_SESSIONS_RUNNER                the sandboxed runner's command prefix (e.g. `run-`)
//   PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX  the prefix of a job's branch name (e.g. `run/`)
const RUNNER_RE = /^[A-Za-z0-9._-]{1,40}$/;
const BRANCH_PREFIX_RE = /^[A-Za-z0-9._/-]{1,40}$/;

/** The runner's command prefix, or null when unset or invalid. @param {NodeJS.ProcessEnv} [env] */
function runnerPrefix(env = process.env) {
  const v = env.PROJECT_SESSIONS_RUNNER || "";
  return RUNNER_RE.test(v) ? v : null;
}

/** The `hub` section with its placeholders filled. @param {NodeJS.ProcessEnv} [env] @param {string} [file] */
function hubSection(env = process.env, file = CONDUCT) {
  const runner = runnerPrefix(env);
  const bp = env.PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX || "";
  const words = {
    runner: runner ? `the sandboxed runner (commands that start \`${runner}\`)` : "the host's sandboxed runner (none is configured here, so do the work in this session)",
    branch: `\`${BRANCH_PREFIX_RE.test(bp) ? bp : ""}<job id>\``,
  };
  return section("hub", file).replace(/\{(runner|branch)\}/g, (_, k) => words[/** @type {"runner" | "branch"} */ (k)]);
}

/** A ledger, a `.claude/plans/` file or a FIRST-MESSAGE brief. @param {unknown} p */
function isPlanFile(p) {
  if (typeof p !== "string" || !p) return false;
  const base = path.basename(p);
  return /ledger/i.test(base) || /^FIRST-MESSAGE/i.test(base) || /(?:^|[\\/])\.claude[\\/]plans[\\/]/.test(p);
}

// Redirect targets in a shell command: `> f`, `>> f`, `tee f`, `tee -a f`. Every line is
// scanned (a heredoc body can hold a stray `>`, but a target still has to be a plan file).
const REDIRECT = /(?:^|[^<>&0-9])>>?\s*("[^"]+"|'[^']+'|[^\s;&|<>()]+)|\btee\s+(?:-a\s+|--append\s+)?("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g;

/** True when a Bash command writes (redirect or tee) to a plan file. @param {unknown} cmd */
function bashWritesPlan(cmd) {
  if (typeof cmd !== "string") return false;
  for (const m of cmd.matchAll(REDIRECT)) {
    const target = (m[1] || m[2] || "").replace(/^["']|["']$/g, "");
    if (isPlanFile(target)) return true;
  }
  return false;
}

/** A Write/Edit to a plan file, or a Bash command that writes one. @param {unknown} name @param {any} input */
function toolWritesPlan(name, input) {
  if (!input || typeof input !== "object") return false;
  if (name === "Bash") return bashWritesPlan(input.command);
  return WRITE_TOOLS.has(String(name)) && isPlanFile(input.file_path);
}

/** @param {unknown} prompt */
function isTaskListAsk(prompt) {
  if (typeof prompt !== "string") return false;
  const p = prompt.trim();
  if (/<(?:cross-session-message|task-notification)\b/.test(p)) return false; // anywhere, not only at the start
  // Building a task list (a README section, a UI) is not asking for yours.
  if (/\b(?:add|build|create|implement|write|make|design|render|style)\b[^.?!]{0,40}\btask[\s-]?(?:list|panel)/i.test(p)) return false;
  return p.length > 0 && p.length <= PROMPT_MAX && !p.startsWith("<") && TASK_LIST.test(p);
}

/**
 * P0's precise check, at SessionStart only (one `claude agents` call, as the existing
 * session-start hook already pays): is this THIS repo's named project session?
 * `scripts/project-session role` answers `project <name>`; anything else, an error or the 3 s
 * bound -> false. hooks/launch-guard.js asks the same question through `projectRole`.
 * @param {any} input
 */
function isProjectSession(input) {
  return projectRole(input) === "project";
}

/**
 * `project` when `role` confirms this session is the repo's project session; otherwise why
 * not: `other`, `no-session`, `timeout` or `failed`.
 * @param {any} input @param {number} [timeoutMs]
 */
function projectRole(input, timeoutMs = 3000) {
  if (typeof input.session_id !== "string" || !input.session_id) return "no-session";
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const bin = path.join(__dirname, "..", "scripts", "project-session");
  const r = require("child_process").spawnSync(bin, ["role", cwd, "--session", input.session_id], {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.error && /** @type {any} */ (r.error).code === "ETIMEDOUT") return "timeout";
  if (r.signal) return "timeout";
  if (r.status !== 0) return "failed";
  if (/^project \S/.test(r.stdout || "")) return "project";
  return /^other \S/.test(r.stdout || "") ? "other" : "failed";
}

// ── per-session markers ──────────────────────────────────────────────────────────

/** @param {unknown} sid @param {string} kind */
function marker(sid, kind) {
  if (typeof sid !== "string" || !sid) return null;
  return path.join(os.tmpdir(), "project-sessions-task-list", `${sid.replace(/[^A-Za-z0-9_-]/g, "-")}.${kind}`);
}

/** True the first time per session (and kind); writes the marker. No session id -> true. */
/** @param {unknown} sid @param {string} kind */
function firstTime(sid, kind) {
  const m = marker(sid, kind);
  if (!m) return true;
  if (fs.existsSync(m)) return false;
  try {
    fs.mkdirSync(path.dirname(m), { recursive: true });
    fs.writeFileSync(m, "");
  } catch {
    // a marker that cannot be written means the line may repeat; never that it is lost
  }
  return true;
}

/** @param {unknown} sid */
function rearm(sid) {
  for (const kind of ["plan", "stop"]) {
    const m = marker(sid, kind);
    if (m) fs.rmSync(m, { force: true });
  }
}

// ── transcript ───────────────────────────────────────────────────────────────────

/** @param {string} file @returns {{ entries: Entry[], whole: boolean }} */
function readTail(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let lines = buf.toString("utf8").split("\n");
    if (size > len) lines = lines.slice(1); // cut mid-record
    /** @type {Entry[]} */
    const entries = [];
    for (const l of lines) {
      const o = l.trim() ? safeParse(l) : undefined;
      if (o && typeof o === "object") entries.push(o);
    }
    return { entries, whole: size <= len };
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {Entry | undefined} e @returns {Block[]} */
function blocks(e) {
  const c = e && e.message && e.message.content;
  return Array.isArray(c) ? c : [];
}

/** A user entry that starts a turn: not meta, not a tool result. @param {Entry} e */
function startsTurn(e) {
  if (!e || e.type !== "user" || e.isMeta === true || e.isSidechain === true) return false;
  return !blocks(e).some((b) => b && b.type === "tool_result");
}

/** @param {Entry} e */
function isBoundary(e) {
  return e && e.type === "system" && e.subtype === "compact_boundary";
}

/** @param {Entry} e @param {(b: Block) => boolean} pred */
function assistantHas(e, pred) {
  return e && e.type === "assistant" && e.isSidechain !== true && blocks(e).some((b) => b && b.type === "tool_use" && pred(b));
}

/** @param {Block} b */
const writesPlan = (b) => toolWritesPlan(b.name, b.input);
/** @param {Block} b */
const usesTasks = (b) => TASK_TOOLS.has(String(b.name));

/**
 * The Stop predicate, shared with the replay (scripts/replay-task-list-stop.js).
 * `entries` ends at the turn being judged. `whole` is true when they start at the file's
 * first line, so "no task tool found" is a fact rather than the edge of the tail.
 * @param {Entry[]} entries @param {boolean} whole @returns {"warn" | null}
 */
function judgeStop(entries, whole) {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    // A turn never spans a compaction: a write before the boundary is history.
    if (startsTurn(entries[i]) || isBoundary(entries[i])) {
      start = i + 1;
      break;
    }
  }
  // A refused or failed call wrote nothing (real smoke: a denied `echo >> ledger` warned).
  const failed = new Set();
  for (const e of entries.slice(start)) {
    if (e.type !== "user") continue;
    for (const b of blocks(e)) if (b && b.type === "tool_result" && /** @type {any} */ (b).is_error === true) failed.add(/** @type {any} */ (b).tool_use_id);
  }
  /** @param {Block} b */
  const wrotePlan = (b) => writesPlan(b) && !failed.has(/** @type {any} */ (b).id);
  if (!entries.slice(start).some((e) => assistantHas(e, wrotePlan))) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (assistantHas(e, usesTasks)) return null;
    if (isBoundary(e)) return "warn";
  }
  return whole ? "warn" : null; // past the tail without a boundary: cannot tell, stay quiet
}

// ── events ───────────────────────────────────────────────────────────────────────

/** @param {string} event @param {string} text */
function context(event, text) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}

/** @param {string} p */
function expandHome(p) {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

function logDir() {
  if (process.env.CLAUDE_PLUGIN_DATA) return process.env.CLAUDE_PLUGIN_DATA;
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "project-sessions");
}

/** @param {string} kase @param {unknown} sid */
function log(kase, sid) {
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    const line = { ts: new Date().toISOString(), case: kase, session_id: typeof sid === "string" ? sid : null };
    fs.appendFileSync(path.join(logDir(), "task-list.jsonl"), JSON.stringify(line) + "\n");
  } catch {
    // a log that cannot be written must not suppress the warning
  }
}

/** @param {string} event @param {any} input */
function run(event, input) {
  if (!input || typeof input !== "object") return;
  if (input.agent_id) return; // P0: a subagent or teammate, never a top-level session
  const sid = input.session_id;
  // Plan mode writes its plan to ~/.claude/plans/ BEFORE approval; tasks then would be
  // premature (replay: 27 of the recent home-plans writes were in plan mode).
  if ((event === "post" || event === "stop") && input.permission_mode === "plan") return;
  switch (event) {
    case "ups":
      if (isTaskListAsk(input.prompt)) context("UserPromptSubmit", `project-sessions: ${section("task-list-ask")}`);
      return;
    case "post": {
      if (!toolWritesPlan(input.tool_name, input.tool_input)) return;
      const text = section("plan-file");
      if (firstTime(sid, "plan")) context("PostToolUse", `project-sessions: ${text}`);
      return;
    }
    case "start": {
      let text = section("core");
      if (input.source === "compact") rearm(sid);
      // In THIS repo's project session, the progress-line and ask-here duty too: the launch
      // prompt carries it only from creation, and a compaction summarizes it away. Every
      // other top-level session may coordinate project sessions, so it gets the
      // `coordinator` section: the executing session asks, the coordinator never re-asks.
      // A project session may also be a hub (heavy work fanned out to sandboxed workers): the
      // `hub` section, its host words from env. One `role` call decides both.
      text += isProjectSession(input) ? ` ${section("project-session")} ${hubSection()}` : ` ${section("coordinator")}`;
      // Every top-level session may delegate, so every one gets the anti-bypass rule.
      text += ` ${section("delegation")}`;
      context("SessionStart", `project-sessions: ${text}`);
      return;
    }
    case "precompact":
      process.stdout.write(section("precompact") + "\n");
      return;
    case "stop": {
      const mode = process.env.PROJECT_SESSIONS_TASK_LIST_STOP || "warn";
      if (mode === "0" || input.stop_hook_active === true) return;
      if (typeof input.transcript_path !== "string") return;
      const { entries, whole } = readTail(expandHome(input.transcript_path));
      if (judgeStop(entries, whole) !== "warn") return;
      const warn = section("stop-warn");
      const core = section("core");
      if (!firstTime(sid, "stop")) return;
      log(mode === "block" ? "block" : "warn", sid);
      if (mode === "block") {
        process.stdout.write(JSON.stringify({ decision: "block", reason: `project-sessions: ${warn} ${core}` }));
      } else {
        process.stdout.write(JSON.stringify({ systemMessage: `project-sessions (warn only): ${warn}` }));
      }
      return;
    }
  }
}

if (require.main === module) {
  try {
    run(process.argv[2] || "", safeParse(fs.readFileSync(0, "utf8")));
  } catch {
    // fail open: no output, exit 0
  }
  process.exitCode = 0;
}

module.exports = { section, hubSection, runnerPrefix, projectRole, isPlanFile, bashWritesPlan, isTaskListAsk, judgeStop, startsTurn, run, PROMPT_MAX };
