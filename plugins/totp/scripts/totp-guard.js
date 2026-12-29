#!/usr/bin/env node
// @ts-check
/**
 * totp-guard: a PreToolUse(Bash) habit guard that keeps credential seeds, codes and values out
 * of the transcript. The agent NAMES a credential and never holds one: the `totp` and `secret`
 * CLIs are the front doors, and neither hands the agent a value as text.
 *
 * Every table below comes from the keychain-secrets contract, read from the /nix/store path of
 * the `secret` binary (kattakath/nix-config cli-contract.nix -> contract.json). The guard keeps
 * NO fallback copy: only the trigger words `secret`, `totp` and `oathtool` are literal.
 *
 *   R1 `totp` with a human-only flag (contract totp.humanOnlyFlags), or an internal verb
 *      (totp.internalVerbs).
 *   R2 `totp add` with no clipboard source, or a stdin fed by a pipe/redirect/heredoc, or a
 *      `pbcopy` in the same command line (the agent supplying the key itself).
 *   R3 `secret <fenced verb>` (secret.fencedVerbs) on a literal reserved-prefix service;
 *      `secret <print verb>` on anything; `secret bind` on a no-export prefix; `security`
 *      naming a reserved prefix. A service built at run time is left to the CLI fence, which
 *      refuses fenced verbs on reserved items for every caller.
 *   R4 `oathtool` with anything but --help/--version.
 *   R5 BINDING-KEYED: inside `totp exec … --` (totp.execEnv) and `secret exec NAME=svc … --`,
 *      every bound NAME (and any name assigned from one) is denied to printers (echo/printf/
 *      print), `printenv NAME`, `declare|typeset -p NAME`, a herestring, env dumps, and inline
 *      interpreter bodies (python/node/perl/ruby/awk/php; osascript unless it only keystrokes).
 *      A bare `secret exec SERVICE` binds a name the guard cannot see, so there ANY `$VAR` is
 *      treated as bound. Use is fine: `curl -H "…$PW"` or a script run by path passes.
 *
 * Command-position aware: a commit message, grep pattern, single-quoted mention or `cat > f
 * <<EOF` body passes. It looks through wrappers, shell keywords, `$(…)`/backticks, `sh -c`,
 * eval, heredocs fed to a shell, nix runners, and the CMD after `--`.
 *
 * Fleet vs not: the fleet is any host where SOME PATH entry's `secret` resolves under
 * /nix/store. Off the fleet the guard stands down (fail open, the documented hook default).
 * On the fleet it fails closed ON TOPIC: when a command word is secret/totp/oathtool and the
 * contract next to that store `secret` is missing, not JSON, or lacks a required key, the
 * command is denied with a message naming `activate`. Other commands never load the contract.
 *
 * Exit 2 with the reason on stderr denies (code.claude.com/docs/en/hooks); anything else exits
 * 0 with no output.
 *
 * WHY ITS OWN parse()/unwrap(), NOT THE FLEET'S shell-split.js (opera-bookmarks/scripts;
 * operator-accepted 2026-12-28, d3a-21). shell-split returns `{words, redirects, body}` per
 * segment. R2 and R5 need more than that: a `fed` stdin (pipe or `<`/`<<`/`<<<`), a `toFile`
 * redirect, every `$(…)`/backtick body collected as `subs` even inside double quotes
 * (closeParen/closeTick), and single-quoted `$`/backtick kept as stand-ins (SQ_DOLLAR,
 * SQ_TICK) so `echo '$NAME'` never reads as a bound reference. Folding it in means widening
 * shell-split's Segment for every consumer, nix-config's Bash guard included.
 * REOPEN when a quoting or wrapper bypass fix has to land in both parsers, or when shell-split
 * grows `fed`/`subs`; then this file should require it.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

/** The only literals: the command words that make a command on-topic. */
const TRIGGERS = new Set(["secret", "totp", "oathtool"]);

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const PRINTERS = new Set(["echo", "printf", "print"]);
const INTERPRETERS = new Set(["python", "python3", "node", "perl", "ruby", "awk", "gawk", "mawk", "php", "osascript"]);
const OATH_OK = new Set(["--help", "-h", "--version", "-V"]);

/**
 * @typedef {{ schema: number, bins: string[], reservedPrefixes: Record<string, unknown>,
 *   noExportPrefixes?: string[],
 *   secret: { fencedVerbs: string[], printVerbs: string[] },
 *   totp: { internalVerbs: string[], humanOnlyFlags: string[],
 *     destructiveFlags: Record<string, string[]>, execEnv: string,
 *     flags?: Record<string, string[]> } }} Contract
 */

/** @type {Contract | null | undefined} undefined = not loaded yet; null = unusable */
let contract;
let contractWhy = "";

/**
 * The fleet's `secret`: the first PATH entry whose `secret` resolves under /nix/store. Every
 * PATH entry is checked, so a non-store `secret` planted EARLIER on PATH can neither hide the
 * fleet (the guard stays armed) nor supply the contract (only a store copy is read).
 * null = no store `secret` anywhere on PATH: this host is not the fleet.
 */
function secretRealpath() {
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const p = path.join(dir, "secret");
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (!fs.statSync(p).isFile()) continue;
      const real = fs.realpathSync(p);
      if (real.startsWith("/nix/store/")) return real;
    } catch {
      /* next */
    }
  }
  return null;
}

/** True once loadContract() found no store `secret`: off the fleet, the guard stands down. */
let offFleet = false;

/** @param {unknown} v */
const nonEmptyList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x);
/** @param {unknown} v */
const nonEmptyObj = (v) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0;

/** @returns {Contract | null} */
function loadContract() {
  if (contract !== undefined) return contract;
  contract = null;
  const bin = secretRealpath();
  if (!bin) {
    // Off the fleet: there are no fleet seeds to protect, and a `secret`/`totp`/`oathtool`
    // here is someone else's tool. Fail open, the documented default for a hook whose
    // dependency is absent (code.claude.com/docs/en/hooks).
    offFleet = true;
    return ((contractWhy = "no /nix/store `secret` on PATH (not the fleet)"), null);
  }
  const file = path.join(path.dirname(path.dirname(bin)), "share", "keychain-secrets", "contract.json");
  /** @type {any} */
  let c;
  try {
    const real = fs.realpathSync(file);
    if (!real.startsWith("/nix/store/")) return ((contractWhy = "contract.json resolves outside /nix/store"), null);
    c = JSON.parse(fs.readFileSync(real, "utf8"));
  } catch (e) {
    return ((contractWhy = `no readable contract.json next to \`secret\` (${e instanceof Error ? e.message : e})`), null);
  }
  /** @type {[string, boolean][]} */
  const req = [
    ["schema == 1", c && c.schema === 1],
    ["bins", nonEmptyList(c && c.bins)],
    ["reservedPrefixes", nonEmptyObj(c && c.reservedPrefixes)],
    ["secret.fencedVerbs", nonEmptyList(c && c.secret && c.secret.fencedVerbs)],
    ["secret.printVerbs", nonEmptyList(c && c.secret && c.secret.printVerbs)],
    ["totp.internalVerbs", nonEmptyList(c && c.totp && c.totp.internalVerbs)],
    ["totp.humanOnlyFlags", nonEmptyList(c && c.totp && c.totp.humanOnlyFlags)],
    ["totp.destructiveFlags", nonEmptyObj(c && c.totp && c.totp.destructiveFlags)],
    ["totp.execEnv", typeof (c && c.totp && c.totp.execEnv) === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(c.totp.execEnv)],
  ];
  const missing = req.filter(([, ok]) => !ok).map(([k]) => k);
  if (missing.length) return ((contractWhy = `contract.json lacks ${missing.join(", ")}`), null);
  contract = /** @type {Contract} */ (c);
  return contract;
}

/** @param {string} name */
const refRe = (name) =>
  // `$N`, `${N}`, `${N:-x}`…, but not `${N:+x}` / `${N+x}` (they expand to x, not the value)
  // and not `${#N}` (the length).
  new RegExp(`\\$${name}(?![A-Za-z0-9_])|\\$\\{${name}(?![A-Za-z0-9_]|:?\\+)`);
/** Any variable reference, for an exec whose bound names are unknown. */
const ANY_REF = /\$\{?[A-Za-z_][A-Za-z0-9_]*/;
/**
 * @typedef {{ words: string[], fed: boolean, pipe: boolean, toFile: boolean, away?: boolean,
 *   body: string | null, here: string[] }} Segment
 * fed: stdin from a pipe or redirect; pipe: stdin from a pipe; toFile: stdout to a file;
 * away: stdout ends in a consumer or a file, not the transcript (set by check()).
 */

/** Stand-ins for `$` and a backtick inside single quotes, where neither expands. A word
 * keeps them so `echo '$NAME'` matches no rule; check() turns them back before re-parsing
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
  let seg = { words: [], fed: false, pipe: false, toFile: false, body: null, here: [] };
  let fd = "";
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
    seg = { words: [], fed: fedNext, pipe: fedNext, toFile: false, body: null, here: [] };
  };
  /** @param {string} target */
  const screen = (target) => /^(\/dev\/(stdout|stderr|tty|fd\/[12])|[12])$/.test(target);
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
        i += cmd[i + 2] === ">" ? 3 : 2;
        if (!screen(readTag())) seg.toFile = true;
      } else {
        flushSeg(c === "|");
        i++;
      }
    } else if (c === "<") {
      flushWord();
      if (cmd.startsWith("<<<", i)) {
        i += 3;
        seg.here.push(readTag());
        seg.fed = true;
      } else if (cmd.startsWith("<<", i)) {
        i += 2;
        const dash = cmd[i] === "-";
        if (dash) i++;
        pending.push({ seg, end: readTag(), dash });
        seg.fed = true;
      } else {
        if (cmd[i + 1] === "(") {
          // `<(…)` process substitution: its output feeds this command, so it is checked as a
          // captured substitution, and the whole thing is one file-name word here.
          const k = closeParen(cmd, i + 2);
          subs.push(cmd.slice(i + 2, k));
          word += cmd.slice(i, k + 1);
          inWord = true;
          i = k + 1;
        } else {
          i++;
          readTag();
          seg.fed = true;
        }
      }
    } else if (c === ">" && cmd[i + 1] === "(") {
      // `>(…)` process substitution: it reads this command's output; checked as captured.
      const k = closeParen(cmd, i + 2);
      subs.push(cmd.slice(i + 2, k));
      word += cmd.slice(i, k + 1);
      inWord = true;
      i = k + 1;
    } else if (c === ">") {
      flushWord();
      const dup = cmd[i + 1] === "&";
      i += cmd[i + 1] === ">" || cmd[i + 1] === "|" || dup ? 2 : 1;
      const target = readTag();
      // Only stdout (no fd, or fd 1) sent to a real file takes output off the transcript.
      if ((fd === "" || fd === "1") && !dup && !screen(target)) seg.toFile = true;
      fd = "";
    } else if (/[0-9]/.test(c) && !inWord && /^[0-9]+[<>]/.test(cmd.slice(i))) {
      fd = "";
      while (/[0-9]/.test(cmd[i])) fd += cmd[i++]; // fd number before a redirect, e.g. 2>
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
 * @typedef {{ names: Set<string>, unknown: boolean, inExec: boolean, totp: boolean,
 *   captured: boolean, pbcopy: boolean }} Ctx
 * names: env names bound to a credential here; unknown: a bare `secret exec SERVICE` bound a
 * name the guard cannot see; totp: inside `totp exec`; captured: inside a `$(…)`, whose
 * output becomes a word rather than transcript text; pbcopy: the line also writes the clipboard.
 */

/** @param {string} s */
const unSq = (s) => s.replace(new RegExp(SQ_DOLLAR, "g"), "$").replace(new RegExp(SQ_TICK, "g"), "`");

/**
 * Text filters: they pass what they read on to their own stdout, so a value piped through them
 * still reaches the transcript unless something after them consumes it.
 * Measured basis: printf-into-a-consumer is the commonest legitimate shape in local transcripts.
 */
const FILTERS = new Set(["cat", "tee", "grep", "egrep", "fgrep", "rg", "head", "tail", "sed", "awk", "gawk", "cut", "tr", "rev", "sort", "uniq", "fold", "nl", "column", "base64", "xxd", "od", "hexdump", "strings", "iconv", "jq", "less", "more"]);

/**
 * @param {string} cmd
 * @param {Ctx} ctx
 * @param {number} depth
 * @returns {string | null} the deny reason, or null
 */
function check(cmd, ctx, depth) {
  if (depth > 8) return null;
  const { segs, subs } = parse(unSq(cmd));
  /** @param {Segment} s */
  const nameOf = (s) => base(unwrap(s.words)[0] || "");
  if (segs.some((s) => nameOf(s) === "pbcopy")) ctx.pbcopy = true;
  segs.forEach((s, i) => {
    // Follow the pipeline through text filters: the value leaves the transcript only if a
    // consumer reads it or stdout goes to a file.
    let j = i + 1;
    while (j < segs.length && segs[j].pipe && FILTERS.has(nameOf(segs[j])) && !segs[j - 1].toFile) j++;
    s.away = s.toFile || segs[j - 1].toFile || (j < segs.length && segs[j].pipe && !segs[j - 1].toFile);
  });
  for (const seg of segs) {
    const r = checkWords(seg.words, seg, ctx, depth);
    if (r) return r;
  }
  for (const s of subs) {
    const r = check(s, { ...ctx, captured: true }, depth + 1);
    if (r) return r;
  }
  return null;
}

/** Drop `$(…)` and backtick spans: they are checked on their own as substitutions. @param {string} w */
function stripSubs(w) {
  let out = "";
  let i = 0;
  while (i < w.length) {
    if (w.startsWith("$(", i)) i = closeParen(w, i + 2) + 1;
    else if (w[i] === "`") i = closeTick(w, i + 1) + 1;
    else out += w[i++];
  }
  return out;
}

/** @param {Ctx} ctx @param {string} raw */
function isRef(ctx, raw) {
  const a = stripSubs(raw);
  if (ctx.unknown && ANY_REF.test(a)) return true;
  for (const n of ctx.names) if (refRe(n).test(a)) return true;
  return false;
}

/** @param {Ctx} ctx @param {string} body */
function mentions(ctx, body) {
  if (ctx.unknown && /environ|ENV|process\.env|getenv|system attribute/.test(body)) return true;
  for (const n of ctx.names) if (new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`).test(body)) return true;
  return false;
}

/** @param {Contract} C @param {string} s */
const reserved = (C, s) => Object.keys(C.reservedPrefixes).some((p) => s.startsWith(p));

/**
 * @param {string[]} raw
 * @param {Segment} seg
 * @param {Ctx} ctx
 * @param {number} depth
 * @returns {string | null}
 */
function checkWords(raw, seg, ctx, depth) {
  // Assignments from a bound name bind the new name too: `x=$NAME; echo $x`.
  if (ctx.inExec)
    for (const a of raw) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(a);
      if (!m) break;
      if (isRef(ctx, m[2])) ctx.names.add(m[1]);
    }
  const w = unwrap(raw);
  if (!w.length) return null;
  const name = base(w[0]);
  const args = w.slice(1);
  /** @param {string[]} words @param {Ctx} c */
  const sub = (words, c) => checkWords(words, { ...seg, words: [] }, c, depth + 1);
  // A shell whose own stdout leaves the transcript takes its inner output with it.
  const inner = seg.away ? { ...ctx, captured: true } : ctx;

  if (SHELLS.has(name)) {
    const ci = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
    if (ci >= 0 && args[ci + 1] !== undefined) return check(args[ci + 1], inner, depth + 1);
    if (seg.body !== null) return check(seg.body, inner, depth + 1);
    return null;
  }
  if (name === "eval") return check(args.join(" "), inner, depth + 1);
  if (name === "nix") {
    const ci = args.findIndex((a) => a === "-c" || a === "--command");
    if (ci >= 0) return sub(args.slice(ci + 1), ctx);
    if (args[0] === "run") {
      const inst = args.slice(1).find((a) => !a.startsWith("-")) || "";
      if (/oath/.test(inst)) {
        const dd = args.indexOf("--");
        return sub(["oathtool", ...(dd >= 0 ? args.slice(dd + 1) : [])], ctx);
      }
    }
    return null;
  }
  if (name === "nix-shell") {
    const ri = args.findIndex((a) => a === "--run" || a === "--command");
    if (ri >= 0 && args[ri + 1] !== undefined) return check(args[ri + 1], ctx, depth + 1);
    return null;
  }

  if (TRIGGERS.has(name)) {
    const C = loadContract();
    if (!C && offFleet) return null;
    if (!C)
      return `totp-guard: cannot check this \`${name}\` command: ${contractWhy}. The guard reads its rules from the keychain-secrets contract shipped with \`secret\` (kattakath/nix-config) and fails closed without it. Ask the user to run \`activate\`.`;
    const dd = args.indexOf("--");

    if (name === "totp") {
      const verb = args[0] || "";
      if (C.totp.internalVerbs.includes(verb))
        return `totp-guard: \`totp ${verb}\` is internal to the totp CLI; agents use its public verbs.`;
      const human = args.find((a) => C.totp.humanOnlyFlags.includes(a));
      if (human)
        return `totp-guard: \`${human}\` is human-only (contract totp.humanOnlyFlags): it puts a code or seed where the transcript can see it. Ask the user to run it in their own terminal.`;
      if (verb === "add") {
        if (seg.fed || ctx.pbcopy)
          return "totp-guard: the agent is supplying the setup key itself (a pipe, redirect, heredoc or pbcopy on the same line), which puts the seed in the transcript. The human copies the key; the agent only runs `totp add` with the clipboard source.";
        const drop = new Set([...C.totp.humanOnlyFlags, ...((C.totp.destructiveFlags || {}).add || [])]);
        const sources = ((C.totp.flags || {}).add || []).filter((f) => !drop.has(f));
        if (!sources.length) return "totp-guard: contract.json names no agent key source for `totp add`; failing closed.";
        if (!args.some((a) => sources.includes(a)))
          return `totp-guard: from an agent, \`totp add\` must read the key from the clipboard (${sources.join(" | ")}): there is no TTY for the hidden prompt, and every other source puts the seed in the command.`;
      }
      if (verb === "exec" && dd >= 0)
        return sub(args.slice(dd + 1), { ...ctx, names: new Set([...ctx.names, C.totp.execEnv]), inExec: true, totp: true });
      return null;
    }

    if (name === "secret") {
      const verb = args[0] || "";
      const own = (dd >= 0 ? args.slice(1, dd) : args.slice(1)).filter((a) => !a.startsWith("-"));
      if (C.secret.printVerbs.includes(verb))
        return `totp-guard: \`secret ${verb}\` prints a value into the transcript. Use \`secret exec NAME=SERVICE -- <program>\` or \`secret copy\` instead.`;
      if (C.secret.fencedVerbs.includes(verb)) {
        /** @type {string[]} */
        const services = [];
        /** @type {string[]} */
        const bound = [];
        let bare = false;
        own.forEach((a, i) => {
          const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(a);
          if (verb === "exec" && m) {
            bound.push(m[1]);
            services.push(m[2]);
          } else if (verb === "exec") {
            bare = true;
            services.push(a);
          } else if (i === 0) services.push(a); // bind/copy/…: the service comes first
        });
        const hit = services.find((s) => reserved(C, s));
        if (hit)
          return `totp-guard: \`secret ${verb}\` on reserved prefix ${Object.keys(C.reservedPrefixes).find((p) => hit.startsWith(p))} bypasses its own CLI, the only front door to that credential. \`secret ls\` and \`secret fp\` stay allowed.`;
        if (verb === "bind" && (C.noExportPrefixes || []).some((p) => (services[0] || "").startsWith(p)))
          return "totp-guard: `secret bind` on a no-export prefix (contract noExportPrefixes) would make it ambient in every shell.";
        if (verb === "exec" && dd >= 0)
          return sub(args.slice(dd + 1), {
            ...ctx,
            names: new Set([...ctx.names, ...bound]),
            unknown: ctx.unknown || bare,
            inExec: true,
          });
      }
      return null;
    }

    // oathtool
    if (args.length && args.every((a) => OATH_OK.has(a))) return null;
    return "totp-guard: raw `oathtool` takes the key as an argument or on stdin, which puts the seed in the transcript. Use `totp code` / `totp exec`.";
  }

  if (name === "security" && args.some((a) => /:/.test(a))) {
    const C = loadContract();
    if (C && args.some((a) => reserved(C, a)))
      return "totp-guard: `security` on a reserved-prefix item bypasses its CLI, the only front door to that credential.";
  }

  if (!ctx.inExec) return null;
  const why = `inside a credential exec (bound: ${[...ctx.names].join(", ") || "unknown names"})`;
  // Printing is fine when the output goes to a consumer, a file or a `$(…)`: that is use.
  const shown = !seg.away && !ctx.captured;
  if (shown && PRINTERS.has(name) && args.some((a) => isRef(ctx, a)))
    return `totp-guard: \`${name}\` of a bound credential ${why} prints it into the transcript. Pipe it into the program that uses it, or pass it as that program's argument.`;
  if (shown && (FILTERS.has(name) || PRINTERS.has(name)) && seg.here.some((h) => isRef(ctx, h)))
    return `totp-guard: a herestring of a bound credential ${why} into \`${name}\` prints it into the transcript.`;
  if (shown && name === "printenv" && (ctx.unknown || args.some((a) => ctx.names.has(a))))
    return `totp-guard: \`printenv\` ${why} prints the credential.`;
  if (name === "printenv" && args.length === 0) return `totp-guard: \`printenv\` ${why} dumps the credential.`;
  if (name === "env" && args.length === 0) return `totp-guard: \`env\` ${why} dumps the credential.`;
  if (["export", "set", "declare", "typeset"].includes(name)) {
    const ops = args.filter((a) => !a.startsWith("-"));
    if (args.length === 0 || (args.includes("-p") && (ops.length === 0 || ctx.unknown || ops.some((a) => ctx.names.has(a)))))
      return `totp-guard: \`${name}\` ${why} dumps the credential.`;
  }
  // Inline interpreters only inside `totp exec`: a 6-digit code has no inline use but typing it.
  // Under `secret exec`, inline API calls are the commonest legitimate shape in local
  // transcripts (17 of 2,388), so interpreters there stay a declared residual.
  if (ctx.totp && INTERPRETERS.has(name)) {
    const body = args.join(" ");
    if (mentions(ctx, body)) {
      const typesOnly = name === "osascript" && /keystroke/.test(body) && !/\b(return|log|display|do shell script)\b/.test(body);
      if (!typesOnly)
        return `totp-guard: an inline \`${name}\` body reads a bound credential ${why}; it can print it. Put the program in a script file and run it by path, or (macOS) keystroke it with osascript.`;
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
  let command = "";
  try {
    const input = JSON.parse(raw);
    if (input.tool_name !== "Bash") process.exit(0);
    command = String((input.tool_input && input.tool_input.command) || "");
    const reason = check(command, { names: new Set(), unknown: false, inExec: false, totp: false, captured: false, pbcopy: false }, 0);
    if (reason) {
      process.stderr.write(reason + "\n");
      process.exit(2);
    }
    process.exit(0);
  } catch (e) {
    if (/\b(secret|totp|oathtool)\b/.test(command)) {
      process.stderr.write(`totp-guard: internal error (${e instanceof Error ? e.message : String(e)}); failing closed because the command names secret/totp/oathtool.\n`);
      process.exit(2);
    }
    process.exit(0);
  }
}

if (require.main === module) main();
module.exports = { check, parse };
