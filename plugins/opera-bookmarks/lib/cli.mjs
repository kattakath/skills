// opera-bookmarks: list, search, organise and export Opera's bookmarks, Speed Dial and
// Pinboards from the command line. Built for agents and scripts, so the output is plain
// text with a --json form.
//
// ONE TREE. Opera keeps bookmarks, Speed Dial and Pinboards in the same Chromium
// bookmark model: `Default/Bookmarks` holds the standard roots plus
// `roots.custom_root.{speedDial,pinboard,unsyncedPinboard,unsorted,trash,userRoot}`, and
// `chrome.bookmarks` on opera://bookmarks returns all of them (measured 2026-12-08, Opera
// 141). So one CLI covers all three.
//
// TWO BACKENDS.
//   live  Opera is running with --remote-debugging-port (OPERA_CDP_PORT, default 9222):
//         every verb runs chrome.bookmarks.* inside an opera://bookmarks page over CDP.
//         Opera makes the change itself, so Opera sync carries it.
//   file  otherwise: READ-ONLY from Default/Bookmarks. Writes refuse (exit 3). Editing the
//         file behind Opera's back was rejected: Chromium rewrites it from memory, and the
//         checksum + sync_metadata reconciliation of an offline edit is unmeasured.
// The live backend refuses an endpoint whose User-Agent lacks "OPR/", so a Chrome on the
// same port is never driven.
//
// ROOTS come from the Bookmarks file's root KEYS, never from localized titles. Their ids
// equal the API's ids (measured). Preferences' `speeddial.bookmarks_folder_guid` was the
// first candidate and resolves to no node at all, in a fresh or a long-lived profile.
//
// SAFE BY DEFAULT: `rm` moves into Opera's Trash root (never a hard delete), `dedupe`
// only previews until --apply, `mkdir` and `add` are idempotent (an existing folder of
// that title, or bookmark of that URL, in the parent is returned instead of a duplicate).
// `export` writes to stdout only.
//
// SETTINGS come from ./config.mjs (one schema, ../config.schema.json). AUDIT: every write
// appends ONE JSON line {ts, verb, ids, counts, exit} to audit.path, never a title or URL.
// DOCTOR is read-only and exits 1 on any FAIL, so CI and Home Manager activation can run it.
//
// Exit codes: 0 ok, 1 failure (including a CDP link that drops or stalls: cdp.timeoutMs),
// 3 a write needs live Opera, 64 usage.
import { appendFileSync, accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "./config.js";

const { CONFIG_FILE, isLoopback, loadConfig } = config;
const CFG = loadConfig();
const VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json"), "utf8"),
).version;

const ROOTS = {
  bar: ["bookmark_bar"],
  other: ["other"],
  speeddial: ["custom_root", "speedDial"],
  pinboard: ["custom_root", "pinboard"],
  "unsynced-pinboard": ["custom_root", "unsyncedPinboard"],
  unsorted: ["custom_root", "unsorted"],
  trash: ["custom_root", "trash"],
  user: ["custom_root", "userRoot"],
};

const PROFILE = CFG.values.profile;
// The endpoint: cdp.url (OPERA_CDP_URL, which `opera-cdp exec` exports) wins when set and
// parses as http(s)://host:port; else cdp.bind + cdp.port (OPERA_CDP_PORT, also exported).
/** @type {URL | null} */
let CDP_URL = null;
let CDP_URL_ERR = "";
if (CFG.values["cdp.url"]) {
  try {
    const u = new URL(CFG.values["cdp.url"]);
    if (!/^https?:$/.test(u.protocol)) throw new Error(`protocol ${u.protocol} is not http(s)`);
    if (!u.port) throw new Error("no port");
    CDP_URL = u;
  } catch (e) {
    CDP_URL_ERR = `cdp.url ${JSON.stringify(CFG.values["cdp.url"])} ignored: ${e.message}`;
  }
}
const PORT = CDP_URL ? CDP_URL.port : String(CFG.values["cdp.port"]);
const BIND = CDP_URL ? CDP_URL.hostname.replace(/^\[|\]$/g, "") : CFG.values["cdp.bind"];
/** The exit-3 remedy: run the write under an `opera-cdp` lease (fleet), else the launch flags. */
const hasOperaCdp = () => (process.env.PATH || "").split(":").some((d) => d && existsSync(join(d, "opera-cdp")));
const liveRemedy = (/** @type {string} */ cmd) =>
  hasOperaCdp()
    ? `re-run it under a lease: \`opera-cdp exec -- ${cmd}\` (opens the port if closed; that relaunches Opera with its tabs restored, so batch several writes in ONE exec)`
    : `start Opera with --remote-debugging-port=${PORT} --remote-debugging-address=127.0.0.1`;
const HOST = BIND.includes(":") ? `[${BIND}]` : BIND;
const WRITES = ["mkdir", "add", "mv", "rm", "dedupe"];

/** The write in flight, appended to the audit log on exit. @type {null | {verb: string, ids: string[], counts: Record<string, number|boolean>}} */
let audit = null;
function writeAudit(exit) {
  if (!audit || !CFG.values["audit.enable"]) return;
  try {
    const p = CFG.values["audit.path"];
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    appendFileSync(p, `${JSON.stringify({ ts: new Date().toISOString(), verb: audit.verb, ids: audit.ids, counts: audit.counts, exit })}\n`, { mode: 0o600 });
  } catch (e) {
    console.error(`opera-bookmarks: audit log not written: ${e.message}`);
  }
}

class UsageError extends Error {}
class NeedsLive extends Error {}

// A Pinboards board bookmark is <https://pinboard.opera.com/edit/<board id>/<board token>>:
// the URL carries the token that writes to the board. Every verb's output masks it
// (…/edit/<id>/<token>), JSON, text and HTML alike. `--unmasked` prints the raw URL, for an
// in-process caller (opera-pinboards reads its boards that way); the guard denies the flag
// on an agent's own command line. The token charset is base64url plus dots (a JWT), so an
// already-escaped `&lt;token&gt;` never matches again; other hosts are never touched.
const UNMASKED = process.argv.includes("--unmasked");
const PINBOARD_EDIT = /(https:\/\/pinboard\.opera\.com\/edit\/[^/\s"'<>&]+\/)[A-Za-z0-9._~%-]+/g;
const mask = (/** @type {string} */ s) => (UNMASKED ? s : String(s).replace(PINBOARD_EDIT, "$1<token>"));
const print = (/** @type {string} */ s) => console.log(mask(s));

const USAGE = `usage: opera-bookmarks <command> [args] [--json]
  roots                                 root name -> id, child count
  ls <folder>                           children of a folder
  tree [<folder>] [--depth N]           indented tree (default: every root)
  find <text> [--in <folder>]           title or URL contains <text> (case-insensitive)
  mkdir <parent> <title>                create a folder (returns the existing one if present)
  add <parent> <title> <url>            add a bookmark (returns the existing one for that URL)
  mv <id>... --to <folder> [--index N]  move nodes
  rm <id>...                            move nodes into Opera's Trash (never a hard delete)
  dedupe [<folder>] [--apply]           same-URL bookmarks: preview, or move extras to Trash
  export [<folder>] [--format json|html]  to stdout only
  mode                                  which backend is in use, and why
  doctor                                read-only health check (exit 1 on any FAIL)
  config                                resolved settings and where each came from
  version                               the CLI version
Needs Node 22+ (global WebSocket); older Node exits 64 except doctor, config and version.
<folder> is a root name (${Object.keys(ROOTS).join(", ")}) or a node id.
Writes need Opera running with --remote-debugging-port=${PORT} (OPERA_CDP_PORT); without it
every read comes from ${PROFILE}/Bookmarks. Settings: ${CONFIG_FILE} or env.
Pinboards board tokens print masked (…/edit/<id>/<token>); --unmasked is for in-process callers.
Exit: 0 ok, 1 failure, 3 write needs live Opera, 64 usage.`;

// ---------------------------------------------------------------- the file ----------
function readFileModel() {
  const raw = JSON.parse(readFileSync(join(PROFILE, "Bookmarks"), "utf8"));
  const rootIds = {};
  for (const [name, path] of Object.entries(ROOTS)) {
    let n = raw.roots;
    for (const k of path) n = n?.[k];
    if (n?.id) rootIds[name] = String(n.id);
  }
  const conv = (n, parentId) => ({
    id: String(n.id),
    parentId,
    title: n.name ?? "",
    ...(n.type === "url" ? { url: n.url } : { children: (n.children || []).map((c) => conv(c, String(n.id))) }),
  });
  const top = Object.entries(ROOTS)
    .map(([, path]) => {
      let n = raw.roots;
      for (const k of path) n = n?.[k];
      return n ? conv(n, "0") : null;
    })
    .filter(Boolean);
  return { rootIds, tree: { id: "0", title: "", children: top } };
}

// ---------------------------------------------------------------- CDP ---------------
async function cdpEndpoint() {
  try {
    // AbortSignal.timeout's timer is unref'd: a fetch that stalls with no other live handle
    // lets Node exit 0 with nothing printed (measured against a listener that closes at once).
    // A ref'd timer keeps the process alive until the race settles.
    let timer;
    const r = await Promise.race([
      fetch(`http://${HOST}:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) }),
      new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("timeout")), 1600))),
    ]).finally(() => clearTimeout(timer));
    if (!r.ok) return null;
    const v = await r.json();
    if (!String(v["User-Agent"] || "").includes("OPR/")) {
      return { notOpera: true, browser: v.Browser };
    }
    return v;
  } catch {
    return null;
  }
}

/** The CDP link to Opera broke or stalled. Exit 1, not 3: see main's error handler. */
class CdpError extends Error {}

/**
 * One CDP connection. Every call settles: an answer, Opera's error, the socket closing or
 * erroring (every pending call is rejected, later calls reject at once), or cdp.timeoutMs.
 * Before 1.3.0 a socket that dropped mid-write left its promise pending, so Node exited 0
 * with nothing printed and no audit line; a callback that never fired hung the CLI, and any
 * opera-cdp lease holder with it. Timers are cleared on settle, so a fast run exits at once.
 */
class Cdp {
  constructor(wsUrl, timeoutMs) {
    this.timeoutMs = timeoutMs;
    /** Why the link is unusable, once it is. @type {string | null} */
    this.broken = null;
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    /** @type {Map<number, {resolve: Function, reject: Function, timer: any, method: string}>} */
    this.pending = new Map();
    this.ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    });
    this.ws.addEventListener("close", () => this.fail("CDP connection closed"));
    // Node 26's WebSocket fires "error" first for a peer that drops mid-call (Node 22 fires "close"),
    // so both report the same thing: the link is gone, whichever event arrived first.
    this.ws.addEventListener("error", () => this.fail("CDP connection closed"));
  }
  /** Mark the link broken and reject every pending call with the method it was waiting on. */
  fail(reason) {
    if (this.broken) return;
    this.broken = reason;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new CdpError(`${reason} before ${p.method} answered`));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
  open() {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.fail(`CDP connection did not open within ${this.timeoutMs} ms`);
        rej(new CdpError(this.broken || "CDP connection did not open"));
      }, this.timeoutMs);
      this.ws.addEventListener("open", () => (clearTimeout(timer), res(undefined)), { once: true });
      this.ws.addEventListener("error", () => (clearTimeout(timer), rej(new CdpError("CDP connection failed"))), { once: true });
    });
  }
  send(method, params = {}, sessionId) {
    if (this.broken) return Promise.reject(new CdpError(`${this.broken}; ${method} not sent`));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      // A ref'd timer: it also keeps Node alive until the call settles (see cdpEndpoint).
      const timer = setTimeout(() => {
        // A stalled call means an unhealthy link: fail it all, so the closing steps that
        // follow (closeTarget in end()) reject at once instead of waiting again.
        this.pending.delete(id);
        reject(new CdpError(`Opera did not answer ${method} within ${this.timeoutMs} ms (cdp.timeoutMs)`));
        this.fail(`CDP call ${method} timed out`);
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new CdpError(`CDP send failed for ${method}: ${e instanceof Error ? e.message : e}`));
      }
    });
  }
  close() {
    this.broken ||= "CDP connection closed by the CLI";
    this.ws.close();
  }
}

// Runs inside opera://bookmarks. Callback API wrapped as promises, lastError surfaced.
const PAGE_LIB = `
  const B = (f, ...a) => new Promise((res, rej) => chrome.bookmarks[f](...a, (r) => {
    const e = chrome.runtime && chrome.runtime.lastError;
    e ? rej(new Error(e.message)) : res(r);
  }));
`;

async function liveSession(ep) {
  const cdp = new Cdp(ep.webSocketDebuggerUrl, Number(CFG.values["cdp.timeoutMs"]));
  await cdp.open();
  const { targetInfos } = await cdp.send("Target.getTargets");
  let target = targetInfos.find((t) => t.type === "page" && /^(opera|chrome):\/\/bookmarks/.test(t.url));
  let created = false;
  if (!target) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "opera://bookmarks", background: true });
    target = { targetId };
    created = true;
  }
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  const evaluate = async (body, args = []) => {
    const expression = `(async (...args) => { ${PAGE_LIB} ${body} })(...${JSON.stringify(args)})`;
    const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  for (let i = 0; i < 40; i++) {
    if (await evaluate("return typeof chrome !== 'undefined' && !!chrome.bookmarks;")) break;
    await new Promise((r) => setTimeout(r, 250));
    if (i === 39) throw new Error("opera://bookmarks never exposed chrome.bookmarks");
  }
  return {
    evaluate,
    async end() {
      if (created) await cdp.send("Target.closeTarget", { targetId: target.targetId }).catch(() => {});
      cdp.close();
    },
  };
}

// ---------------------------------------------------------------- the model ---------
async function backend() {
  const { rootIds } = readFileModel(); // roots are fixed per profile; file read is read-only
  const ep = await cdpEndpoint();
  if (ep && !ep.notOpera) {
    const s = await liveSession(ep);
    return {
      mode: "live",
      why: `Opera on CDP port ${PORT}`,
      rootIds,
      async tree() {
        const t = await s.evaluate("return (await B('getTree'))[0];");
        return t;
      },
      write: s.evaluate,
      end: s.end,
    };
  }
  const why = ep?.notOpera
    ? `port ${PORT} is ${ep.browser || "not Opera"}, not Opera; refusing to drive it`
    : `no Opera on CDP port ${PORT}; reading ${PROFILE}/Bookmarks`;
  return {
    mode: "file",
    why,
    rootIds,
    async tree() {
      return readFileModel().tree;
    },
    async write() {
      const q = (/** @type {string} */ a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
      const cmd = ["opera-bookmarks", ...process.argv.slice(2)].map(q).join(" ");
      throw new NeedsLive(`this command changes bookmarks and needs the running Opera (${why}). ${liveRemedy(cmd)}.`);
    },
    async end() {},
  };
}

function index(tree) {
  const byId = new Map();
  const walk = (n, path) => {
    byId.set(n.id, { node: n, path });
    for (const c of n.children || []) walk(c, n.id === "0" ? [] : [...path, n.title]);
  };
  walk(tree, []);
  return byId;
}

function resolveFolder(be, byId, arg) {
  if (arg === undefined) throw new UsageError("missing <folder>");
  const id = Object.hasOwn(ROOTS, arg) ? be.rootIds[arg] : arg;
  const hit = id && byId.get(String(id));
  if (!hit) throw new Error(`no such folder: ${arg}`);
  if (!hit.node.children) throw new Error(`not a folder: ${arg}`);
  return hit.node;
}

const isRoot = (be, id) => Object.values(be.rootIds).includes(String(id));

// ---------------------------------------------------------------- output ------------
function line(n, path) {
  return n.url
    ? `${n.id}\t${[...path, n.title].join(" / ")}\t${n.url}`
    : `${n.id}\t${[...path, n.title].join(" / ")}/\t(${(n.children || []).length})`;
}

function treeLines(n, depth, max, out) {
  out.push(`${"  ".repeat(depth)}[${n.id}] ${n.title}${n.url ? `  <${n.url}>` : "/"}`);
  if (n.children && (max === undefined || depth < max)) for (const c of n.children) treeLines(c, depth + 1, max, out);
  return out;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function html(n, d = 1) {
  const pad = "    ".repeat(d);
  if (n.url) return `${pad}<DT><A HREF="${esc(mask(n.url))}">${esc(n.title)}</A>\n`;
  return `${pad}<DT><H3>${esc(n.title)}</H3>\n${pad}<DL><p>\n${(n.children || []).map((c) => html(c, d + 1)).join("")}${pad}</DL><p>\n`;
}

// Same-URL groups in tree order; the first one is kept. Anything already in Trash is
// ignored, so a second dedupe never re-counts what the first one trashed.
function dupes(folder, trashId) {
  const seen = new Map();
  const groups = [];
  const walk = (n) => {
    if (n.id === trashId) return;
    if (n.url) {
      const g = seen.get(n.url);
      if (g) g.push(n);
      else seen.set(n.url, [n]);
    }
    for (const c of n.children || []) walk(c);
  };
  walk(folder);
  for (const g of seen.values()) if (g.length > 1) groups.push(g);
  return groups;
}

// ---------------------------------------------------------------- commands ----------
function parse(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json" || a === "--apply" || a === "--unmasked") opt[a.slice(2)] = true;
    else if (["--to", "--index", "--in", "--depth", "--format", "--root"].includes(a)) {
      if (argv[i + 1] === undefined) throw new UsageError(`${a} needs a value`);
      opt[a.slice(2)] = argv[++i];
    } else if (a.startsWith("--")) throw new UsageError(`unknown flag ${a}`);
    else pos.push(a);
  }
  return { cmd: pos.shift(), pos, opt };
}

async function main(argv) {
  const { cmd, pos, opt } = parse(argv);
  if (!cmd || cmd === "help" || cmd === "-h") {
    console.log(USAGE);
    return cmd ? 0 : 64;
  }
  const known = ["roots", "ls", "tree", "find", "mkdir", "add", "mv", "rm", "dedupe", "export", "mode", "doctor", "version", "config"];
  const out0 = (json, human, obj) => print(json ? JSON.stringify(obj, null, 2) : human);
  if (!known.includes(cmd)) throw new UsageError(`unknown command ${cmd}`);
  if (cmd === "version") {
    console.log(opt.json ? JSON.stringify({ version: VERSION }) : VERSION);
    return 0;
  }
  if (cmd === "doctor") return doctor(opt.json);
  if (cmd === "config") {
    const rows = config.leaves().map((l) => ({ key: l.key, value: CFG.values[l.key], source: CFG.sources[l.key] }));
    out0(opt.json, rows.map((r) => `${r.key}\t${JSON.stringify(r.value)}\t${r.source}`).join("\n"), { file: CONFIG_FILE, settings: rows, errors: CFG.errors });
    return CFG.errors.length ? 1 : 0;
  }
  // Feature-detect, not version-parse: the live backend needs the global WebSocket (Node 22+).
  // Fail fast with a usage exit instead of a stack trace deep inside a write.
  if (typeof WebSocket === "undefined") {
    console.error(
      `opera-bookmarks: this node (${process.execPath}, ${process.version}) has no global WebSocket; Node 22 or newer is required. Put a Node 22+ first on PATH, or run 'opera-bookmarks doctor' for details.`,
    );
    return 64;
  }
  if (WRITES.includes(cmd) && (cmd !== "dedupe" || opt.apply))
    audit = { verb: cmd === "dedupe" ? "dedupe --apply" : cmd, ids: cmd === "rm" || cmd === "mv" ? [...pos] : [], counts: {} };
  const be = await backend();
  try {
    const out = (human, json) => print(opt.json ? JSON.stringify(json, null, 2) : human);
    const tree = await be.tree();
    const byId = index(tree);
    const folderArg = pos[0] ?? opt.root;
    switch (cmd) {
      case "mode":
        out(`${be.mode}: ${be.why}`, { mode: be.mode, why: be.why });
        return 0;
      case "roots": {
        const rows = Object.entries(be.rootIds).map(([name, id]) => ({
          name,
          id,
          children: (byId.get(id)?.node.children || []).length,
        }));
        out(rows.map((r) => `${r.name}\t${r.id}\t${r.children}`).join("\n"), rows);
        return 0;
      }
      case "ls": {
        const f = resolveFolder(be, byId, folderArg);
        const path = [...byId.get(f.id).path, f.title];
        out(f.children.map((c) => line(c, path)).join("\n"), f.children);
        return 0;
      }
      case "tree": {
        const f = folderArg === undefined ? tree : resolveFolder(be, byId, folderArg);
        const max = opt.depth === undefined ? undefined : Number(opt.depth);
        const roots = f.id === "0" ? f.children : [f];
        out(roots.flatMap((r) => treeLines(r, 0, max, [])).join("\n"), f);
        return 0;
      }
      case "find": {
        if (!pos[0]) throw new UsageError("find needs <text>");
        const q = pos[0].toLowerCase();
        const scope = opt.in === undefined ? tree : resolveFolder(be, byId, opt.in);
        const hits = [...index(scope).values()].filter(
          ({ node }) => node.id !== scope.id && `${node.title}\n${node.url || ""}`.toLowerCase().includes(q),
        );
        out(hits.map(({ node }) => line(node, byId.get(node.id).path)).join("\n"), hits.map((h) => h.node));
        return hits.length ? 0 : 1;
      }
      case "export": {
        const f = folderArg === undefined ? tree : resolveFolder(be, byId, folderArg);
        if ((opt.format || "json") === "html") {
          process.stdout.write(
            `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${(f.id === "0" ? f.children : [f]).map((c) => html(c)).join("")}</DL><p>\n`,
          );
        } else print(JSON.stringify(f, null, 2));
        return 0;
      }
      case "dedupe": {
        const f = folderArg === undefined ? tree : resolveFolder(be, byId, folderArg);
        const trash = be.rootIds.trash;
        const groups = dupes(f, trash);
        const extras = groups.flatMap((g) => g.slice(1));
        const human = groups
          .map((g) => [`keep ${line(g[0], byId.get(g[0].id).path)}`, ...g.slice(1).map((n) => `  dup ${line(n, byId.get(n.id).path)}`)].join("\n"))
          .join("\n");
        if (!opt.apply) {
          out(`${human}\n${extras.length} duplicate(s) in ${groups.length} group(s); preview only, --apply moves them to Trash`, {
            groups,
            extras: extras.length,
          });
          return 0;
        }
        await be.write("for (const id of args[0]) await B('move', id, { parentId: args[1] }); return true;", [
          extras.map((n) => n.id),
          trash,
        ]);
        audit.ids = extras.map((n) => n.id);
        audit.counts = { moved: extras.length, groups: groups.length };
        out(`moved ${extras.length} duplicate(s) to Trash`, { moved: extras.map((n) => n.id) });
        return 0;
      }
      case "mkdir": {
        if (pos.length !== 2) throw new UsageError("mkdir needs <parent> <title>");
        const parent = resolveFolder(be, byId, pos[0]);
        const r = await be.write(
          `const kids = await B('getChildren', args[0]);
           const hit = kids.find((k) => !k.url && k.title === args[1]);
           if (hit) return { id: hit.id, created: false };
           const n = await B('create', { parentId: args[0], title: args[1] });
           return { id: n.id, created: true };`,
          [parent.id, pos[1]],
        );
        audit.ids = [String(r.id)];
        audit.counts = { created: r.created };
        out(`${r.id}\t${r.created ? "created" : "exists"}`, r);
        return 0;
      }
      case "add": {
        if (pos.length !== 3) throw new UsageError("add needs <parent> <title> <url>");
        const parent = resolveFolder(be, byId, pos[0]);
        const r = await be.write(
          `const kids = await B('getChildren', args[0]);
           const hit = kids.find((k) => k.url === args[2]);
           if (hit) return { id: hit.id, created: false };
           const n = await B('create', { parentId: args[0], title: args[1], url: args[2] });
           return { id: n.id, created: true };`,
          [parent.id, pos[1], pos[2]],
        );
        audit.ids = [String(r.id)];
        audit.counts = { created: r.created };
        out(`${r.id}\t${r.created ? "created" : "exists"}`, r);
        return 0;
      }
      case "mv": {
        if (!pos.length || opt.to === undefined) throw new UsageError("mv needs <id>... --to <folder>");
        const to = resolveFolder(be, byId, opt.to);
        for (const id of pos) {
          if (!byId.get(id)) throw new Error(`no such node: ${id}`);
          if (isRoot(be, id)) throw new Error(`refusing to move a root: ${id}`);
        }
        const index0 = opt.index === undefined ? undefined : Number(opt.index);
        await be.write(
          "for (const [i, id] of args[0].entries()) await B('move', id, args[2] === null ? { parentId: args[1] } : { parentId: args[1], index: args[2] + i }); return true;",
          [pos, to.id, index0 ?? null],
        );
        audit.counts = { moved: pos.length };
        out(`moved ${pos.length} node(s) to ${to.id}`, { moved: pos, to: to.id });
        return 0;
      }
      case "rm": {
        if (!pos.length) throw new UsageError("rm needs <id>...");
        for (const id of pos) {
          if (!byId.get(id)) throw new Error(`no such node: ${id}`);
          if (isRoot(be, id)) throw new Error(`refusing to remove a root: ${id}`);
        }
        await be.write("for (const id of args[0]) await B('move', id, { parentId: args[1] }); return true;", [
          pos,
          be.rootIds.trash,
        ]);
        audit.counts = { trashed: pos.length };
        out(`moved ${pos.length} node(s) to Trash`, { trashed: pos });
        return 0;
      }
    }
  } finally {
    await be.end();
  }
  return 0;
}

// ---------------------------------------------------------------- doctor ------------
// Read-only. One row per check: ok | warn | fail. Exit 1 on any fail.
async function doctor(json) {
  /** @type {{check: string, status: "ok"|"warn"|"fail", detail: string}[]} */
  const rows = [];
  const add = (check, status, detail) => rows.push({ check, status, detail });
  add("version", "ok", VERSION);
  add(
    "node",
    typeof WebSocket === "undefined" ? "fail" : "ok",
    `${process.execPath} ${process.version}${typeof WebSocket === "undefined" ? ": no global WebSocket, Node 22+ required" : ""}`,
  );
  add("config", CFG.errors.length ? "fail" : "ok", CFG.errors.length ? CFG.errors.join("; ") : `${existsSync(CONFIG_FILE) ? CONFIG_FILE : "defaults (no config.json)"}`);
  const allowRemote = CFG.values["cdp.allowRemote"];
  if (CFG.values["cdp.url"]) add("cdp.url", CDP_URL ? "ok" : "fail", CDP_URL ? `${CDP_URL.origin} (overrides cdp.bind and cdp.port)` : CDP_URL_ERR);
  add("cdp.bind", isLoopback(BIND) || allowRemote ? "ok" : "fail", `${BIND}${isLoopback(BIND) ? " (loopback)" : allowRemote ? " (allowRemote)" : " is not loopback; set cdp.allowRemote only on purpose"}`);
  // Listening, and on which interfaces: a TCP connect to every non-internal address of this
  // host. Reaching the port on any of them means it is bound beyond loopback (e.g. 0.0.0.0).
  // A hard timer settles every probe: a connect that emits nothing must not leave the promise
  // pending (Node then exits 0 with no output, measured on macOS with IPv6 addresses).
  const reach = (host) =>
    new Promise((res) => {
      const s = createConnection({ host, port: Number(PORT) });
      const t = setTimeout(() => done(false), 600);
      const done = (v) => (clearTimeout(t), s.destroy(), res(v));
      s.on("connect", () => done(true));
      s.on("error", () => done(false));
    });
  const listening = await reach(BIND === "localhost" ? "127.0.0.1" : BIND);
  const hosts = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && !a.internal && !/^fe80:/i.test(a.address)) // link-local needs a scope id
    .map((a) => a.address);
  const probes = await Promise.all(hosts.map(reach));
  const exposed = hosts.filter((_, i) => probes[i]);
  if (exposed.length) add("cdp.exposure", allowRemote ? "warn" : "fail", `port ${PORT} reachable on ${exposed.join(", ")}: Opera is bound beyond loopback (0.0.0.0?)`);
  else add("cdp.exposure", "ok", `port ${PORT} not reachable from any non-loopback interface`);
  const ep = listening ? await cdpEndpoint() : null;
  // The port is on demand on the fleet: closed is normal. The remedy names a lease through
  // `opera-cdp exec` when that helper is on PATH, else the exact launch flags.
  const remedy = liveRemedy("opera-bookmarks <verb> …");
  add(
    "cdp.live",
    ep && !ep.notOpera ? "ok" : "warn",
    ep && !ep.notOpera ? `Opera ${String(ep.Browser || "").replace(/^Opera\//, "")} on ${BIND}:${PORT}` : ep?.notOpera ? `${ep.browser || "a non-Opera browser"} on ${PORT}; writes refuse` : `nothing on ${BIND}:${PORT}; writes exit 3 until Opera runs with CDP: ${remedy}`,
  );
  let raw = null;
  try {
    raw = JSON.parse(readFileSync(join(PROFILE, "Bookmarks"), "utf8"));
    const { rootIds } = readFileModel();
    const missing = Object.keys(ROOTS).filter((r) => !rootIds[r]);
    add("roots", missing.length ? "fail" : "ok", missing.length ? `unresolved: ${missing.join(", ")}` : `${Object.keys(rootIds).length} roots by key`);
  } catch (e) {
    add("roots", "fail", `cannot read ${join(PROFILE, "Bookmarks")}: ${e.message}`);
  }
  // Sync signal (INFERRED, not measured against Opera's sync service): Chromium writes
  // `sync_metadata` into the Bookmarks file while bookmark sync is on.
  if (raw) add("sync", raw.sync_metadata ? "ok" : "warn", raw.sync_metadata ? "Bookmarks carries sync_metadata" : "no sync_metadata in Bookmarks: Opera sync may be off for bookmarks");
  const ap = CFG.values["audit.path"];
  if (CFG.values["audit.enable"]) {
    let dir = dirname(ap);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    let writable = true;
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      writable = false;
    }
    add("audit", writable ? "ok" : "fail", writable ? ap : `cannot write under ${dir}`);
  } else add("audit", "warn", "audit.enable is false: writes leave no trail");
  const fails = rows.filter((r) => r.status === "fail").length;
  console.log(json ? JSON.stringify({ ok: fails === 0, rows }, null, 2) : rows.map((r) => `${r.status.padEnd(4)}  ${r.check.padEnd(13)} ${r.detail}`).join("\n"));
  return fails ? 1 : 0;
}

// Exit only after stdout and stderr have drained. On a pipe Node writes asynchronously, and
// process.exit() drops whatever is still queued: a piped `export` was cut at the pipe buffer
// (65,536 bytes on macOS, measured with a slow reader, 8 of 8 runs). A zero-length write's
// callback fires after every earlier write on that stream has been flushed.
// A reader that stops early (`| head -c N`) closes the pipe: that is the reader's choice, not
// a failure, so EPIPE ends the process quietly with the exit code already decided.
for (const s of [process.stdout, process.stderr])
  s.on("error", (e) => {
    if (e.code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw e;
  });

function finish(code) {
  process.exitCode = code;
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

main(process.argv.slice(2)).then(
  (code) => {
    writeAudit(code ?? 0);
    finish(code ?? 0);
  },
  (e) => {
    // A CDP drop or stall is exit 1, never 3. Exit 3 means "Opera's CDP was not there, nothing
    // was changed": the skill re-runs it under an opera-cdp lease without a second thought.
    // A drop mid-write is a different state: the write may be partly applied. Every write is
    // idempotent (mkdir/add return what exists, mv/rm move to a fixed target, dedupe
    // recomputes), so re-running is safe, but it is a decision to make after a look, not a
    // reflex, so the message says so.
    const midWrite = e instanceof CdpError && audit;
    console.error(
      `opera-bookmarks: ${e.message}${midWrite ? ". The write may be partly applied; every write is idempotent, so check with ls and re-run it" : ""}`,
    );
    if (e instanceof UsageError) console.error(USAGE);
    const code = e instanceof UsageError ? 64 : e instanceof NeedsLive ? 3 : 1;
    writeAudit(code);
    finish(code);
  },
);
