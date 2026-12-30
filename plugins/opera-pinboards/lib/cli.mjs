// opera-pinboards: list, add, remove, normalise and restyle the pins on Opera's Pinboards
// through fixed verbs. Built for agents and scripts: plain text with a --json form.
//
// THE SERVICE. Pinboards are a web app (api.app, pinboard.opera.com) over a REST API
// (api.base, pinboard.opera-api.com/v1) with no public documentation. Every call this CLI
// makes is one the app's own bundle makes (read from main.*.js, 2026-12-22):
//   GET    /boards/<id>?reactions   public; {details:{id,name,product,theme,img}, items}
//   POST   /boards {name, product}  Bearer USER token -> {id, token}
//   PATCH  /boards {theme}          Bearer BOARD token; theme is a JSON STRING
//   DELETE /boards                  Bearer BOARD token
//   POST   /items {items}           Bearer board token -> {ids}
//   PATCH  /items {items}           Bearer board token; FULL item shape (an omitted
//                                   `title` deletes the headline: measured, see README)
//   DELETE /items/<id>              Bearer board token
//   POST   /images/<itemId> {extension}  -> S3 presigned POST {url, fields}; then
//                                   img.src = fields.Key. JPEG and PNG only.
//   The APP's board thumbnail is Opera's own tab snapshot (opr.pinboardPrivate.getSnapshot,
//   inside the app's page, ~582x341), cached as localStorage `thumb.<id>`; the app's
//   overview uploads it (POST /images {type:"thumb"}, PATCH /boards {img:{thumb}}) AND
//   updates Opera's local pinboard record (saveRemotePinboard). `thumbs refresh` takes a
//   sharper screenshot (THUMB_W) in a background target, then makes those same writes
//   itself; the image is served at api.images.
//
// ONE SOURCE for boards: the bookmarks under Opera's `pinboard` root, read with
// `opera-bookmarks ls pinboard --json` (works without CDP). Each is
// <app>/edit/<board id>/<board token>, which is also the board's sidebar entry. No token
// file exists anywhere; tokens live in this process's memory only.
//
// NEVER PRINTED: a board token, the user token, an edit URL's token part, a Bearer header.
// Every byte this CLI writes to stdout, stderr, the audit log or a backup goes through
// redact(), and backups and the audit log are built without tokens in the first place.
//
// SAFE BY DEFAULT: every write snapshots the board first (backups.dir, files 0600);
// `add` and `create` are idempotent (same link.href / same board name returns the existing
// one); `normalize` and `restore` preview until --apply.
//
// Exit codes: 0 ok, 1 failure, 3 needs live Opera (CDP: `create`, `thumbs refresh`), 64 usage.
import { appendFileSync, accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "./config.js";
import shell from "../scripts/shell-split.js";

const { CONFIG_FILE, loadConfig } = config;
const CFG = loadConfig();
const V = CFG.values;
const VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json"), "utf8")).version;
const API = String(V["api.base"]).replace(/\/+$/, "");
const APP = String(V["api.app"]).replace(/\/+$/, "");
const IMAGES = String(V["api.images"]).replace(/\/+$/, "");
const HTTP_MS = Number(V["api.timeoutMs"]);
const LAYOUTS = ["default", "dense", "spacious"];
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const BATCH = 50;

// ---------------------------------------------------------------- redaction ---------
/** Every token this process has seen. Redacted literally, wherever it turns up. */
const SECRETS = new Set();
const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
/**
 * DATA paths (stdout, backups): only the literal tokens this process knows (every board's,
 * from the bookmarks, and the user's). A pattern would corrupt real pin data that merely
 * LOOKS like a secret (an `/edit/x/y` link, a JWT in a query string, a "Bearer …" title),
 * and `restore` would then write `<redacted>` over good values.
 * @param {unknown} s
 */
function redactKnown(s) {
  let t = String(s);
  for (const x of SECRETS) if (x && x.length >= 8) t = t.split(x).join("<redacted>");
  return t;
}
/** DIAGNOSTIC paths (stderr, the audit log, doctor details): known tokens plus any token shape. @param {unknown} s */
function redact(s) {
  return redactKnown(s)
    .replace(JWT, "<redacted>")
    .replace(/(\/edit\/[^/\s"'<>]+\/)[^\s"'<>?#]+/g, "$1<redacted>")
    .replace(/(Bearer\s+)[^\s"']+/gi, "$1<redacted>")
    .replace(/("(?:token|user_token|authorization)"\s*:\s*")[^"]*"/gi, '$1<redacted>"');
}
const out = (/** @type {string} */ s) => process.stdout.write(`${redactKnown(s)}\n`);
const err = (/** @type {string} */ s) => process.stderr.write(`${redact(s)}\n`);

// ---------------------------------------------------------------- errors ------------
class UsageError extends Error {}
class NeedsLive extends Error {}
/** Exit 64 with one line and no usage dump: a setting the verb needs is missing. */
class NeedsSetting extends Error {}

const USAGE = `usage: opera-pinboards <command> [args] [--json]
  boards                                  every board: id, name, pin count, layout
  ls <board>                              pins in reading order (section.order)
  export <board>                          the board as JSON (details + items), to stdout
  create <name>                           new board + its sidebar bookmark (idempotent by name)
  add <board> <url> [--title T] [--thumb URL] [--referer R] [--section N]
                                          one pin, organic shape (idempotent by link.href)
  rm <board> <pin-id>...                  delete pins (backup first)
  normalize <board>|--all [--apply]       headline -> link.title; preview until --apply
  layout <board> default|dense|spacious   set the layout, verified on a fresh GET
  restore <backup-file> [--apply]         put a backup's pins and theme back; preview until --apply
  thumbs refresh <board>...|--all [--apply] [--force] [--parallel N]
                                          re-capture the board thumbnail in a background tab
                                          (needs live Opera); preview until --apply. Skips a
                                          board whose edit page is open (OPEN_TAB, exit 1)
                                          unless --force. Boards run concurrently (N tabs,
                                          default: all of them); --all --apply then clears
                                          every pending app capture
  thumbs verify <board>...|--all          does the image CDN serve the last upload yet?
  thumbs pending                          app captures waiting for the next overview visit
  thumbs clear-pending                    remove them all (ids printed); idempotent
  thumbs watch <board> [--seconds N]      diagnostic: what the board's edit page calls and
                                          queues, in our own background tab (5..600 s)
  shuffle <board>|--all [--apply] [--seed N] [--no-thumbs]
                                          random pin order (pos.x within each section);
                                          preview until --apply, then thumbs refresh
  rethumb <board>|--all [--apply] [--force]
                                          swap each pin's image for the largest one
                                          thumbs.resolver finds, IN PLACE (same id, same pos),
                                          when strictly larger (pixel area); cached per pin
                                          (thumbs.cacheTtlDays; --force asks again)
  cycle <board>|--all [--apply] [--parallel N]
                                          rethumb, shuffle --no-thumbs, thumbs refresh
                                          (parallel), clear-pending, in one process; prints
                                          a benchmark table and the \`thumbs verify\` to run later
  doctor                                  read-only health check (exit 1 on any FAIL)
  config                                  resolved settings and where each came from
  version                                 the CLI version
<board> is a board id or its exact name (as \`boards\` prints it).
Boards come from \`${V["bookmarks.cli"]} ls pinboard --json\`. Settings: ${CONFIG_FILE} or env.
Every write saves a backup to ${V["backups.dir"]} first.
Exit: 0 ok, 1 failure, 3 needs live Opera (create, thumbs refresh, shuffle --apply, cycle --apply),
64 usage (also: rethumb or cycle with no thumbs.resolver set).`;

// ---------------------------------------------------------------- audit -------------
/** @type {null | {verb: string, board: string, ids: string[], counts: Record<string, number|boolean>}} */
let audit = null;
function writeAudit(/** @type {number} */ exit) {
  if (!audit || !V["audit.enable"]) return;
  try {
    const p = V["audit.path"];
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    appendFileSync(p, `${redact(JSON.stringify({ ts: new Date().toISOString(), ...audit, exit }))}\n`, { mode: 0o600 });
  } catch (e) {
    err(`opera-pinboards: audit log not written: ${e.message}`);
  }
}

// ---------------------------------------------------------------- HTTP --------------
/**
 * fetch with a REF'D timer: AbortSignal.timeout's timer is unref'd, and a stalled request
 * with no other live handle lets Node exit 0 with nothing printed (measured in
 * opera-bookmarks). The timer keeps the process alive until the race settles.
 * @param {string} url @param {RequestInit} [init]
 */
async function http(url, init = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HTTP_MS);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } catch (e) {
    const why = ac.signal.aborted ? `no answer within ${HTTP_MS} ms (api.timeoutMs)` : e.cause?.code || e.message;
    throw new Error(`${init.method || "GET"} ${new URL(url).origin}${new URL(url).pathname}: ${why}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Every write this process sent (API calls other than GET, plus S3 uploads): benchmarks. */
const WRITES = { n: 0 };

/**
 * One API call. A non-2xx throws with the status and the start of the body, redacted.
 * @param {string} method @param {string} path @param {{token?: string, body?: unknown}} [o]
 */
async function api(method, path, o = {}) {
  /** @type {Record<string, string>} */
  const headers = { "User-Agent": UA, Accept: "application/json" };
  if (o.body !== undefined) headers["Content-Type"] = "application/json";
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (method !== "GET") WRITES.n++;
  const r = await http(`${API}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path.replace(/\?.*$/, "")}: HTTP ${r.status} ${text.slice(0, 200)}`.trim());
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${method} ${path}: the answer is not JSON`);
  }
}

/** @param {string} id */
async function getBoard(id) {
  const d = await api("GET", `/boards/${encodeURIComponent(id)}?reactions`);
  if (!d || typeof d !== "object" || !d.details || !Array.isArray(d.items)) throw new Error(`GET /boards/${id}: unexpected shape`);
  return /** @type {{details: any, items: any[]}} */ (d);
}

/** The theme arrives as a JSON string (measured on every board, 2026-12-22) or an object. */
function parseTheme(/** @type {unknown} */ t) {
  if (t && typeof t === "object") return /** @type {Record<string, any>} */ ({ ...t });
  if (typeof t === "string" && t) {
    try {
      const o = JSON.parse(t);
      if (o && typeof o === "object") return o;
    } catch {
      /* fall through */
    }
  }
  return {};
}
const layoutOf = (/** @type {any} */ details) => String(parseTheme(details?.theme).layout || "DEFAULT").toLowerCase();

/** Reading order: section (pos.y), then order (pos.x). */
const byPos = (/** @type {any} */ a, /** @type {any} */ b) => (a.pos?.y ?? 0) - (b.pos?.y ?? 0) || (a.pos?.x ?? 0) - (b.pos?.x ?? 0);

/** The fields PATCH /items takes, as the app sends them. `title` only when present. */
function full(/** @type {any} */ it) {
  /** @type {Record<string, any>} */
  const o = {};
  for (const k of ["id", "pos", "title", "link", "img"]) if (it[k] !== undefined && it[k] !== null) o[k] = it[k];
  return o;
}
const headline = (/** @type {any} */ it) => (it.title && typeof it.title === "object" ? String(it.title.v ?? "") : typeof it.title === "string" ? it.title : "");

// ---------------------------------------------------------------- boards ------------
/** @typedef {{id: string, name: string, bookmarkId: string}} Board */
/** board id -> board token. Memory only. @type {Map<string, string>} */
const TOKENS = new Map();

/** @param {string[]} args */
function bookmarksCli(args) {
  const r = spawnSync(V["bookmarks.cli"], args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`cannot run ${V["bookmarks.cli"]} (bookmarks.cli): ${/** @type {any} */ (r.error).code || r.error.message}`);
  return r;
}

/** Boards from the `pinboard` bookmark root. Tokens go to TOKENS, never into the result. */
function listBoards() {
  const r = bookmarksCli(["ls", "pinboard", "--json", "--unmasked"]);
  if (r.status !== 0) throw new Error(`${V["bookmarks.cli"]} ls pinboard --json exited ${r.status}: ${r.stderr.trim().split("\n")[0] || ""}`);
  let nodes;
  try {
    nodes = JSON.parse(r.stdout);
  } catch {
    throw new Error(`${V["bookmarks.cli"]} ls pinboard --json printed no JSON`);
  }
  const app = new URL(APP);
  /** @type {Board[]} */
  const boards = [];
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || typeof n.url !== "string") continue;
    let u;
    try {
      u = new URL(n.url);
    } catch {
      continue;
    }
    const m = u.host === app.host && u.pathname.match(/^\/edit\/([^/]+)\/([^/]+)\/?$/);
    if (!m) continue;
    const id = decodeURIComponent(m[1]);
    const token = decodeURIComponent(m[2]);
    SECRETS.add(token);
    TOKENS.set(id, token);
    boards.push({ id, name: String(n.title ?? ""), bookmarkId: String(n.id) });
  }
  return boards;
}

/** @param {Board[]} boards @param {string | undefined} arg */
function resolveBoard(boards, arg) {
  if (!arg) throw new UsageError("missing <board>");
  const hit =
    boards.find((b) => b.id === arg) ||
    boards.find((b) => b.name === arg) ||
    (() => {
      const ci = boards.filter((b) => b.name.toLowerCase() === arg.toLowerCase());
      if (ci.length > 1) throw new Error(`${ci.length} boards are named "${arg}" (ignoring case): use the id`);
      return ci[0];
    })();
  if (!hit) throw new Error(`no such board: ${arg} (\`opera-pinboards boards\` lists them)`);
  return hit;
}

const tokenOf = (/** @type {Board} */ b) => {
  const t = TOKENS.get(b.id);
  if (!t) throw new Error(`no token for board ${b.id}`);
  return t;
};

// ---------------------------------------------------------------- backups -----------
/** Snapshot a board before a write: id, name, details, items. Never a token. */
function backup(/** @type {Board} */ b, /** @type {{details: any, items: any[]}} */ data, /** @type {string} */ verb) {
  const dir = V["backups.dir"];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(dir, `${ts}-${b.id}-${verb}.json`);
  const body = { format: "opera-pinboards-backup", version: 1, verb, takenAt: new Date().toISOString(), board: { id: b.id, name: b.name }, details: data.details, items: data.items };
  writeFileSync(file, redactKnown(JSON.stringify(body, null, 1)), { mode: 0o600, flag: "wx" });
  err(`backup: ${file}`);
  return file;
}

// ---------------------------------------------------------------- thumbnails --------
/** @param {Buffer} b @returns {"jpeg" | "png" | null} */
const sniff = (b) => (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "jpeg" : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "png" : null);

/** Fetch a thumbnail as JPEG or PNG: by magic bytes, converting anything else to JPEG. */
async function fetchThumb(/** @type {string} */ url, /** @type {string | undefined} */ referer) {
  /** @type {Record<string, string>} */
  const headers = { "User-Agent": UA, Accept: "image/jpeg,image/png;q=0.9,image/*;q=0.5" };
  if (referer) headers.Referer = referer;
  const r = await http(url, { headers, redirect: "follow" });
  if (!r.ok) throw new Error(`thumbnail ${new URL(url).host}: HTTP ${r.status}`);
  let buf = Buffer.from(await r.arrayBuffer());
  let kind = sniff(buf);
  if (!kind) {
    const conv = V["thumbs.convert"];
    if (!conv || conv === "none") throw new Error(`thumbnail is not JPEG or PNG (${r.headers.get("content-type") || "unknown type"}) and thumbs.convert is none`);
    const d = mkdtempSync(join(tmpdir(), "opera-pinboards-"));
    const src = join(d, "in");
    const dst = join(d, "out.jpg");
    writeFileSync(src, buf);
    const c = spawnSync(conv, ["-s", "format", "jpeg", src, "--out", dst], { encoding: "utf8" });
    if (c.error || c.status !== 0 || !existsSync(dst)) throw new Error(`thumbnail conversion with ${conv} (thumbs.convert) failed: ${c.error ? /** @type {any} */ (c.error).code : (c.stderr || "").trim().slice(0, 200)}`);
    buf = readFileSync(dst);
    kind = sniff(buf);
    if (kind !== "jpeg") throw new Error(`${conv} (thumbs.convert) did not produce a JPEG`);
  }
  return { buf, kind };
}

/**
 * Upload to a presigned S3 POST; returns the key (img.src for an item, or img.thumb for the
 * board when itemId is null: POST /images {type:"thumb"}, as the app's overview does) and
 * `diag`: the upload's host, status and form field NAMES (no values). Returned, not a module
 * global, because uploads run concurrently. No Bearer to S3.
 */
async function uploadThumb(/** @type {string} */ token, /** @type {string | null} */ itemId, /** @type {{buf: Buffer, kind: string}} */ t) {
  const pre = itemId
    ? await api("POST", `/images/${encodeURIComponent(itemId)}`, { token, body: { extension: t.kind } })
    : await api("POST", "/images", { token, body: { extension: t.kind, type: "thumb" } });
  if (!pre?.url || !pre?.fields?.Key) throw new Error("POST /images: no presigned form in the answer");
  if (pre.maxContentSize && t.buf.length > pre.maxContentSize) throw new Error(`thumbnail is ${t.buf.length} bytes, over the service's ${pre.maxContentSize}`);
  const form = new FormData();
  for (const [k, v] of Object.entries(pre.fields)) form.append(k, String(v));
  const ct = `image/${t.kind}`;
  form.append("Content-Type", ct);
  form.append("file", new Blob([t.buf], { type: ct }), `t.${t.kind}`);
  // redirect: manual, so an S3 redirect (wrong region) is a failure, not a silent re-POST.
  const r = await http(pre.url, { method: "POST", body: form, redirect: "manual" });
  const ids = (/** @type {unknown} */ v) => String(v ?? "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>");
  WRITES.n++;
  const diag = { host: new URL(pre.url).host, path: ids(new URL(pre.url).pathname), bucket: ids(pre.fields.bucket), key: ids(pre.fields.Key), status: r.status, fields: Object.keys(pre.fields).sort().join(",") };
  if (!r.ok) throw new Error(`thumbnail upload: HTTP ${r.status}`);
  return { key: String(pre.fields.Key), diag };
}

// ---------------------------------------------------------------- CDP (create) ------
/** The CDP endpoint: cdp.url (OPERA_CDP_URL, which `opera-cdp exec` exports) or 127.0.0.1:cdp.port. */
function cdpBase() {
  if (V["cdp.url"]) {
    const u = new URL(V["cdp.url"]);
    if (!/^https?:$/.test(u.protocol) || !u.port) throw new Error(`cdp.url ${V["cdp.url"]} is not http(s)://host:port`);
    return `${u.protocol}//${u.host}`;
  }
  return `http://127.0.0.1:${V["cdp.port"]}`;
}
const hasOperaCdp = () => (process.env.PATH || "").split(":").some((d) => d && existsSync(join(d, "opera-cdp")));
const liveRemedy = () =>
  hasOperaCdp()
    ? "re-run it under a lease: `opera-cdp exec -- opera-pinboards create <name>`"
    : `start Opera with --remote-debugging-port=${V["cdp.port"]} --remote-debugging-address=127.0.0.1`;

async function cdpVersion() {
  try {
    const r = await http(`${cdpBase()}/json/version`);
    if (!r.ok) return null;
    const v = await r.json();
    return String(v["User-Agent"] || "").includes("OPR/") ? v : { notOpera: true, Browser: v.Browser };
  } catch {
    return null;
  }
}

/** One CDP connection; every call settles (answer, error, close, or cdp.timeoutMs). */
class Cdp {
  constructor(/** @type {string} */ wsUrl) {
    this.ms = Number(V["cdp.timeoutMs"]);
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    /** @type {string | null} */
    this.broken = null;
    /** @type {Map<number, {resolve: Function, reject: Function, timer: any, method: string}>} */
    this.pending = new Map();
    /** @type {Map<string, (params: any, sessionId: string) => void>} CDP events, by method */
    this.on = new Map();
    this.ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.method && m.id === undefined) return void this.on.get(m.method)?.(m.params, m.sessionId);
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      m.error ? p.reject(new Error(`CDP ${p.method}: ${m.error.message}`)) : p.resolve(m.result);
    });
    this.ws.addEventListener("close", () => this.fail("CDP connection closed"));
    this.ws.addEventListener("error", () => this.fail("CDP connection error"));
  }
  fail(/** @type {string} */ why) {
    if (this.broken) return;
    this.broken = why;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`${why} before ${p.method} answered`));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      /* closed */
    }
  }
  open() {
    return new Promise((res, rej) => {
      const t = setTimeout(() => (this.fail("CDP connection did not open"), rej(new Error("CDP connection did not open"))), this.ms);
      this.ws.addEventListener("open", () => (clearTimeout(t), res(undefined)), { once: true });
      this.ws.addEventListener("error", () => (clearTimeout(t), rej(new Error("CDP connection failed"))), { once: true });
    });
  }
  send(/** @type {string} */ method, params = {}, /** @type {string} */ sessionId = "") {
    if (this.broken) return Promise.reject(new Error(`${this.broken}; ${method} not sent`));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Opera did not answer ${method} within ${this.ms} ms (cdp.timeoutMs)`));
        this.fail(`CDP call ${method} timed out`);
      }, this.ms);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  close() {
    this.broken ||= "closed by the CLI";
    this.ws.close();
  }
}

/**
 * The signed-in user's Pinboards token: `.token` of the JSON in the app's
 * localStorage.user_token (sending the whole JSON is a 401). Read in a background tab that is
 * closed again; an app tab already open is reused and left open.
 */
async function userToken(/** @type {any} */ ep) {
  const cdp = new Cdp(ep.webSocketDebuggerUrl);
  await cdp.open();
  /** @type {string | null} */
  let created = null;
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    let t = targetInfos.find((/** @type {any} */ x) => x.type === "page" && String(x.url).startsWith(`${APP}/`));
    if (!t) {
      const { targetId } = await cdp.send("Target.createTarget", { url: `${APP}/`, background: true });
      created = targetId;
      t = { targetId };
    }
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
    for (let i = 0; i < 40; i++) {
      const r = await cdp.send("Runtime.evaluate", { expression: "(() => { try { return localStorage.getItem('user_token'); } catch (e) { return null; } })()", returnByValue: true }, sessionId);
      const raw = r?.result?.value;
      if (typeof raw === "string" && raw) {
        let tok = "";
        try {
          tok = String(JSON.parse(raw).token || "");
        } catch {
          /* not JSON */
        }
        if (!tok) throw new Error("the Pinboards app's user_token has no .token field");
        SECRETS.add(tok);
        return tok;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`no Pinboards user token in Opera: open ${APP}/ once in Opera so the app signs in, then re-run`);
  } finally {
    if (created) await cdp.send("Target.closeTarget", { targetId: created }).catch(() => {});
    cdp.close();
  }
}

// ---------------------------------------------------------------- output helpers ----
const pinLine = (/** @type {any} */ i) =>
  [i.id, `${i.pos?.y ?? "?"}.${i.pos?.x ?? "?"}`, i.link?.href ?? "", i.link?.title ?? "", i.img?.src ? "img" : "-", headline(i) ? "headline" : ""].join("\t").replace(/\t$/, "");

function parse(/** @type {string[]} */ argv) {
  /** @type {string[]} */
  const pos = [];
  /** @type {Record<string, any>} */
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--json", "--apply", "--all", "--no-thumbs", "--force"].includes(a)) opt[a.slice(2)] = true;
    else if (["--title", "--thumb", "--referer", "--section", "--seed", "--seconds", "--parallel"].includes(a)) {
      if (argv[i + 1] === undefined) throw new UsageError(`${a} needs a value`);
      opt[a.slice(2)] = argv[++i];
    } else if (a.startsWith("--")) throw new UsageError(`unknown flag ${a}`);
    else pos.push(a);
  }
  return { cmd: pos.shift(), pos, opt };
}

// ---------------------------------------------------------------- commands ----------
async function main(/** @type {string[]} */ argv) {
  const { cmd, pos, opt } = parse(argv);
  if (!cmd || cmd === "help" || cmd === "-h") {
    out(USAGE);
    return cmd ? 0 : 64;
  }
  const known = ["boards", "ls", "export", "create", "add", "rm", "normalize", "layout", "restore", "thumbs", "shuffle", "rethumb", "cycle", "doctor", "config", "version"];
  if (!known.includes(cmd)) throw new UsageError(`unknown command ${cmd}`);
  const emit = (/** @type {string} */ human, /** @type {unknown} */ json) => out(opt.json ? JSON.stringify(json, null, 2) : human);
  if (cmd === "version") return emit(VERSION, { version: VERSION }), 0;
  if (cmd === "config") {
    const rows = config.leaves().map((l) => ({ key: l.key, value: V[l.key], source: CFG.sources[l.key] }));
    emit(rows.map((r) => `${r.key}\t${JSON.stringify(r.value)}\t${r.source}`).join("\n"), { file: CONFIG_FILE, settings: rows, errors: CFG.errors });
    return CFG.errors.length ? 1 : 0;
  }
  if (cmd === "doctor") return doctor(Boolean(opt.json));
  if (typeof fetch === "undefined" || typeof FormData === "undefined" || typeof WebSocket === "undefined") {
    err(`opera-pinboards: this node (${process.execPath}, ${process.version}) lacks the global fetch/FormData/WebSocket; Node 22 or newer is required. Run 'opera-pinboards doctor' for details.`);
    return 64;
  }

  if (cmd === "restore") return restore(pos, opt, emit);
  const boards = listBoards();

  switch (cmd) {
    case "boards": {
      const rows = await Promise.all(
        boards.map(async (b) => {
          try {
            const d = await getBoard(b.id);
            return { ...b, pins: d.items.length, layout: layoutOf(d.details) };
          } catch (e) {
            return { ...b, pins: null, layout: null, error: String(e.message) };
          }
        }),
      );
      emit(rows.map((r) => `${r.id}\t${r.name}\t${r.pins ?? "?"} pins\t${r.layout ?? r.error}`).join("\n"), rows);
      return rows.some((r) => r.error) ? 1 : 0;
    }
    case "ls": {
      const b = resolveBoard(boards, pos[0]);
      const items = (await getBoard(b.id)).items.sort(byPos);
      emit(items.map(pinLine).join("\n"), items);
      return 0;
    }
    case "export": {
      const b = resolveBoard(boards, pos[0]);
      const d = await getBoard(b.id);
      d.items.sort(byPos);
      out(JSON.stringify({ board: { id: b.id, name: b.name }, details: d.details, items: d.items }, null, 2));
      return 0;
    }
    case "create":
      return create(boards, pos, emit);
    case "shuffle":
      return shuffle(boards, pos, opt, emit);
    case "rethumb":
      return rethumb(boards, pos, opt, emit);
    case "cycle":
      return cycle(boards, pos, opt, emit);
    case "thumbs":
      return thumbs(boards, pos, opt, emit);
    case "add": {
      if (pos.length !== 2) throw new UsageError("add needs <board> <url>");
      const b = resolveBoard(boards, pos[0]);
      const href = pos[1];
      let host;
      try {
        host = new URL(href).hostname;
      } catch {
        throw new UsageError(`not a URL: ${href}`);
      }
      const token = tokenOf(b);
      const d = await getBoard(b.id);
      audit = { verb: "add", board: b.id, ids: [], counts: {} };
      let item = d.items.find((i) => i.link?.href === href);
      const created = !item;
      const needThumb = Boolean(opt.thumb) && !item?.img?.src;
      if (!created && !needThumb) {
        audit = null; // nothing written
        emit(`${item.id}\texists`, { id: item.id, created: false, thumb: Boolean(item.img?.src) });
        return 0;
      }
      backup(b, d, "add");
      if (created) {
        const ys = d.items.map((i) => Number(i.pos?.y ?? 1));
        const y = opt.section !== undefined ? Number(opt.section) : ys.length ? Math.min(...ys) : 1;
        if (!Number.isInteger(y)) throw new UsageError("--section takes an integer");
        const xs = d.items.filter((i) => Number(i.pos?.y) === y).map((i) => Number(i.pos?.x ?? 0));
        // ORGANIC shape, as Opera's own "add to Pinboard" makes it: no headline (`title`);
        // the page title goes in link.title.
        item = { pos: { x: xs.length ? Math.max(...xs) + 1 : 0, y }, link: { href, title: opt.title ?? host } };
        const r = await api("POST", "/items", { token, body: { items: [item] } });
        if (!Array.isArray(r.ids) || r.ids.length !== 1) throw new Error("POST /items: no id in the answer");
        item.id = String(r.ids[0]);
      }
      audit.ids = [String(item.id)];
      audit.counts = { created };
      let thumb = Boolean(item.img?.src);
      if (needThumb) {
        try {
          const { key } = await uploadThumb(token, item.id, await fetchThumb(opt.thumb, opt.referer));
          item.img = { src: key };
          await api("PATCH", "/items", { token, body: { items: [full(item)] } });
          thumb = true;
        } catch (e) {
          audit.counts.thumb = false;
          throw new Error(`pin ${item.id} ${created ? "created" : "exists"}, but its thumbnail failed: ${e.message}. Re-running the same add retries only the thumbnail`);
        }
      }
      audit.counts.thumb = thumb;
      emit(`${item.id}\t${created ? "created" : "exists"}${needThumb ? "\tthumb" : ""}`, { id: item.id, created, thumb });
      return 0;
    }
    case "rm": {
      if (pos.length < 2) throw new UsageError("rm needs <board> <pin-id>...");
      const b = resolveBoard(boards, pos[0]);
      const ids = pos.slice(1);
      const token = tokenOf(b);
      const d = await getBoard(b.id);
      const have = new Set(d.items.map((i) => String(i.id)));
      const missing = ids.filter((id) => !have.has(id));
      if (missing.length) throw new Error(`not on this board: ${missing.join(", ")}`);
      audit = { verb: "rm", board: b.id, ids: [], counts: {} };
      const file = backup(b, d, "rm");
      for (const id of ids) {
        await api("DELETE", `/items/${encodeURIComponent(id)}`, { token });
        audit.ids.push(id);
      }
      audit.counts = { deleted: ids.length };
      emit(`deleted ${ids.length} pin(s); backup ${file}`, { deleted: ids, backup: file });
      return 0;
    }
    case "normalize": {
      const targets = opt.all ? boards : [resolveBoard(boards, pos[0])];
      if (opt.all && pos.length) throw new UsageError("normalize takes <board> or --all, not both");
      /** @type {Record<string, any>[]} */
      const rows = [];
      for (const b of targets) {
        // One board failing (a stale bookmark whose board is gone) must not stop the rest
        // halfway through an --all run: its row carries the error and the exit is 1.
        /** @type {{details: any, items: any[]}} */
        let d;
        try {
          d = await getBoard(b.id);
        } catch (e) {
          rows.push({ board: b.id, name: b.name, headlines: 0, skipped: 0, ids: [], applied: false, left: null, error: redact(e.message) });
          if (!opt.all) throw e;
          continue;
        }
        const todo = d.items.filter((i) => headline(i) && i.link?.href);
        const contentOnly = d.items.filter((i) => headline(i) && !i.link?.href).length;
        /** @type {Record<string, any>} */
        const row = { board: b.id, name: b.name, headlines: todo.length, skipped: contentOnly, ids: todo.map((i) => String(i.id)), applied: false, left: /** @type {number | null} */ (null) };
        if (opt.apply && todo.length) {
          audit ||= { verb: "normalize --apply", board: opt.all ? "*" : b.id, ids: [], counts: { moved: 0 } };
          backup(b, d, "normalize");
          const token = tokenOf(b);
          // Full shape without `title`: the headline goes, link.title carries the text.
          const patched = todo.map((i) => {
            const { title, ...rest } = full(i);
            return { ...rest, link: { ...i.link, title: headline(i) } };
          });
          for (let k = 0; k < patched.length; k += BATCH) await api("PATCH", "/items", { token, body: { items: patched.slice(k, k + BATCH) } });
          const after = await getBoard(b.id);
          row.left = after.items.filter((i) => row.ids.includes(String(i.id)) && headline(i)).length;
          row.applied = true;
          audit.ids.push(...row.ids);
          audit.counts.moved = Number(audit.counts.moved ?? 0) + todo.length - row.left;
        }
        rows.push(row);
      }
      const human = rows
        .map((r) => (r.error ? `${r.board}\t${r.name}\tFAILED: ${r.error}` : `${r.board}\t${r.name}\t${r.headlines} headline(s)${r.skipped ? `, ${r.skipped} without a link (kept)` : ""}${r.applied ? `\tmoved, ${r.left} left` : ""}`))
        .join("\n");
      const total = rows.reduce((s, r) => s + r.headlines, 0);
      emit(`${human}${opt.apply ? "" : `\n${total} headline(s) to move; preview only, --apply writes`}`, rows);
      return rows.some((r) => r.left || r.error) ? 1 : 0;
    }
    case "layout": {
      if (pos.length !== 2 || !LAYOUTS.includes(String(pos[1]).toLowerCase())) throw new UsageError(`layout needs <board> ${LAYOUTS.join("|")}`);
      const b = resolveBoard(boards, pos[0]);
      const want = pos[1].toLowerCase();
      const d = await getBoard(b.id);
      if (layoutOf(d.details) === want) return emit(`${b.id}\t${want}\tunchanged`, { board: b.id, layout: want, changed: false }), 0;
      audit = { verb: "layout", board: b.id, ids: [], counts: {} };
      backup(b, d, "layout");
      // PATCH /boards replaces the whole theme: keep color and background, change layout only.
      const theme = { ...parseTheme(d.details.theme), layout: want.toUpperCase() };
      await api("PATCH", "/boards", { token: tokenOf(b), body: { theme: JSON.stringify(theme) } });
      const now = layoutOf((await getBoard(b.id)).details);
      audit.counts = { verified: now === want };
      if (now !== want) throw new Error(`the service accepted the layout but a fresh GET still says ${now}`);
      emit(`${b.id}\t${want}\tverified`, { board: b.id, layout: want, changed: true, verified: true });
      return 0;
    }
  }
  return 0;
}

// ---------------------------------------------------------------- thumbs refresh ----
/** sha256, size and pixel dimensions of a PNG or JPEG. */
function imageInfo(/** @type {Buffer} */ buf) {
  const kind = sniff(buf);
  let w = 0;
  let h = 0;
  if (kind === "png" && buf.length >= 24) {
    w = buf.readUInt32BE(16);
    h = buf.readUInt32BE(20);
  } else if (kind === "jpeg") {
    for (let i = 2; i + 9 < buf.length; ) {
      if (buf[i] !== 0xff) break;
      const m = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
        h = buf.readUInt16BE(i + 5);
        w = buf.readUInt16BE(i + 7);
        break;
      }
      i += 2 + len;
    }
  }
  return { kind, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length, w, h };
}

/** The board's thumbnail as the image server holds it now, or null when it has none. */
async function serverThumb(/** @type {any} */ details, tries = 1) {
  const p = details?.img?.thumb;
  if (!p) return null;
  let last = "";
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(2000);
    const r = await http(`${IMAGES}/${String(p).replace(/^\/+/, "")}`, { headers: { "User-Agent": UA } });
    if (r.ok) return imageInfo(Buffer.from(await r.arrayBuffer()));
    last = `HTTP ${r.status}`;
  }
  throw new Error(`the board thumbnail on ${new URL(IMAGES).host}: ${last}`);
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const THUMB_WAIT_MS = Number(process.env.OPERA_PINBOARDS_THUMB_WAIT_MS || 60000);
const SETTLE_MS = Number(process.env.OPERA_PINBOARDS_THUMB_SETTLE_MS ?? 1500);
const MARKER = String(V["thumbs.marker"] || "");
/**
 * The uploaded thumbnail: 964x565 PNG, the app's own 582:341 aspect at about the overview
 * tile's device pixels (~481 CSS px at DPR 2). Operator's choice, 2026-12-22: Opera's
 * getSnapshot is fixed at ~582x341 whatever the device scale or viewport (measured), so the
 * capture is Page.captureScreenshot of our background tab (measured 739 KB here vs 322 KB).
 */
const THUMB_W = 964;
const THUMB_H = Math.round((THUMB_W * 341) / 582);

const HIDE = String(V["thumbs.hide"] || "").trim();

/**
 * The page area to capture, in CSS px: the full width, top-anchored at the 582:341 aspect;
 * if the window is too short for that, the full height and a centred width. `scale` makes
 * the output THUMB_W wide. (1.6.0 cut v17's 48 px side rails off; v17.1 has none, and its
 * wall is full-bleed, so a crop would cut cards: hide overlays with thumbs.hide instead.)
 * @param {{vw: number, vh: number, dpr: number}} l
 */
function thumbClip(l) {
  let width = l.vw;
  let height = (width * 341) / 582;
  let x = 0;
  if (height > l.vh) {
    height = l.vh;
    width = (height * 582) / 341;
    x = (l.vw - width) / 2;
  }
  // Page.captureScreenshot's output is clip.width x scale x devicePixelRatio (measured).
  return { x, y: 0, width, height, scale: THUMB_W / (width * (l.dpr || 1)) };
}

/**
 * Run `fn` with a session on a BACKGROUND target at `url` that this process creates and
 * always closes. It never activates a tab. (Only thumbs.hide adds a style, to this tab.)
 * @template T @param {any} ep @param {string} url
 * @param {(ev: (expr: string, awaitPromise?: boolean) => Promise<any>, cdp: Cdp, sessionId: string) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function inBackground(ep, url, fn) {
  const cdp = new Cdp(ep.webSocketDebuggerUrl);
  await cdp.open();
  /** @type {string | null} */
  let created = null;
  try {
    ({ targetId: created } = await cdp.send("Target.createTarget", { url, background: true }));
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: created, flatten: true });
    const ev = async (/** @type {string} */ expression, awaitPromise = false) => {
      const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, sessionId);
      if (r?.exceptionDetails) throw new Error(`page script failed: ${r.exceptionDetails.exception?.description?.split("\n")[0] || r.exceptionDetails.text}`);
      return r?.result?.value;
    };
    return await fn(ev, cdp, sessionId);
  } finally {
    if (created) await cdp.send("Target.closeTarget", { targetId: created }).catch(() => {});
    cdp.close();
  }
}

/**
 * A readiness poll: a page that navigates while loading destroys its execution context
 * (measured live on a board's edit page); that reads as "not ready yet", not a failure.
 * @param {(expr: string) => Promise<any>} ev @param {string} expr
 */
async function evPoll(ev, expr) {
  try {
    return await ev(expr);
  } catch (e) {
    if (/Execution context was destroyed|Cannot find context|Inspected target navigated/.test(e.message)) return null;
    throw e;
  }
}

/**
 * A screenshot of the board's edit page (<app>/edit/<id>/<token>, built here and never
 * printed) in our background tab (Page.captureScreenshot, THUMB_W x THUMB_H PNG, full width,
 * top-anchored: thumbClip; thumbs.hide's elements hidden), but only once the page is ready,
 * which the app's own 1 s debounced capture does not wait for:
 * - every <img> that intersects the viewport (what the snapshot shows) complete, at least
 *   one of them with naturalWidth > 0, and thumbs.marker set on <html> when configured, all
 *   stable for 3 readings. A BROKEN image (complete, naturalWidth 0) is settled, not
 *   pending: its load failed and is never retried, so waiting for it only times out
 *   (measured live 2026-12-30: a restored pin whose deleted image key 404s blocked a board
 *   for the whole 60 s). The row reports it as `broken`. The page virtualises its pin list (measured live:
 *   16 of a board's 220 pin images were in the DOM), so a count of pins is not a target,
 *   and nothing is scrolled;
 * - measured in the page (16x16 grid; <= 2 colours is blank), plus the luminance of the
 *   output's top row (mean, sd), with thumbs.hide's elements already hidden.
 * Then the app's own cache `thumb.<id>` is removed in this tab, so our visit leaves no
 * half-loaded capture behind for the overview to upload later.
 * @param {any} ep @param {{id: string}} b @param {string} token @param {number} want
 */
function captureBoard(ep, b, token, want) {
  return inBackground(ep, `${APP}/edit/${encodeURIComponent(b.id)}/${token}`, async (ev, cdp, sessionId) => {
    const STATE = `/*opb:state*/(() => { const m = ${JSON.stringify(MARKER)}; const a = [...document.images].filter((i) => {
        const r = i.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; });
      return { ready: document.readyState, n: a.length, loaded: a.filter((i) => i.complete && i.naturalWidth > 0).length,
        broken: a.filter((i) => i.complete && !i.naturalWidth).length, pending: a.filter((i) => !i.complete).length,
        marker: !m || (!!document.documentElement && getComputedStyle(document.documentElement).getPropertyValue(m).trim() !== ""),
        edit: location.pathname.split("/")[1] === "edit" }; })()`;
    let stable = 0;
    /** @type {any} */
    let st = null;
    let prev = "";
    const t0 = Date.now();
    for (;;) {
      st = await evPoll(ev, STATE);
      const ok = st && st.ready === "complete" && st.edit && st.marker && st.n > 0 && st.loaded > 0 && st.pending === 0;
      const key = JSON.stringify(st);
      stable = ok && key === prev ? stable + 1 : ok ? 1 : 0;
      prev = key;
      if (stable >= 3) break;
      if (Date.now() - t0 > THUMB_WAIT_MS) {
        const why = !st ? "no answer" : !st.edit ? "the app left the edit page" : !st.marker ? `${MARKER} (thumbs.marker) is not set on <html>` : `${st.loaded} of ${st.n} images in view loaded, ${st.pending} pending, ${st.broken} broken (${want} pins have images)`;
        throw new Error(`the board page was not ready in ${THUMB_WAIT_MS / 1000} s: ${why}`);
      }
      await sleep(SETTLE_MS / 3);
    }
    await sleep(SETTLE_MS); // past the app's own 1 s debounced capture
    // thumbs.hide: leave the named elements (e.g. a user stylesheet's floating buttons) out of
    // the picture, with visibility:hidden so nothing moves. Our own tab only; it is left
    // (robots.txt) and closed right after. No full-width crop: the wall is the whole width.
    let hidden = 0;
    if (HIDE) {
      hidden = await ev(`/*opb:hide*/(() => { const sel = ${JSON.stringify(HIDE)}; const n = document.querySelectorAll(sel).length;
        const s = document.createElement("style"); s.textContent = sel + "{visibility:hidden !important}"; document.head.appendChild(s); return n; })()`);
      await sleep(150); // one frame past any transition
    }
    const lay = await ev(`/*opb:layout*/({ vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, scrollY })`);
    if (!lay?.vw) throw new Error("could not read the board page's size");
    const clip = thumbClip(lay);
    const shot = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, y: clip.y + Number(lay.scrollY || 0) } }, sessionId);
    if (!shot?.data) throw new Error("Page.captureScreenshot returned no image in the background tab");
    const dataUrl = `data:image/png;base64,${shot.data}`;
    const look = await ev(
      `/*opb:analyse*/new Promise((res) => { const im = new Image();
      im.onload = () => { const c = document.createElement("canvas"); c.width = 16; c.height = 16; const x = c.getContext("2d");
        x.drawImage(im, 0, 0, 16, 16); const d = x.getImageData(0, 0, 16, 16).data; const s = new Set();
        for (let i = 0; i < d.length; i += 4) s.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        const t = document.createElement("canvas"); t.width = im.naturalWidth; t.height = 1; const tx = t.getContext("2d");
        tx.drawImage(im, 0, 0, im.naturalWidth, 1, 0, 0, im.naturalWidth, 1); const r = tx.getImageData(0, 0, im.naturalWidth, 1).data;
        let sum = 0, sq = 0, n = 0; for (let i = 0; i < r.length; i += 4) { const l = 0.2126 * r[i] + 0.7152 * r[i + 1] + 0.0722 * r[i + 2]; sum += l; sq += l * l; n++; }
        const m = sum / n; res({ w: im.naturalWidth, h: im.naturalHeight, distinct: s.size, top: { mean: Math.round(m * 10) / 10, sd: Math.round(Math.sqrt(Math.max(0, sq / n - m * m)) * 10) / 10 } }); };
      im.onerror = () => res(null); im.src = ${JSON.stringify(dataUrl)}; })`,
      true,
    );
    if (look && (Math.abs(look.w - THUMB_W) > 2 || Math.abs(look.h - THUMB_H) > 2))
      throw new Error(`the capture is ${look.w}x${look.h}, not the ${THUMB_W}x${THUMB_H} asked for; nothing uploaded`);
    // Leave the app BEFORE clearing: its own capture (1 s after the board state settles, no
    // image wait) writes thumb.<id> again for as long as the page lives, and the next All
    // Pinboards visit uploads it over ours. A same-origin page that runs no app code is safe.
    await leaveApp(ev, cdp, sessionId);
    const key = JSON.stringify(`thumb.${b.id}`);
    if (await ev(`/*opb:clear*/(() => { localStorage.removeItem(${key}); return localStorage.getItem(${key}) !== null; })()`))
      throw new Error("could not clear the app's own pending thumbnail (thumb.<id>)");
    const buf = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
    return { buf, dataUrl, distinct: Number(look?.distinct ?? 0), images: st.loaded, broken: st.broken, hidden, topRow: look?.top ?? null, viewport: { w: lay.vw, h: lay.vh, dpr: lay.dpr } };
  });
}

/**
 * Opera's own record of the board, which its "All Pinboards" page shows: after PATCH /boards
 * the app's facade calls opr.pinboardPrivate.saveRemotePinboard({id, token, name, thumb}),
 * name undefined when only the image changes. This makes the same call in a background tab
 * on the app's origin that runs NO app code (robots.txt; the API is there, measured), then
 * reads the record back (getRemotePinboard). The token stays inside the page script. Not the
 * overview: loading it uploads every queued `thumb.*`, other boards' half-loaded app
 * captures included (left by any visit to their edit pages).
 * @param {any} ep @param {string} id @param {string} token @param {string} thumb
 */
function saveLocalRecord(ep, id, token, thumb) {
  return inBackground(ep, NEUTRAL(), async (ev) => {
    for (let t = Date.now(); (await evPoll(ev, "/*opb:loaded*/document.readyState")) !== "complete"; ) {
      if (Date.now() - t > THUMB_WAIT_MS) throw new Error(`${NEUTRAL()} did not load in ${THUMB_WAIT_MS / 1000} s`);
      await sleep(SETTLE_MS / 3);
    }
    return ev(
      `/*opb:local*/(async () => { const p = globalThis.opr && opr.pinboardPrivate; const a = ${JSON.stringify({ id, token, thumb })};
        if (!p || !p.saveRemotePinboard) return { saved: false, why: "this Opera has no opr.pinboardPrivate.saveRemotePinboard" };
        p.saveRemotePinboard(a);
        if (!p.getRemotePinboard) return { saved: true, readBack: null };
        await new Promise((r) => setTimeout(r, 500));
        const r = await new Promise((res) => p.getRemotePinboard(a.id, a.token, res));
        return { saved: true, readBack: !!r && r.thumb === a.thumb }; })()`,
      true,
    );
  });
}

const short = (/** @type {any} */ i) => (i?.sha256 ? `${i.sha256.slice(0, 12)} ${i.w}x${i.h}` : "none");

/**
 * thumbs watch <board> [--seconds N]: a diagnostic. Opens OUR OWN background edit tab of the
 * board (the operator's tabs are not touched), and for N seconds records the calls that tab
 * makes to the API and the upload host (method, host kind, path with ids redacted, status)
 * and whether thumb.<id> is queued, every 5 s. Then closes the tab. Network is enabled on a
 * same-origin blank page first, so nothing the edit page does on load is missed.
 */
async function thumbsWatch(/** @type {Board} */ b, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  const secs = Number(opt.seconds ?? 60);
  if (!Number.isInteger(secs) || secs < 5 || secs > 600) throw new UsageError("--seconds takes 5..600");
  const ep = await cdpVersion();
  if (!ep || ep.notOpera) throw new NeedsLive(`thumbs watch opens a background tab in the running Opera: ${hasOperaCdp() ? "re-run it under `opera-cdp exec --`" : liveRemedy()}`);
  const before = (await appTargets(ep)).filter((t) => t.kind === "edit" && t.board === b.id).length;
  const apiHost = new URL(API).host;
  const imgHost = new URL(IMAGES).host;
  const idRx = /[0-9a-f]{8}-[0-9a-f-]{27}|eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
  /** @type {{t: number, call?: string, queued?: boolean, visibility?: string}[]} */
  const log = [];
  const t0 = Date.now();
  const at = () => Math.round((Date.now() - t0) / 100) / 10;
  const cdp = new Cdp(ep.webSocketDebuggerUrl);
  await cdp.open();
  /** @type {string | null} */
  let created = null;
  /** @type {string[]} sessions on the app's shared worker(s) */
  const workers = [];
  try {
    ({ targetId: created } = await cdp.send("Target.createTarget", { url: NEUTRAL(), background: true }));
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: created, flatten: true });
    /** @type {Map<string, string>} */
    const reqs = new Map();
    // The app's API calls run in its SharedWorker ("pinboards-worker"), not in the page:
    // observe that too (attach is read-only and activates nothing; detached at the end).
    const { targetInfos } = await cdp.send("Target.getTargets", {});
    const origin = new URL(APP).origin;
    for (const t of targetInfos || []) {
      if (t.type !== "shared_worker" || !String(t.url).startsWith(origin)) continue;
      const w = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      workers.push(w.sessionId);
      await cdp.send("Network.enable", {}, w.sessionId).catch(() => {});
    }
    cdp.on.set("Network.requestWillBeSent", (p, sid) => {
      if (sid !== sessionId && !workers.includes(sid)) return;
      let u;
      try {
        u = new URL(p.request.url);
      } catch {
        return;
      }
      const kind = u.host === apiHost ? "api" : /amazonaws\.com$/.test(u.host) ? "s3" : u.host === imgHost ? "images" : null;
      if (kind && kind !== "images") reqs.set(`${sid}:${p.requestId}`, `${sid === sessionId ? "page" : "worker"} ${p.request.method} ${kind}${u.pathname.replace(idRx, "<id>")}`);
    });
    cdp.on.set("Network.responseReceived", (p, sid) => {
      const r = reqs.get(`${sid}:${p.requestId}`);
      if (r && p.type !== "Preflight") log.push({ t: at(), call: `${r} ${p.response.status}` });
    });
    await cdp.send("Network.enable", {}, sessionId);
    const ev = async (/** @type {string} */ expression) => (await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId))?.result?.value;
    await cdp.send("Page.navigate", { url: `${APP}/edit/${encodeURIComponent(b.id)}/${tokenOf(b)}` }, sessionId);
    const key = JSON.stringify(`thumb.${b.id}`);
    for (let s = 0; s < secs; s += 5) {
      await sleep(5000);
      const q = await evPoll(ev, `/*opb:watch*/({ queued: localStorage.getItem(${key}) !== null, visibility: document.visibilityState })`);
      if (q) log.push({ t: at(), queued: q.queued, visibility: q.visibility });
    }
    // Leave nothing queued by our visit: off the app first, then clear (as refresh does).
    await leaveApp(ev, cdp, sessionId);
    await ev(`/*opb:clear*/localStorage.removeItem(${key})`);
  } finally {
    for (const s of workers) await cdp.send("Target.detachFromTarget", { sessionId: s }).catch(() => {});
    if (created) await cdp.send("Target.closeTarget", { targetId: created }).catch(() => {});
    cdp.close();
  }
  const uploads = log.filter((l) => /^\w+ (POST s3|POST api\/images|PATCH api\/boards)/.test(l.call || ""));
  const queuedAt = log.filter((l) => l.queued).map((l) => l.t);
  emit(
    [
      `${b.id}\t${b.name}\twatched ${secs} s in our own background edit tab (the operator had ${before} edit tab(s) of it open)`,
      ...log.map((l) => (l.call ? `${l.t}s\t${l.call}` : `${l.t}s\tthumb.<id> ${l.queued ? "QUEUED" : "absent"}\t${l.visibility}`)),
      `${uploads.length} upload call(s) from the edit tab itself; thumb.<id> queued at ${queuedAt.length ? `${queuedAt.join(", ")} s` : "no reading"}`,
    ].join("\n"),
    { board: b.id, seconds: secs, operatorTabs: before, log, uploads: uploads.length, queuedAt },
  );
  return 0;
}

/** thumbs refresh <board>|--all [--apply] */
async function thumbs(/** @type {Board[]} */ boards, /** @type {string[]} */ pos, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  if (pos[0] === "pending" && pos.length === 1 && !opt.all) return thumbsPending(boards, emit, false);
  if (pos[0] === "clear-pending" && pos.length === 1 && !opt.all) return thumbsPending(boards, emit, true);
  if (pos[0] === "watch" && pos.length === 2 && !opt.all) return thumbsWatch(resolveBoard(boards, pos[1]), opt, emit);
  if (pos[0] !== "refresh" && pos[0] !== "verify") throw new UsageError("thumbs needs: refresh <board>|--all [--apply], verify <board>|--all, pending, or clear-pending");
  const rest = pos.slice(1);
  if (opt.all ? rest.length : !rest.length) throw new UsageError(`thumbs ${pos[0]} takes <board>... or --all`);
  const targets = opt.all ? boards : [...new Map(rest.map((a) => resolveBoard(boards, a)).map((b) => [b.id, b])).values()];
  if (pos[0] === "verify") return thumbsVerify(targets, { ...opt, all: opt.all || targets.length > 1 }, emit);
  const parallel = opt.parallel === undefined ? Math.max(1, targets.length) : Number(opt.parallel);
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 32) throw new UsageError("--parallel takes 1..32");
  const ep = await cdpVersion();
  if (!ep || ep.notOpera)
    throw new NeedsLive(
      `thumbs refresh needs the running Opera over CDP (the thumbnail is Opera's own snapshot of the board page): ${hasOperaCdp() ? "re-run it under a lease: `opera-cdp exec -- opera-pinboards thumbs refresh …`" : liveRemedy()}`,
    );
  const many = opt.all || targets.length > 1;
  // Boards run CONCURRENTLY, each in its own background tab on its own CDP connection
  // (captureBoard): the wait for a page to settle is the cost, not CPU, so N tabs take about
  // as long as one. Results come back in target order.
  const rows = await pool(targets, parallel, (b) => refreshOne(ep, b, opt));
  // --all --apply: once every tab of ours is closed, clear every pending app capture (the
  // app's own, queued by any edit-page visit, ours included), so the next All Pinboards
  // visit uploads nothing over what was just uploaded. One board, or a preview: untouched.
  /** @type {null | {cleared: number, left: number}} */
  let pending = null;
  if (opt.all && opt.apply) {
    const c = await appCache(ep, null, true).catch((e) => ({ ids: [], left: -1, error: redact(e.message) }));
    pending = { cleared: c.ids.length, left: c.left };
    for (const r of rows) r.pendingAfter = pending;
  }
  if (!many && rows[0]?.error) {
    emitThumbs(rows, opt, emit, pending);
    throw new Error(rows[0].error);
  }
  emitThumbs(rows, opt, emit, pending);
  return rows.some((r) => r.error || String(r.skipped || "").startsWith("OPEN_TAB")) || (pending && pending.left !== 0) ? 1 : 0;
}

/**
 * Run `fn` over `items`, at most `n` at once; results in input order. A rejected `fn` rejects
 * the whole pool (callers catch per item when one failure must not stop the rest).
 * @template T, R @param {T[]} items @param {number} n @param {(x: T, i: number) => Promise<R>} fn @returns {Promise<R[]>}
 */
async function pool(items, n, fn) {
  /** @type {R[]} */
  const res = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      res[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return res;
}

/** One board's refresh: never throws; a failure is the row's `error`. @param {any} ep @param {Board} b @param {Record<string, any>} opt */
async function refreshOne(ep, b, opt) {
  /** @type {Record<string, any>} */
  const row = { board: b.id, name: b.name, applied: false };
  try {
      const d = await getBoard(b.id);
      if (d.details?.img?.cover) return { ...row, skipped: "custom cover (the app keeps it instead of a thumbnail)" };
      // An open edit page of this board (the operator's) queues the app's own capture on
      // every load or state change, and any All Pinboards view uploads it: ours would not
      // last. Listed only: never attached, activated, reloaded or closed.
      row.openTabs = (await appTargets(ep)).filter((t) => t.kind === "edit" && t.board === b.id).length;
      if (row.openTabs && !opt.force)
        return { ...row, skipped: `OPEN_TAB: ${row.openTabs} open edit tab(s) of this board; close them and re-run (their own capture would replace ours), or pass --force` };
      row.before = await serverThumb(d.details).catch((e) => ({ error: redact(e.message) }));
      const want = d.items.filter((i) => i.img?.src).length;
      if (opt.apply) {
        audit ||= { verb: "thumbs refresh", board: opt.all ? "*" : b.id, ids: [], counts: { uploaded: 0, verified: 0 } };
        audit.ids.push(b.id);
        backup(b, d, "thumbs");
      }
      const cap = await captureBoard(ep, b, tokenOf(b), want);
      const info = imageInfo(cap.buf);
      Object.assign(row, { captured: { ...info, bytes: cap.buf.length }, hidden: cap.hidden, topRow: cap.topRow, viewport: cap.viewport, distinct: cap.distinct, images: cap.images, broken: cap.broken });
      if (!info.kind) throw new Error("the snapshot is not PNG or JPEG");
      if (cap.distinct <= 2) throw new Error(`the snapshot is blank (${cap.distinct} colour(s) on a 16x16 grid); nothing uploaded`);
      if (!opt.apply) return row;
      // The app's own two writes (what its overview's upload does), then Opera's local record.
      const { key, diag } = await uploadThumb(tokenOf(b), null, { buf: cap.buf, kind: info.kind });
      row.upload = diag;
      await api("PATCH", "/boards", { token: tokenOf(b), body: { img: { thumb: key } } });
      if (audit) audit.counts.uploaded = Number(audit.counts.uploaded ?? 0) + 1;
      row.applied = true;
      row.local = await saveLocalRecord(ep, b.id, tokenOf(b), key).catch((e) => ({ saved: false, why: redact(e.message) }));
      const fresh = await getBoard(b.id);
      if (fresh.details?.img?.thumb !== key) throw new Error("the upload was accepted, but a fresh GET does not show the board's img.thumb");
      if (!row.local?.saved || row.local.readBack === false)
        throw new Error(`uploaded, but Opera's own record was not updated (${row.local?.why || "it reads back a different thumb"}); its All Pinboards page may show the old one`);
      row.uploaded = true;
      recordCapture(b.id, info.sha256, row.before?.sha256);
      // Nothing of ours may stay queued for the next overview visit to upload over this.
      const left = await appCache(ep);
      if (left.ids.includes(b.id)) {
        const again = await appCache(ep, b.id);
        if (again.ids.includes(b.id)) throw new Error("uploaded, but the app's own pending thumbnail for this board could not be cleared; the next All Pinboards visit may overwrite the upload");
      }
      row.otherPending = left.ids.filter((x) => x !== b.id).length;
      // The image host is a CDN (Akamai, measured: a 10 min TTL, a cache key without the
      // query string), so the served bytes may stay old for up to CDN_TTL_MS. One read now;
      // `thumbs verify` checks again later.
      row.after = await serverThumb(fresh.details).catch((e) => ({ error: redact(e.message) }));
      row.verified = row.after?.sha256 === info.sha256;
      row.cdnPending = !row.verified;
      if (audit && row.verified) audit.counts.verified = Number(audit.counts.verified ?? 0) + 1;
      return row;
    } catch (e) {
      return { ...row, error: redact(e.message) };
    }
}

function emitThumbs(/** @type {Record<string, any>[]} */ rows, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit, /** @type {null | {cleared: number, left: number}} */ pending = null) {
  const line = (/** @type {Record<string, any>} */ r) =>
    r.skipped
      ? `${r.board}\t${r.name}\tskipped: ${r.skipped}`
      : r.error && !r.captured
        ? `${r.board}\t${r.name}\tFAILED: ${r.error}`
        : `${r.board}\t${r.name}\tbefore ${short(r.before)}\tcaptured ${short(r.captured)}${r.hidden ? ` (${r.hidden} hidden)` : ""}` +
          (r.verified
            ? `\tafter ${short(r.after)}\tverified`
            : r.error
              ? `\tFAILED: ${r.error}`
              : r.uploaded
                ? `\tuploaded; the CDN serves the old copy for up to ${CDN_TTL_MS / 60000} min: \`thumbs verify ${r.board}\` later`
                : opt.apply
                  ? ""
                  : "\tpreview");
  const tail = pending ? `\npending app captures: cleared ${pending.cleared}${pending.left ? `, ${pending.left} LEFT (an open edit tab keeps writing one)` : ", 0 left"}` : "";
  emit(`${rows.map(line).join("\n")}${tail}${opt.apply ? "" : "\npreview only: --apply uploads"}`, rows);
}

/** A page on the app's origin that runs no app code: its localStorage, without the app. */
const NEUTRAL = () => `${APP}/robots.txt`;

/** Navigate a tab of ours to NEUTRAL and wait until it is there. @param {(e: string) => Promise<any>} ev @param {Cdp} cdp @param {string} sessionId */
async function leaveApp(ev, cdp, sessionId) {
  await cdp.send("Page.navigate", { url: NEUTRAL() }, sessionId);
  for (let t = Date.now(); (await evPoll(ev, "/*opb:where*/location.href + '|' + document.readyState")) !== `${NEUTRAL()}|complete`; ) {
    if (Date.now() - t > THUMB_WAIT_MS) throw new Error("the tab did not leave the app page");
    await sleep(SETTLE_MS / 3);
  }
}

/**
 * The app's pending thumbnails: the ids of every `thumb.<id>` key (never a value), read on
 * NEUTRAL so no app code runs (the overview would upload them). Also whether Opera's
 * pinboard API exists there. With `clear`, removes thumb.<clear> first; with `all`, removes
 * every thumb.* key (returning the ids it removed, and how many are left: 0 expected).
 * @param {any} ep @param {string | null} clear @param {boolean} all @returns {Promise<{ids: string[], api: boolean, left: number}>}
 */
function appCache(ep, clear = null, all = false) {
  return inBackground(ep, NEUTRAL(), async (ev) => {
    for (let t = Date.now(); (await evPoll(ev, "/*opb:where*/document.readyState")) !== "complete"; ) {
      if (Date.now() - t > THUMB_WAIT_MS) throw new Error(`${NEUTRAL()} did not load`);
      await sleep(SETTLE_MS / 3);
    }
    return ev(
      `/*opb:cache*/(() => { ${clear ? `localStorage.removeItem(${JSON.stringify(`thumb.${clear}`)});` : ""}
        const keys = () => Object.keys(localStorage).filter((k) => k.startsWith("thumb."));
        const ids = keys().map((k) => k.slice(6));
        ${all ? "for (const k of keys()) localStorage.removeItem(k);" : ""}
        return { ids, left: keys().length,
          api: !!(globalThis.opr && opr.pinboardPrivate && opr.pinboardPrivate.saveRemotePinboard) }; })()`,
    );
  });
}

/**
 * The app's open pages, from Target.getTargets (a list: nothing is attached, activated or
 * reloaded). Kind and board id only, never a URL: an edit URL carries the board token.
 * @param {any} ep @returns {Promise<{kind: string, board: string | null, type: string}[]>}
 */
async function appTargets(ep) {
  const cdp = new Cdp(ep.webSocketDebuggerUrl);
  await cdp.open();
  try {
    const { targetInfos } = await cdp.send("Target.getTargets", {});
    const origin = new URL(APP).origin;
    /** @param {string} u */
    const sameOrigin = (u) => {
      try {
        return new URL(u).origin === origin;
      } catch {
        return false;
      }
    };
    return (targetInfos || [])
      .filter((/** @type {any} */ t) => sameOrigin(t.url))
      .map((/** @type {any} */ t) => {
        const seg = new URL(t.url).pathname.split("/");
        const kind = seg[1] === "edit" || seg[1] === "view" ? seg[1] : !seg[1] ? "overview" : "other";
        return { kind, board: kind === "edit" || kind === "view" ? seg[2] || null : null, type: String(t.type) };
      });
  } finally {
    cdp.close();
  }
}

/**
 * thumbs pending / clear-pending: the app captures waiting for the next overview visit to
 * upload them (ids only), and with `clear` removes them all. Idempotent; read on NEUTRAL.
 * Also lists the app's open pages (kind, board id, target type), which queue and upload them.
 */
async function thumbsPending(/** @type {Board[]} */ boards, /** @type {Function} */ emit, /** @type {boolean} */ clear) {
  const ep = await cdpVersion();
  if (!ep || ep.notOpera) throw new NeedsLive(`thumbs ${clear ? "clear-pending" : "pending"} works on the app's storage in the running Opera: ${hasOperaCdp() ? "re-run it under `opera-cdp exec --`" : liveRemedy()}`);
  const tabs = await appTargets(ep);
  const c = await appCache(ep, null, clear);
  if (clear) audit = { verb: "thumbs clear-pending", board: "*", ids: c.ids, counts: { cleared: c.ids.length } };
  const names = new Map(boards.map((b) => [b.id, b.name]));
  const list = c.ids.map((id) => `${id}\t${names.get(id) ?? "(not a listed board)"}`).join("\n");
  const open = tabs.map((t) => `open ${t.kind}${t.board ? ` ${t.board}` : ""} (${t.type})`).join("\n");
  emit(
    `${clear ? `cleared ${c.ids.length}` : `${c.ids.length} pending`} app thumbnail(s)${c.ids.length ? ":" : ""}\n${list}\n${open}`.replace(/\n+/g, "\n").trimEnd(),
    clear ? { cleared: c.ids, left: c.left, open: tabs } : { pending: c.ids, api: c.api, open: tabs },
  );
  return clear && c.left ? 1 : 0;
}

/** The image CDN's cache lifetime (Akamai, measured 2026-12-22: `10m` in its cache key). */
const CDN_TTL_MS = 10 * 60 * 1000;
/** board id -> {sha256, at}: the last capture `thumbs refresh --apply` uploaded. No token. */
const capturesFile = () => join(dirname(V["backups.dir"]), "thumb-captures.json");
function readCaptures() {
  try {
    return JSON.parse(readFileSync(capturesFile(), "utf8"));
  } catch {
    return {};
  }
}
function recordCapture(/** @type {string} */ id, /** @type {string} */ sha256, /** @type {string | undefined} */ before) {
  const all = readCaptures();
  all[id] = { sha256, before: before || null, at: new Date().toISOString() };
  mkdirSync(dirname(capturesFile()), { recursive: true, mode: 0o700 });
  writeFileSync(capturesFile(), JSON.stringify(all, null, 1), { mode: 0o600 });
}

/** thumbs verify: is the served thumbnail the last capture we uploaded? Read-only, no CDP. */
async function thumbsVerify(/** @type {Board[]} */ targets, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  const caps = readCaptures();
  /** @type {Record<string, any>[]} */
  const rows = [];
  for (const b of targets) {
    const c = caps[b.id];
    if (!c) {
      if (!opt.all) rows.push({ board: b.id, name: b.name, state: "unknown", error: "no upload recorded by `thumbs refresh --apply` on this machine" });
      continue;
    }
    const age = Date.now() - Date.parse(c.at);
    const served = await serverThumb((await getBoard(b.id)).details).catch((e) => ({ error: redact(e.message) }));
    const state =
      served?.sha256 === c.sha256
        ? "verified"
        : served?.sha256 && c.before && served.sha256 !== c.before
          ? "overwritten"
          : age < CDN_TTL_MS + 60000
            ? "pending"
            : "stale";
    rows.push({ board: b.id, name: b.name, uploaded: c.sha256, uploadedAt: c.at, served, state });
  }
  // An overwrite with the board's edit page open names the likely writer. A list only, and
  // only when Opera's CDP is reachable (verify itself needs no live Opera).
  if (rows.some((r) => r.state === "overwritten")) {
    const ep = await cdpVersion().catch(() => null);
    const tabs = ep && !ep.notOpera ? await appTargets(ep).catch(() => null) : null;
    for (const r of rows) {
      if (r.state !== "overwritten" || !tabs) continue;
      r.openTabs = tabs.filter((t) => t.kind === "edit" && t.board === r.board).length;
      if (r.openTabs) r.state = "overwritten-open-tab";
    }
  }
  const say = {
    verified: "verified",
    pending: "pending (inside the CDN's cache lifetime)",
    "overwritten-open-tab": "OVERWRITTEN (open tab): the board's edit page is open in Opera, and the app's own capture of it replaced ours; close that tab, then refresh again",
    overwritten: "OVERWRITTEN by another upload (neither ours nor the one before it): likely the app's own capture from a later edit-page visit, uploaded by an All Pinboards visit; `thumbs pending` lists queued ones",
    stale: "STALE: the CDN still serves the old image well past its cache lifetime",
    unknown: "unknown",
  };
  emit(
    rows.map((r) => `${r.board}\t${r.name}\t${r.error ? `FAILED: ${r.error}` : `uploaded ${String(r.uploaded).slice(0, 12)}\tserved ${short(r.served)}\t${say[/** @type {keyof typeof say} */ (r.state)]}`}`).join("\n") || "no uploads recorded",
    rows,
  );
  return rows.every((r) => r.state === "verified") ? 0 : 1;
}

/** create: idempotent by exact name; needs live Opera for the user token and the bookmark. */
async function create(/** @type {Board[]} */ boards, /** @type {string[]} */ pos, /** @type {Function} */ emit) {
  if (pos.length !== 1 || !pos[0].trim()) throw new UsageError("create needs <name>");
  const name = pos[0];
  const have = boards.find((b) => b.name === name);
  if (have) return emit(`${have.id}\texists`, { id: have.id, name, created: false }), 0;
  // Everything that can refuse is checked BEFORE the POST: the board token exists only in
  // its answer, so a board created without its bookmark would be orphaned.
  const mode = bookmarksCli(["mode", "--json"]);
  let live = false;
  try {
    live = JSON.parse(mode.stdout).mode === "live";
  } catch {
    /* not live */
  }
  const ep = await cdpVersion();
  if (!live || !ep || ep.notOpera)
    throw new NeedsLive(`create needs the running Opera over CDP (for the user token and the sidebar bookmark): ${liveRemedy()}`);
  const user = process.env.OPERA_PINBOARDS_USER_TOKEN || (await userToken(ep));
  SECRETS.add(user);
  audit = { verb: "create", board: "", ids: [], counts: {} };
  const r = await api("POST", "/boards", { token: user, body: { name, product: "desktop" } });
  if (!r?.id || !r?.token) throw new Error("POST /boards: no id or token in the answer");
  const id = String(r.id);
  SECRETS.add(String(r.token));
  audit.board = id;
  const add = bookmarksCli(["add", "pinboard", name, `${APP}/edit/${encodeURIComponent(id)}/${r.token}`]);
  if (add.status !== 0) {
    const undo = await api("DELETE", "/boards", { token: String(r.token) }).then(
      () => "the new board was deleted again",
      (e) => `deleting the new board ALSO failed (${e.message}): board ${id} is orphaned`,
    );
    audit.counts = { created: false, rolledBack: !/ALSO/.test(undo) };
    throw new Error(`${V["bookmarks.cli"]} add pinboard failed (exit ${add.status}: ${add.stderr.trim().split("\n")[0] || ""}); ${undo}`);
  }
  const bookmarkId = add.stdout.split("\t")[0].trim();
  audit.counts = { created: true };
  emit(`${id}\tcreated`, { id, name, created: true, bookmarkId });
  return 0;
}

// ---------------------------------------------------------------- shuffle -----------
/** mulberry32: a small seeded PRNG, so `--seed N` gives the same order every time. */
function rng(/** @type {number} */ seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The new pos of every pin: within each section (pos.y), the section's own pos.x values
 * dealt out by Fisher–Yates. pos.y never changes, so a pin never leaves its section. A deal
 * that leaves every pin in place is redrawn from the same stream (still deterministic).
 * @param {any[]} items @param {number} seed @returns {Map<string, {x: number, y: number}>}
 */
function shufflePlan(items, seed) {
  const next = rng(seed);
  /** @type {Map<number, any[]>} */
  const sections = new Map();
  for (const i of [...items].sort(byPos)) {
    const y = i.pos?.y ?? 0;
    if (!sections.has(y)) sections.set(y, []);
    /** @type {any[]} */ (sections.get(y)).push(i);
  }
  const movable = [...sections.values()].some((s) => new Set(s.map((i) => i.pos?.x ?? 0)).size > 1);
  /** @type {Map<string, {x: number, y: number}>} */
  const plan = new Map();
  for (let tries = 0; tries < 100; tries++) {
    plan.clear();
    for (const [y, pins] of sections) {
      const xs = pins.map((i) => i.pos?.x ?? 0);
      for (let k = xs.length - 1; k > 0; k--) {
        const j = Math.floor(next() * (k + 1));
        [xs[k], xs[j]] = [xs[j], xs[k]];
      }
      pins.forEach((p, n) => plan.set(String(p.id), { x: xs[n], y }));
    }
    if (!movable || items.some((i) => plan.get(String(i.id))?.x !== (i.pos?.x ?? 0))) break;
  }
  return plan;
}

/** shuffle <board>|--all [--apply] [--seed N] [--no-thumbs] */
async function shuffle(/** @type {Board[]} */ boards, /** @type {string[]} */ pos, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  if (opt.all ? pos.length : pos.length !== 1) throw new UsageError("shuffle takes <board> or --all");
  if (opt.seed !== undefined && !/^\d{1,10}$/.test(String(opt.seed))) throw new UsageError("--seed needs a whole number");
  const targets = opt.all ? boards : [resolveBoard(boards, pos[0])];
  const thumbsToo = opt.apply && !opt["no-thumbs"];
  if (thumbsToo) {
    // Fail before any write: the refresh after the shuffle needs the running Opera.
    const ep = await cdpVersion();
    if (!ep || ep.notOpera)
      throw new NeedsLive(
        `shuffle --apply refreshes the board thumbnail afterwards, which needs the running Opera over CDP: ${hasOperaCdp() ? "re-run it under a lease: `opera-cdp exec -- opera-pinboards shuffle …`" : liveRemedy()}; or pass --no-thumbs`,
      );
  }
  /** @type {Record<string, any>[]} */
  const rows = [];
  for (const b of targets) {
    const seed = opt.seed !== undefined ? Number(opt.seed) % 4294967296 : randomInt(2 ** 32);
    /** @type {Record<string, any>} */
    const row = { board: b.id, name: b.name, seed, pins: 0, moved: 0, applied: false };
    try {
      const d = await getBoard(b.id);
      const plan = shufflePlan(d.items, seed);
      const changed = d.items.filter((i) => plan.get(String(i.id))?.x !== (i.pos?.x ?? 0));
      Object.assign(row, { pins: d.items.length, moved: changed.length, sections: new Set(d.items.map((i) => i.pos?.y ?? 0)).size });
      if (!opt.apply || !changed.length) {
        rows.push(row);
        continue;
      }
      audit ||= { verb: "shuffle --apply", board: opt.all ? "*" : b.id, ids: [], counts: { moved: 0 } };
      row.backup = backup(b, d, "shuffle");
      const token = tokenOf(b);
      // restore's batching: full item shape, only pos changed.
      const patched = changed.map((i) => ({ ...full(i), pos: { ...i.pos, ...plan.get(String(i.id)) } }));
      for (let k = 0; k < patched.length; k += BATCH) await api("PATCH", "/items", { token, body: { items: patched.slice(k, k + BATCH) } });
      row.applied = true;
      audit.ids.push(...changed.map((i) => String(i.id)));
      audit.counts.moved = Number(audit.counts.moved ?? 0) + changed.length;
      // Verify on a fresh GET: the same pins (id multiset), each at its planned place, and
      // the reading order differs from before.
      const after = await getBoard(b.id);
      const ids = (/** @type {any[]} */ xs) => xs.map((i) => String(i.id)).sort().join("\n");
      const order = (/** @type {any[]} */ xs) => [...xs].sort(byPos).map((i) => String(i.id)).join("\n");
      const misplaced = after.items.filter((i) => {
        const want = plan.get(String(i.id));
        return !want || i.pos?.x !== want.x || (i.pos?.y ?? 0) !== want.y;
      }).length;
      row.sameIds = ids(after.items) === ids(d.items);
      row.orderChanged = order(after.items) !== order(d.items);
      row.verified = row.sameIds && row.orderChanged && misplaced === 0;
      if (!row.verified)
        throw new Error(`the fresh GET does not show the shuffle (${row.sameIds ? "" : "the pin set changed; "}${misplaced} pin(s) not where planned${row.orderChanged ? "" : "; order unchanged"})`);
      if (thumbsToo) {
        /** @type {any[]} */
        let trows = [];
        try {
          await thumbs(boards, ["refresh", b.id], { apply: true }, (/** @type {string} */ _t, /** @type {any[]} */ r) => (trows = r));
        } catch {
          // thumbs() emitted its row (with the error) before rethrowing.
        }
        const t = trows[0] || {};
        row.thumbs = { before: t.before?.sha256, captured: t.captured?.sha256, uploaded: Boolean(t.uploaded), verified: Boolean(t.verified), cdnPending: Boolean(t.cdnPending), ...(t.skipped ? { skipped: t.skipped } : {}), ...(t.error ? { error: t.error } : {}) };
        if (t.error) throw new Error(`shuffled and verified, but the thumbnail refresh failed: ${t.error}; run \`thumbs refresh ${b.id} --apply\` later`);
      }
      rows.push(row);
    } catch (e) {
      rows.push({ ...row, error: redact(e.message) });
      if (!opt.all) {
        emitShuffle(rows, opt, emit);
        throw e;
      }
    }
  }
  emitShuffle(rows, opt, emit);
  return rows.some((r) => r.error) ? 1 : 0;
}

function emitShuffle(/** @type {Record<string, any>[]} */ rows, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  const line = (/** @type {Record<string, any>} */ r) =>
    `${r.board}\t${r.name}\tseed ${r.seed}\t${r.moved} of ${r.pins} pin(s) move` +
    (r.error ? `\tFAILED: ${r.error}` : r.applied ? `\tshuffled, verified${r.thumbs ? `; thumbnail ${r.thumbs.verified ? "refreshed" : r.thumbs.uploaded ? `uploaded (the CDN serves it within ${CDN_TTL_MS / 60000} min; \`thumbs verify ${r.board}\`)` : r.thumbs.skipped ? "skipped (custom cover)" : "not refreshed"}` : ""}` : "");
  emit(`${rows.map(line).join("\n")}${opt.apply ? "" : "\npreview only, --apply writes (pass the same --seed to get this order)"}`, rows);
}

/** restore: a backup's pins and theme back onto its board. Never deletes a pin. */
async function restore(/** @type {string[]} */ pos, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  if (pos.length !== 1) throw new UsageError("restore needs <backup-file>");
  let bk;
  try {
    bk = JSON.parse(readFileSync(pos[0], "utf8"));
  } catch (e) {
    throw new Error(`cannot read backup ${pos[0]}: ${e.message}`);
  }
  if (bk?.format !== "opera-pinboards-backup" || bk.version !== 1 || !bk.board?.id || !Array.isArray(bk.items)) throw new Error(`${pos[0]} is not an opera-pinboards backup`);
  const boards = listBoards();
  const b = boards.find((x) => x.id === bk.board.id);
  if (!b) throw new Error(`board ${bk.board.id} is not under the pinboard bookmarks root any more`);
  const d = await getBoard(b.id);
  const live = new Map(d.items.map((i) => [String(i.id), i]));
  const same = (/** @type {any} */ a, /** @type {any} */ c) => JSON.stringify(full(a)) === JSON.stringify(full(c));
  // A pin restored earlier came back with a new id: one whose link is on the board already
  // counts as present, so a second restore creates nothing twice.
  const liveHrefs = new Set(d.items.map((i) => i.link?.href).filter(Boolean));
  const missing = bk.items.filter((i) => !live.has(String(i.id)) && !(i.link?.href && liveHrefs.has(i.link.href)));
  const changed = bk.items.filter((i) => live.has(String(i.id)) && !same(i, live.get(String(i.id))));
  const backupIds = new Set(bk.items.map((i) => String(i.id)));
  const extra = d.items.filter((i) => !backupIds.has(String(i.id))).map((i) => String(i.id));
  const themeDiff = layoutOf(bk.details) !== layoutOf(d.details) || JSON.stringify(parseTheme(bk.details?.theme)) !== JSON.stringify(parseTheme(d.details.theme));
  const plan = { board: b.id, recreate: missing.length, update: changed.length, theme: themeDiff, extra, applied: false, newIds: /** @type {string[]} */ ([]) };
  const human = () =>
    `${b.id}\t${b.name}\trecreate ${plan.recreate}, update ${plan.update}${plan.theme ? ", theme" : ""}${extra.length ? `; ${extra.length} pin(s) not in the backup are left alone` : ""}`;
  if (!opt.apply) return emit(`${human()}\npreview only, --apply writes`, plan), 0;
  if (!missing.length && !changed.length && !themeDiff) return emit(`${human()}\nnothing to do`, plan), 0;
  audit = { verb: "restore", board: b.id, ids: [], counts: {} };
  backup(b, d, "restore");
  const token = tokenOf(b);
  for (let k = 0; k < changed.length; k += BATCH) await api("PATCH", "/items", { token, body: { items: changed.slice(k, k + BATCH).map(full) } });
  // A deleted pin cannot keep its id: it comes back as a new item, created without img (as
  // the app does) and then patched with the backup's img.src key.
  for (let k = 0; k < missing.length; k += BATCH) {
    const chunk = missing.slice(k, k + BATCH);
    const r = await api("POST", "/items", { token, body: { items: chunk.map((i) => {
      const { id, img, ...rest } = full(i);
      return rest;
    }) } });
    if (!Array.isArray(r.ids) || r.ids.length !== chunk.length) throw new Error("POST /items: the answer has the wrong number of ids");
    const withImg = chunk.map((i, n) => ({ ...full(i), id: String(r.ids[n]) })).filter((i) => i.img);
    if (withImg.length) await api("PATCH", "/items", { token, body: { items: withImg } });
    plan.newIds.push(...r.ids.map(String));
  }
  if (themeDiff) await api("PATCH", "/boards", { token, body: { theme: JSON.stringify(parseTheme(bk.details?.theme)) } });
  plan.applied = true;
  audit.ids = [...changed.map((i) => String(i.id)), ...plan.newIds];
  audit.counts = { recreated: missing.length, updated: changed.length, theme: themeDiff };
  emit(`${human()}\nrestored`, plan);
  return 0;
}

// ---------------------------------------------------------------- rethumb -----------
const RESOLVER = String(V["thumbs.resolver"] || "").trim();
const RESOLVER_MS = Number(V["thumbs.resolverTimeoutMs"]);
const CACHE_TTL_MS = Number(V["thumbs.cacheTtlDays"]) * 24 * 3600 * 1000;
const CONC = Number(V["thumbs.concurrency"]);
/** How much of an image `measure` reads at most before giving up on finding its size. */
const SNIFF_MAX = 512 * 1024;

/**
 * Pixel size from an image's first bytes: PNG (IHDR), JPEG (the first SOFn marker, which can
 * sit tens of KB in, after EXIF), GIF, WebP (VP8, VP8L, VP8X). {w: 0, h: 0} = not found yet.
 * @param {Buffer} b @returns {{kind: string | null, w: number, h: number}}
 */
function headDims(b) {
  const kind = sniff(b);
  if (kind === "png") return b.length >= 24 ? { kind, w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : { kind, w: 0, h: 0 };
  if (kind === "jpeg") {
    const i = imageInfo(b);
    return { kind, w: i.w, h: i.h };
  }
  if (b.length >= 10 && b.subarray(0, 4).toString("latin1") === "GIF8") return { kind: "gif", w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length >= 30 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") {
    const c = b.subarray(12, 16).toString("latin1");
    if (c === "VP8 ") return { kind: "webp", w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (c === "VP8L") {
      const v = b.readUInt32LE(21);
      return { kind: "webp", w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 };
    }
    if (c === "VP8X") return { kind: "webp", w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  }
  return { kind: null, w: 0, h: 0 };
}

/**
 * The size of the image at `url` from its first bytes only (a header sniff, not a decode):
 * asks for a byte Range and reads the body until the size is found or SNIFF_MAX bytes, then
 * stops reading (a server that ignores Range costs no more than that). 404/410 = missing.
 * @param {string} url @returns {Promise<{w: number, h: number, kind: string | null, missing?: boolean}>}
 */
async function measure(url) {
  const r = await http(url, { headers: { "User-Agent": UA, Range: `bytes=0-${SNIFF_MAX - 1}` }, redirect: "follow" });
  if (r.status === 404 || r.status === 410) return { w: 0, h: 0, kind: null, missing: true };
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  if (!r.body) return { w: 0, h: 0, kind: null };
  const reader = r.body.getReader();
  /** @type {Buffer[]} */
  const parts = [];
  let size = 0;
  let found = { kind: /** @type {string | null} */ (null), w: 0, h: 0 };
  try {
    while (size < SNIFF_MAX) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(Buffer.from(value));
      size += value.length;
      found = headDims(Buffer.concat(parts));
      if (found.w && found.h) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return found;
}

const area = (/** @type {{w?: number, h?: number} | null | undefined} */ x) => (x?.w || 0) * (x?.h || 0);

/** The per-pin cache: `<board id>/<pin id>` -> {href, found, cur, checkedAt}. No token, no name. */
const rethumbCacheFile = () => join(dirname(V["backups.dir"]), "rethumb-cache.json");
function readRethumbCache() {
  try {
    const c = JSON.parse(readFileSync(rethumbCacheFile(), "utf8"));
    return c && typeof c === "object" && c.format === "opera-pinboards-rethumb-cache" ? c.pins || {} : {};
  } catch {
    return {};
  }
}
function writeRethumbCache(/** @type {Record<string, any>} */ pins) {
  const f = rethumbCacheFile();
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ format: "opera-pinboards-rethumb-cache", version: 1, pins }), { mode: 0o600 });
  renameSync(tmp, f);
}

/** thumbs.resolver, split like a shell line (one simple command, no shell). */
function resolverArgv() {
  if (!RESOLVER) throw new NeedsSetting("rethumb needs thumbs.resolver (env OPERA_PINBOARDS_THUMB_RESOLVER): the command that finds each pin's largest image; see the README's resolver contract");
  const segs = shell.parse(RESOLVER);
  if (segs.length !== 1 || !segs[0].words.length || segs[0].redirects.length) throw new NeedsSetting(`thumbs.resolver must be ONE command with arguments (no pipes, redirects or ;): ${RESOLVER}`);
  return segs[0].words;
}

/**
 * Run the resolver once over `ask` (NDJSON in, NDJSON out; the contract is in the schema's
 * thumbs.resolver description). Only lines naming an id we sent, with an http(s) url, are
 * kept. Never throws: a failure is `error`, and the lines it did print still count.
 * @param {{id: string, href: string, w: number, h: number}[]} ask
 * @returns {Promise<{answers: Map<string, {url: string, w: number, h: number, referer: string | null}>, ok: boolean, error?: string, bad: number}>}
 */
function runResolver(ask) {
  const argv = resolverArgv();
  /** @type {Map<string, {url: string, w: number, h: number, referer: string | null}>} */
  const answers = new Map();
  if (!ask.length) return Promise.resolve({ answers, ok: true, bad: 0 });
  const sent = new Set(ask.map((a) => a.id));
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    /** @type {any} */
    let timer = null;
    const done = (/** @type {boolean} */ ok, /** @type {string | undefined} */ error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let bad = 0;
      for (const line of stdout.split("\n")) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line);
          const id = String(o?.id ?? "");
          const u = new URL(String(o?.url ?? ""));
          if (!sent.has(id) || !/^https?:$/.test(u.protocol)) throw new Error("not ours");
          answers.set(id, { url: u.href, w: Number(o.w) || 0, h: Number(o.h) || 0, referer: o.referer ? String(o.referer) : null });
        } catch {
          bad++;
        }
      }
      resolve({ answers, ok, error, bad });
    };
    const c = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
    timer = setTimeout(() => (c.kill("SIGTERM"), done(false, `no exit within ${RESOLVER_MS} ms (thumbs.resolverTimeoutMs); killed`)), RESOLVER_MS);
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
    c.on("error", (e) => done(false, `cannot run ${argv[0]} (thumbs.resolver): ${/** @type {any} */ (e).code || e.message}`));
    c.on("close", (code, sig) => done(code === 0, code === 0 ? undefined : `exited ${code ?? sig}${stderr.trim() ? `: ${stderr.trim().split("\n").at(-1)}` : ""}`));
    c.stdin.on("error", () => {}); // a resolver that exits without reading stdin: its exit code says what happened
    c.stdin.end(ask.map((a) => JSON.stringify(a)).join("\n") + "\n");
  });
}

/** Counters `cycle` reads: resolver pins asked and spawns, in this process. */
const RESOLVED = { pins: 0, spawns: 0 };

/**
 * rethumb <board>|--all [--apply] [--force]: each linked pin's image swapped, in place, for the
 * largest image thumbs.resolver finds, when that is strictly larger in pixel area.
 * - CURRENT size: the pin's image on api.images, header-sniffed (measure); none or 404 = 0x0.
 * - CACHE (thumbs.cacheTtlDays): a pin whose id and href match a fresh entry is not sent to the
 *   resolver; one whose img.src is the entry's `cur.src` is not measured again either. So a
 *   rerun with no new pins makes 0 resolver calls, 0 measurements and 0 writes. The applied
 *   state (the uploaded key and size) is recorded, never re-read from the CDN, which serves
 *   the old bytes for up to 10 min. "No better image" is cached only when the resolver exits 0.
 * - CANDIDATE: downloaded whole (fetchThumb, converting what is not JPEG/PNG), then measured
 *   from the bytes that would be uploaded: the resolver's w/h is a claim, not a fact.
 * - WRITE (--apply): backup, fresh GET, then per pin POST /images/<id> + the presigned upload,
 *   and PATCH /items with the FULL item from that fresh GET and img {src: key}: same id, same
 *   pos. Verified on a fresh GET (id present, pos unchanged, img.src the new key).
 */
async function rethumb(/** @type {Board[]} */ boards, /** @type {string[]} */ pos, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  if (opt.all ? pos.length : pos.length !== 1) throw new UsageError("rethumb takes <board> or --all");
  resolverArgv(); // exit 64 before anything else when it is not set
  const targets = opt.all ? boards : [resolveBoard(boards, pos[0])];
  const cache = readRethumbCache();
  const now = Date.now();
  /** @type {Record<string, any>[]} */
  const rows = [];
  /** @type {{b: Board, d: {details: any, items: any[]}, row: Record<string, any>, pins: Record<string, any>[]}[]} */
  const work = [];
  // 1. every board, concurrently
  await pool(targets, CONC, async (b) => {
    /** @type {Record<string, any>} */
    const row = { board: b.id, name: b.name, pins: 0, cached: 0, asked: 0, found: 0, better: 0, swapped: 0, kept: 0, failed: 0, applied: false };
    rows.push(row);
    try {
      const d = await getBoard(b.id);
      const pins = d.items
        .filter((i) => typeof i.link?.href === "string" && i.link.href)
        .map((i) => {
          const ck = `${b.id}/${i.id}`;
          const e = cache[ck];
          const fresh = !opt.force && e && e.href === i.link.href && now - Date.parse(e.checkedAt) < CACHE_TTL_MS;
          const src = i.img?.src ? String(i.img.src) : "";
          return { id: String(i.id), ck, href: String(i.link.href), src, pos: i.pos, fresh: Boolean(fresh), entry: fresh ? e : null, cur: fresh && e.cur && e.cur.src === src ? e.cur : null };
        });
      row.pins = pins.length;
      row.cached = pins.filter((p) => p.fresh).length;
      work.push({ b, d, row, pins });
    } catch (e) {
      row.error = redact(e.message);
    }
  });
  // The SAME objects as w.pins (not copies): every step below writes its result onto them.
  const all = work.flatMap((w) => w.pins.map((p) => Object.assign(p, { wk: w })));
  // 2. the current size of every pin not known from the cache
  await pool(
    all.filter((p) => !p.cur),
    CONC,
    async (p) => {
      if (!p.src) return void (p.cur = { src: "", w: 0, h: 0 });
      try {
        const m = await measure(`${IMAGES}/${p.src.replace(/^\/+/, "")}`);
        p.cur = { src: p.src, w: m.w, h: m.h };
      } catch (e) {
        p.error = `current image: ${redact(e.message)}`;
      }
    },
  );
  // 3. the resolver, for every pin without a fresh cache entry: ONE run, unless two boards
  // share a pin id (the contract's id is the bare pin id), then one run per id-unique batch.
  const ask = all.filter((p) => !p.fresh && p.cur);
  /** @type {any[][]} */
  const batches = [];
  for (const p of ask) {
    const b = batches.find((x) => !x.some((q) => q.id === p.id));
    b ? b.push(p) : batches.push([p]);
  }
  const res = { ok: true, error: /** @type {string | undefined} */ (undefined), answered: 0, bad: 0 };
  for (const batch of batches) {
    const r = await runResolver(batch.map((p) => ({ id: p.id, href: p.href, w: p.cur.w, h: p.cur.h })));
    RESOLVED.spawns++;
    RESOLVED.pins += batch.length;
    if (!r.ok) (res.ok = false), (res.error ||= r.error);
    res.answered += r.answers.size;
    res.bad += r.bad;
    for (const p of batch) {
      p.wk.row.asked++;
      const a = r.answers.get(p.id);
      p.found = a || null;
      p.answered = Boolean(a) || r.ok; // no line from a resolver that FAILED = unknown, not "none"
    }
  }
  for (const p of all) if (p.fresh) p.found = p.entry.found || null;
  // 4. candidates claimed larger: fetch, convert, measure the bytes themselves
  const cands = all.filter((p) => p.cur && p.found && area(p.found) > area(p.cur));
  await pool(cands, CONC, async (p) => {
    try {
      const t = await fetchThumb(p.found.url, p.found.referer || undefined);
      const info = imageInfo(t.buf);
      if (!info.w || !info.h) throw new Error("the candidate image has no readable size");
      p.real = { w: info.w, h: info.h };
      if (area(p.real) > area(p.cur)) (p.thumb = t), (p.wk.row.better++);
      else p.note = `claimed ${p.found.w}x${p.found.h}, measured ${info.w}x${info.h}: not larger than ${p.cur.w}x${p.cur.h}`;
    } catch (e) {
      p.error = `candidate: ${redact(e.message)}`;
    }
  });
  for (const p of all) if (p.found) p.wk.row.found++;
  // 5. --apply: in place, per board
  if (opt.apply) {
    for (const w of work) {
      const swaps = w.pins.filter((p) => /** @type {any} */ (p).thumb);
      if (!swaps.length) continue;
      audit ||= { verb: "rethumb --apply", board: opt.all ? "*" : w.b.id, ids: [], counts: { swapped: 0 } };
      try {
        backup(w.b, w.d, "rethumb");
        const token = tokenOf(w.b);
        const live = new Map((await getBoard(w.b.id)).items.map((i) => [String(i.id), i]));
        /** @type {any[]} */
        const patched = [];
        await pool(swaps, CONC, async (/** @type {any} */ p) => {
          const it = live.get(p.id);
          if (!it) return void (p.error = "the pin is gone from the board");
          try {
            const { key } = await uploadThumb(token, p.id, p.thumb);
            p.key = key;
            patched.push({ ...full(it), img: { src: key } });
          } catch (e) {
            p.error = `upload: ${redact(e.message)}`;
          }
        });
        for (let k = 0; k < patched.length; k += BATCH) await api("PATCH", "/items", { token, body: { items: patched.slice(k, k + BATCH) } });
        w.row.applied = true;
        // verify: same id, same pos, the new key
        const after = new Map((await getBoard(w.b.id)).items.map((i) => [String(i.id), i]));
        for (const p of /** @type {any[]} */ (swaps)) {
          if (!p.key) continue;
          w.row.swapped++;
          const a = after.get(p.id);
          const samePos = a && JSON.stringify(a.pos) === JSON.stringify(p.pos);
          if (a && samePos && a.img?.src === p.key) {
            w.row.kept++;
            p.cur = { src: p.key, w: p.real.w, h: p.real.h };
          } else p.error = !a ? "after the PATCH the pin is gone" : !samePos ? "after the PATCH the pin moved" : "after the PATCH the pin shows another image";
        }
        audit.ids.push(...swaps.filter((/** @type {any} */ p) => p.key).map((p) => p.id));
        audit.counts.swapped = Number(audit.counts.swapped ?? 0) + w.row.kept;
      } catch (e) {
        w.row.error = redact(e.message);
      }
    }
  }
  // 6. the cache: what the resolver said (when it said it) and the current state
  for (const p of /** @type {any[]} */ (all)) {
    if (p.error && !p.cur) continue;
    const prev = cache[p.ck];
    if (p.fresh) cache[p.ck] = { ...prev, cur: p.cur };
    else if (p.answered) cache[p.ck] = { href: p.href, found: p.found, cur: p.cur, checkedAt: new Date(now).toISOString() };
  }
  try {
    writeRethumbCache(cache);
  } catch (e) {
    err(`opera-pinboards: rethumb cache not written: ${e.message}`);
  }
  for (const w of work) {
    w.row.failed = w.pins.filter((/** @type {any} */ p) => p.error).length;
    w.row.notes = w.pins.filter((/** @type {any} */ p) => p.error || p.note).map((/** @type {any} */ p) => ({ id: p.id, ...(p.error ? { error: p.error } : { note: p.note }) }));
    w.row.plan = w.pins.filter((/** @type {any} */ p) => p.thumb).map((/** @type {any} */ p) => ({ id: p.id, from: `${p.cur.w}x${p.cur.h}`, to: `${p.real.w}x${p.real.h}`, ...(p.key ? { key: p.key } : {}) }));
  }
  rows.sort((a, b) => targets.findIndex((t) => t.id === a.board) - targets.findIndex((t) => t.id === b.board));
  const resolverLine = res.ok ? "" : `\nresolver FAILED (${res.error}): nothing written or cached for the ${ask.length - res.answered} pin(s) it did not answer`;
  const human = rows
    .map((r) =>
      r.error && !r.pins
        ? `${r.board}\t${r.name}\tFAILED: ${r.error}`
        : `${r.board}\t${r.name}\t${r.pins} pin(s), ${r.cached} cached, ${r.asked} asked, ${r.better} larger` +
          (r.applied ? `\tswapped ${r.swapped}, kept id+pos ${r.kept}` : "") +
          (r.failed ? `\t${r.failed} FAILED (--json lists them)` : "") +
          (r.error ? `\tFAILED: ${r.error}` : ""),
    )
    .join("\n");
  const json = rows.map((r) => ({ ...r, resolver: { ok: res.ok, error: res.error ?? null, answered: res.answered, ignoredLines: res.bad } }));
  emit(`${human}${resolverLine}${opt.apply ? "" : "\npreview only: --apply swaps the larger images in place"}`, json);
  return !res.ok || rows.some((r) => r.error || r.failed || r.kept < r.swapped) ? 1 : 0;
}

// ---------------------------------------------------------------- cycle -------------
/**
 * cycle <board>|--all [--apply] [--parallel N]: rethumb, shuffle --no-thumbs, thumbs refresh
 * (parallel; --all clears pending app captures itself), clear-pending, in ONE process, so one
 * `opera-cdp exec --` lease covers it. Then a second rethumb (no new pins: it must be served
 * from the cache with 0 writes) and a benchmark table. Everything that can refuse (the resolver
 * setting, live Opera) is checked before the first write. It never waits for the CDN: it
 * prints the `thumbs verify` to run once its cache lifetime has passed.
 */
async function cycle(/** @type {Board[]} */ boards, /** @type {string[]} */ pos, /** @type {Record<string, any>} */ opt, /** @type {Function} */ emit) {
  if (opt.all ? pos.length : pos.length !== 1) throw new UsageError("cycle takes <board> or --all");
  resolverArgv();
  const targets = opt.all ? boards : [resolveBoard(boards, pos[0])];
  const sub = opt.all ? [] : [targets[0].id];
  /** @type {any} */
  let ep = null;
  if (opt.apply) {
    ep = await cdpVersion();
    if (!ep || ep.notOpera)
      throw new NeedsLive(`cycle --apply refreshes board thumbnails, which needs the running Opera over CDP: ${hasOperaCdp() ? "re-run it under a lease: `opera-cdp exec -- opera-pinboards cycle …`" : liveRemedy()}`);
    audit = { verb: "cycle --apply", board: opt.all ? "*" : targets[0].id, ids: [], counts: { swapped: 0, moved: 0, uploaded: 0, verified: 0, pendingCleared: 0 } };
  }
  /** @type {{step: string, ms: number, code: number, rows: any, error?: string, writes: number}[]} */
  const steps = [];
  const step = async (/** @type {string} */ name, /** @type {() => Promise<number>} */ fn) => {
    const t0 = Date.now();
    const w0 = WRITES.n;
    /** @type {any} */
    let rows = null;
    const cap = (/** @type {string} */ _h, /** @type {any} */ j) => (rows = j);
    /** @type {any} */
    const s = { step: name, ms: 0, code: 0, rows: null, writes: 0 };
    try {
      s.code = await fn.call(null, cap);
    } catch (e) {
      s.code = e instanceof NeedsLive ? 3 : 1;
      s.error = redact(e.message);
    }
    Object.assign(s, { ms: Date.now() - t0, rows, writes: WRITES.n - w0 });
    steps.push(s);
    return s;
  };
  const r0 = RESOLVED.pins;
  const rt = await step("rethumb", (/** @type {any} */ cap) => rethumb(boards, sub, { apply: opt.apply, all: opt.all }, cap));
  const askedFirst = RESOLVED.pins - r0;
  /** @type {any} */
  let rerun = null;
  if (opt.apply) {
    const r1 = RESOLVED.pins;
    rerun = await step("rethumb (rerun)", (/** @type {any} */ cap) => rethumb(boards, sub, { apply: true, all: opt.all }, cap));
    rerun.asked = RESOLVED.pins - r1;
  }
  await step("shuffle --no-thumbs", (/** @type {any} */ cap) => shuffle(boards, sub, { apply: opt.apply, all: opt.all, "no-thumbs": true }, cap));
  /** @type {any} */
  let covers = null;
  if (opt.apply) {
    covers = await step("thumbs refresh", (/** @type {any} */ cap) => thumbs(boards, ["refresh", ...sub], { apply: true, all: opt.all, ...(opt.parallel !== undefined ? { parallel: opt.parallel } : {}) }, cap));
    // --all already cleared every pending capture; one board: clear them here too.
    const cp = await step("clear-pending", async (/** @type {any} */ cap) => {
      const c = await appCache(ep, null, true);
      cap("", { cleared: c.ids.length, left: c.left });
      return c.left ? 1 : 0;
    });
    if (audit) audit.counts.pendingCleared = Number(cp.rows?.cleared ?? 0) + Number(covers.rows?.[0]?.pendingAfter?.cleared ?? 0);
  }
  // ---- the benchmark table
  const rtRows = Array.isArray(rt.rows) ? rt.rows : [];
  const swapped = rtRows.reduce((s, r) => s + (r.swapped || 0), 0);
  const kept = rtRows.reduce((s, r) => s + (r.kept || 0), 0);
  const coverRows = Array.isArray(covers?.rows) ? covers.rows : [];
  const refreshed = coverRows.filter((r) => r.uploaded).length;
  // A board skipped as OPEN_TAB (its edit page is open in Opera) is not a time failure: the
  // covers row says SKIP and names it, and the summary carries the one-line remedy.
  const openTab = coverRows.filter((r) => String(r.skipped || "").startsWith("OPEN_TAB"));
  const coverFailed = coverRows.filter((r) => r.error);
  const coversResult = !covers ? "n/a" : covers.error || coverFailed.length || covers.ms >= 4000 * targets.length ? "FAIL" : openTab.length ? "SKIP" : "PASS";
  const left = steps.find((s) => s.step === "clear-pending")?.rows?.left;
  const n = targets.length;
  const budget = 4000 * n; // 20 s for 5 boards
  const pf = (/** @type {boolean | null} */ x) => (x === null ? "n/a" : x ? "PASS" : "FAIL");
  const bench = [
    { check: "rethumb keeps id+pos of swapped pins", measured: opt.apply ? `${kept}/${swapped}${swapped ? ` (${Math.round((100 * kept) / swapped)}%)` : ""}` : "preview", target: "100%", result: pf(opt.apply && swapped ? kept === swapped : null) },
    { check: "rethumb rerun, no new pins", measured: rerun ? `${(rerun.ms / 1000).toFixed(1)} s, ${rerun.writes} write(s), ${rerun.asked} resolver pin(s)` : "not run (preview)", target: "< 10 s, 0 writes", result: pf(rerun ? rerun.ms < 10000 && rerun.writes === 0 && !rerun.error : null) },
    { check: `covers for ${n} board(s)`, measured: covers ? `${(covers.ms / 1000).toFixed(1)} s, ${refreshed} uploaded${openTab.length ? `, ${openTab.length} skipped (OPEN_TAB)` : ""}${coverFailed.length ? `, ${coverFailed.length} failed` : ""}, parallel ${opt.parallel ?? n}` : "not run (preview)", target: `< ${budget / 1000} s (4 s/board)`, result: coversResult },
    { check: "pending app captures left", measured: left === undefined ? "not run (preview)" : String(left), target: "0", result: pf(left === undefined ? null : left === 0) },
    { check: "leak gates (no real host/URL)", measured: "repo check, not a runtime one", target: "clean", result: "n/a" },
  ];
  const verify = `opera-pinboards thumbs verify ${opt.all ? "--all" : targets[0].id}`;
  const stepLines = steps.map((s) => `${s.step.padEnd(20)} ${(s.ms / 1000).toFixed(1).padStart(6)} s  ${String(s.writes).padStart(4)} write(s)  exit ${s.code}${s.error ? `  FAILED: ${s.error}` : ""}`);
  const w = Math.max(...bench.map((b) => b.check.length));
  const wm = Math.max(...bench.map((b) => b.measured.length));
  const benchLines = bench.map((b) => `${b.result.padEnd(4)}  ${b.check.padEnd(w)}  ${b.measured.padEnd(wm)}  target ${b.target}`);
  const firstRows = rtRows.map((r) => `${r.board}\t${r.name}\t${r.pins} pin(s), ${r.asked} asked, ${r.better} larger${r.applied ? `, swapped ${r.swapped}` : ""}`);
  const needs = [
    ...openTab.map((r) => `${r.board}\t${r.name}\tOPEN_TAB: its edit page is open in Opera; close that tab, then: opera-cdp exec -- opera-pinboards thumbs refresh ${r.board} --apply`),
    ...coverFailed.map((r) => `${r.board}\t${r.name}\tcover FAILED: ${r.error}`),
  ];
  const human = [
    ...firstRows,
    ...(needs.length ? ["", "needs attention", ...needs] : []),
    "",
    "step                      time      writes",
    ...stepLines,
    "",
    "benchmark",
    ...benchLines,
    "",
    opt.apply ? `after the image CDN's cache lifetime (up to ${CDN_TTL_MS / 60000} min), run: ${verify}` : "preview only: --apply runs every step (under `opera-cdp exec --`)",
  ].join("\n");
  emit(human, { steps: steps.map(({ rows, ...s }) => ({ ...s, rows })), benchmark: bench, resolverPinsFirstRun: askedFirst, verify: opt.apply ? verify : null });
  return steps.some((s) => s.code !== 0) || bench.some((b) => b.result === "FAIL") ? 1 : 0;
}

// ---------------------------------------------------------------- doctor ------------
async function doctor(/** @type {boolean} */ json) {
  /** @type {{check: string, status: "ok"|"warn"|"fail", detail: string}[]} */
  const rows = [];
  const add = (/** @type {string} */ check, /** @type {"ok"|"warn"|"fail"} */ status, /** @type {string} */ detail) => rows.push({ check, status, detail: redact(detail) });
  add("version", "ok", VERSION);
  const nodeOk = typeof fetch !== "undefined" && typeof FormData !== "undefined" && typeof WebSocket !== "undefined";
  add("node", nodeOk ? "ok" : "fail", `${process.execPath} ${process.version}${nodeOk ? "" : ": no global fetch/FormData/WebSocket, Node 22+ required"}`);
  add("config", CFG.errors.length ? "fail" : "ok", CFG.errors.length ? CFG.errors.join("; ") : existsSync(CONFIG_FILE) ? CONFIG_FILE : "defaults (no config.json)");
  /** @type {Board[]} */
  let boards = [];
  try {
    boards = listBoards();
    add("boards", boards.length ? "ok" : "warn", boards.length ? `${boards.length} board(s) under the pinboard bookmarks root` : "no board bookmarks under the pinboard root");
  } catch (e) {
    add("boards", "fail", e.message);
  }
  if (nodeOk && boards.length) {
    try {
      const d = await getBoard(boards[0].id);
      add("api", "ok", `${API} answers (${d.items.length} pins on the first board)`);
    } catch (e) {
      add("api", "fail", e.message);
    }
  } else add("api", "warn", "not checked (no board to read, or Node too old)");
  const ep = nodeOk ? await cdpVersion() : null;
  add("cdp.live", ep && !ep.notOpera ? "ok" : "warn", ep && !ep.notOpera ? `Opera on ${cdpBase()}` : `no Opera on ${cdpBase()}: only \`create\` needs it; ${liveRemedy()}`);
  const conv = V["thumbs.convert"];
  const convOk = conv && conv !== "none" && (conv.includes("/") ? existsSync(conv) : (process.env.PATH || "").split(":").some((d) => d && existsSync(join(d, conv))));
  add("thumbs.convert", convOk ? "ok" : "warn", convOk ? conv : `${conv || "(empty)"} not found: WebP/AVIF thumbnails will fail (JPEG and PNG still work)`);
  for (const [check, p] of [["backups", V["backups.dir"]], ["audit", dirname(V["audit.path"])]]) {
    let dir = p;
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    let w = true;
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      w = false;
    }
    add(check, w ? "ok" : "fail", w ? p : `cannot write under ${dir}`);
  }
  if (!V["audit.enable"]) add("audit.enable", "warn", "audit.enable is false: writes leave no trail");
  const fails = rows.filter((r) => r.status === "fail").length;
  out(json ? JSON.stringify({ ok: fails === 0, rows }, null, 2) : rows.map((r) => `${r.status.padEnd(4)}  ${r.check.padEnd(14)} ${r.detail}`).join("\n"));
  return fails ? 1 : 0;
}

// ---------------------------------------------------------------- exit --------------
// Exit only after stdout and stderr drain (a piped export is cut otherwise; measured in
// opera-bookmarks). A reader that stops early (EPIPE) is the reader's choice, not a failure.
for (const s of [process.stdout, process.stderr])
  s.on("error", (e) => {
    if (/** @type {any} */ (e).code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw e;
  });
function finish(/** @type {number} */ code) {
  process.exitCode = code;
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

main(process.argv.slice(2)).then(
  (code) => (writeAudit(code ?? 0), finish(code ?? 0)),
  (e) => {
    err(`opera-pinboards: ${e.message}${audit ? ". Every write snapshots the board first; `restore <backup>` puts it back" : ""}`);
    if (e instanceof UsageError) err(USAGE);
    const code = e instanceof UsageError || e instanceof NeedsSetting ? 64 : e instanceof NeedsLive ? 3 : 1;
    writeAudit(code);
    finish(code);
  },
);
