#!/usr/bin/env node
// @ts-check
/**
 * totp-guard: a PreToolUse(Bash) guard that keeps TOTP seeds and codes out of the transcript.
 * One rule behind all four checks: the `totp` CLI is the ONLY front door to a `totp:*` secret,
 * and it never hands the agent a seed or a code as text.
 *
 *   R1 `totp code … --print`        the code would land on stdout, so in the transcript.
 *   R2 `totp add` without `--from-clipboard`, or with stdin fed by a pipe/redirect/heredoc:
 *      the agent has no TTY, so the only other key sources put the seed in the command.
 *   R3 `secret <sub> … totp:*` for any <sub> but `ls`/`list`/`fp`: copy, exec, bind, set,
 *      reveal, adopt and rm all go through `totp` instead (copy/exec/bind/reveal leak the seed;
 *      set/adopt/rm skip its validation). `secret reveal` is also in the fleet deny list; this
 *      rule is wider, not a copy of it.
 *   R4 `oathtool` with anything but --help/--version: the key is an argument or a stdin pipe.
 *   R5 printing $TOTP: echo/printf/print with a $TOTP argument, `printenv TOTP`, and inside a
 *      `totp exec` a bare env dump (env, printenv, export -p, set, declare -p).
 *
 * Command-position aware, so a commit message, grep pattern or `cat > f <<EOF` body that only
 * MENTIONS these shapes passes. It looks through wrappers (sudo, env, timeout, nice, nohup,
 * command, exec, xargs, time), shell keywords, `$(…)`/backticks, `sh|bash|zsh -c '…'`, eval,
 * shell heredocs, nix runners, and the CMD after `--` in `totp exec` / `secret exec`.
 * Interpreters (`python -c`, `node -e`) are NOT parsed: a known gap, listed in ../README.md.
 *
 * Contract: a deny exits 2 with the reason on stderr (code.claude.com/docs/en/hooks, exit
 * code 2 = block for PreToolUse). Anything else exits 0 with no output. On an internal error
 * it fails CLOSED only when the raw command mentions totp/TOTP/oathtool, and open otherwise.
 *
 * CLI flag and env names come from the totp contract (kattakath/nix-config,
 * modules/features/keychain-secrets/packages/totp.nix) and live ONLY in `CLI` below.
 */
"use strict";

const fs = require("node:fs");

const CLI = Object.freeze({
  bin: "totp",
  print: "--print",
  fromClipboard: "--from-clipboard",
  env: "TOTP",
  service: "totp:",
});

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const PRINTERS = new Set(["echo", "printf", "print"]);
const DUMPERS = new Set(["env", "printenv", "export", "set", "declare", "typeset"]);
const SECRET_OK = new Set(["ls", "list", "fp"]);
const OATH_OK = new Set(["--help", "-h", "--version", "-V"]);
const TOTP_REF = new RegExp(`\\$\\{?${CLI.env}(?![A-Za-z0-9_])`);

/** @typedef {{ words: string[], fed: boolean, body: string | null }} Segment */

/** Stand-ins for `$` and a backtick inside single quotes, where neither expands. A word
 * keeps them so `echo '$TOTP'` matches no rule; check() turns them back before re-parsing
 * the word as code (`sh -c '…'`, eval). */
const SQ_DOLLAR = "";
const SQ_TICK = "";

/**
 * Index of the `)` closing a `$(` whose body starts at `i`, skipping quoted text.
 * @param {string} cmd
 * @param {number} i
 */
function closeParen(cmd, i) {
  let depth = 1;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === "\\") i += 2;
    else if (c === "'") i = (cmd.indexOf("'", i + 1) + 1) || cmd.length;
    else if (c === '"') {
      i++;
      while (i < cmd.length && cmd[i] !== '"') i += cmd[i] === "\\" ? 2 : 1;
      i++;
    } else {
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return i;
      i++;
    }
  }
  return cmd.length;
}

/**
 * Index of the backtick closing one whose body starts at `i`.
 * @param {string} cmd
 * @param {number} i
 */
function closeTick(cmd, i) {
  while (i < cmd.length && cmd[i] !== "`") i += cmd[i] === "\\" ? 2 : 1;
  return i;
}

/**
 * Split a shell command into simple commands. Quotes are removed from words (a quoted
 * separator splits nothing), a segment is `fed` when its stdin comes from a pipe or a
 * `<`/`<<`/`<<<` redirect, and a heredoc body is attached to the segment that opened it.
 * Every `$(…)` and backtick body outside single quotes, quoted or not, is collected in
 * `subs`: it runs, wherever it sits.
 * @param {string} cmd
 * @returns {{ segs: Segment[], subs: string[] }}
 */
function parse(cmd) {
  /** @type {Segment[]} */
  const segs = [];
  /** @type {string[]} */
  const subs = [];
  /** @type {Segment} */
  let seg = { words: [], fed: false, body: null };
  /** @type {{ seg: Segment, end: string, dash: boolean }[]} */
  let pending = [];
  let word = "";
  let inWord = false;
  let i = 0;
  const flushWord = () => {
    if (inWord) seg.words.push(word);
    word = "";
    inWord = false;
  };
  const flushSeg = (/** @type {boolean} */ fedNext) => {
    flushWord();
    if (seg.words.length || seg.body !== null) segs.push(seg);
    seg = { words: [], fed: fedNext, body: null };
  };
  /** Read one word starting at i (after spaces), quotes removed. Used for heredoc tags. */
  const readTag = () => {
    while (cmd[i] === " " || cmd[i] === "\t") i++;
    let t = "";
    while (i < cmd.length && !/[\s;&|<>()]/.test(cmd[i])) {
      if (cmd[i] === "'" || cmd[i] === '"') {
        const q = cmd[i++];
        while (i < cmd.length && cmd[i] !== q) t += cmd[i++];
        i++;
      } else t += cmd[i++];
    }
    return t;
  };
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === "\\" && i + 1 < cmd.length) {
      if (cmd[i + 1] !== "\n") {
        word += cmd[i + 1];
        inWord = true;
      }
      i += 2;
    } else if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      const end = j < 0 ? cmd.length : j;
      word += cmd.slice(i + 1, end).replace(/\$/g, SQ_DOLLAR).replace(/`/g, SQ_TICK);
      inWord = true;
      i = end + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === "\\" && j + 1 < cmd.length) {
          word += cmd[j + 1];
          j += 2;
        } else if (cmd.startsWith("$(", j)) {
          const k = closeParen(cmd, j + 2);
          subs.push(cmd.slice(j + 2, k));
          word += cmd.slice(j, k + 1);
          j = k + 1;
        } else if (cmd[j] === "`") {
          const k = closeTick(cmd, j + 1);
          subs.push(cmd.slice(j + 1, k));
          word += cmd.slice(j, k + 1);
          j = k + 1;
        } else word += cmd[j++];
      }
      inWord = true;
      i = j + 1;
    } else if (cmd.startsWith("$(", i)) {
      const k = closeParen(cmd, i + 2);
      subs.push(cmd.slice(i + 2, k));
      word += cmd.slice(i, k + 1);
      inWord = true;
      i = k + 1;
    } else if (c === "`") {
      const k = closeTick(cmd, i + 1);
      subs.push(cmd.slice(i + 1, k));
      word += cmd.slice(i, k + 1);
      inWord = true;
      i = k + 1;
    } else if (c === "\n") {
      flushSeg(false);
      i++;
      // Heredoc bodies start on the line after the one that opened them, in order.
      for (const p of pending) {
        const lines = [];
        while (i < cmd.length) {
          let nl = cmd.indexOf("\n", i);
          if (nl < 0) nl = cmd.length;
          const line = cmd.slice(i, nl);
          i = nl + 1;
          if ((p.dash ? line.replace(/^\t+/, "") : line) === p.end) break;
          lines.push(line);
        }
        p.seg.body = lines.join("\n");
      }
      pending = [];
    } else if (c === " " || c === "\t") {
      flushWord();
      i++;
    } else if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      const two = cmd.slice(i, i + 2);
      if (two === "&&" || two === "||") {
        flushSeg(false);
        i += 2;
      } else if (two === "|&") {
        flushSeg(true);
        i += 2;
      } else if (c === "&" && cmd[i + 1] === ">") {
        flushWord();
        i += 2;
        readTag();
      } else {
        flushSeg(c === "|");
        i++;
      }
    } else if (c === "<") {
      flushWord();
      if (cmd.startsWith("<<<", i)) {
        i += 3;
        readTag();
        seg.fed = true;
      } else if (cmd.startsWith("<<", i)) {
        i += 2;
        const dash = cmd[i] === "-";
        if (dash) i++;
        pending.push({ seg, end: readTag(), dash });
        seg.fed = true;
      } else {
        i += cmd[i + 1] === "(" ? 0 : 1;
        if (cmd[i] === "(") {
          i++; // `<(…)` process substitution: its contents parse as their own segment
          flushSeg(false);
        } else {
          readTag();
          seg.fed = true;
        }
      }
    } else if (c === ">") {
      flushWord();
      i += cmd[i + 1] === ">" || cmd[i + 1] === "|" || cmd[i + 1] === "&" ? 2 : 1;
      readTag();
    } else if (/[0-9]/.test(c) && !inWord && /^[0-9]+[<>]/.test(cmd.slice(i))) {
      while (/[0-9]/.test(cmd[i])) i++; // fd number before a redirect, e.g. 2>
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  flushSeg(false);
  return { segs, subs };
}

/** Reserved words that can lead a simple command; the command after them still runs. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}"]);

/** Flags that take a value, per wrapper. @type {Record<string, Set<string>>} */
const WRAP_ARGS = {
  sudo: new Set(["-u", "-g", "-U", "-C", "-h", "-p", "-D", "-r", "-t"]),
  env: new Set(["-u", "-C", "-S", "-P"]),
  nice: new Set(["-n"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  xargs: new Set(["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a"]),
  command: new Set(),
  exec: new Set(["-a"]),
  nohup: new Set(),
  time: new Set(),
  builtin: new Set(),
};

/** @param {string} w */
const base = (w) => w.replace(/^.*\//, "");

/**
 * Drop leading assignments and wrappers, returning the real command's words.
 * @param {string[]} words
 */
function unwrap(words) {
  let w = words.slice();
  for (;;) {
    while (w.length && (KEYWORDS.has(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w.shift();
    if (!w.length) return w;
    const name = base(w[0]);
    const takes = WRAP_ARGS[name];
    if (!takes) return w;
    w.shift();
    while (w.length && w[0].startsWith("-") && w[0] !== "--") {
      const f = w.shift() || "";
      // `command -v X` / `command -V X` only looks X up; it runs nothing.
      if (name === "command" && /^-[vV]$/.test(f)) return [];
      if (takes.has(f)) w.shift();
    }
    if (w[0] === "--") w.shift();
    if (name === "timeout" && w.length) w.shift(); // the duration
    if (name === "env") {
      while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w.shift();
      if (!w.length) return ["env"]; // `env` with no command dumps the environment
    }
  }
}

/**
 * @param {string} cmd
 * @param {boolean} inExec true inside a `totp exec … --` CMD, where $TOTP is live
 * @param {number} depth
 * @returns {string | null} the deny reason, or null
 */
function check(cmd, inExec, depth) {
  if (depth > 8) return null;
  const { segs, subs } = parse(cmd.replace(new RegExp(SQ_DOLLAR, "g"), "$").replace(new RegExp(SQ_TICK, "g"), "`"));
  for (const seg of segs) {
    const r = checkWords(seg.words, seg, inExec, depth);
    if (r) return r;
  }
  for (const s of subs) {
    const r = check(s, inExec, depth + 1);
    if (r) return r;
  }
  return null;
}

/**
 * @param {string[]} raw
 * @param {Segment} seg
 * @param {boolean} inExec
 * @param {number} depth
 * @returns {string | null}
 */
function checkWords(raw, seg, inExec, depth) {
  const w = unwrap(raw);
  if (!w.length) return null;
  const name = base(w[0]);
  const args = w.slice(1);

  if (SHELLS.has(name)) {
    const ci = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
    if (ci >= 0 && args[ci + 1] !== undefined) return check(args[ci + 1], inExec, depth + 1);
    if (seg.body !== null) return check(seg.body, inExec, depth + 1);
    return null;
  }
  if (name === "eval") return check(args.join(" "), inExec, depth + 1);

  // Nix runners: `nix shell|develop … -c CMD`, `nix run <installable> -- ARGS`,
  // `nix-shell … --run|--command 'CMD'`. oathtool is not on PATH on the fleet, so these
  // are the realistic ways to reach it.
  if (name === "nix") {
    const ci = args.findIndex((a) => a === "-c" || a === "--command");
    if (ci >= 0) return checkWords(args.slice(ci + 1), { words: [], fed: seg.fed, body: seg.body }, inExec, depth + 1);
    if (args[0] === "run") {
      const inst = args.slice(1).find((a) => !a.startsWith("-")) || "";
      if (/oath/.test(inst)) {
        const dd = args.indexOf("--");
        return checkWords(["oathtool", ...(dd >= 0 ? args.slice(dd + 1) : [])], seg, inExec, depth + 1);
      }
    }
    return null;
  }
  if (name === "nix-shell") {
    const ri = args.findIndex((a) => a === "--run" || a === "--command");
    if (ri >= 0 && args[ri + 1] !== undefined) return check(args[ri + 1], inExec, depth + 1);
    return null;
  }

  if (name === CLI.bin) {
    const sub = args[0];
    if (sub === "code" && args.includes(CLI.print))
      return `totp-guard: \`totp code … ${CLI.print}\` prints the code into the transcript. Run \`totp code <issuer> <account>\` (clipboard, concealed, auto-cleared) for a human, or \`totp exec <issuer> <account> -- <typer>\` to hand it to a process as $${CLI.env}.`;
    if (sub === "add") {
      if (seg.fed)
        return `totp-guard: \`totp add\` reads a piped or redirected stdin as the setup key, which puts the seed in this command or a file. The human copies the setup key; the agent runs \`totp add <issuer> <account> ${CLI.fromClipboard}\` with nothing on stdin.`;
      if (!args.includes(CLI.fromClipboard))
        return `totp-guard: from an agent, \`totp add\` must use \`${CLI.fromClipboard}\`. There is no TTY for the hidden prompt, and every other key source puts the seed in the command. The human copies the setup key first.`;
    }
    if (sub === "exec") {
      const dd = args.indexOf("--");
      if (dd >= 0) return checkWords(args.slice(dd + 1), { words: [], fed: false, body: seg.body }, true, depth + 1);
    }
    return null;
  }

  if (name === "secret") {
    const sub = args[0] || "";
    const dd = args.indexOf("--");
    const own = dd >= 0 ? args.slice(1, dd) : args.slice(1);
    if (!SECRET_OK.has(sub) && own.some((a) => a.includes(CLI.service)))
      return `totp-guard: \`secret ${sub}\` on a ${CLI.service}* service bypasses the totp CLI, the only front door to a TOTP seed (copy/exec/bind/reveal expose the seed; set/adopt/rm skip its validation). Use \`totp add|code|exec|ls|rm|doctor\`. \`secret ls\` and \`secret fp\` stay allowed.`;
    if (sub === "exec" && dd >= 0) return checkWords(args.slice(dd + 1), { words: [], fed: false, body: seg.body }, inExec, depth + 1);
    return null;
  }

  if (name === "oathtool") {
    if (args.length && args.every((a) => OATH_OK.has(a))) return null;
    return "totp-guard: raw `oathtool` takes the TOTP key as an argument or on stdin, which puts the seed in the transcript. Use `totp code` / `totp exec`; they call oathtool with the seed kept off argv.";
  }

  if (PRINTERS.has(name) && args.some((a) => TOTP_REF.test(a)))
    return `totp-guard: \`${name}\` with $${CLI.env} prints the code into the transcript. Pass it straight to the process that types it, e.g. \`totp exec <issuer> <account> -- sh -c 'adb shell input text "$${CLI.env}"'\`.`;
  if (name === "printenv" && args.includes(CLI.env))
    return `totp-guard: \`printenv ${CLI.env}\` prints the code into the transcript.`;
  if (inExec && DUMPERS.has(name)) {
    const bare =
      (name === "env" || name === "printenv") ? args.length === 0
      : name === "set" ? args.length === 0
      : args.length === 0 || (args.length === 1 && args[0] === "-p");
    if (bare)
      return `totp-guard: \`${name}\` inside \`totp exec\` dumps the environment, including $${CLI.env}.`;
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
  /** @type {string} */
  let command = "";
  try {
    const input = JSON.parse(raw);
    if (input.tool_name !== "Bash") process.exit(0);
    command = String((input.tool_input && input.tool_input.command) || "");
    const reason = check(command, false, 0);
    if (reason) {
      process.stderr.write(reason + "\n");
      process.exit(2);
    }
    process.exit(0);
  } catch (e) {
    if (/totp|oathtool/i.test(command || raw)) {
      process.stderr.write(`totp-guard: internal error (${e instanceof Error ? e.message : String(e)}); failing closed because the command mentions totp/oathtool.\n`);
      process.exit(2);
    }
    process.exit(0);
  }
}

if (require.main === module) main();
module.exports = { check, parse };
