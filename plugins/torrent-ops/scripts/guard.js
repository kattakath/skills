#!/usr/bin/env node
// @ts-check
/**
 * torrent-ops guard: keeps agents on the CLI's fixed verbs and off the stack's posture.
 *
 *   PreToolUse (Bash, Write, Edit, MultiEdit). Denies (exit 2, reason on stderr):
 *     1. raw HTTP from the agent to the configured qBittorrent, Prowlarr, Radarr, Sonarr or
 *        Jackett host:port: curl, wget, http/https/xh (httpie, `:PORT` shorthand included),
 *        nc/ncat/netcat/socat/telnet, and a /dev/tcp redirect. The host is loopback
 *        (127.0.0.0/8, localhost[.], ::1, ::ffff:127.x, 0.0.0.0) or the configured one; the
 *        ports come from qbittorrent.url, prowlarr.url, radarr.url, sonarr.url and jackett.url.
 *     2. `…/initialize.json` (a service's first-run setup endpoint) and 3. qBittorrent
 *        `setPreferences`, any host, inside a network-client command or in a word holding a URL
 *        (`scheme://…term`, heredoc bodies included) (R23). A Prowlarr `/api/v1/config/host`
 *        write (method or body) from a network client is rule 3 too.
 *     4. Write/Edit/MultiEdit, a redirect, or a tee/cp/mv (directory targets included)/sed -i/…
 *        target onto a protected file: qbittorrent.ini, radarr.configPath, sonarr.configPath
 *        or jackett.configPath (each app's API key and posture live there).
 *   Asks (exit 0, stdout hook JSON permissionDecision "ask") for `torrent-ops remove`, matched
 *   by the command word's basename, or by the script an interpreter runs (`sh …/torrent-ops`,
 *   `node …/lib/cli.mjs`; R24). Every other torrent-ops verb is exempt from rule 1, one segment
 *   at a time: `torrent-ops status; curl …` still denies. Deny beats ask.
 *
 * Seen through: shell reserved words (! { } if then else elif do while until case …), VAR=x
 * prefixes, wrappers with their value flags (sudo doas env timeout nice nohup time command exec
 * xargs stdbuf arch caffeinate busybox watch), sh/bash/zsh -c strings (`-c --` too), eval,
 * env -S, nix … -c, nix run -- (global value flags skipped), nix-shell --run, $( … ) and
 * backtick substitutions (quoted or not; a single-quoted one is scanned too, which errs toward
 * deny), a heredoc or here-string fed to a shell, and a pipeline into a shell reading stdin.
 * Nesting deeper than MAX_DEPTH denies.
 *
 * Fails OPEN, silently, on bad INPUT: unparseable or unexpected hook JSON, an unreadable config,
 * or a configured URL that does not parse (that target only) lets the call through (exit 0, no
 * output), the same as opera-bookmarks' guard. It is a lane-keeper for agents, not a sandbox
 * (README § Guard gaps).
 *
 * Settings come from ../lib/config.js, the one loader over ../config.schema.json (flat dotted
 * keys); `~/` expansion is ../lib/home.js, shared with the CLI's lib/settings.mjs.
 * Reasons never echo the command: it may carry an API key.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parse, base, SHELLS } = require("./shell-split.js");
const { expandHome } = require("../lib/home.js");

const CLI = "torrent-ops";
const MAX_DEPTH = 8;
const URL_TOOLS = new Set(["curl", "wget", "http", "https", "xh", "xhs"]);
const SOCKET_TOOLS = new Set(["nc", "ncat", "netcat", "socat", "telnet"]);
const LAST_TARGET = new Set(["cp", "mv", "install", "rsync", "ditto", "ln"]);
const ALL_TARGETS = new Set(["tee", "truncate", "touch", "shred", "rm", "unlink", "chmod"]);
const ALL_SHELLS = new Set([...SHELLS, "ksh", "fish"]);
/** Shell reserved words that may precede a command word in a segment. */
const RESERVED = new Set(["!", "{", "}", "if", "then", "else", "elif", "fi", "do", "done", "while", "until", "case", "esac"]);
const POSTURE_TERM = /initialize\.json|setPreferences/i;
/**
 * A posture term inside a URL (`scheme://…term`, no whitespace between): linear on purpose, a
 * single unanchored regex for this is quadratic on a long word.
 * @param {string} text @returns {string | null} the term
 */
function urlTerm(text) {
  if (!text || !POSTURE_TERM.test(text)) return null;
  for (const tok of text.split(/\s+/)) {
    const m = POSTURE_TERM.exec(tok);
    if (!m) continue;
    const s = tok.lastIndexOf("://", m.index);
    if (s > 0 && /[a-z0-9+.-]/i.test(tok[s - 1])) return m[0];
  }
  return null;
}
/** Wrappers: flags that take a value, positionals to skip, whether VAR=x may follow. */
/** @type {Record<string, { v?: string[], pos?: number, assign?: boolean }>} */
const WRAP = {
  sudo: { v: ["-u", "-g", "-h", "-p", "-C", "-U", "-r", "-t", "-D", "-T", "--user", "--group", "--host", "--prompt", "--close-from", "--other-user", "--role", "--type", "--chdir", "--command-timeout"], assign: true },
  doas: { v: ["-u", "-C"] },
  env: { v: ["-u", "-C", "--unset", "--chdir"], assign: true },
  timeout: { v: ["-s", "-k", "--signal", "--kill-after"], pos: 1 },
  nice: { v: ["-n", "--adjustment"] },
  nohup: {},
  time: { v: ["-f", "-o", "--format", "--output"] },
  command: {},
  builtin: {},
  exec: { v: ["-a"] },
  xargs: { v: ["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file", "--max-lines"] },
  stdbuf: { v: ["-i", "-o", "-e"] },
  arch: {},
  caffeinate: { v: ["-t", "-w"] },
  busybox: {},
};
/** nix global flags that take one value (`--option` takes two). */
const NIX_V = new Set(["--extra-experimental-features", "--experimental-features", "--store", "-I", "--include", "--log-format", "--max-jobs", "-j", "--cores", "--eval-store"]);
/** node flags that take a value. */
const NODE_V = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type", "--env-file", "-C", "--conditions", "--stack-size", "--title"]);

const QBT_VERBS = "`torrent-ops status`, `list`, `add`, `pause`, `resume`, `recheck`, `reannounce` or `remove`";
const POSTURE = "The stack's posture (binding, authentication, first-run setup) is nix-config's; check it with `torrent-ops doctor`.";
const INI_REASON = "qBittorrent.ini is written only by nix-config's activation; never edit it from an agent. " + POSTURE;
/** @param {string} what */
const appConfigReason = (what) =>
  `${what} holds the app's API key and its proxy, bind and auth settings, which nix-config's setup owns and E15 checks; never write it from an agent. ` + POSTURE;
const ARR_HTTP = "Use `torrent-ops library` (counts and health) or `torrent-ops doctor`; the CLI reads the API key in-process and masks it.";
const DEPTH_REASON = `the command nests shells, evals or substitutions more than ${MAX_DEPTH} deep, too deep for the guard to check. Run the inner command directly; for the torrent stack use the \`torrent-ops\` verbs.`;

/** @typedef {{ label: string, host: string, port: number }} Target */
/** @typedef {{ targets: Target[], files: Map<string, string>, cwd: string, home: string, ask: boolean }} Ctx */
/** Per-scan facts a command passes up: a shell reading its script from stdin. */
/** @typedef {{ stdinShell: boolean }} Info */

/**
 * Canonical host: the URL parser's own form, so decimal (2130706433), hex (0x7f000001), short (0)
 * and expanded-IPv6 ([0:0:0:0:0:0:0:1]) spellings of loopback all reach isLoopback as the dotted
 * or compressed form. A string the parser rejects falls back to lowercase.
 * @param {string} h
 */
const normHost = (h) => {
  const bare = h.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  try {
    return new URL("http://" + h).hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  } catch {
    return bare;
  }
};
/** @param {string} h normalised host */
const isLoopback = (h) => h === "localhost" || h === "localhost." || h === "::1" || h === "0.0.0.0" || /^127\./.test(h) || /^::ffff:(127\.|7f[0-9a-f]{2}:)/.test(h);

/** @param {string} label @param {unknown} raw @returns {Target | null} */
function target(label, raw) {
  try {
    const u = new URL(String(raw));
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return { label, host: normHost(u.hostname), port };
  } catch {
    return null; // a URL that does not parse drops this target only
  }
}

/** @param {string} p @param {Ctx} ctx */
function resolvePath(p, ctx) {
  const e = expandHome(p, ctx.home).replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, v) => (v === "HOME" ? ctx.home : process.env[v] ?? m));
  const r = path.resolve(ctx.cwd, e);
  return process.platform === "darwin" ? r.toLowerCase() : r; // APFS is case-insensitive by default
}

/** @param {string} p @param {Ctx} ctx */
/**
 * The deny reason when `p` is one of the protected files (qBittorrent.ini, the apps' configs), else null.
 * @param {string} p @param {Ctx} ctx @returns {string | null}
 */
const fileReason = (p, ctx) => (p ? ctx.files.get(resolvePath(p, ctx)) ?? null : null);

/** @param {Target} t */
function httpReason(t) {
  if (t.label !== "Prowlarr" && t.label !== "qBittorrent") return `raw HTTP to ${t.label} (port ${t.port}) bypasses the CLI. ${ARR_HTTP}`;
  return t.label === "Prowlarr"
    ? `raw HTTP to Prowlarr (port ${t.port}) bypasses the CLI, which reads the API key in-process and masks it. Use \`torrent-ops search\` (and \`torrent-ops add\` to queue a result).`
    : `raw HTTP to qBittorrent's Web API (port ${t.port}) bypasses the CLI's fixed verbs. Use ${QBT_VERBS}.`;
}

/** @param {string} term the matched posture term */
function termReason(term) {
  return /initialize/i.test(term)
    ? "`…/initialize.json` is a service's first-run setup endpoint; calling it re-runs setup and can reset authentication. " + POSTURE
    : "qBittorrent's setPreferences changes its binding, authentication and limits. " + POSTURE;
}

/**
 * The configured target a URL-ish word points at, if any. Scheme optional; `:PORT/…` is
 * httpie's shorthand for localhost.
 * @param {string} word @param {Ctx} ctx @returns {Target | null}
 */
function urlTarget(word, ctx) {
  let w = word.toLowerCase().replace(/^(tcp[46]?|tcp-connect|tcp4-connect|tcp6-connect|openssl):/, "");
  if (/^:\d+(?=[/?#]|$)/.test(w)) w = `localhost${w}`;
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(?:[^@/\s]*@)?(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d+))?(?=[/?#]|$)/.exec(w);
  if (!m) return null;
  const host = normHost(m[2]);
  const port = m[3] ? Number(m[3]) : m[1] === "https" ? 443 : 80;
  return ctx.targets.find((t) => t.port === port && (isLoopback(host) || host === t.host)) || null;
}

/** A /dev/tcp|udp/HOST/PORT path aimed at a configured target. @param {string} p @param {Ctx} ctx */
function devTcp(p, ctx) {
  const m = /^\/dev\/(?:tcp|udp)\/([^/\s]+)\/(\d+)/.exec(p);
  return m ? urlTarget(`${m[1].includes(":") ? `[${m[1]}]` : m[1]}:${m[2]}`, ctx) : null;
}

/** A Prowlarr config write: a mutating method or a request body. @param {string} name @param {string[]} args */
function isWrite(name, args) {
  if (name === "curl")
    return args.some((a, i) => (/^(-X|--request)$/.test(a) && /^(PUT|POST|PATCH|DELETE)$/i.test(args[i + 1] || "")) || /^-X(PUT|POST|PATCH|DELETE)$/i.test(a) || /^--request=(PUT|POST|PATCH|DELETE)$/i.test(a) || /^(-d|-F|-T|--data.*|--form.*|--upload-file|--json)(=|$)/.test(a) || /^-[dFT]./.test(a));
  if (name === "wget") return args.some((a) => /^--(method=(PUT|POST|PATCH|DELETE)|post-data|post-file|body-data|body-file)/i.test(a));
  return args.some((a) => /^(PUT|POST|PATCH|DELETE)$/.test(a) || /^[A-Za-z0-9_.-]+:?=(?!=)/.test(a) || /^(-f|--form)$/.test(a));
}

/** torrent-ops words (command word first): `remove` asks, everything else is exempt. @param {string[]} w @param {Ctx} ctx */
function cliWords(w, ctx) {
  const verb = w.slice(1).find((a) => !a.startsWith("-")) || "";
  if (verb === "remove") ctx.ask = true;
  return null;
}

/** Files a cp/mv-style command writes, `-t DIR` and a directory destination included. @param {string[]} args */
function copyTargets(args) {
  const ti = args.findIndex((a) => a === "-t" || a === "--target-directory");
  const td = ti >= 0 ? args[ti + 1] : (args.find((a) => a.startsWith("--target-directory=")) || "").slice(20);
  const files = args.filter((a, i) => !a.startsWith("-") && !(ti >= 0 && i === ti + 1));
  const [dest, srcs] = td ? [td, files] : [files[files.length - 1], files.slice(0, -1)];
  if (!dest) return [];
  // The destination itself (a file), and DEST/<basename of each source> (a directory).
  return [dest, ...srcs.map((s) => path.join(dest, base(s)))];
}

/**
 * One simple command, wrappers already unwrapped.
 * @param {string[]} w @param {Ctx} ctx @returns {string | null}
 */
function check(w, ctx) {
  const name = base(w[0] || "");
  const args = w.slice(1);

  if (name === CLI) return cliWords(w, ctx); // exempt from rule 1; its redirects were checked by scan

  if (URL_TOOLS.has(name) || SOCKET_TOOLS.has(name)) {
    const term = args.map((a) => POSTURE_TERM.exec(a)).find(Boolean);
    if (term) return termReason(term[0]);
  }

  if (URL_TOOLS.has(name)) {
    if (args.some((a) => /\/api\/v1\/config\/host(?![\w-])/i.test(a)) && isWrite(name, args))
      return "a write to Prowlarr's /api/v1/config/host changes its binding and authentication. " + POSTURE;
    for (const a of args) {
      if (a.startsWith("-") && !a.startsWith("--url=")) continue;
      const t = urlTarget(a.replace(/^--url=/, ""), ctx);
      if (t) return httpReason(t);
    }
  }

  if (SOCKET_TOOLS.has(name)) {
    for (const a of args) {
      const t = urlTarget(a, ctx);
      if (t && /:\d/.test(a)) return httpReason(t);
    }
    const hostSeen = args.some((a) => isLoopback(normHost(a)) || ctx.targets.some((t) => t.host === normHost(a)));
    const t = hostSeen ? ctx.targets.find((x) => args.includes(String(x.port))) : null;
    if (t) return httpReason(t);
  }

  /** @type {string[]} */
  const targets = [];
  const files = args.filter((a) => !a.startsWith("-"));
  if (LAST_TARGET.has(name)) targets.push(...copyTargets(args));
  if (ALL_TARGETS.has(name)) targets.push(...files);
  if ((name === "sed" || name === "perl") && args.some((a) => /^(-[a-z]*i|--in-place)/.test(a))) targets.push(...files);
  if (name === "dd") targets.push(...args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  for (const t of targets) {
    const why = fileReason(t, ctx);
    if (why) return why;
  }
  return null;
}

/**
 * Strip reserved words, VAR=x and wrappers, follow shells / eval / nix / interpreters, then
 * check what runs.
 * @param {string[]} words @param {Ctx} ctx @param {number} depth @param {Info} info
 * @param {string} [body] the heredoc this command reads (a shell runs it)
 * @returns {string | null}
 */
function analyse(words, ctx, depth, info, body = "") {
  if (depth > MAX_DEPTH) return DEPTH_REASON;
  const w = words.slice();
  for (;;) {
    while (w.length && (RESERVED.has(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w.shift();
    const name = base(w[0] || "");
    if (name === "watch") {
      // watch runs its arguments through `sh -c`.
      w.shift();
      while (w.length && w[0].startsWith("-")) w.splice(0, /^(-n|--interval)$/.test(w[0]) ? 2 : 1);
      return scan(w.join(" "), ctx, depth + 1);
    }
    const spec = WRAP[name];
    if (!spec) break;
    w.shift();
    if (name === "command" && /^-[a-zA-Z]*[vV]/.test(w[0] || "")) return null; // a lookup
    let pos = spec.pos || 0;
    while (w.length) {
      const a = w[0];
      if (spec.assign && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) w.shift();
      else if (a === "--") {
        w.shift();
        break;
      } else if (name === "env" && (a === "-S" || a === "--split-string")) return scan(w[1] || "", ctx, depth + 1);
      else if (name === "env" && a.startsWith("--split-string=")) return scan(a.slice(15), ctx, depth + 1);
      else if ((spec.v || []).includes(a)) w.splice(0, 2);
      else if (a.startsWith("-") && a.length > 1) w.shift();
      else if (pos > 0) {
        pos--;
        w.shift();
      } else break;
    }
  }
  const name = base(w[0] || "");
  const rest = w.slice(1);
  if (ALL_SHELLS.has(name)) {
    const ci = rest.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
    if (ci >= 0) {
      const j = rest[ci + 1] === "--" ? ci + 2 : ci + 1;
      return rest[j] === undefined ? null : scan(rest[j], ctx, depth + 1);
    }
    if (body) return scan(body, ctx, depth + 1); // `bash <<EOF`: the heredoc is the script
    let k = 0;
    let stdin = false;
    while (k < rest.length && /^[-+]/.test(rest[k])) {
      if (rest[k] === "--") {
        k++;
        break;
      }
      if (/^-[A-Za-z]*s/.test(rest[k])) stdin = true;
      k += /^[-+][oO]$/.test(rest[k]) ? 2 : 1;
    }
    if (stdin || k >= rest.length) {
      info.stdinShell = true; // reads its script from a pipe (scan checks the other side)
      return null;
    }
    // The operand: a script path (`sh …/torrent-ops remove`, R24) or a `<<<` here-string,
    // which parse() leaves as a plain word; scanned as a script either way.
    if (base(rest[k]) === CLI) return cliWords(rest.slice(k), ctx);
    return scan(rest[k], ctx, depth + 1);
  }
  if (name === "node") {
    let k = 0;
    while (k < rest.length && rest[k].startsWith("-")) {
      if (/^(-e|--eval|-p|--print)$/.test(rest[k])) return null; // interpreter-indirect: a stated gap
      k += NODE_V.has(rest[k]) ? 2 : 1;
    }
    if (base(rest[k] || "") === "cli.mjs") return cliWords([CLI, ...rest.slice(k + 1)], ctx); // R24
    return null;
  }
  if (name === "eval") return scan(rest.join(" "), ctx, depth + 1);
  if (name === "nix") {
    let r = 0;
    while (r < rest.length && rest[r].startsWith("-")) r += rest[r] === "--option" ? 3 : NIX_V.has(rest[r]) ? 2 : 1;
    if (rest[r] === "run") {
      // `nix run <installable> [-- args]` runs the installable's program with those args.
      const inst = rest.slice(r + 1).find((a) => !a.startsWith("-")) || "";
      const prog = inst.includes("#") ? inst.split("#").pop()?.split(".").pop() || "" : base(inst);
      const dd = rest.indexOf("--");
      const hit = analyse([prog, ...(dd === -1 ? [] : rest.slice(dd + 1))], ctx, depth + 1, info);
      if (hit) return hit;
    }
    const k = rest.findIndex((a) => a === "-c" || a === "--command");
    return k === -1 ? null : analyse(rest.slice(k + 1), ctx, depth + 1, info);
  }
  if (name === "nix-shell") {
    for (let k = 0; k < rest.length; k++)
      if (rest[k] === "--run" || rest[k] === "--command") {
        const hit = scan(rest[k + 1] || "", ctx, depth + 1);
        if (hit) return hit;
      }
    return null;
  }
  return check(w, ctx);
}

/**
 * Text fed to a shell on stdin (the other side of the pipe): any configured target, posture
 * term, or command the scan rules catch.
 * @param {string} word @param {Ctx} ctx @param {number} depth
 */
function piped(word, ctx, depth) {
  for (const tok of word.split(/[\s'"`;|&()<>]+/)) {
    const t = urlTarget(tok, ctx);
    if (t) return httpReason(t);
    const term = POSTURE_TERM.exec(tok);
    if (term) return termReason(term[0]);
  }
  return scan(word, ctx, depth);
}

/** @param {string} cmd @param {Ctx} ctx @param {number} depth @returns {string | null} */
function scan(cmd, ctx, depth) {
  if (depth > MAX_DEPTH) return DEPTH_REASON;
  const segs = parse(cmd);
  /** @type {Info} */
  const info = { stdinShell: false };
  for (const s of segs) {
    for (const t of s.redirects) {
      const why = fileReason(t, ctx);
      if (why) return why;
    }
    // /dev/tcp only where it opens a socket: a redirect target, or a word of an `exec` line.
    const lead = s.words.find((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) || "";
    const sockets = [...s.redirects, ...(base(lead) === "exec" ? s.words : [])];
    for (const p of sockets) {
      const t = devTcp(p, ctx);
      if (t) return httpReason(t);
    }
    // R23: a posture term in a URL, in any word or heredoc body.
    for (const x of [...s.words, ...s.redirects, s.body]) {
      const term = urlTerm(x);
      if (term) return termReason(term);
    }
    // parse() keeps a quoted "$( … )" or a backtick span inside one word: re-scan any word that
    // holds one, with backticks turned into separators, so the command inside is seen too.
    // An unquoted backtick span is split across words, so the joined segment is re-scanned too.
    const all = [...s.words, ...s.redirects];
    const subs = all.filter((x) => x.includes("$(") || x.includes("`"));
    if (all.some((x) => x.includes("`"))) subs.push(all.join(" "));
    for (const x of subs) {
      const hit = scan(x.replace(/`/g, ";"), ctx, depth + 1);
      if (hit) return hit;
    }
    const hit = analyse(s.words, ctx, depth, info, s.body);
    if (hit) return hit;
  }
  // A shell reading stdin with other commands on the line: parse() does not keep separators,
  // so every other segment counts as the pipe's left side (`echo '…' | bash`).
  if (info.stdinShell && segs.length > 1)
    for (const s of segs)
      for (const x of [...s.words, s.body]) {
        const hit = x && piped(x, ctx, depth + 1);
        if (hit) return hit;
      }
  return null;
}

/**
 * @param {any} input hook JSON @param {Record<string, any>} cfg loadConfig().values
 * @returns {{ decision: "deny" | "ask", reason: string } | null}
 */
function pre(input, cfg) {
  if (!input || typeof input !== "object") return null;
  const tool = String(input.tool_name || "");
  const ti = input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {};
  const home = process.env.HOME || os.homedir();
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  /** @type {Ctx} */
  const ctx = { targets: [], files: new Map(), cwd, home, ask: false };
  ctx.targets = /** @type {Target[]} */ (
    [
      target("qBittorrent", cfg["qbittorrent.url"]),
      target("Prowlarr", cfg["prowlarr.url"]),
      target("Radarr", cfg["radarr.url"]),
      target("Sonarr", cfg["sonarr.url"]),
      target("Jackett", cfg["jackett.url"]),
    ].filter(Boolean)
  );
  /** @type {Array<[string, string]>} */
  const protectedFiles = [
    ["qbittorrent.ini", INI_REASON],
    ["radarr.configPath", appConfigReason("Radarr's config.xml")],
    ["sonarr.configPath", appConfigReason("Sonarr's config.xml")],
    ["jackett.configPath", appConfigReason("Jackett's ServerConfig.json")],
  ];
  for (const [k, why] of protectedFiles) {
    if (typeof cfg[k] === "string" && cfg[k]) ctx.files.set(resolvePath(cfg[k], ctx), why);
  }

  if (/^(Write|Edit|MultiEdit)$/.test(tool)) {
    const p = typeof ti.file_path === "string" ? ti.file_path : "";
    const why = fileReason(p, ctx);
    return why ? { decision: "deny", reason: why } : null;
  }
  if (tool !== "Bash" || typeof ti.command !== "string") return null;
  const reason = scan(ti.command, ctx, 0);
  if (reason) return { decision: "deny", reason };
  if (ctx.ask)
    return { decision: "ask", reason: "`torrent-ops remove` drops torrents from qBittorrent (their files stay on disk for the orphan bin). Confirm the hashes before it runs." };
  return null;
}

function main() {
  /** @type {{ decision: "deny" | "ask", reason: string } | null} */
  let verdict = null;
  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    const { loadConfig } = require("../lib/config.js");
    verdict = pre(input, loadConfig().values);
  } catch {
    process.exit(0); // fail open on bad input: a lane-keeper, not a sandbox
  }
  if (!verdict) process.exit(0);
  // Written synchronously: an async write to a pipe can be cut short by process.exit.
  if (verdict.decision === "deny") {
    fs.writeSync(2, `torrent-ops guard: ${verdict.reason}\n`);
    process.exit(2);
  }
  fs.writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `torrent-ops guard: ${verdict.reason}` } })}\n`);
  process.exit(0);
}

if (require.main === module) main();
module.exports = { pre, scan, urlTarget };
