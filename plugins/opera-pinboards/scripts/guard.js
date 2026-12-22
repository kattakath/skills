#!/usr/bin/env node
// @ts-check
/**
 * opera-pinboards guard: keeps every Pinboards read and write on the CLI's fixed verbs.
 *
 *   guard.js pre   PreToolUse (Bash, Write/Edit/MultiEdit/NotebookEdit, mcp__*). Denies:
 *     (i)   a write to this plugin's own state (backups, audit log) from the shell or
 *           Write/Edit: only the CLI writes there.
 *     (ii)  a raw call to the Pinboards API (its host, from api.base): curl, wget, a node /
 *           python / any script segment, an MCP tool input, or a written script holding it.
 *     (iii) ad-hoc CDP pinboard code: CDP (a DevTools WebSocket, Runtime.evaluate,
 *           Input.dispatch…) aimed at Pinboards, or any read of the app's `user_token`.
 *     (iv)  listing the `pinboard` bookmark root (`opera-bookmarks ls|tree|export pinboard`):
 *           its URLs carry the board tokens. `opera-pinboards boards` prints ids and names.
 *   A search or read (grep, rg, git, cat with no redirect, …) passes, and so do edits to this
 *   plugin's own source and to .md files.
 *
 * A deny exits 2 with the reason on stderr (this repo's convention for a blocking guard).
 * Anything else exits 0 with no output. Deterministic: a command hook, not a prompt hook.
 *
 * The shell splitter (parse/unwrap/segments) is a copy of opera-bookmarks' guard.js: a plugin
 * installs as its own subtree, so it cannot require a sibling plugin's file.
 */
"use strict";

const fs = require("node:fs");
const { loadConfig } = require("../lib/config.js");

const CLI = "opera-pinboards";
const CDP_WS = /ws:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/devtools\//;
const CDP_CALL = /\b(Runtime\.evaluate|Input\.dispatch\w+|Target\.(createTarget|attachToTarget)|webSocketDebuggerUrl|\/json\/(list|new|activate))\b/;
const USER_TOKEN = /\buser_token\b/;
const SAFE_READERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "git", "gh", "cat", "less", "head", "tail", "wc", "ls", "diff", "glab"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const WRAPPERS = new Set(["env", "sudo", "command", "exec", "nice", "nohup", "time", "timeout", "xargs"]);
const LAST_TARGET = new Set(["cp", "mv", "install", "rsync", "ditto", "ln"]);
const ALL_TARGETS = new Set(["rm", "tee", "truncate", "touch", "shred", "unlink", "chmod"]);

/** @typedef {{ words: string[], redirects: string[], body: string }} Segment */

/**
 * Split a command into simple commands: quote-aware words, output-redirect targets, and the
 * heredoc body the segment reads. Separators: ; & | && || newline ( ).
 * @param {string} cmd
 * @returns {Segment[]}
 */
function parse(cmd) {
  /** @type {Segment[]} */
  const segs = [];
  /** @type {Segment} */
  let seg = { words: [], redirects: [], body: "" };
  /** @type {{ seg: Segment, tag: string, dash: boolean }[]} */
  let pending = [];
  let word = "";
  let inWord = false;
  let redirectNext = false;
  let heredocNext = /** @type {null | { dash: boolean }} */ (null);
  const flushWord = () => {
    if (inWord) {
      if (heredocNext) {
        pending.push({ seg, tag: word, dash: heredocNext.dash });
        heredocNext = null;
      } else if (redirectNext) {
        seg.redirects.push(word);
        redirectNext = false;
      } else seg.words.push(word);
    }
    word = "";
    inWord = false;
  };
  const flushSeg = () => {
    flushWord();
    if (seg.words.length || seg.redirects.length || pending.some((p) => p.seg === seg)) segs.push(seg);
    seg = { words: [], redirects: [], body: "" };
  };
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === "\\" && i + 1 < cmd.length) {
      word += cmd[i + 1];
      inWord = true;
      i += 2;
    } else if (c === "'" || c === '"') {
      const j = cmd.indexOf(c, i + 1);
      const end = j < 0 ? cmd.length : j;
      word += cmd.slice(i + 1, end);
      inWord = true;
      i = end + 1;
    } else if (c === "\n") {
      flushSeg();
      i++;
      for (const p of pending) {
        const lines = [];
        while (i < cmd.length) {
          let nl = cmd.indexOf("\n", i);
          if (nl < 0) nl = cmd.length;
          const line = cmd.slice(i, nl);
          i = nl + 1;
          if ((p.dash ? line.replace(/^\t+/, "") : line) === p.tag) break;
          lines.push(line);
        }
        p.seg.body += lines.join("\n");
      }
      pending = [];
    } else if (c === " " || c === "\t") {
      flushWord();
      i++;
    } else if (";&|()".includes(c)) {
      if (c === "&" && cmd[i + 1] === ">") {
        flushWord();
        redirectNext = true;
        i += cmd[i + 2] === ">" ? 3 : 2;
      } else {
        flushSeg();
        i += cmd[i + 1] === c ? 2 : 1;
      }
    } else if (c === ">") {
      // `2>` and `>&2` go nowhere that matters; `>`/`>>` to a word is a file write.
      const fd = word;
      if (inWord && /^\d+$/.test(fd)) {
        word = "";
        inWord = false;
      } else flushWord();
      i += cmd[i + 1] === ">" || cmd[i + 1] === "|" ? 2 : 1;
      if (cmd[i] === "&") {
        i++;
        while (/\d|-/.test(cmd[i] || "")) i++;
      } else if (fd === "" || fd === "1") redirectNext = true;
      else redirectNext = false;
      if (!redirectNext && fd !== "" && fd !== "1") {
        // swallow the target of a stderr-style redirect
        while (cmd[i] === " ") i++;
        while (i < cmd.length && !/[\s;&|]/.test(cmd[i])) i++;
      }
    } else if (c === "<") {
      flushWord();
      if (cmd.startsWith("<<<", i)) i += 3;
      else if (cmd.startsWith("<<", i)) {
        i += 2;
        const dash = cmd[i] === "-";
        if (dash) i++;
        heredocNext = { dash };
      } else i++;
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  flushSeg();
  return segs;
}

/** @param {string} w */
const base = (w) => w.replace(/^.*\//, "");

/** Strip assignments and wrappers (with their flags). @param {string[]} words */
function unwrap(words) {
  const w = words.slice();
  for (;;) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w.shift();
    // `opera-cdp exec -- CMD`: the lease wrapper every write runs under on the fleet.
    if (base(w[0] || "") === "opera-cdp" && w[1] === "exec") {
      const dd = w.indexOf("--");
      w.splice(0, dd >= 0 ? dd + 1 : 2);
      continue;
    }
    if (!w.length || !WRAPPERS.has(base(w[0]))) return w;
    const name = base(w.shift() || "");
    while (w.length && w[0].startsWith("-")) w.shift();
    if (name === "timeout" && w.length) w.shift();
  }
}

/**
 * Every simple command, with `sh -c '…'` bodies expanded in place.
 * @param {string} cmd @param {number} [depth]
 * @returns {Segment[]}
 */
function segments(cmd, depth = 0) {
  /** @type {Segment[]} */
  const out = [];
  for (const s of parse(cmd)) {
    const w = unwrap(s.words);
    const ci = SHELLS.has(base(w[0] || "")) ? w.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a)) : -1;
    if (ci >= 0 && w[ci + 1] !== undefined && depth < 5) out.push(...segments(w[ci + 1], depth + 1));
    else out.push({ ...s, words: w });
  }
  return out;
}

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
  const roots = [cfg["backups.dir"], cfg["audit.path"]].filter(Boolean).map(String);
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
const VERBS = "boards, ls, export, create, add, rm, normalize, layout, restore";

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
    if (what && !/\.(md|markdown|txt)$/i.test(p) && !p.includes("/plugins/opera-pinboards/"))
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

    // (iv) the pinboard bookmark root prints edit URLs, and each carries a board token
    if (name === "opera-bookmarks") {
      const pos = args.filter((a) => !a.startsWith("-"));
      if (["ls", "tree", "export", "find"].includes(pos[0] || "") && (pos.includes("pinboard") || args.includes("pinboard")))
        return `\`opera-bookmarks ${pos[0]} pinboard\` prints each board's edit URL, which carries its token. Use \`${CLI} boards\` (ids and names only).`;
    }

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
