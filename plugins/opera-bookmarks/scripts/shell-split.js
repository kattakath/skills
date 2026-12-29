// @ts-check
/**
 * THE shell splitter for the fleet's Node Bash guards: quote-aware words, output-redirect targets
 * and heredoc bodies per simple command, with wrappers (env, sudo, timeout, ...) and `sh -c '…'`
 * bodies unwrapped. Stdlib only, no I/O: a pure function of the command text.
 *
 * ONE SOURCE, COPIES: byte-identical in opera-bookmarks/scripts/ and opera-pinboards/scripts/
 * (each plugin installs alone, so neither can require the other's file); the repo's
 * scripts/check-shared-code.py (validate's `shared-code parity` step) fails CI if they differ. Edit both, or neither. Outside this repo,
 * kattakath/nix-config's Bash guard requires this file from its pinned kattakath-skills input
 * (plugins/opera-bookmarks/scripts/shell-split.js), so a change here reaches it on its next
 * lock bump.
 *
 * Text-only: what a script, alias, function, variable or xargs runs is invisible here.
 */
"use strict";

const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const WRAPPERS = new Set(["env", "sudo", "command", "exec", "nice", "nohup", "time", "timeout", "xargs"]);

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

module.exports = { parse, unwrap, segments, base, SHELLS, WRAPPERS };
