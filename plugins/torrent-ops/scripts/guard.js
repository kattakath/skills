#!/usr/bin/env node
// @ts-check
/**
 * torrent-ops guard: keeps agents on the CLI's fixed verbs and off the stack's posture.
 *
 *   PreToolUse (Bash, Write, Edit, MultiEdit). Denies (exit 2, reason on stderr):
 *     1. raw HTTP from the agent to the configured qBittorrent or Prowlarr host:port: curl,
 *        wget, http/https/xh (httpie, `:PORT` shorthand included), nc/ncat/netcat/socat/telnet,
 *        and /dev/tcp. The host is a loopback name (127.0.0.1, localhost, ::1, 0.0.0.0) or the
 *        configured one; the ports come from qbittorrent.url and prowlarr.url.
 *     2. any `…/initialize.json` (a service's first-run setup endpoint), any host.
 *     3. qBittorrent `setPreferences`, or a Prowlarr `/api/v1/config/host` write, any host.
 *     4. Write/Edit/MultiEdit, a redirect, or a tee/cp/mv/sed -i/… target onto qbittorrent.ini.
 *   Asks (exit 0, stdout hook JSON permissionDecision "ask") for `torrent-ops remove`, matched
 *   by the command word's basename. Every other torrent-ops verb is exempt from rule 1, one
 *   segment at a time: `torrent-ops status; curl …` still denies. Deny beats ask.
 *
 * Seen through: VAR=x prefixes, sudo/doas/env/timeout/nice/nohup/time/command/exec/xargs/stdbuf
 * (value-taking flags included), sh/bash/zsh -c strings, eval, env -S, nix … -c, nix run --,
 * nix-shell --run, $( … ) and backtick substitutions (quoted or not; a single-quoted one is
 * scanned too, which errs toward deny), and a heredoc fed to a shell. Rules 2, 3 (setPreferences) and /dev/tcp scan the
 * whole command text, so they see through anything that leaves the word in it.
 *
 * Fails OPEN, silently: unparseable or unexpected hook input, an unreadable config, or a
 * configured URL that does not parse lets the call through (exit 0, no output), the same as
 * opera-bookmarks' guard. It is a lane-keeper for agents, not a sandbox (README § Guard gaps).
 *
 * Settings come from ../lib/config.js, the one loader over ../config.schema.json (flat dotted
 * keys). `~/` in qbittorrent.ini is expanded here, as lib/settings.mjs does for the CLI (that
 * file is ESM; a CommonJS hook cannot require it synchronously on every supported Node).
 * Reasons never echo the command: it may carry an API key.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parse, base, SHELLS } = require("./shell-split.js");

const CLI = "torrent-ops";
const MAX_DEPTH = 8;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);
const URL_TOOLS = new Set(["curl", "wget", "http", "https", "xh", "xhs"]);
const SOCKET_TOOLS = new Set(["nc", "ncat", "netcat", "socat", "telnet"]);
const LAST_TARGET = new Set(["cp", "mv", "install", "rsync", "ditto", "ln"]);
const ALL_TARGETS = new Set(["tee", "truncate", "touch", "shred", "rm", "unlink", "chmod"]);
const ALL_SHELLS = new Set([...SHELLS, "ksh", "fish"]);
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
};

const QBT_VERBS = "`torrent-ops status`, `list`, `add`, `pause`, `resume`, `recheck`, `reannounce` or `remove`";
const POSTURE = "The stack's posture (binding, authentication, first-run setup) is nix-config's; check it with `torrent-ops doctor`.";

/** @typedef {{ label: string, host: string, port: number }} Target */
/** @typedef {{ targets: Target[], ini: string, cwd: string, home: string, ask: boolean }} Ctx */
/** @typedef {import("./shell-split.js").Segment} Segment */

/** @param {string} p @param {string} home */
function expandHome(p, home) {
  if (p === "~") return home;
  return p.startsWith("~/") ? home + p.slice(1) : p;
}

/** @param {string} h */
const normHost = (h) => h.toLowerCase().replace(/^\[(.*)\]$/, "$1");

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
const isIni = (p, ctx) => !!p && !!ctx.ini && resolvePath(p, ctx) === ctx.ini;

const INI_REASON = "qBittorrent.ini is written only by nix-config's activation; never edit it from an agent. " + POSTURE;

/** @param {Target} t */
function httpReason(t) {
  return t.label === "Prowlarr"
    ? `raw HTTP to Prowlarr (port ${t.port}) bypasses the CLI, which reads the API key in-process and masks it. Use \`torrent-ops search\` (and \`torrent-ops add\` to queue a result).`
    : `raw HTTP to qBittorrent's Web API (port ${t.port}) bypasses the CLI's fixed verbs. Use ${QBT_VERBS}.`;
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
  return ctx.targets.find((t) => t.port === port && (LOOPBACK.has(host) || host === t.host)) || null;
}

/** A Prowlarr config write: a mutating method or a request body. @param {string} name @param {string[]} args */
function isWrite(name, args) {
  if (name === "curl")
    return args.some((a, i) => (/^(-X|--request)$/.test(a) && /^(PUT|POST|PATCH|DELETE)$/i.test(args[i + 1] || "")) || /^-X(PUT|POST|PATCH|DELETE)$/i.test(a) || /^--request=(PUT|POST|PATCH|DELETE)$/i.test(a) || /^(-d|-F|-T|--data.*|--form.*|--upload-file|--json)(=|$)/.test(a) || /^-[dFT]./.test(a));
  if (name === "wget") return args.some((a) => /^--(method=(PUT|POST|PATCH|DELETE)|post-data|post-file|body-data|body-file)/i.test(a));
  return args.some((a) => /^(PUT|POST|PATCH|DELETE)$/.test(a) || /^[A-Za-z0-9_.-]+:?=(?!=)/.test(a) || /^(-f|--form)$/.test(a));
}

/**
 * One simple command, wrappers already unwrapped.
 * @param {string[]} w @param {Ctx} ctx @returns {string | null}
 */
function check(w, ctx) {
  const name = base(w[0] || "");
  const args = w.slice(1);

  if (name === CLI) {
    const verb = args.find((a) => !a.startsWith("-")) || "";
    if (verb === "remove") ctx.ask = true;
    return null; // exempt from rule 1; its redirects were checked by the caller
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
    const hostSeen = args.some((a) => LOOPBACK.has(normHost(a)) || ctx.targets.some((t) => t.host === normHost(a)));
    const t = hostSeen ? ctx.targets.find((x) => args.includes(String(x.port))) : null;
    if (t) return httpReason(t);
  }

  /** @type {string[]} */
  const targets = [];
  const files = args.filter((a) => !a.startsWith("-"));
  if (LAST_TARGET.has(name) && files.length) targets.push(files[files.length - 1]);
  if (ALL_TARGETS.has(name)) targets.push(...files);
  if ((name === "sed" || name === "perl") && args.some((a) => /^-[a-z]*i/.test(a))) targets.push(...files);
  if (name === "dd") targets.push(...args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  if (targets.some((t) => isIni(t, ctx))) return INI_REASON;
  return null;
}

/**
 * Strip VAR=x and wrappers, follow shells / eval / nix, then check what runs.
 * @param {string[]} words @param {Ctx} ctx @param {number} depth
 * @param {string} [body] the heredoc this command reads (a shell runs it)
 * @returns {string | null}
 */
function analyse(words, ctx, depth, body = "") {
  if (depth > MAX_DEPTH) return null;
  const w = words.slice();
  for (;;) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w.shift();
    const name = base(w[0] || "");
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
    if (ci >= 0) return rest[ci + 1] === undefined ? null : scan(rest[ci + 1], ctx, depth + 1);
    if (body) return scan(body, ctx, depth + 1); // `bash <<EOF`: the heredoc is the script
  }
  if (name === "eval") return scan(rest.join(" "), ctx, depth + 1);
  if (name === "nix") {
    const r = rest.indexOf("run");
    if (r !== -1 && rest.slice(0, r).every((a) => a.startsWith("-"))) {
      // `nix run <installable> [-- args]` runs the installable's program with those args.
      const inst = rest.slice(r + 1).find((a) => !a.startsWith("-")) || "";
      const prog = inst.includes("#") ? inst.split("#").pop()?.split(".").pop() || "" : base(inst);
      const dd = rest.indexOf("--");
      const hit = analyse([prog, ...(dd === -1 ? [] : rest.slice(dd + 1))], ctx, depth + 1);
      if (hit) return hit;
    }
    const k = rest.findIndex((a) => a === "-c" || a === "--command");
    return k === -1 ? null : analyse(rest.slice(k + 1), ctx, depth + 1);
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

/** @param {string} cmd @param {Ctx} ctx @param {number} depth @returns {string | null} */
function scan(cmd, ctx, depth) {
  if (depth > MAX_DEPTH) return null;
  for (const s of parse(cmd)) {
    if (s.redirects.some((t) => isIni(t, ctx))) return INI_REASON;
    // parse() keeps a quoted "$( … )" or a backtick span inside one word: re-scan any word that
    // holds one, with backticks turned into separators, so the command inside is seen too.
    // An unquoted backtick span is split across words, so the joined segment is re-scanned too.
    const all = [...s.words, ...s.redirects];
    const subs = all.filter((w) => w.includes("$(") || w.includes("`"));
    if (all.some((w) => w.includes("`"))) subs.push(all.join(" "));
    for (const w of subs) {
      const hit = scan(w.replace(/`/g, ";"), ctx, depth + 1);
      if (hit) return hit;
    }
    const hit = analyse(s.words, ctx, depth, s.body);
    if (hit) return hit;
  }
  return null;
}

/** @param {string} cmd @param {Ctx} ctx @returns {string | null} */
function wholeText(cmd, ctx) {
  if (/initialize\.json/i.test(cmd))
    return "`…/initialize.json` is a service's first-run setup endpoint; calling it re-runs setup and can reset authentication. " + POSTURE;
  if (/setPreferences/i.test(cmd)) return "qBittorrent's setPreferences changes its binding, authentication and limits. " + POSTURE;
  for (const m of cmd.matchAll(/\/dev\/(?:tcp|udp)\/([^/\s"']+)\/(\d+)/g)) {
    const t = urlTarget(`${m[1]}:${m[2]}`, ctx);
    if (t) return httpReason(t);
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
  const ctx = { targets: [], ini: "", cwd, home, ask: false };
  ctx.targets = /** @type {Target[]} */ ([target("qBittorrent", cfg["qbittorrent.url"]), target("Prowlarr", cfg["prowlarr.url"])].filter(Boolean));
  if (typeof cfg["qbittorrent.ini"] === "string" && cfg["qbittorrent.ini"]) ctx.ini = resolvePath(cfg["qbittorrent.ini"], ctx);

  if (/^(Write|Edit|MultiEdit)$/.test(tool)) {
    const p = typeof ti.file_path === "string" ? ti.file_path : "";
    return isIni(p, ctx) ? { decision: "deny", reason: INI_REASON } : null;
  }
  if (tool !== "Bash" || typeof ti.command !== "string") return null;
  const cmd = ti.command;
  const reason = wholeText(cmd, ctx) || scan(cmd, ctx, 0);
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
    process.exit(0); // fail open: a lane-keeper, not a sandbox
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
