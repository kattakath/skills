#!/usr/bin/env node
// @ts-check
/**
 * opera-pinboards guard: keeps every Pinboards read and write on the CLI's fixed verbs.
 *
 *   guard.js pre   PreToolUse (Bash, Write/Edit/MultiEdit/NotebookEdit, mcp__*). Denies:
 *     (i)   a write to this plugin's own state (backups, audit log, thumbnail caches) from the shell or
 *           Write/Edit: only the CLI writes there.
 *     (ii)  a raw call to the Pinboards API (its host, from api.base): curl, wget, a node /
 *           python / any script segment, an MCP tool input, or a written script holding it.
 *     (iii) ad-hoc CDP pinboard code: CDP (a DevTools WebSocket, Runtime.evaluate,
 *           Input.dispatch…) aimed at Pinboards, or any read of the app's `user_token`.
 *   A search or read (grep, rg, git, cat with no redirect, …) passes, and so do edits to this
 *   plugin's own source, to .md files, and to nix-config's style canary (CANARY below).
 *
 * A deny exits 2 with the reason on stderr (this repo's convention for a blocking guard).
 * Anything else exits 0 with no output. Deterministic: a command hook, not a prompt hook.
 *
 * The shell splitter is ./shell-split.js, a byte-identical copy of opera-bookmarks' (a plugin
 * installs as its own subtree, so it cannot require a sibling plugin's file).
 */
"use strict";

const fs = require("node:fs");
const { loadConfig } = require("../lib/config.js");

const CLI = "opera-pinboards";
const CDP_WS = /ws:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/devtools\//;
const CDP_CALL = /\b(Runtime\.evaluate|Input\.dispatch\w+|Target\.(createTarget|attachToTarget)|webSocketDebuggerUrl|\/json\/(list|new|activate))\b/;
const USER_TOKEN = /\buser_token\b/;
/**
 * The one named exemption from (iii) for a WRITE: nix-config's read-only Pinboards style
 * canary, which drives hover (Input.dispatchMouseEvent) and Tab (Input.dispatchKeyEvent) for
 * its layout-shift and Tab-reach benchmark. Operator's choice, 2026-12-22. Write/Edit only:
 * shell commands and MCP inputs are judged as before.
 */
// Any repo's packages/opera-pinboard-check.mjs, on purpose: the canary lives in nix-config, but its
// checkout path differs per machine, and the exemption covers only writing that one file name.
const CANARY = /\/packages\/opera-pinboard-check\.mjs$/;
const SAFE_READERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "git", "gh", "cat", "less", "head", "tail", "wc", "ls", "diff", "glab"]);
const LAST_TARGET = new Set(["cp", "mv", "install", "rsync", "ditto", "ln"]);
const ALL_TARGETS = new Set(["rm", "tee", "truncate", "touch", "shred", "unlink", "chmod"]);

/** @typedef {import("./shell-split.js").Segment} Segment */
// The splitter is shell-split.js (one source, shared by copy; see its header).
const { parse, segments, base } = require("./shell-split.js");

/** @param {Record<string, any>} cfg */
function apiHosts(cfg) {
  /** @type {string[]} */
  const hosts = ["pinboard.opera-api.com"];
  try {
    const h = new URL(String(cfg["api.base"])).hostname;
    if (h && !hosts.includes(h) && !/^(127\.|localhost$|\[?::1)/.test(h)) hosts.push(h);
  } catch {
    /* bad setting: doctor reports it */
  }
  return hosts;
}

/** @param {Record<string, any>} cfg */
function protectedPaths(cfg) {
  // The CLI's state files beside the backups dir (lib/cli.mjs: capturesFile, rethumbCacheFile).
  const beside = cfg["backups.dir"] ? ["thumb-captures.json", "rethumb-cache.json"].map((f) => `${String(cfg["backups.dir"]).replace(/\/+[^/]*\/*$/, "")}/${f}`) : [];
  const roots = [cfg["backups.dir"], cfg["audit.path"], ...beside].filter(Boolean).map(String);
  /** @param {string} p */
  return (p) => roots.some((r) => p === r || p.startsWith(`${r}/`));
}

/** Text aimed at Pinboards that only the CLI should send. @param {string} text @param {string[]} hosts */
function adHoc(text, hosts) {
  if (hosts.some((h) => text.includes(h))) return "a raw call to the Pinboards API";
  if (USER_TOKEN.test(text) && /pinboard/i.test(text)) return "a read of the Pinboards user_token";
  if ((CDP_WS.test(text) || CDP_CALL.test(text)) && /pinboard/i.test(text)) return "ad-hoc CDP pinboard code";
  return null;
}
const VERBS = "boards, ls, export, create, add, rm, normalize, layout, restore, shuffle, rethumb, cycle, thumbs";

/** @param {any} input @param {Record<string, any>} cfg @returns {string | null} */
function pre(input, cfg) {
  const tool = String(input.tool_name || "");
  const ti = input.tool_input || {};
  const hosts = apiHosts(cfg);
  const isProtected = protectedPaths(cfg);

  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) {
    const p = String(ti.file_path || ti.notebook_path || "");
    if (isProtected(p)) return `opera-pinboards' own state (backups, audit log) is written only by \`${CLI}\`.`;
    const text = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((/** @type {any} */ e) => e.new_string) : [])].join("\n");
    const what = adHoc(text, hosts);
    if (what && !/\.(md|markdown|txt)$/i.test(p) && !p.includes("/plugins/opera-pinboards/") && !CANARY.test(p))
      return `this file would hold ${what}. Use \`${CLI}\` verbs (${VERBS}); see the opera-pinboards skill.`;
    return null;
  }

  if (tool.startsWith("mcp__")) {
    const what = adHoc(JSON.stringify(ti), hosts);
    if (what) return `${what} through ${tool}. Use \`${CLI}\` verbs (${VERBS}); they make the same calls without printing a token.`;
    return null;
  }

  if (tool !== "Bash") return null;
  const cmd = String(ti.command || "");
  for (const s of segments(cmd)) {
    const name = base(s.words[0] || "");
    const args = s.words.slice(1);
    const text = `${s.words.join(" ")}\n${s.body}`;
    const readOnly = SAFE_READERS.has(name) && !s.redirects.length;

    // (ii) + (iii)
    const what = name === CLI || readOnly ? null : adHoc(text, hosts);
    if (what) return `${what}. Use \`${CLI}\` verbs (${VERBS}); see the opera-pinboards skill.`;

    // (i) file writes into this plugin's state
    /** @type {string[]} */
    const targets = [...s.redirects];
    const files = args.filter((a) => !a.startsWith("-"));
    if (LAST_TARGET.has(name) && files.length) targets.push(files[files.length - 1]);
    if (ALL_TARGETS.has(name)) targets.push(...files);
    if ((name === "sed" || name === "perl") && args.some((a) => /^-[a-z]*i/.test(a))) targets.push(...files);
    for (const t of targets) {
      const expanded = t.replace(/^~(?=\/)/, process.env.HOME || "~").replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, v) => process.env[v] ?? m);
      if (isProtected(expanded)) return `opera-pinboards' own state (backups, audit log) is written only by \`${CLI}\`; never from the shell.`;
    }
  }
  return null;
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
  const reason = pre(input, cfg);
  if (reason) {
    process.stderr.write(`opera-pinboards guard: ${reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (require.main === module) main();
module.exports = { parse, segments, pre };
