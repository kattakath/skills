#!/usr/bin/env node
// @ts-check
/**
 * edit-habit: a PreToolUse(Bash) adapter that ADVISES (never blocks) when a Bash command edits an
 * EXISTING file in place: `sed -i` / `perl -pi`, or an inline Python body that reads a file and
 * writes it back. The Edit tool does the same job with a reviewable diff and a permission scope.
 *
 * Advice, not a deny (operator decision, 2026-11-28), because it is common and partly endorsed:
 *   - measured: 4,866 hits in 55,639 Bash calls (8.7%) across 1,155 local transcripts, counts
 *     only; a hand-checked sample of an earlier draft was about 13 in 15 real edits (an estimate);
 *   - Claude Code's own bypass-mode system prompt tells agents to make "small, mechanical file
 *     changes with sed, heredocs, or short scripts". A deny would fight that on 1 call in 11.
 * Writing a NEW file is not flagged, nor is anything whose every path is a temp/scratch path.
 *
 * Contract (nix-dev-toolkit references/cli-contract.md): a finding prints ONE stdout JSON with
 * hookSpecificOutput.additionalContext and NO permissionDecision, exit 0; anything else prints
 * nothing, exit 0. It never exits 2 and never rewrites the command.
 */
"use strict";

const fs = require("node:fs");

const SED_ADVICE =
  "edit-habit: this edits an existing file in place from Bash (sed -i / perl -i). Prefer the Edit tool for file edits: it shows a reviewable diff and is permission-scoped. A new file, or one under a temp/scratch dir, is fine from Bash.";
const PY_ADVICE =
  "edit-habit: this inline Python reads a file and writes it back. Prefer the Edit tool for file edits (a reviewable diff, permission-scoped). For a generated file, keep the generator in a script file and run it by path.";

/** A temp or scratch path: throwaway, so not a reviewed edit. A dir itself counts too
 * (`cd /tmp`), so the `tmp` and `scratchpad` forms match with or without a trailing slash. */
const SCRATCH =
  /^(\/tmp(\/|$)|\/private\/tmp(\/|$)|\/var\/folders\/|\/dev\/|\$TMPDIR|\$\{TMPDIR|\$CLAUDE_JOB_DIR|\$\{CLAUDE_JOB_DIR|\$S\/|\$\{S\}\/|\$T\/|\$\{T\}\/)|\/jobs\/[^/]+\/tmp(\/|$)|scratchpad/;
/** @param {string} p */
const unquote = (p) => p.replace(/^["']|["']$/g, "");
/** @param {string} p */
const scratch = (p) => SCRATCH.test(unquote(p));
/** A path resolved against the cwd: not absolute, home-relative or a variable. @param {string} p */
const relative = (p) => !/^[/~$]/.test(unquote(p));

/**
 * The command's simple commands as word lists, quote-aware: a sed script with spaces
 * (`'s/a b/c d/'`) stays ONE word instead of leaking its pieces in as file operands, and
 * a separator inside quotes (a multi-line `git commit -m "…&& sed -i …"`) splits nothing.
 * An unbalanced quote is skipped as a character, so it cannot swallow the rest.
 * @param {string} cmd
 * @returns {string[][]}
 */
function segments(cmd) {
  /** @type {string[][]} */
  const out = [[]];
  for (const t of cmd.match(/(?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"|;&])+|&&|\|\||[|;&\n]/g) || []) {
    if (/^(?:&&|\|\||[|;&\n])$/.test(t)) out.push([]);
    else out[out.length - 1].push(t);
  }
  return out.filter((w) => w.length);
}

/**
 * Drop heredoc bodies that are DATA: a body fed to `cat > file`, `tee` or the like is
 * text being written, so a `sed -i` or `open(p,'w')` inside it is not an edit happening
 * now. Bodies fed to an interpreter (python, a shell, node, perl) are kept: they run.
 * @param {string} cmd
 */
function stripDataHeredocs(cmd) {
  const out = [];
  /** @type {string | null} */
  let end = null;
  let dash = false;
  /** @type {string | null} the quote open at the end of the previous line */
  let quote = null;
  for (const line of cmd.split("\n")) {
    if (end !== null) {
      if ((dash ? line.replace(/^\t+/, "") : line) === end) end = null;
      continue;
    }
    out.push(line);
    // A `<<` inside a quoted string (a commit message that mentions one) starts nothing.
    let at = -1;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === "\\" && quote === '"') i++;
        else if (ch === quote) quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "\\") i++;
      else if (at < 0 && line.startsWith("<<", i) && line[i + 2] !== "<") at = i;
    }
    if (at < 0) continue;
    const m = /^<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/.exec(line.slice(at));
    if (m && !/\b(?:python3?|bash|sh|zsh|node|perl)\b[^|;&]*$/.test(line.slice(0, at))) {
      dash = m[1] === "-";
      end = m[3];
    }
  }
  return out.join("\n");
}

/**
 * Variables assigned a scratch path in this command (`S=/private/tmp/x`,
 * `X=$(mktemp -d …)`), so `"$X/file"` reads as scratch like `$S/` does.
 * @param {string} cmd
 * @returns {RegExp | null}
 */
function scratchVars(cmd) {
  const names = [];
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=(\$\(mktemp\b|["']?[^\s;&|"']+)/g)) {
    if (m[2].startsWith("$(mktemp") || scratch(m[2])) names.push(m[1]);
  }
  return names.length ? new RegExp(`^\\$\\{?(?:${names.join("|")})\\}?/`) : null;
}

/**
 * The file operands of `sed -i` / `perl -i…` in one segment's words, or null if there is none.
 * @param {string[]} w
 * @returns {string[] | null}
 */
function inplaceTargets(w) {
  const i = w.findIndex((x) => x === "sed" || x === "gsed" || x.endsWith("/sed") || x === "perl");
  if (i < 0) return null;
  const perl = w[i] === "perl";
  const rest = w.slice(i + 1);
  const flagged = rest.some((a) => (perl ? /^-[a-zA-Z]*i/.test(a) : /^(-i|--in-place)/.test(a) || /^-[nrsE]+i/.test(a)));
  if (!flagged) return null;
  const ops = [];
  let script = false;
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (/^\d*[<>]/.test(a)) {
      if (/^\d*[<>]+&?$/.test(a)) k++; // `> file`: the target is the next word
      continue; // a redirection (`2>/dev/null`, `>out`), not a file sed edits
    }
    if (a.startsWith("-")) {
      if (a === "-e" || a === "-f") {
        k++;
        script = true;
      } else if (!perl && /^-[a-zA-Z]*i$/.test(a) && /^(''|"")$/.test(rest[k + 1] || "")) {
        k++; // BSD sed: `-i ''` takes an empty backup suffix as its own word
      }
      continue;
    }
    if (!script) {
      script = true;
      continue;
    }
    ops.push(a);
  }
  return ops;
}

/**
 * Inline Python (`-c` or a heredoc) that both reads a file and writes one.
 * @param {string} cmd
 * @param {(p: string) => boolean} isScratch
 * @param {boolean} cwdScratch the command ends in a scratch cwd
 */
function pythonReadModifyWrite(cmd, isScratch, cwdScratch) {
  if (!/\bpython3?\b/.test(cmd)) return false;
  const inline = /\bpython3?\b[^\n|;&]*\s-c\s/.test(cmd) || /\bpython3?\b[^\n|;&]*<</.test(cmd);
  if (!inline) return false;
  const reads = /\.read_text\(|open\([^)]*\)\.read\(\)|\.read\(\)|json\.load\(open\(/.test(cmd);
  const writes = /\.write_text\(|open\([^)]*,\s*["'](w|r\+)["'][^)]*\)\.write\(|open\([^)]*,\s*["'](w|r\+)["']/.test(cmd);
  if (!(reads && writes)) return false;
  const paths = cmd.match(/["'](\/[^"'\s]+|\$[A-Za-z_{][^"'\s]*)["']/g) || [];
  if (paths.length > 0 && paths.every(isScratch)) return false;
  // Run from inside a scratch dir with no absolute path named: its files are scratch.
  if (paths.length === 0 && cwdScratch) return false;
  return true;
}

/**
 * @param {string} raw
 * @returns {string | null} the advice, or null
 */
function classify(raw) {
  if (!raw) return null;
  const cmd = stripDataHeredocs(raw);
  const vars = scratchVars(cmd);
  /** @param {string} p */
  const isScratch = (p) => scratch(p) || (vars !== null && vars.test(unquote(p)));
  // Whether the cwd is a scratch dir, tracked through `cd` in command order: a relative
  // operand after `cd "$CLAUDE_JOB_DIR/tmp"` is a scratch file, after `cd repo` it is not.
  let cwd = false;
  for (const w of segments(cmd)) {
    if (w[0] === "cd" && w[1]) {
      cwd = isScratch(w[1]) || (cwd && relative(w[1]));
      continue;
    }
    const ops = inplaceTargets(w);
    if (ops && ops.some((p) => !(isScratch(p) || (cwd && relative(p))))) return SED_ADVICE;
  }
  return pythonReadModifyWrite(cmd, isScratch, cwd) ? PY_ADVICE : null;
}

function hook() {
  let evt;
  try {
    evt = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    return;
  }
  const advice = classify(String(((evt && evt.tool_input) || {}).command || ""));
  if (!advice) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: advice } }) + "\n");
}

if (require.main === module) {
  try {
    hook();
  } catch {
    // An adapter bug must never block a call: no output, exit 0.
  }
  process.exit(0);
}
module.exports = { classify };
