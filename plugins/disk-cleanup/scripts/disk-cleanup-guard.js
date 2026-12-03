#!/usr/bin/env node
/**
 * PreToolUse (Bash) guard for the disk-cleanup skill. Two jobs:
 *
 * 1. Session binding. A `disk-cleanup-plan` call that names no --session gets the calling
 *    session's id appended, as `updatedInput` with NO permissionDecision, so the normal
 *    permission flow still decides the amended call (the project-sessions plugin's
 *    pre-tool-use does the same for --permission-mode). The hook input's `session_id` is
 *    the only place the id is exposed.
 *
 * 2. The guard. Inactive unless THIS session has a plan file
 *    ($XDG_STATE_HOME/disk-cleanup/plan-<session_id>.json), so it never fires in an
 *    unrelated session. While a plan is active it ASKS (never denies) on:
 *      - rm -r / rmdir / srm / trash / unlink, and find … -delete (or -exec rm|trash|srm),
 *        when a target is under, equal to, or an ancestor of a KEEP item, or is not inside
 *        an APPROVED item's path, or cannot be resolved ($VAR, globs, xargs). A plain
 *        non-recursive `rm` only asks for the KEEP half.
 *      - a command that looks like one of the report's cleaners (same first three words)
 *        but is not exactly an APPROVED cleaner.
 *      - every removal or cleaner once the operator halted the plan.
 *    An exact approved cleaner is allowed silently. The allow-list is the plan's own
 *    `cleaner` strings, copied from disk-report's JSON: this file holds no cleaner map.
 *
 * Contract (mac-app-send's guard): hook JSON on stdin; a match prints ONE line of hook
 * JSON, permissionDecision "ask", exit 0; no match prints nothing and exits 0. On any
 * unexpected error it asks if the raw text names a removal command and otherwise fails
 * open — a guard that throws must not wedge a turn. Tests assert the must-ALLOW half too,
 * because a guard that silently matches nothing is no guard.
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REMOVERS = new Set(["rm", "rmdir", "srm", "trash", "unlink"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const WRAPPERS = new Set(["sudo", "env", "command", "nohup", "time", "nice", "doas", "exec", "caffeinate"]);
const DANGER_TEXT = /(^|[\s;&|(`$])(rm|rmdir|srm|trash|unlink)(\s|$)|\s-delete\b/;
const UNRESOLVED = /[$`*?[\]{}]/;

// Quote-aware split into simple commands: [{ words: [unquoted values] }]. $( … ) and
// backticks are split recursively and their commands added. Not a full shell parser: it
// only has to find each command word and its arguments.
function commands(src, depth = 0) {
  if (depth > 32) throw new Error("nesting too deep");
  const out = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCmd = () => {
    endWord();
    if (words.length) out.push({ words });
    words = [];
  };
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === "#" && word === null) {
      const nl = src.indexOf("\n", i);
      i = nl === -1 ? src.length : nl;
      continue;
    }
    if (c === "\\" && i + 1 < src.length) {
      if (src[i + 1] !== "\n") word = (word ?? "") + src[i + 1];
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      const end = j === -1 ? src.length : j;
      word = (word ?? "") + src.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let val = "";
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\" && j + 1 < src.length) {
          val += src[j + 1];
          j += 2;
        } else if (src.startsWith("$(", j)) {
          const k = matchParen(src, j + 1);
          out.push(...commands(src.slice(j + 2, k), depth + 1));
          val += "$()";
          j = k + 1;
        } else val += src[j++];
      }
      word = (word ?? "") + val;
      i = j + 1;
      continue;
    }
    if (src.startsWith("$(", i)) {
      const k = matchParen(src, i + 1);
      out.push(...commands(src.slice(i + 2, k), depth + 1));
      word = (word ?? "") + "$()";
      i = k + 1;
      continue;
    }
    if (c === "`") {
      const k = src.indexOf("`", i + 1);
      const end = k === -1 ? src.length : k;
      out.push(...commands(src.slice(i + 1, end), depth + 1));
      word = (word ?? "") + "$()";
      i = end + 1;
      continue;
    }
    if (/[;&|\n()]/.test(c)) {
      endCmd();
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      endWord();
      i++;
      continue;
    }
    word = (word ?? "") + c;
    i++;
  }
  endCmd();
  return out;
}

function matchParen(src, at) {
  let d = 0;
  for (let i = at; i < src.length; i++) {
    if (src[i] === "(") d++;
    else if (src[i] === ")" && --d === 0) return i;
  }
  return src.length;
}

// The words a simple command runs: VAR=value prefixes and wrappers (with their flags)
// skipped. `xargs` is returned as itself: what it runs gets its targets from stdin.
function effective(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const base = w.split("/").pop();
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue; }
    if (WRAPPERS.has(base)) {
      i++;
      while (i < words.length && words[i].startsWith("-")) i += /^-[ugCpD]$/.test(words[i]) ? 2 : 1;
      continue;
    }
    return words.slice(i);
  }
  return [];
}

const base = (w) => (w || "").split("/").pop();

function resolveTarget(t, cwd) {
  if (UNRESOLVED.test(t)) return null;
  let p = t;
  if (p === "~") p = os.homedir();
  else if (p.startsWith("~/")) p = path.join(os.homedir(), p.slice(2));
  else if (p.startsWith("~")) return null;
  if (!path.isAbsolute(p) && !cwd) return null; // relative to an unknown directory
  return path.resolve(cwd || "/", p);
}

const inside = (p, root) => p === root || p.startsWith(root.endsWith("/") ? root : root + "/");

// The targets and recursion of a removal command, or null when the words are not one.
function removal(w) {
  const head = base(w[0]);
  if (REMOVERS.has(head)) {
    const flags = [];
    const targets = [];
    let opts = true;
    for (const a of w.slice(1)) {
      if (opts && a === "--") { opts = false; continue; }
      if (opts && a.startsWith("-") && a.length > 1) flags.push(a);
      else targets.push(a);
    }
    const recursive = head !== "rm" && head !== "unlink" ? true : flags.some((f) => /^-[a-zA-Z]*[rR]/.test(f) || f === "--recursive");
    return { head, targets, recursive };
  }
  if (head === "find") {
    const rest = w.slice(1);
    const deletes = rest.includes("-delete") || rest.some((a, k) => /^-exec(dir)?$/.test(a) && REMOVERS.has(base(rest[k + 1])));
    if (!deletes) return null;
    const targets = [];
    for (const a of rest) {
      if (/^[-(!]/.test(a)) break;
      targets.push(a);
    }
    return { head: "find -delete", targets: targets.length ? targets : ["."], recursive: true };
  }
  return null;
}

function loadPlan(session) {
  if (!session || !/^[A-Za-z0-9._-]{1,128}$/.test(session)) return null;
  const dir = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "disk-cleanup");
  let raw;
  try {
    raw = fs.readFileSync(path.join(dir, `plan-${session}.json`), "utf8");
  } catch {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return { halted: true, items: [], keep: [], approved: [], corrupt: true };
  }
}

// A command's words as segments split on && etc., for comparing to a cleaner string.
const segs = (s) => commands(s).map((c) => c.words.join("\u0000"));
// A cleaner's VERB: its command word's basename plus the leading words before the first
// flag or path, at most 4 (`docker system prune`, `nh clean all`, `xcrun simctl runtime
// delete`). A command starting with the same verb is "cleaner-like".
function verb(words) {
  const v = [base(words[0])];
  for (const w of words.slice(1, 4)) {
    if (w.startsWith("-") || w.includes("/")) break;
    v.push(w);
  }
  return v;
}
const startsWith = (words, v) => v.length <= words.length && v.every((x, i) => (i === 0 ? base(words[0]) : words[i]) === x);

// Returns the ask reason, or null to allow.
function verdict(cmd, plan, cwd, depth = 0) {
  if (depth > 8) return "nesting too deep to check";
  const approvedItems = plan.items.filter((it) => plan.approved.includes(it.n));
  const approvedSegs = new Set(approvedItems.flatMap((it) => segs(it.cleaner)));
  // Only an item approved for REMOVAL of its path (`trash <path>`) opens that path to rm
  // and friends. Approving `uv cache prune` or the Nix store item approves that command,
  // not an `rm -rf` under ~/.cache/uv or /nix/store.
  const removable = approvedItems.filter((it) => segs(it.cleaner).every((s) => removal(s.split("\u0000"))));
  const verbs = [];
  for (const it of plan.items) {
    if (!it.cleaner) continue;
    for (const s of segs(it.cleaner)) {
      const sw = s.split("\u0000");
      if (!removal(sw)) verbs.push({ v: verb(sw), n: it.n });
    }
  }
  let here = cwd || process.cwd(); // `cd` moves it for the commands after it; null = unknown
  for (const c of commands(cmd)) {
    const w = effective(c.words);
    if (!w.length) continue;
    const head = base(w[0]);
    if (head === "cd") {
      here = here === null ? null : resolveTarget(w[1] || "~", here);
      continue;
    }
    if (SHELLS.has(head)) {
      const k = w.findIndex((a, j) => j > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
      if (k !== -1) {
        const r = verdict(w[k + 1] || "", plan, here, depth + 1);
        if (r) return r;
      }
      continue;
    }
    if (head === "xargs") {
      // Any remover among xargs' words: a flag value (`-n 1`, `-I{}`) can sit before it.
      const hit = w.slice(1).map(base).find((a) => REMOVERS.has(a) || a === "find");
      if (hit) {
        return `disk-cleanup: \`xargs ${hit}\` takes its targets from stdin, so they cannot be checked against the plan`;
      }
      continue;
    }
    const joined = w.join("\u0000");
    if (approvedSegs.has(joined)) {
      if (plan.halted) return "disk-cleanup: the operator halted this plan; no cleaner runs until a new plan is approved";
      continue;
    }
    const rm = removal(w);
    if (rm) {
      if (plan.halted) return `disk-cleanup: the operator halted this plan; \`${rm.head}\` needs a fresh approval`;
      for (const t of rm.targets) {
        const p = resolveTarget(t, here);
        if (p === null) return `disk-cleanup: \`${rm.head} ${t}\` has a target that cannot be resolved ($VAR, glob or ~user), so it cannot be checked against the plan`;
        const k = plan.keep.find((kp) => inside(p, kp) || inside(kp, p));
        if (k) return `disk-cleanup: \`${rm.head}\` reaches KEEP item ${k}; KEEP is never offered`;
        if (!rm.recursive) continue;
        if (!removable.some((it) => inside(p, it.path))) {
          return `disk-cleanup: \`${rm.head} ${p}\` is outside every item approved for removal in this plan; list the folder against the approved scope first`;
        }
      }
      continue;
    }
    const like = verbs.find((x) => startsWith(w, x.v));
    if (like) {
      if (plan.halted) return "disk-cleanup: the operator halted this plan; no cleaner runs until a new plan is approved";
      return `disk-cleanup: \`${like.v.join(" ")}\` is item #${like.n}'s cleaner, but this exact command is not an approved cleaner of this plan`;
    }
  }
  return null;
}

// Appends --session <id> to a single-line `disk-cleanup-plan <sub>` call naming none.
function bindSession(cmd, sid) {
  if (!sid || !/^[A-Za-z0-9._-]{1,128}$/.test(sid)) return null;
  if (cmd.includes("\n") || /--session\b/.test(cmd)) return null;
  const re = /((?:^|[;&|(]\s*)(?:[^\s;&|()]*\s+)?["']?[^\s;&|()"']*disk-cleanup-plan(?:\.js)?["']?\s+(?:save|approve|halt|show|end)\b[^;&|()]*?)(\s*(?:[;&|)]|$))/g;
  const out = cmd.replace(re, (_, call, tail) => `${call} --session ${sid}${tail}`);
  return out === cmd ? null : out;
}

function ask(reason) {
  const out = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: `${reason.replace(/\s+/g, " ").trim()}. Allow anyway?`,
    },
  };
  fs.writeSync(1, JSON.stringify(out) + "\n");
  process.exit(0);
}

let raw = "";
let rawCmd = null;
try {
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    process.exit(0);
  }
  if (!raw.trim()) process.exit(0);
  let ev;
  try {
    ev = JSON.parse(raw.replace(/^﻿/, ""));
  } catch {
    ev = null;
  }
  if (!ev || ev.tool_name !== "Bash") process.exit(0);
  const input = ev.tool_input || {};
  rawCmd = String(input.command || "");

  const bound = bindSession(rawCmd, ev.session_id);
  if (bound) {
    const out = { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...input, command: bound } } };
    fs.writeSync(1, JSON.stringify(out) + "\n");
    process.exit(0);
  }

  const plan = loadPlan(ev.session_id);
  if (!plan) process.exit(0);
  if (plan.corrupt && DANGER_TEXT.test(rawCmd)) ask("disk-cleanup: this session's plan file is unreadable, so no removal can be checked");
  const reason = verdict(rawCmd, { items: [], keep: [], approved: [], ...plan }, ev.cwd);
  if (reason) ask(reason);
  process.exit(0);
} catch {
  // Never wedge a turn; ask only when the raw text names a removal and a plan is active.
  try {
    const sid = JSON.parse(raw).session_id;
    if (rawCmd !== null && DANGER_TEXT.test(rawCmd) && loadPlan(sid)) ask("disk-cleanup: the guard could not parse this command");
  } catch {
    /* fail open */
  }
  process.exit(0);
}
