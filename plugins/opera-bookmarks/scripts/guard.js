#!/usr/bin/env node
// @ts-check
/**
 * opera-bookmarks guard: keeps every bookmark change on the CLI's fixed verbs.
 *
 *   guard.js pre   PreToolUse (Bash, Write/Edit/MultiEdit/NotebookEdit, mcp__*). Denies:
 *     (i)   a write to Opera's Bookmarks / Bookmarks.bak file, or to this plugin's own state
 *           (session previews, audit log): Write/Edit on the path, or a Bash redirect, cp/mv/
 *           rm/tee/… target, or sed -i / perl -i on it. Reading the file stays allowed.
 *     (ii)  ad-hoc chrome.bookmarks or CDP-bookmark code: a Bash segment, MCP tool input
 *           (evaluate_script, browser_evaluate, …) or a written script that contains it.
 *           A search or read (grep, rg, git, cat with no redirect, …) passes, and so do edits
 *           to this plugin's own source and to .md files.
 *     (iii) `opera-bookmarks rm` of more ids than guard.previewThreshold, unless EVERY id
 *           appeared in a --json output earlier in this session; `dedupe --apply` unless a
 *           bare `dedupe <same folder, same spelling> --json` ran earlier in this session;
 *           `rm`/`mv` with ids that are not literal digits ($(…), $VAR) or fed by xargs.
 *     (iv)  `opera-bookmarks … --unmasked`: it prints Pinboards board tokens, which every
 *           other run masks; the flag is for in-process callers (opera-pinboards) only.
 *   guard.js post  PostToolUse (Bash). Records the ids of an `opera-bookmarks … --json` run
 *           (alone on its command line) per session, for (iii): from the JSON, or, when it
 *           was piped through a filter, every whole number printed. Silent; never blocks.
 *
 * A deny exits 2 with the reason on stderr (this repo's convention for a blocking guard,
 * CLAUDE.md § Conventions; same as totp-guard.js). Anything else exits 0 with no output.
 * Deterministic on purpose: a command hook, not a prompt hook.
 *
 * Settings (guard.enable, guard.previewThreshold) come from ../lib/config.js, the one loader
 * over ../config.schema.json. Session state lives in $CLAUDE_PLUGIN_DATA (else the XDG state
 * dir), like ci-watch's watcher state.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { loadConfig, STATE_DIR } = require("../lib/config.js");

const CLI = "opera-bookmarks";
const CHROME_BM = /chrome\s*(\.\s*|\[\s*["'`])bookmarks\b/;
const CDP_WS = /ws:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/devtools\//;
const SAFE_READERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "git", "gh", "cat", "less", "head", "tail", "wc", "ls", "diff", "jq", "glab", "sed"]);
const LAST_TARGET = new Set(["cp", "mv", "install", "rsync", "ditto", "ln"]);
const ALL_TARGETS = new Set(["rm", "tee", "truncate", "touch", "shred", "unlink", "chmod"]);

/** @typedef {import("./shell-split.js").Segment} Segment */
// The splitter is shell-split.js (one source, shared by copy; see its header).
const { parse, segments, base } = require("./shell-split.js");

/** @param {Record<string, any>} cfg */
function protectedPaths(cfg) {
  const dirs = [sessionsDir(), path.dirname(cfg["audit.path"])];
  /** @param {string} p */
  return (p) => {
    const b = base(p);
    if ((b === "Bookmarks" || b === "Bookmarks.bak") && (/com\.operasoftware\.Opera/i.test(p) || p.startsWith(cfg.profile) || /opera/i.test(p)))
      return `Opera's ${b} file`;
    if (p === cfg["audit.path"]) return "the opera-bookmarks audit log";
    if (dirs.some((d) => p === d || p.startsWith(`${d}/`))) return "opera-bookmarks' own state";
    return null;
  };
}

function sessionsDir() {
  return process.env.CLAUDE_PLUGIN_DATA ? path.join(process.env.CLAUDE_PLUGIN_DATA, "sessions") : path.join(STATE_DIR, "sessions");
}
/** @param {string} sid */
const statePath = (sid) => path.join(sessionsDir(), `${String(sid || "none").replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
/** @param {string} sid @returns {{ ids: string[], dedupe: Record<string, string[]> }} */
function readState(sid) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(sid), "utf8"));
    return { ids: Array.isArray(s.ids) ? s.ids.map(String) : [], dedupe: s.dedupe && typeof s.dedupe === "object" ? s.dedupe : {} };
  } catch {
    return { ids: [], dedupe: {} };
  }
}

/**
 * The CLI's own grammar, enough to find the verb, positionals and flags.
 * @param {string[]} w words after the command name
 */
function cliArgs(w) {
  const VALUE = new Set(["--to", "--index", "--in", "--depth", "--format", "--root"]);
  /** @type {string[]} */
  const pos = [];
  const flags = new Set();
  for (let i = 0; i < w.length; i++) {
    if (VALUE.has(w[i])) i++;
    else if (w[i].startsWith("--")) flags.add(w[i]);
    else pos.push(w[i]);
  }
  return { verb: pos.shift() || "", pos, flags };
}

/** @param {any} input @param {Record<string, any>} cfg @returns {string | null} */
function pre(input, cfg) {
  const tool = String(input.tool_name || "");
  const ti = input.tool_input || {};
  const isProtected = protectedPaths(cfg);

  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) {
    const p = String(ti.file_path || ti.notebook_path || "");
    const what = isProtected(p);
    if (what) return `${what} is changed only through \`${CLI}\` (it writes through Opera's own API so sync carries it); never edit it directly.`;
    const text = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((/** @type {any} */ e) => e.new_string) : [])].join("\n");
    if (CHROME_BM.test(text) && !/\.(md|markdown|txt)$/i.test(p) && !p.includes("/plugins/opera-bookmarks/"))
      return `this file would hold ad-hoc chrome.bookmarks code. Use \`${CLI}\` verbs (ls, find, mkdir, add, mv, rm, dedupe, export); see the opera-bookmarks skill.`;
    return null;
  }

  if (tool.startsWith("mcp__")) {
    const text = JSON.stringify(ti);
    if (CHROME_BM.test(text) || (CDP_WS.test(text) && /bookmark/i.test(text)))
      return `ad-hoc chrome.bookmarks code through ${tool}. Use \`${CLI}\` verbs instead; they run the same API with fixed, audited operations.`;
    return null;
  }

  if (tool !== "Bash") return null;
  const cmd = String(ti.command || "");
  const state = readState(input.session_id);
  for (const s of segments(cmd)) {
    const name = base(s.words[0] || "");
    const args = s.words.slice(1);
    const text = `${s.words.join(" ")}\n${s.body}`;
    const readOnly = SAFE_READERS.has(name) && !s.redirects.length && !(name === "sed" && args.some((a) => /^-i/.test(a)));

    // (ii) ad-hoc bookmark code
    if ((CHROME_BM.test(text) || (CDP_WS.test(text) && /bookmark/i.test(text))) && !readOnly && name !== CLI)
      return `ad-hoc chrome.bookmarks / CDP bookmark code. Use \`${CLI}\` verbs (ls, find, mkdir, add, mv, rm, dedupe, export); see the opera-bookmarks skill.`;

    // (i) file writes
    /** @type {string[]} */
    let targets = [...s.redirects];
    const files = args.filter((a) => !a.startsWith("-"));
    if (LAST_TARGET.has(name) && files.length) targets.push(files[files.length - 1]);
    if (ALL_TARGETS.has(name)) targets.push(...files);
    if ((name === "sed" || name === "perl") && args.some((a) => /^-[a-z]*i/.test(a))) targets.push(...files);
    if (name === "dd") targets.push(...args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
    for (const t of targets) {
      // Expand ~ and $VARS this hook can see (HOME, CLAUDE_PLUGIN_DATA, XDG_*), so a target
      // written through a variable still matches.
      const expanded = t
        .replace(/^~(?=\/)/, process.env.HOME || "~")
        .replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, v) => process.env[v] ?? m);
      const what = isProtected(expanded);
      if (what) return `${what} is changed only through \`${CLI}\`; never write it from the shell.`;
    }

    // (iii) bulk removals need a preview
    if (name === CLI) {
      const { verb, pos, flags } = cliArgs(args);
      const limit = cfg["guard.previewThreshold"];
      // (iv) --unmasked prints Pinboards board tokens; it exists for in-process callers
      // (opera-pinboards), never for a command an agent runs and reads.
      if (flags.has("--unmasked"))
        return `\`${CLI} --unmasked\` prints Pinboards board tokens. Drop the flag (output masks them as <token>); for boards and pins use \`opera-pinboards\`.`;
      // Ids built at run time ($(…), $VAR, globs, xargs) hide how many there are: rm and mv
      // take literal ids only, so the count the threshold sees is the count that runs.
      if ((verb === "rm" || verb === "mv") && pos.some((id) => !/^\d+$/.test(id)))
        return `\`${CLI} ${verb}\` takes literal node ids (digits). Ids from a substitution or variable hide how many it removes: list them with --json first, then pass them literally.`;
      if (verb === "rm" && s.words.length && base(s.words[0]) === CLI && /\bxargs\b/.test(cmd))
        return `\`${CLI} rm\` fed by xargs hides how many ids it removes: list them with --json first, then pass them literally.`;
      if (verb === "rm" && pos.length > limit) {
        const seen = new Set(state.ids);
        const unseen = pos.filter((id) => !seen.has(id));
        if (unseen.length)
          return `\`${CLI} rm\` of ${pos.length} ids (more than guard.previewThreshold=${limit}) needs every id to appear in a --json preview first (e.g. \`${CLI} ls <folder> --json\` or \`find … --json\`). Not previewed this session: ${unseen.slice(0, 10).join(", ")}${unseen.length > 10 ? ", …" : ""}.`;
      }
      if (verb === "dedupe" && flags.has("--apply")) {
        const scope = pos[0] || "*";
        if (!state.dedupe[scope])
          return `\`${CLI} dedupe ${pos[0] ? `${scope} ` : ""}--apply\` needs \`${CLI} dedupe ${pos[0] ? `${scope} ` : ""}--json\` earlier in this session, so the ids it trashes were shown first.`;
      }
    }
  }
  return null;
}

/** @param {any} input */
function post(input) {
  if (input.tool_name !== "Bash") return;
  const cmd = String((input.tool_input || {}).command || "");
  const runs = segments(cmd).filter((s) => base(s.words[0] || "") === CLI && s.words.includes("--json"));
  if (runs.length !== 1) return; // two outputs on one stdout cannot be told apart
  const resp = input.tool_response || {};
  const out = typeof resp === "string" ? resp : String(resp.stdout || "");
  /** @type {any} */
  let data = null;
  try {
    data = JSON.parse(out);
  } catch {
    /* piped through jq or similar: fall back to the id-shaped tokens below */
  }
  // A lone id (`jq -r '… | .id'` printing `1001`, or `"1001"` without -r) is valid JSON too,
  // but a scalar has no `.id` to walk: treat it as filtered text, or the id is dropped.
  if (data === null || typeof data !== "object") data = null;
  /** @type {Set<string>} */
  const ids = new Set();
  // Not JSON (e.g. `ls 21 --json | jq -r '.[].id'`): every whole number the agent was shown
  // counts as previewed. The rule is "the ids were on screen first", and they were.
  if (data === null) for (const m of out.match(/\b\d+\b/g) || []) ids.add(m);
  /** @param {any} v */
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (typeof v.id === "string" || typeof v.id === "number") ids.add(String(v.id));
      Object.values(v).forEach(walk);
    }
  };
  walk(data);
  const { verb, pos, flags } = cliArgs(runs[0].words.slice(1));
  const sid = input.session_id;
  const state = readState(sid);
  for (const id of ids) if (!state.ids.includes(id)) state.ids.push(id);
  if (verb === "dedupe" && !flags.has("--apply") && data && Array.isArray(data.groups))
    state.dedupe[pos[0] || "*"] = data.groups.flatMap((/** @type {any[]} */ g) => g.slice(1).map((n) => String(n.id)));
  if (state.ids.length > 50000) state.ids = state.ids.slice(-50000);
  fs.mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(statePath(sid), JSON.stringify(state), { mode: 0o600 });
}

function main() {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    process.exit(0);
  }
  /** @type {any} */
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0);
  }
  const cfg = loadConfig().values;
  if (!cfg["guard.enable"]) process.exit(0);
  if (process.argv[2] === "post") {
    try {
      post(input);
    } catch {
      /* a recorder never blocks */
    }
    process.exit(0);
  }
  const reason = pre(input, cfg);
  if (reason) {
    process.stderr.write(`opera-bookmarks guard: ${reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (require.main === module) main();
module.exports = { parse, segments, pre, post };
