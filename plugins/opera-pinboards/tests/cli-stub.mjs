// opera-pinboards: every verb against a stub Pinboards API. $1 = the binary under test.
//
// The stub is a real HTTP server on 127.0.0.1 that models the API calls the CLI makes
// (GET/POST/PATCH/DELETE /boards, POST/PATCH /items, DELETE /items/<id>, POST /images/<id>,
// the presigned S3 POST) with the semantics measured on the real service: PATCH /items
// REPLACES an item (an omitted `title` deletes the headline), the theme is a JSON string,
// and every write needs the right Bearer. Board discovery runs through a stub opera-bookmarks
// (fixtures/bookmarks-stub.mjs), thumbnail conversion through a stub sips.
//
// After EVERY run: no token appears in stdout or stderr; at the end, none in the backups or
// the audit log either. Synthetic data only (*.example.invalid). Node 22+, no dependencies.
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { attachCdp } from "./fixtures/cdp-stub.mjs";

const bin = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
let fail = 0;
let n = 0;
const ok = (/** @type {string} */ m) => (n++, console.log(`ok   ${m}`));
const no = (/** @type {string} */ m) => (n++, fail++, console.error(`FAIL ${m}`));
const check = (/** @type {boolean} */ c, /** @type {string} */ m) => (c ? ok(m) : no(m));

// ---------------------------------------------------------------- tokens ---------------
// JWT-shaped like the real board tokens, plus distinct literal markers to search for.
const jwt = (/** @type {string} */ tag) => `eyJhbGciOiJIUzI1NiJ9.eyJ${tag}xxxxxxxx.sig${tag}SECRETxxxx`;
const USER = jwt("USER");
const TOK = { a: jwt("BOARDA"), b: jwt("BOARDB"), c: jwt("BOARDC") };
const SECRET_MARKS = () => [USER, ...Object.values(TOK), jwt("STALE"), ...created.map((c) => c.token)];
/** @type {{id: string, token: string}[]} */
const created = [];

// ---------------------------------------------------------------- the model -----------
/** @type {Map<string, {token: string, details: any, items: any[], next: number, ignoreTheme?: boolean, ignoreImg?: boolean, ignorePos?: boolean}>} */
const boards = new Map();
function reset() {
  boards.clear();
  boards.set("aaaa-1111", {
    token: TOK.a,
    next: 10,
    details: { id: "aaaa-1111", name: "Alpha board", product: "desktop", theme: JSON.stringify({ layout: "DEFAULT", color: "GX", background: null }), img: {} },
    items: [
      { id: "1", pos: { x: 0, y: 1 }, link: { href: "https://one.example.invalid/", title: "one.example.invalid" } },
      { id: "2", pos: { x: 1, y: 1 }, link: { href: "https://two.example.invalid/", title: "two" }, img: { src: "images/2.jpg" } },
      { id: "3", pos: { x: 2, y: 1 }, title: { v: "Headline three" }, link: { href: "https://three.example.invalid/", title: "three.example.invalid" } },
      { id: "4", pos: { x: 3, y: 1 }, title: { v: "A note with no link" } },
    ],
  });
  boards.set("bbbb-2222", {
    token: TOK.b,
    next: 10,
    details: { id: "bbbb-2222", name: "Beta board", product: "desktop", theme: { layout: "DENSE", color: "DEFAULT", background: null }, img: {} },
    items: [{ id: "1", pos: { x: 0, y: 2 }, title: { v: "B headline" }, link: { href: "https://b.example.invalid/", title: "b" } }],
  });
  // Pins whose own data LOOKS like a secret: data paths must keep them byte for byte.
  boards.set("cccc-3333", {
    token: TOK.c,
    next: 10,
    details: { id: "cccc-3333", name: "Gamma lookalikes", product: "desktop", theme: JSON.stringify({ layout: "DEFAULT", color: "DEFAULT", background: null }), img: {} },
    items: LOOKALIKES.map((l, k) => ({ id: String(k + 1), pos: { x: k, y: 1 }, link: l })),
  });
}
const LOOKALIKES = [
  { href: "https://code.example.invalid/edit/main/README.md", title: "an edit link" },
  { href: "https://jwt.example.invalid/?t=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2lnbmF0dXJl", title: "a JWT in a query string" },
  { href: "https://auth.example.invalid/", title: "Bearer tokens explained" },
];
/** Requests the stub saw, for asserting what was (not) sent. */
/** @type {{method: string, path: string, auth: string, body: any}[]} */
let log = [];
/** One-shot injected failures: "METHOD /path-prefix" -> {status, body}. */
/** @type {Map<string, {status: number, body: string}>} */
const failNext = new Map();
let s3Auth = "unset";
let s3Body = Buffer.alloc(0);

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
/**
 * An image header with a real pixel size: PNG (IHDR) or JPEG (APP0, optional APP1 padding of
 * `pad` bytes — EXIF pushes the SOF marker that far in —, then SOF0). Enough for every size
 * reader in the CLI; never decoded.
 * @param {number} w @param {number} h @param {"png" | "jpeg"} kind @param {number} [pad]
 */
function sized(w, h, kind, pad = 0) {
  if (kind === "png") {
    const b = Buffer.alloc(40);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "latin1");
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  }
  /** @type {Buffer[]} */
  const parts = [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])];
  for (let left = pad; left > 0; left -= 60000) {
    const n = Math.min(60000, left);
    const seg = Buffer.alloc(4 + n);
    seg.writeUInt16BE(0xffe1, 0);
    seg.writeUInt16BE(n + 2, 2);
    parts.push(seg);
  }
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  sof.writeUInt16BE(h, 5);
  sof.writeUInt16BE(w, 7);
  return Buffer.concat([...parts, sof, Buffer.from([0xff, 0xd9])]);
}

const boardByToken = (/** @type {string} */ auth) => [...boards.values()].find((b) => `Bearer ${b.token}` === auth);
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url || "/", "http://x");
    const path = url.pathname;
    const auth = String(req.headers.authorization || "");
    let body = null;
    try {
      body = raw.length && /json/.test(String(req.headers["content-type"])) ? JSON.parse(raw.toString()) : null;
    } catch {
      /* not JSON */
    }
    log.push({ method: req.method || "", path, auth, body });
    const send = (/** @type {number} */ status, /** @type {unknown} */ obj, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(Buffer.isBuffer(obj) ? obj : obj === undefined ? "" : JSON.stringify(obj));
    };
    for (const [k, v] of failNext)
      if (`${req.method} ${path}`.startsWith(k)) {
        failNext.delete(k);
        return send(v.status, v.body, "text/plain");
      }
    // thumbnails
    if (path === "/thumb.jpg") return send(200, JPEG, "image/jpeg");
    if (path === "/thumb.png") return send(200, PNG, "image/png");
    if (path === "/thumb.webp") return send(200, WEBP, "image/webp");
    if (path === "/needs-referer.jpg") return req.headers.referer ? send(200, JPEG, "image/jpeg") : send(403, "no referer", "text/plain");
    // /px/<w>x<h>.<png|jpg>: an image of that real size (rethumb candidates)
    const px = path.match(/^\/px\/(\d+)x(\d+)\.(png|jpg)$/);
    if (px) return send(200, sized(Number(px[1]), Number(px[2]), px[3] === "png" ? "png" : "jpeg"), px[3] === "png" ? "image/png" : "image/jpeg");
    if (path === "/s3" && req.method === "POST") {
      s3Auth = auth;
      s3Body = raw;
      // keep the uploaded file under its Key, so the image host serves exactly those bytes
      const key = (raw.toString("latin1").match(/name="Key"\r\n\r\n([^\r]+)/) || [])[1];
      const fi = raw.indexOf(Buffer.from('name="file"'));
      if (key && fi >= 0) {
        const start = raw.indexOf(Buffer.from("\r\n\r\n"), fi) + 4;
        const end = raw.lastIndexOf(Buffer.from("\r\n--"));
        stored.set(key, raw.subarray(start, end));
      }
      return send(204, undefined);
    }
    // the image host (api.images)
    if (path.startsWith("/img/")) {
      const k = decodeURIComponent(path.slice(5));
      const stale = staleServes.get(k);
      if (stale && stale.left > 0) return stale.left--, send(200, stale.bytes, "image/png");
      const f = stored.get(k);
      return f ? send(200, f, "image/png") : send(404, "no such image", "text/plain");
    }
    // CDP discovery, for create's pre-check and thumbs refresh
    if (path === "/json/version") return send(200, { Browser: "Opera/141.0", "User-Agent": "Mozilla/5.0 OPR/141.0", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/x` });
    const m = path.match(/^\/v1(\/.*)$/);
    if (!m) return send(404, { error: "no route" });
    const p = m[1];
    let g;
    if (req.method === "GET" && (g = p.match(/^\/boards\/([^/]+)$/))) {
      const b = boards.get(decodeURIComponent(g[1]));
      return b ? send(200, { details: b.details, items: b.items }) : send(404, { error: "no board" });
    }
    if (req.method === "POST" && p === "/boards") {
      if (auth !== `Bearer ${USER}`) return send(401, { error: "unauthorized" });
      const id = `new-${created.length + 1}`;
      const token = jwt(`NEW${created.length + 1}`);
      created.push({ id, token });
      boards.set(id, { token, next: 1, details: { id, name: body.name, product: body.product, theme: JSON.stringify({ layout: "DEFAULT", color: "DEFAULT", background: null }), img: {} }, items: [] });
      return send(200, { id, token });
    }
    const b = boardByToken(auth);
    if (!b) return send(401, { error: `unauthorized: ${auth}` }); // echoes the header, as a hostile server might
    if (req.method === "PATCH" && p === "/boards") {
      if (body.theme !== undefined && typeof body.theme !== "string") return send(400, { error: "theme must be a string" });
      if (!b.ignoreTheme && body.theme) b.details.theme = body.theme;
      if (!b.ignoreImg && body.img) b.details.img = { ...b.details.img, ...body.img };
      return send(200, {});
    }
    if (req.method === "DELETE" && p === "/boards") {
      boards.delete(b.details.id);
      return send(200, {});
    }
    if (req.method === "POST" && p === "/items") {
      const ids = body.items.map((/** @type {any} */ it) => {
        const id = String(b.next++);
        b.items.push({ ...it, id });
        return id;
      });
      return send(200, { ids });
    }
    if (req.method === "PATCH" && p === "/items") {
      for (const it of body.items) {
        const i = b.items.findIndex((x) => x.id === String(it.id));
        if (i < 0) return send(404, { error: "no item" });
        b.items[i] = { ...it, ...(b.ignorePos ? { pos: b.items[i].pos } : {}) }; // REPLACE: an omitted title deletes the headline
      }
      return send(200, {});
    }
    if (req.method === "DELETE" && (g = p.match(/^\/items\/([^/]+)$/))) {
      const before = b.items.length;
      b.items = b.items.filter((x) => x.id !== g[1]);
      return before === b.items.length ? send(404, { error: "no item" }) : send(200, {});
    }
    if (req.method === "POST" && p === "/images") {
      if (body.type !== "thumb" || !["jpeg", "png"].includes(body.extension)) return send(400, { error: "bad image request" });
      return send(200, { url: `http://127.0.0.1:${port}/s3`, fields: { Key: `thumbs/${b.details.id}.${body.extension}`, Policy: "p" }, maxContentSize: 1_000_000, expiresAt: Date.now() + 60000 });
    }
    if (req.method === "POST" && (g = p.match(/^\/images\/([^/]+)$/))) {
      if (!["jpeg", "png"].includes(body.extension)) return send(400, { error: "bad extension" });
      return send(200, { url: `http://127.0.0.1:${port}/s3`, fields: { Key: `images/${g[1]}.${body.extension}`, Policy: "p" }, maxContentSize: 1_000_000, expiresAt: Date.now() + 60000 });
    }
    return send(404, { error: "no route" });
  });
});
/** @type {Map<string, Buffer>} bytes the image host serves, by key */
const stored = new Map();
/** @type {Map<string, {bytes: Buffer, left: number}>} a key served stale for `left` more reads */
const staleServes = new Map();
/** @type {import("./fixtures/cdp-stub.mjs").Scene} */
let scene = { states: [], snap: [], distinct: 40 };
const cdpStub = attachCdp(server, () => scene);
await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
const port = /** @type {any} */ (server.address()).port;
const BASE = `http://127.0.0.1:${port}`;

// ---------------------------------------------------------------- the CLI -------------
const tmp = mkdtempSync(join(tmpdir(), "opb-test-"));
const stateFile = join(tmp, "bookmarks.json");
const APP = "https://app.example.invalid";
function resetBookmarks(mode = "live") {
  writeFileSync(
    stateFile,
    JSON.stringify({
      mode,
      nodes: [
        { id: "301", parentId: "7", title: "Alpha board", url: `${APP}/edit/aaaa-1111/${TOK.a}` },
        { id: "302", parentId: "7", title: "Beta board", url: `${APP}/edit/bbbb-2222/${TOK.b}` },
        { id: "304", parentId: "7", title: "Gamma lookalikes", url: `${APP}/edit/cccc-3333/${TOK.c}` },
        { id: "303", parentId: "7", title: "Somewhere else", url: "https://elsewhere.example.invalid/" },
      ],
    }),
  );
}
const stub = join(here, "fixtures", "bookmarks-stub.mjs");
const conv = join(here, "fixtures", "convert-stub.mjs");
chmodSync(stub, 0o755);
chmodSync(conv, 0o755);
const BK = join(tmp, "state", "backups");
const AUDIT = join(tmp, "state", "audit.jsonl");
const env = {
  PATH: process.env.PATH,
  HOME: join(tmp, "home"),
  XDG_CONFIG_HOME: join(tmp, "config"),
  XDG_STATE_HOME: join(tmp, "state"),
  OPERA_PINBOARDS_NODE: process.execPath,
  OPERA_PINBOARDS_API: `${BASE}/v1`,
  OPERA_PINBOARDS_APP: APP,
  OPERA_PINBOARDS_BOOKMARKS_CLI: stub,
  OPERA_PINBOARDS_CONVERT: conv,
  OPERA_PINBOARDS_BACKUP_DIR: BK,
  OPERA_PINBOARDS_AUDIT_PATH: AUDIT,
  OPERA_PINBOARDS_HTTP_TIMEOUT_MS: "5000",
  OPERA_CDP_URL: BASE,
  OPERA_PINBOARDS_IMAGES: `${BASE}/img`,
  OPERA_PINBOARDS_THUMB_SETTLE_MS: "30",
  OPERA_PINBOARDS_THUMB_WAIT_MS: "3000",
  OPERA_PINBOARDS_USER_TOKEN: USER,
  STUB_BOOKMARKS_STATE: stateFile,
};

/** @param {string[]} args @param {Record<string, string>} [extra] */
function run(args, extra = {}) {
  return new Promise((resolve) => {
    const c = spawn(bin, args, { env: { ...env, ...extra } });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (code) => {
      const leaked = SECRET_MARKS().filter((t) => stdout.includes(t) || stderr.includes(t));
      // Literal tokens anywhere; any token SHAPE only on stderr (stdout may carry pin data
      // that merely looks like one: the lookalikes board).
      if (leaked.length || /eyJ[A-Za-z0-9_-]{4,}\.eyJ/.test(stderr)) no(`token printed by \`${args.join(" ")}\``);
      resolve({ code, stdout, stderr, json: (() => { try { return JSON.parse(stdout); } catch { return null; } })() });
    });
  });
}
const backups = () => (existsSync(BK) ? readdirSync(BK) : []);
const alphaBackups = () => backups().filter((f) => f.includes("aaaa-1111")).length;
const items = (/** @type {string} */ id) => /** @type {any} */ (boards.get(id)).items;

// ---------------------------------------------------------------- cases ---------------
reset();
resetBookmarks();
let r;
/** @type {any} */
let st;

r = await run([]);
check(r.code === 64 && /usage:/.test(r.stdout), "no command: usage, exit 64");
r = await run(["ls", "--bogus"]);
check(r.code === 64, "unknown flag: exit 64");
r = await run(["version"]);
check(r.code === 0 && /^\d+\.\d+\.\d+\n$/.test(r.stdout), "version");
r = await run(["config", "--json"]);
check(r.code === 0 && r.json?.settings?.some((/** @type {any} */ s) => s.key === "api.base" && s.source.startsWith("env")), "config: api.base from env");

// reads
r = await run(["boards", "--json"]);
check(r.code === 0 && r.json?.length === 3 && r.json[0].pins === 4 && r.json[1].layout === "dense", "boards: the boards from the pinboard root, pins and layout (string and object theme)");
check(!JSON.stringify(r.json).includes("token"), "boards --json carries no token field");
r = await run(["ls", "Alpha board", "--json"]);
check(r.code === 0 && r.json?.map((/** @type {any} */ i) => i.id).join() === "1,2,3,4", "ls by name, reading order");
r = await run(["ls", "alpha BOARD"]);
check(r.code === 0 && r.stdout.split("\n")[0].startsWith("1\t1.0\thttps://one.example.invalid/"), "ls by case-insensitive name, text form");
r = await run(["ls", "nope"]);
check(r.code === 1 && /no such board/.test(r.stderr), "ls of an unknown board: exit 1");
r = await run(["export", "bbbb-2222"]);
check(r.code === 0 && r.json?.board?.id === "bbbb-2222" && r.json.items.length === 1, "export by id: JSON to stdout");
r = await run(["export", "cccc-3333"]);
check(r.code === 0 && JSON.stringify(r.json?.items?.map((/** @type {any} */ i) => i.link)) === JSON.stringify(LOOKALIKES), "export keeps secret-LOOKING pin data byte for byte (edit path, JWT query, 'Bearer' title)");
r = await run(["ls", "cccc-3333"]);
check(r.code === 0 && LOOKALIKES.every((l) => r.stdout.includes(l.href) && r.stdout.includes(l.title)), "ls text keeps them too");
r = await run(["layout", "cccc-3333", "dense", "--json"]);
const gammaBk = backups().map((f) => join(BK, f)).find((f) => f.includes("cccc-3333"));
check(r.code === 0 && Boolean(gammaBk) && JSON.stringify(JSON.parse(readFileSync(/** @type {string} */ (gammaBk), "utf8")).items.map((/** @type {any} */ i) => i.link)) === JSON.stringify(LOOKALIKES), "a backup keeps them byte for byte");
r = await run(["restore", /** @type {string} */ (gammaBk), "--json"]);
check(r.code === 0 && r.json?.update === 0 && r.json.recreate === 0, "restore of that backup: nothing to update (no <redacted> written over good data)");

// add: organic shape, idempotent, backup + audit
r = await run(["add", "Alpha board", "https://new.example.invalid/page", "--title", "New page", "--json"]);
let it = items("aaaa-1111").find((/** @type {any} */ i) => i.link?.href === "https://new.example.invalid/page");
check(r.code === 0 && r.json?.created === true && it && !("title" in it) && it.link.title === "New page", "add: organic pin (no headline, page title in link.title)");
check(it?.pos?.y === 1 && it?.pos?.x === 4, "add: appended at the end of the first section");
check(alphaBackups() === 1, "add: one backup taken first");
const bkFile = join(BK, /** @type {string} */ (backups().find((f) => f.includes("aaaa-1111"))));
check((statSync(bkFile).mode & 0o777) === 0o600 && (statSync(BK).mode & 0o777) === 0o700, "backup is 0600 in a 0700 dir");
r = await run(["add", "Alpha board", "https://new.example.invalid/page", "--json"]);
check(r.code === 0 && r.json?.created === false && alphaBackups() === 1, "add again: exists, no write, no backup");
r = await run(["add", "Alpha board", "https://host-only.example.invalid/x"]);
it = items("aaaa-1111").find((/** @type {any} */ i) => i.link?.href === "https://host-only.example.invalid/x");
check(r.code === 0 && it?.link?.title === "host-only.example.invalid", "add without --title: link.title is the host");

// thumbnails
r = await run(["add", "Alpha board", "https://one.example.invalid/", "--thumb", `${BASE}/thumb.jpg`, "--json"]);
it = items("aaaa-1111").find((/** @type {any} */ i) => i.id === "1");
check(r.code === 0 && r.json?.created === false && it?.img?.src === "images/1.jpeg" && !("title" in it), "add --thumb on an existing pin without one: uploaded, item patched whole");
check(s3Auth === "", "the S3 upload carries no Authorization header");
check(s3Body.includes(Buffer.from('name="Policy"')) && s3Body.includes(JPEG), "the S3 form carries the presigned fields and the JPEG");
r = await run(["add", "Alpha board", "https://webp.example.invalid/", "--thumb", `${BASE}/thumb.webp`, "--json"]);
it = items("aaaa-1111").find((/** @type {any} */ i) => i.link?.href === "https://webp.example.invalid/");
check(r.code === 0 && r.json?.thumb === true && it?.img?.src?.endsWith(".jpeg"), "add --thumb WebP: converted to JPEG (by magic bytes) and uploaded");
r = await run(["add", "Alpha board", "https://png.example.invalid/", "--thumb", `${BASE}/thumb.png`, "--json"]);
it = items("aaaa-1111").find((/** @type {any} */ i) => i.link?.href === "https://png.example.invalid/");
check(r.code === 0 && it?.img?.src?.endsWith(".png"), "add --thumb PNG: uploaded as PNG");
r = await run(["add", "Alpha board", "https://webp2.example.invalid/", "--thumb", `${BASE}/thumb.webp`], { OPERA_PINBOARDS_CONVERT: "none" });
it = items("aaaa-1111").find((/** @type {any} */ i) => i.link?.href === "https://webp2.example.invalid/");
check(r.code === 1 && /thumbs\.convert is none/.test(r.stderr) && it && !it.img, "add --thumb WebP with no converter: pin kept, exit 1, clear reason");
r = await run(["add", "Alpha board", "https://webp2.example.invalid/", "--thumb", `${BASE}/thumb.jpg`]);
it = items("aaaa-1111").find((/** @type {any} */ i) => i.link?.href === "https://webp2.example.invalid/");
check(r.code === 0 && it?.img?.src && items("aaaa-1111").filter((/** @type {any} */ i) => i.link?.href === "https://webp2.example.invalid/").length === 1, "re-running add retries only the thumbnail");
r = await run(["add", "Alpha board", "https://ref.example.invalid/", "--thumb", `${BASE}/needs-referer.jpg`]);
check(r.code === 1 && /HTTP 403/.test(r.stderr), "a thumbnail host that needs a Referer: 403 without it");
r = await run(["add", "Alpha board", "https://ref.example.invalid/", "--thumb", `${BASE}/needs-referer.jpg`, "--referer", "https://ref.example.invalid/"]);
check(r.code === 0, "--referer is sent");

// rm + restore
const before = items("aaaa-1111").map((/** @type {any} */ i) => i.id);
r = await run(["rm", "Alpha board", "2", "999"]);
check(r.code === 1 && /not on this board: 999/.test(r.stderr) && items("aaaa-1111").length === before.length, "rm with an unknown id: refuses, deletes nothing");
const nBk = backups().length;
r = await run(["rm", "Alpha board", "1", "2", "--json"]);
check(r.code === 0 && r.json?.deleted?.join() === "1,2" && !items("aaaa-1111").some((/** @type {any} */ i) => ["1", "2"].includes(i.id)), "rm: two pins deleted");
check(backups().length === nBk + 1 && r.json.backup && existsSync(r.json.backup), "rm: backup first, path reported");
const rmBackup = r.json.backup;
r = await run(["restore", rmBackup, "--json"]);
check(r.code === 0 && r.json?.recreate === 2 && r.json.applied === false && items("aaaa-1111").length === before.length - 2, "restore: preview only by default");
r = await run(["restore", rmBackup, "--apply", "--json"]);
const back = items("aaaa-1111").filter((/** @type {any} */ i) => ["https://one.example.invalid/", "https://two.example.invalid/"].includes(i.link?.href));
check(r.code === 0 && r.json?.applied && back.length === 2 && back.every((/** @type {any} */ i) => i.img?.src), "restore --apply: deleted pins back (new ids) with their img.src keys");
r = await run(["restore", rmBackup, "--apply", "--json"]);
check(r.code === 0 && r.json?.recreate === 0, "restore is idempotent by content: a second run recreates nothing new");
r = await run(["restore", join(tmp, "nope.json")]);
check(r.code === 1, "restore of a missing file: exit 1");

// normalize
r = await run(["normalize", "Alpha board", "--json"]);
check(r.code === 0 && r.json?.[0]?.headlines === 1 && r.json[0].skipped === 1 && items("aaaa-1111").find((/** @type {any} */ i) => i.id === "3")?.title, "normalize: preview counts (headline-only pin skipped), no write");
r = await run(["normalize", "--all", "--json"]);
check(r.code === 0 && r.json?.length === 3 && r.json[1].headlines === 1, "normalize --all: preview over every board");
// A stale board bookmark (its board deleted) FIRST: the others are still normalised.
st = JSON.parse(readFileSync(stateFile, "utf8"));
st.nodes.unshift({ id: "300", parentId: "7", title: "Stale", url: `${APP}/edit/dddd-gone/${jwt("STALE")}` });
writeFileSync(stateFile, JSON.stringify(st));
r = await run(["normalize", "--all", "--apply", "--json"]);
resetBookmarks();
const i3 = items("aaaa-1111").find((/** @type {any} */ i) => i.id === "3");
const i4 = items("aaaa-1111").find((/** @type {any} */ i) => i.id === "4");
check(r.code === 1 && r.json?.[0]?.error && /HTTP 404/.test(r.json[0].error), "normalize --all with a stale board: that row fails, exit 1");
check(i3 && !i3.title && i3.link.title === "Headline three" && i4?.title?.v, "normalize --apply: headline moved to link.title, a pin with no link keeps its text");
check(!items("bbbb-2222")[0].title && items("bbbb-2222")[0].link.title === "B headline", "normalize --apply --all: the other board too");

// layout
r = await run(["layout", "Alpha board", "dense", "--json"]);
const th = JSON.parse(/** @type {any} */ (boards.get("aaaa-1111")).details.theme);
check(r.code === 0 && r.json?.verified && th.layout === "DENSE" && th.color === "GX", "layout: verified on a fresh GET; color kept");
r = await run(["layout", "Alpha board", "dense", "--json"]);
check(r.code === 0 && r.json?.changed === false, "layout again: unchanged, no write");
/** @type {any} */ (boards.get("bbbb-2222")).ignoreTheme = true;
r = await run(["layout", "Beta board", "spacious"]);
check(r.code === 1 && /fresh GET still says dense/.test(r.stderr), "layout the service drops: exit 1");
r = await run(["layout", "Alpha board", "huge"]);
check(r.code === 64, "layout with an unknown value: exit 64");

// create
r = await run(["create", "Alpha board", "--json"]);
check(r.code === 0 && r.json?.created === false && !log.some((l) => l.method === "POST" && l.path === "/v1/boards"), "create an existing name: exists, no POST");
r = await run(["create", "Gamma board", "--json"]);
st = JSON.parse(readFileSync(stateFile, "utf8"));
check(r.code === 0 && r.json?.created && st.nodes.some((/** @type {any} */ x) => x.title === "Gamma board" && x.url === `${APP}/edit/new-1/${created[0].token}`), "create: board + its sidebar bookmark (edit URL with the board token)");
r = await run(["boards", "--json"]);
check(r.json?.some((/** @type {any} */ b) => b.name === "Gamma board"), "create: the new board lists");
resetBookmarks("file");
log = [];
r = await run(["create", "Delta board"]);
check(r.code === 3 && !log.some((l) => l.path === "/v1/boards"), "create without live Opera: exit 3 before any POST");
resetBookmarks("live");
st = JSON.parse(readFileSync(stateFile, "utf8"));
st.failAdd = true;
writeFileSync(stateFile, JSON.stringify(st));
r = await run(["create", "Delta board"]);
check(r.code === 1 && /deleted again/.test(r.stderr) && !boards.has("new-2"), "create whose bookmark fails: the new board is deleted again");
resetBookmarks("live");

// errors are redacted
failNext.set("PATCH /v1/items", { status: 500, body: `internal error for Bearer ${TOK.a} on ${APP}/edit/aaaa-1111/${TOK.a}` });
r = await run(["add", "Alpha board", "https://err.example.invalid/", "--thumb", `${BASE}/thumb.jpg`]);
check(r.code === 1 && /HTTP 500/.test(r.stderr) && /<redacted>/.test(r.stderr), "a 500 echoing the token: exit 1, token redacted");
r = await run(["rm", "Alpha board", "3"], { OPERA_PINBOARDS_API: `${BASE}/v1-wrong` });
check(r.code === 1 && /HTTP 404/.test(r.stderr), "a 404 from the API: exit 1");
r = await run(["ls", "Alpha board"], { OPERA_PINBOARDS_API: "http://127.0.0.1:9/v1" });
check(r.code === 1 && /ECONNREFUSED|fetch failed/.test(r.stderr), "API unreachable: exit 1");
r = await run(["boards"], { OPERA_PINBOARDS_BOOKMARKS_CLI: join(tmp, "no-such-cli") });
check(r.code === 1 && /cannot run .* \(bookmarks\.cli\)/.test(r.stderr), "opera-bookmarks missing: exit 1, names the setting");

// thumbs refresh: Opera's snapshot of the edit page in a background target, then the API
const png = (/** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ tag) => {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[39] = tag;
  return b;
};
const dataUrl = (/** @type {Buffer} */ b) => `data:image/png;base64,${b.toString("base64")}`;
const sha = (/** @type {Buffer} */ b) => createHash("sha256").update(b).digest("hex");
const OLD = png(320, 200, 1);
const NEW = png(1280, 800, 2);
const LOADING = { ready: "loading", n: 0, loaded: 0, pending: 0, broken: 0, marker: true, edit: true, snap: true };
const PARTIAL = { ready: "complete", n: 3, loaded: 1, pending: 1, broken: 1, marker: true, edit: true, snap: true };
const READY = { ready: "complete", n: 3, loaded: 3, pending: 0, broken: 0, marker: true, edit: true, snap: true };
const beta = /** @type {any} */ (boards.get("bbbb-2222"));
stored.set("thumbs/old-beta.png", OLD);
beta.details.img = { thumb: "thumbs/old-beta.png" };
// The capture is a CDP call (Page.captureScreenshot), listed here as the "snap" step.
const steps = () =>
  cdpStub.calls
    .filter((c) => c.method === "Runtime.evaluate" || c.method === "Page.captureScreenshot")
    .map((c) => (c.method === "Page.captureScreenshot" ? "snap" : (String(c.params.expression).match(/^\/\*opb:(\w+)\*\//) || [])[1]));
const shotClip = () => cdpStub.calls.filter((c) => c.method === "Page.captureScreenshot").at(-1)?.params?.clip;
const leakFree = (/** @type {any} */ x) => !`${x.stdout}${x.stderr}`.includes(`${APP}/edit/`);

r = await run(["thumbs", "refresh", "Beta board"], { OPERA_CDP_URL: "http://127.0.0.1:9" });
check(r.code === 3 && /opera-cdp exec|remote-debugging-port/.test(r.stderr) && cdpStub.calls.length === 0, "thumbs refresh without live Opera: exit 3, no target");
r = await run(["thumbs", "refresh"]);
check(r.code === 64, "thumbs refresh with no board: usage");

cdpStub.calls.length = 0;
scene = { states: [LOADING, PARTIAL, READY], snap: [dataUrl(NEW)], distinct: 40 };
let posts = log.length;
r = await run(["thumbs", "refresh", "Beta board", "--json"]);
let row = r.json?.[0];
check(r.code === 0 && row?.before?.sha256 === sha(OLD) && row.captured?.sha256 === sha(NEW) && row.captured.w === 1280 && row.captured.h === 800 && !row.applied, "preview: hash before and of the capture, sizes read from the image");
check(!log.slice(posts).some((l) => l.method !== "GET"), "preview: no write to the API");
const ct = cdpStub.calls.find((c) => c.method === "Target.createTarget");
check(ct?.params?.background === true && String(ct.params.url).startsWith(`${APP}/edit/bbbb-2222/`) && !cdpStub.calls.some((c) => /activate|bringToFront/i.test(c.method)), "the board opens in a BACKGROUND target at its edit URL; nothing is activated");
check(!steps().includes("scroll") && steps().filter((s) => s === "state").length >= 5 && /getBoundingClientRect/.test(String(cdpStub.calls.find((c) => c.method === "Runtime.evaluate")?.params.expression)), "waits until every image IN VIEW is loaded, stable for 3 readings; never scrolls");
const seq = steps().filter((x) => x !== "where");
const navAt = cdpStub.calls.findIndex((c) => c.method === "Page.navigate");
const clearAt = cdpStub.calls.findIndex((c) => String(c.params?.expression).startsWith("/*opb:clear*/"));
check(seq.slice(-3).join() === "snap,analyse,clear" && String(cdpStub.calls[clearAt]?.params.expression).includes("thumb.bbbb-2222"), "captures, measures, then clears the app's own thumb.<id> cache");
check(navAt >= 0 && navAt < clearAt && cdpStub.calls[navAt].params.url === `${APP}/robots.txt`, "the tab LEAVES the app (same-origin robots.txt) before the clear, so the app cannot queue its own capture again");
check(cdpStub.open.size === 0 && cdpStub.calls.some((c) => c.method === "Target.closeTarget"), "its own target is closed");
check(leakFree(r) && !/eyJ/.test(r.stdout), "no edit URL or token printed");
{
  const c = shotClip();
  check(c && c.x === 0 && c.y === 0 && c.width === 1452 && Math.abs(c.height - (1452 * 341) / 582) < 1e-6 && Math.abs(c.width * c.scale * 2 - 964) < 1e-6 && !row.hidden, "the full width, top-anchored 582:341, scaled to 964 px wide at DPR 2; no crop; nothing hidden by default");
  check(row.captured.bytes === NEW.length && row.topRow?.mean === 200 && row.viewport?.dpr === 2, "the row carries the bytes, the top-row luminance and the viewport");
  check(seq.indexOf("layout") >= 0 && seq.indexOf("layout") < seq.indexOf("snap"), "the layout is read before the capture");
  check(!steps().includes("hide"), "thumbs.hide unset: no style added to the page");
}

// --apply: the app's own writes (POST /images {type:"thumb"}, PATCH /boards {img:{thumb}}),
// then Opera's local record in a background app tab. The image host serves the old bytes for
// the first reads of the key (as a fixed key behind a cache would).
/** @type {any} */
let localArgs = null;
cdpStub.calls.length = 0;
staleServes.set("thumbs/bbbb-2222.png", { bytes: OLD, left: 2 });
scene = { states: [READY], snap: [dataUrl(NEW)], distinct: 40, onLocal: (x) => (localArgs = x) };
posts = log.length;
const bk0 = backups().length;
r = await run(["thumbs", "refresh", "Beta board", "--apply", "--json"]);
row = r.json?.[0];
const writes = log.slice(posts).filter((l) => l.method !== "GET");
const thumbPost = writes.find((l) => l.method === "POST" && l.path === "/v1/images");
const patch = writes.find((l) => l.method === "PATCH" && l.path === "/v1/boards");
check(r.code === 0 && thumbPost?.body?.type === "thumb" && thumbPost.body.extension === "png" && /^Bearer /.test(thumbPost.auth), "--apply: POST /images {type: thumb} with the board token");
check(Object.keys(patch?.body || {}).join() === "img" && patch.body.img.thumb === "thumbs/bbbb-2222.png" && beta.details.img.thumb === patch.body.img.thumb, "--apply: PATCH /boards {img: {thumb: <key>}} only");
check(writes.length === 3 && writes.indexOf(thumbPost) < writes.indexOf(patch), "--apply: exactly the app's writes, in its order (presign, S3, PATCH)");
check(localArgs?.id === "bbbb-2222" && localArgs.token === TOK.b && localArgs.thumb === "thumbs/bbbb-2222.png" && Object.keys(localArgs).join() === "id,token,thumb" && steps().includes("local"), "--apply: then Opera's local record gets {id, token, thumb} (saveRemotePinboard)");
const targets = cdpStub.calls.filter((c) => c.method === "Target.createTarget").map((c) => c.params);
check(targets.length === 3 && targets.every((t) => t.background === true) && targets.slice(1).every((t) => t.url === `${APP}/robots.txt`) && !targets.some((t) => t.url === `${APP}/`) && cdpStub.open.size === 0, "--apply: every tab is a background target, all closed; the All Pinboards overview is never loaded (it would upload other boards' queued captures)");
check(row?.uploaded && row.cdnPending && !row.verified && row.before.sha256 === sha(OLD) && row.after?.sha256 === sha(OLD) && row.local?.readBack === true,"--apply: uploaded and recorded; the CDN still serves the old copy, said so, exit 0; local record read back");
check(backups().length === bk0 + 1 && steps().includes("clear"), "--apply: backup first; the app's own thumb.<id> cache is cleared");
check(leakFree(r) && !r.stdout.includes(TOK.b), "--apply: no edit URL or token printed");
check(row?.upload?.status === 204 && String(row.upload.host).startsWith("127.0.0.1:") && /^[A-Za-z,]+$/.test(row.upload.fields) && !JSON.stringify(row.upload).includes("p\""), "--apply: reports the S3 status and form field NAMES only");

// thumbs verify: one stale read is left on the CDN, then the new bytes.
let vr = await run(["thumbs", "verify", "Beta board", "--json"], { OPERA_CDP_URL: "http://127.0.0.1:9" });
check(vr.code === 1 && vr.json?.[0]?.state === "pending" && vr.json[0].uploaded === sha(NEW), "thumbs verify: inside the CDN lifetime and still old: pending, exit 1 (no CDP needed)");
vr = await run(["thumbs", "verify", "Beta board", "--json"]);
check(vr.code === 0 && vr.json?.[0]?.state === "verified" && vr.json[0].served?.sha256 === sha(NEW), "thumbs verify: the CDN now serves the upload: verified, exit 0");
const capFile = join(tmp, "state", "thumb-captures.json");
check(existsSync(capFile) && !readFileSync(capFile, "utf8").includes(TOK.b) && (statSync(capFile).mode & 0o777) === 0o600, "the capture record holds hashes only (no token), mode 0600");

stored.set("thumbs/bbbb-2222.png", OLD);
staleServes.set("thumbs/bbbb-2222.png", { bytes: OLD, left: 99 });
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 7))], distinct: 40 };
r = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(r.code === 0 && /uploaded; the CDN serves the old copy for up to 10 min: `thumbs verify bbbb-2222` later/.test(r.stdout), "the CDN keeps the old bytes: still exit 0 at upload time, says to verify later");
const caps = JSON.parse(readFileSync(capFile, "utf8"));
caps["bbbb-2222"].at = new Date(Date.now() - 20 * 60000).toISOString();
writeFileSync(capFile, JSON.stringify(caps));
vr = await run(["thumbs", "verify", "--all", "--json"]);
check(vr.code === 1 && vr.json?.length === 1 && vr.json[0].state === "stale" && /STALE/.test((await run(["thumbs", "verify", "Beta board"])).stdout), "thumbs verify: well past the CDN lifetime and still old: STALE, exit 1; --all lists only recorded boards");
staleServes.delete("thumbs/bbbb-2222.png");

scene = { states: [READY], snap: [dataUrl(png(1280, 800, 8))], distinct: 40, local: { saved: false, why: "this Opera has no opr.pinboardPrivate.saveRemotePinboard" } };
r = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(r.code === 1 && /Opera's own record was not updated \(this Opera has no/.test(r.stderr), "Opera's local record not written: exit 1, said so");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 9))], distinct: 40, local: { saved: true, readBack: false } };
r = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(r.code === 1 && /reads back a different thumb/.test(r.stderr), "Opera's local record reads back a different thumb: exit 1");

// pending / clear-pending, and refresh leaving nothing of ours queued
scene = { states: [READY], snap: [dataUrl(NEW)], distinct: 40, queued: ["bbbb-2222", "zzzz-9999"] };
let pr = await run(["thumbs", "pending", "--json"]);
check(pr.code === 0 && pr.json?.pending?.join() === "bbbb-2222,zzzz-9999", "thumbs pending: ids of the queued app captures, read off the app (no overview)");
pr = await run(["thumbs", "clear-pending", "--json"]);
check(pr.code === 0 && pr.json?.cleared?.length === 2 && pr.json.left === 0 && scene.queued?.length === 0, "thumbs clear-pending: removes them all, says which");
pr = await run(["thumbs", "clear-pending"]);
check(pr.code === 0 && /cleared 0 app thumbnail/.test(pr.stdout), "thumbs clear-pending: idempotent");
scene = { states: [READY], snap: [dataUrl(NEW)], distinct: 40, queued: ["zzzz-9999"], sticky: ["zzzz-9999"] };
pr = await run(["thumbs", "clear-pending"]);
check(pr.code === 1, "thumbs clear-pending: a key that comes back is exit 1");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 12))], distinct: 40, queued: ["bbbb-2222", "zzzz-9999"] };
pr = await run(["thumbs", "refresh", "Beta board", "--apply", "--json"]);
check(pr.code === 0 && !scene.queued?.includes("bbbb-2222") && scene.queued?.includes("zzzz-9999") && pr.json?.[0]?.otherPending === 1, "refresh --apply: nothing of ours left queued; other boards' queued captures untouched and counted");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 13))], distinct: 40, queued: ["bbbb-2222"], sticky: ["bbbb-2222"] };
pr = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(pr.code === 1 && /could not be cleared/.test(pr.stderr), "refresh --apply: our own queued capture that will not go away is exit 1, said so");

// verify: served is neither ours nor the one before it
stored.set("thumbs/bbbb-2222.png", png(1280, 800, 99));
pr = await run(["thumbs", "verify", "Beta board", "--json"]);
check(pr.code === 1 && pr.json?.[0]?.state === "overwritten", "thumbs verify: neither ours nor the previous image: OVERWRITTEN by another upload, not STALE");
scene = { states: [READY], snap: [dataUrl(NEW)], distinct: 40, tabs: [`${APP}/edit/bbbb-2222/tok-b`, `${APP}/edit/bbbb-2222/tok-b`, `${APP}/`] };
pr = await run(["thumbs", "verify", "Beta board"]);
check(pr.code === 1 && /OVERWRITTEN \(open tab\)/.test(pr.stdout) && !pr.stdout.includes("tok-b"), "thumbs verify: overwritten with the board's edit page open: OVERWRITTEN (open tab), no URL printed");

// refresh: the operator's open edit tab of the board -> OPEN_TAB, skipped, exit 1; --force overrides
cdpStub.calls.length = 0;
pr = await run(["thumbs", "refresh", "Beta board", "--apply", "--json"]);
check(pr.code === 1 && /^OPEN_TAB: 2 open edit tab/.test(pr.json?.[0]?.skipped ?? "") && pr.json[0].openTabs === 2 && !steps().includes("snap"), "refresh: 2 open edit tabs of the board: OPEN_TAB (count), skipped before any capture, exit 1");
check(!cdpStub.calls.some((c) => /^OP/.test(String(c.params?.targetId ?? ""))) && !cdpStub.calls.some((c) => /activateTarget|Page\.reload/.test(c.method)), "refresh: the operator's tabs are listed only: never attached, activated, reloaded or closed");
check(!pr.stdout.includes("tok-b") && !pr.stderr.includes("tok-b"), "OPEN_TAB names no URL or token");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 14))], distinct: 40, tabs: [`${APP}/edit/aaaa-1111/tok-a`] };
pr = await run(["thumbs", "refresh", "Beta board", "--json"]);
check(pr.code === 0 && pr.json?.[0]?.openTabs === 0 && !pr.json[0].skipped, "refresh: an open edit tab of ANOTHER board does not stop this one");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 15))], distinct: 40, tabs: [`${APP}/edit/bbbb-2222/tok-b`] };
pr = await run(["thumbs", "refresh", "Beta board", "--apply", "--force", "--json"]);
check(pr.code === 0 && pr.json?.[0]?.uploaded === true && pr.json[0].openTabs === 1, "refresh --force: uploads despite the open tab, still counts it");
pr = await run(["thumbs", "pending", "--json"]);
check(pr.code === 0 && pr.json?.open?.length === 1 && pr.json.open[0].kind === "edit" && pr.json.open[0].board === "bbbb-2222" && !JSON.stringify(pr.json).includes("tok-b"), "thumbs pending: lists the app's open pages by kind and board id, never the URL");

scene = { states: [{ ...READY, marker: false }], snap: [dataUrl(NEW)], distinct: 40 };
cdpStub.calls.length = 0;
r = await run(["thumbs", "refresh", "Beta board"], { OPERA_PINBOARDS_THUMB_MARKER: "--my-style" });
check(r.code === 1 && /--my-style \(thumbs\.marker\) is not set/.test(r.stderr) && !steps().includes("snap"), "thumbs.marker not on the page: no capture, exit 1");
check(String(cdpStub.calls.find((c) => c.method === "Runtime.evaluate")?.params.expression).includes('"--my-style"'), "the marker is read from computed style (getPropertyValue), nothing is set");

scene = { states: [READY], snap: [dataUrl(NEW)], distinct: 40, navigations: 2 };
r = await run(["thumbs", "refresh", "Beta board", "--json"]);
check(r.code === 0 && r.json?.[0]?.captured, "the page navigates while loading (context destroyed): keeps waiting, then captures");

// v17.1: a full-bleed wall (no side rails): never cropped; floating buttons are HIDDEN instead
// (thumbs.hide, visibility:hidden in our own tab, so nothing moves)
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 3))], distinct: 40 };
cdpStub.calls.length = 0;
r = await run(["thumbs", "refresh", "Beta board", "--json"], { OPERA_PINBOARDS_THUMB_HIDE: ".fab-back, .fab-layout" });
{
  const c = shotClip();
  const hide = String(cdpStub.calls.find((x) => String(x.params?.expression).startsWith("/*opb:hide*/"))?.params.expression);
  const order = steps();
  check(r.code === 0 && r.json?.[0]?.hidden === 2 && c?.x === 0 && c.width === 1452, "thumbs.hide: the named elements are hidden (count reported); the capture stays full width");
  check(hide.includes('".fab-back, .fab-layout"') && /visibility:hidden !important/.test(hide) && !/display:\s*none/.test(hide), "thumbs.hide uses visibility:hidden (no layout change), the selector passed as a JSON string");
  check(order.indexOf("hide") >= 0 && order.indexOf("hide") < order.indexOf("snap"), "hidden before the capture");
}
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 3))], distinct: 40, throwOn: "hide" };
posts = log.length;
r = await run(["thumbs", "refresh", "Beta board", "--apply"], { OPERA_PINBOARDS_THUMB_HIDE: "not a [selector" });
check(r.code === 1 && /hide failed/.test(r.stderr) && !log.slice(posts).some((l) => l.method !== "GET") && cdpStub.open.size === 0, "an invalid thumbs.hide selector fails the capture: exit 1, nothing uploaded, target closed");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 3))], distinct: 40, layout: { vw: 1600, vh: 500, dpr: 1, scrollY: 0 } };
r = await run(["thumbs", "refresh", "Beta board", "--json"]);
{
  const c = shotClip();
  check(r.code === 0 && c?.height === 500 && Math.abs(c.width - (500 * 582) / 341) < 1e-6 && Math.abs(c.x - (1600 - c.width) / 2) < 1e-6 && c.y === 0, "a window too short for 582:341: the full height and a centred width, still top-anchored");
}
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 3))], distinct: 40, layout: { vw: 1452, vh: 861, dpr: 2, scrollY: 300 } };
r = await run(["thumbs", "refresh", "Beta board", "--json"]);
check(r.code === 0 && shotClip()?.y === 300, "the clip is in document coordinates: a scrolled page still captures the top of what is shown");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 3))], distinct: 40, look: { w: 582, h: 341 } };
posts = log.length;
r = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(r.code === 1 && /is 582x341, not the 964x565/.test(r.stderr) && !log.slice(posts).some((l) => l.method !== "GET"), "a capture of the wrong size is refused: exit 1, nothing uploaded");

scene = { states: [READY], snap: [null], distinct: 40 };
cdpStub.calls.length = 0;
posts = log.length;
r = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(r.code === 1 && /returned no image in the background tab/.test(r.stderr) && cdpStub.open.size === 0 && !log.slice(posts).some((l) => l.method !== "GET"), "no image from the capture: exit 1, nothing uploaded, target closed");

scene = { states: [READY], snap: [dataUrl(png(1280, 800, 4))], distinct: 1 };
posts = log.length;
r = await run(["thumbs", "refresh", "Beta board", "--apply"]);
check(r.code === 1 && /blank/.test(r.stdout + r.stderr) && !log.slice(posts).some((l) => l.method !== "GET"), "a blank snapshot is refused: exit 1, nothing uploaded");

scene = { states: [{ ...READY, edit: false }], snap: [dataUrl(NEW)], distinct: 40 };
cdpStub.calls.length = 0;
r = await run(["thumbs", "refresh", "Beta board"]);
check(r.code === 1 && /left the edit page/.test(r.stderr) && !steps().includes("snap") && cdpStub.open.size === 0, "the app leaves the edit page: no capture, exit 1, target closed");

scene = { states: [PARTIAL], snap: [dataUrl(NEW)], distinct: 40 };
cdpStub.calls.length = 0;
r = await run(["thumbs", "refresh", "Beta board"]);
check(r.code === 1 && /not ready .*1 of 3 images in view loaded, 1 pending, 1 broken/.test(r.stderr) && !steps().includes("snap"), "images never finish: no capture too early, exit 1");
scene = { states: [{ ...READY, loaded: 2, broken: 1 }], snap: [dataUrl(NEW)], distinct: 40 };
r = await run(["thumbs", "refresh", "Beta board", "--json"]);
check(r.code === 0 && r.json?.[0]?.broken === 1 && r.json[0].images === 2, "a BROKEN image (load failed, never retried) is settled: captured, reported as broken");
scene = { states: [{ ...READY, loaded: 0, broken: 3 }], snap: [dataUrl(NEW)], distinct: 40 };
r = await run(["thumbs", "refresh", "Beta board"]);
check(r.code === 1 && /not ready/.test(r.stderr), "every image broken: not ready (nothing worth a thumbnail)");

scene = { states: [READY], snap: [dataUrl(NEW)], distinct: 40, throwOn: "analyse" };
cdpStub.calls.length = 0;
r = await run(["thumbs", "refresh", "Beta board"]);
check(r.code === 1 && /page script failed/.test(r.stderr) && cdpStub.open.size === 0, "a page script exception: exit 1, target closed");


const gamma = /** @type {any} */ (boards.get("cccc-3333"));
gamma.details.img = { cover: "covers/x.png" };
stored.set("thumbs/old-alpha.png", OLD);
/** @type {any} */ (boards.get("aaaa-1111")).details.img = { thumb: "thumbs/old-alpha.png" };
scene = { states: [{ ...READY, n: 50, loaded: 50 }], snap: [dataUrl(png(1280, 800, 6))], distinct: 40 };
cdpStub.calls.length = 0;
r = await run(["thumbs", "refresh", "--all", "--json"]);
const byId = Object.fromEntries((r.json || []).map((/** @type {any} */ x) => [x.board, x]));
check(r.code === 0 && byId["cccc-3333"]?.skipped && byId["aaaa-1111"]?.captured && byId["bbbb-2222"]?.captured && cdpStub.calls.filter((c) => c.method === "Target.createTarget").length === 2, "--all: a custom-cover board is skipped (no target), the others previewed");

// shuffle: a fresh model, alpha with two sections (y=1: 0..7, y=2: 0..3)
reset();
const alpha = /** @type {any} */ (boards.get("aaaa-1111"));
for (let k = 4; k < 8; k++) alpha.items.push({ id: String(10 + k), pos: { x: k, y: 1 }, link: { href: `https://p${k}.example.invalid/`, title: `p${k}` } });
for (let k = 0; k < 4; k++) alpha.items.push({ id: String(20 + k), pos: { x: k, y: 2 }, link: { href: `https://s${k}.example.invalid/`, title: `s${k}` } });
const orderOf = () => [...alpha.items].sort((a, b) => a.pos.y - b.pos.y || a.pos.x - b.pos.x).map((i) => i.id).join();
const placeOf = () => Object.fromEntries(alpha.items.map((/** @type {any} */ i) => [i.id, `${i.pos.y}.${i.pos.x}`]));
const ORIG = orderOf();
const ORIG_PLACE = placeOf();

r = await run(["shuffle", "Alpha board"], { OPERA_CDP_URL: "http://127.0.0.1:9" });
check(r.code === 0 && /seed \d+\t\d+ of 12 pin\(s\) move/.test(r.stdout) && /preview only/.test(r.stdout), "shuffle preview: no CDP needed, says what would move");
posts = log.length;
let bkN = backups().length;
r = await run(["shuffle", "Alpha board", "--seed", "42", "--json"]);
check(r.code === 0 && r.json?.[0]?.seed === 42 && r.json[0].moved > 0 && !r.json[0].applied && !log.slice(posts).some((l) => l.method !== "GET") && backups().length === bkN && orderOf() === ORIG, "shuffle preview: 0 writes, no backup, the seed is reported");

r = await run(["shuffle", "Alpha board", "--apply"], { OPERA_CDP_URL: "http://127.0.0.1:9" });
check(r.code === 3 && orderOf() === ORIG && backups().length === bkN, "shuffle --apply without Opera (thumbs after): exit 3 BEFORE any write");
for (const bad of [["shuffle", "Alpha board", "--seed", "x"], ["shuffle", "Alpha board", "--all"], ["shuffle"]]) {
  r = await run(bad);
  check(r.code === 64, `shuffle usage: ${bad.slice(1).join(" ") || "(nothing)"}`);
}

posts = log.length;
r = await run(["shuffle", "Alpha board", "--seed", "42", "--apply", "--no-thumbs", "--json"]);
let srow = r.json?.[0];
const SHUF42 = orderOf();
const place42 = placeOf();
const xsBy = (/** @type {Record<string,string>} */ pl, /** @type {string} */ y) => Object.values(pl).filter((v) => v.startsWith(`${y}.`)).sort().join();
check(r.code === 0 && srow?.verified && srow.sameIds && srow.orderChanged && SHUF42 !== ORIG, "shuffle --apply: verified on a fresh GET (same pins, new order)");
check(Object.keys(place42).sort().join() === Object.keys(ORIG_PLACE).sort().join() && Object.entries(place42).every(([id, v]) => v.split(".")[0] === ORIG_PLACE[id].split(".")[0]) && xsBy(place42, "1") === xsBy(ORIG_PLACE, "1") && xsBy(place42, "2") === xsBy(ORIG_PLACE, "2"), "shuffle: a permutation of pos.x within each section; pos.y unchanged");
const sp = log.slice(posts).filter((l) => l.method === "PATCH" && l.path === "/v1/items");
check(sp.length === 1 && sp[0].body.items.length === srow.moved && sp[0].body.items.every((/** @type {any} */ i) => i.pos && (i.link || i.title)), "shuffle: PATCH /items with the full item shape, only moved pins");
check(srow.backup && existsSync(srow.backup) && backups().length === bkN + 1 && !srow.thumbs, "shuffle: backup first; --no-thumbs skips the refresh");

r = await run(["restore", srow.backup, "--apply"]);
check(r.code === 0 && orderOf() === ORIG, "the undo: restore <backup> --apply puts the original order back");
r = await run(["shuffle", "Alpha board", "--seed", "42", "--apply", "--no-thumbs"]);
check(r.code === 0 && orderOf() === SHUF42, "the same --seed on the same board gives the same order");
r = await run(["shuffle", "Alpha board", "--seed", "7", "--apply", "--no-thumbs"]);
check(r.code === 0 && orderOf() !== SHUF42, "another seed, another order");

alpha.ignorePos = true;
const order9 = orderOf();
r = await run(["shuffle", "Alpha board", "--seed", "9", "--apply", "--no-thumbs"]);
check(r.code === 1 && /does not show the shuffle/.test(r.stderr) && orderOf() === order9, "the service ignores pos: exit 1, said so");
alpha.ignorePos = false;

stored.set("thumbs/old-alpha.png", OLD);
alpha.details.img = { thumb: "thumbs/old-alpha.png" };
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 11))], distinct: 40 };
cdpStub.calls.length = 0;
r = await run(["shuffle", "Alpha board", "--seed", "3", "--apply", "--json"]);
srow = r.json?.[0];
check(r.code === 0 && srow?.verified && srow.thumbs?.verified && srow.thumbs.uploaded && srow.thumbs.before === sha(OLD) && srow.thumbs.captured === sha(png(1280, 800, 11)) && cdpStub.open.size === 0, "shuffle --apply: then the thumbnail is refreshed and verified by hash");
check(leakFree(r), "shuffle: no edit URL or token printed");

// rethumb: a dedicated board, a stub resolver (the NDJSON contract), real-sized images
const resolverStub = join(here, "fixtures", "resolver-stub.mjs");
chmodSync(resolverStub, 0o755);
const PLAN = join(tmp, "resolver-plan.json");
const RLOG = join(tmp, "resolver.log");
const R = `${process.execPath} ${resolverStub}`; // split like a shell line: two words
const H = (/** @type {string} */ k) => `https://${k}.example.invalid/`;
writeFileSync(
  PLAN,
  JSON.stringify({
    [H("d1")]: { url: `${BASE}/px/800x600.png`, w: 800, h: 600 },
    [H("d2")]: { url: `${BASE}/px/400x300.jpg`, w: 400, h: 300, referer: "https://ref.example.invalid/" },
    [H("d3")]: { url: `${BASE}/px/800x600.png`, w: 800, h: 600 },
    [H("d4")]: { url: `${BASE}/px/50x50.png`, w: 2000, h: 2000 }, // lies about its size
    [H("d8")]: { url: `${BASE}/px/640x480.png`, w: 640, h: 480 },
  }),
);
const resolverLines = () => (existsSync(RLOG) ? readFileSync(RLOG, "utf8").trim().split("\n").filter(Boolean).length : 0);
const renv = { OPERA_PINBOARDS_THUMB_RESOLVER: R, STUB_RESOLVER_PLAN: PLAN, STUB_RESOLVER_LOG: RLOG };
stored.set("images/d1.jpg", sized(200, 100, "jpeg", 70000)); // SOF ~70 KB in: a progressive sniff
stored.set("images/d3.png", sized(1000, 1000, "png"));
stored.set("images/d4.png", sized(100, 100, "png"));
boards.set("dddd-4444", {
  token: jwt("BOARDD"),
  next: 20,
  details: { id: "dddd-4444", name: "Delta rethumb", product: "desktop", theme: JSON.stringify({ layout: "DEFAULT" }), img: {} },
  items: [
    { id: "1", pos: { x: 0, y: 1 }, link: { href: H("d1"), title: "d1" }, img: { src: "images/d1.jpg" } },
    { id: "2", pos: { x: 1, y: 1 }, link: { href: H("d2"), title: "d2" } },
    { id: "3", pos: { x: 2, y: 1 }, link: { href: H("d3"), title: "d3" }, img: { src: "images/d3.png" } },
    { id: "4", pos: { x: 3, y: 1 }, link: { href: H("d4"), title: "d4" }, img: { src: "images/d4.png" } },
    { id: "5", pos: { x: 0, y: 2 }, title: { v: "d5 headline" }, link: { href: H("d5"), title: "d5" } },
    { id: "6", pos: { x: 1, y: 2 }, title: { v: "a note with no link" } },
  ],
});
TOK.d = jwt("BOARDD");
const bstate = JSON.parse(readFileSync(stateFile, "utf8"));
bstate.nodes.push({ id: "305", parentId: "7", title: "Delta rethumb", url: `${APP}/edit/dddd-4444/${TOK.d}` });
writeFileSync(stateFile, JSON.stringify(bstate));
const delta = /** @type {any} */ (boards.get("dddd-4444"));
const dPlace = () => JSON.stringify(delta.items.map((/** @type {any} */ i) => [i.id, i.pos]));
const PLACE0 = dPlace();

r = await run(["rethumb", "Delta rethumb"]);
check(r.code === 64 && /thumbs\.resolver/.test(r.stderr) && !/usage:/.test(r.stderr), "rethumb with no thumbs.resolver: exit 64, one clear line naming the setting");
r = await run(["rethumb", "Delta rethumb"], { OPERA_PINBOARDS_THUMB_RESOLVER: `${R} | cat` });
check(r.code === 64 && /ONE command/.test(r.stderr), "thumbs.resolver with a pipe: exit 64");
r = await run(["rethumb"], renv);
check(r.code === 64, "rethumb with no board: usage");

posts = log.length;
bkN = backups().length;
r = await run(["rethumb", "Delta rethumb", "--json"], renv);
let rrow = r.json?.[0];
check(r.code === 0 && rrow?.pins === 5 && rrow.asked === 5 && rrow.better === 2 && !rrow.applied, "rethumb preview: 5 linked pins asked (the note is not), 2 strictly larger");
check(resolverLines() === 5 && readFileSync(RLOG, "utf8").split("\n")[0] === JSON.stringify({ id: "1", href: H("d1"), w: 200, h: 100 }), "resolver contract: NDJSON {id, href, w, h} with the CURRENT size, header-sniffed (SOF 70 KB in)");
check(!log.slice(posts).some((l) => l.method !== "GET") && backups().length === bkN, "rethumb preview: 0 writes, no backup");
check(JSON.stringify(rrow?.plan) === JSON.stringify([{ id: "1", from: "200x100", to: "800x600" }, { id: "2", from: "0x0", to: "400x300" }]), "rethumb preview: the plan (pin, from, to)");
check(rrow?.notes?.some((/** @type {any} */ x) => x.id === "4" && /claimed 2000x2000, measured 50x50/.test(x.note)), "a resolver that lies about the size: re-measured from the bytes, not swapped");

r = await run(["rethumb", "Delta rethumb", "--apply", "--json"], renv);
rrow = r.json?.[0];
const d1 = delta.items.find((/** @type {any} */ i) => i.id === "1");
const d2 = delta.items.find((/** @type {any} */ i) => i.id === "2");
check(r.code === 0 && rrow?.swapped === 2 && rrow.kept === 2 && rrow.applied, "rethumb --apply: 2 swapped, both kept id+pos (verified on a fresh GET)");
check(resolverLines() === 5, "rethumb --apply right after the preview: 0 resolver calls (cached)");
check(d1?.img?.src === "images/1.png" && d2?.img?.src === "images/2.jpeg" && dPlace() === PLACE0 && delta.items.length === 6, "in place: same ids, same pos, new img.src keys, no pin added or lost");
check(d1?.link?.title === "d1" && delta.items.find((/** @type {any} */ i) => i.id === "5")?.title?.v === "d5 headline", "the PATCH carries the full item (link kept; another pin's headline untouched)");
check(backups().length === bkN + 1, "rethumb --apply: one backup first");
const cacheFile = join(tmp, "state", "rethumb-cache.json");
check(existsSync(cacheFile) && (statSync(cacheFile).mode & 0o777) === 0o600 && !SECRET_MARKS().concat(TOK.d).some((t) => readFileSync(cacheFile, "utf8").includes(t)), "rethumb cache: 0600, no token");

posts = log.length;
let t0 = Date.now();
r = await run(["rethumb", "Delta rethumb", "--apply", "--json"], renv);
const rerunMs = Date.now() - t0;
check(r.code === 0 && resolverLines() === 5 && !log.slice(posts).some((l) => l.method !== "GET") && rerunMs < 10000, `rerun, no new pins: 0 resolver calls, 0 writes, ${rerunMs} ms (< 10 s)`);
check(!log.slice(posts).some((l) => l.path.startsWith("/img/")), "rerun: not even a measurement (the applied state comes from the cache, not the CDN)");

delta.items.push({ id: "8", pos: { x: 2, y: 2 }, link: { href: H("d8"), title: "d8" } });
r = await run(["rethumb", "Delta rethumb", "--apply", "--json"], renv);
check(r.code === 0 && resolverLines() === 6 && r.json?.[0]?.asked === 1 && r.json[0].swapped === 1, "a new pin: only it is sent to the resolver, and swapped");

posts = log.length;
r = await run(["rethumb", "Delta rethumb", "--apply", "--json"], { ...renv, OPERA_PINBOARDS_RETHUMB_TTL_DAYS: "0" });
check(r.code === 0 && resolverLines() === 12 && r.json?.[0]?.swapped === 0 && !log.slice(posts).some((l) => l.method !== "GET"), "TTL 0: every pin asked again; an equal size is not strictly larger: 0 writes");
r = await run(["rethumb", "Delta rethumb", "--force", "--json"], renv);
check(r.code === 0 && resolverLines() === 18, "--force: the cache is ignored once");

r = await run(["rethumb", "Delta rethumb", "--force", "--json"], { ...renv, STUB_RESOLVER_JUNK: "1" });
check(r.code === 0 && r.json?.[0]?.resolver?.ignoredLines === 3, "resolver lines for an unknown id, a non-http url, or not JSON: ignored and counted");
r = await run(["rethumb", "Delta rethumb", "--force"], { ...renv, STUB_RESOLVER_EXIT: "3" });
check(r.code === 1 && /resolver FAILED \(exited 3/.test(r.stdout), "resolver exits non-zero: reported, exit 1");
r = await run(["rethumb", "Delta rethumb", "--force"], { ...renv, OPERA_PINBOARDS_THUMB_RESOLVER: join(tmp, "no-such-resolver") });
check(r.code === 1 && /cannot run .*\(thumbs\.resolver\)/.test(r.stdout), "resolver missing: reported (names the setting), exit 1");

// the cache: a failed resolver caches nothing for the pins it did not answer
const before5 = JSON.parse(readFileSync(cacheFile, "utf8")).pins["dddd-4444/5"]?.checkedAt;
await new Promise((res) => setTimeout(res, 5));
r = await run(["rethumb", "Delta rethumb", "--force"], { ...renv, STUB_RESOLVER_EXIT: "3" });
check(JSON.parse(readFileSync(cacheFile, "utf8")).pins["dddd-4444/5"]?.checkedAt === before5, "a failed resolver: 'no better image' is NOT cached for the pins it did not answer");

// thumbs refresh, in parallel: one background tab per board, at once
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 21))], distinct: 40, queued: ["zzzz-9999"] };
cdpStub.stats.peak = 0;
r = await run(["thumbs", "refresh", "--all", "--apply", "--json"], {});
const prow = r.json || [];
check(r.code === 0 && prow.length === 4 && prow.every((/** @type {any} */ x) => x.uploaded && x.verified), "thumbs refresh --all --apply: every board uploaded and verified");
check(cdpStub.stats.peak >= 4, `--all runs the boards concurrently (peak ${cdpStub.stats.peak} background tabs open at once)`);
check(prow[0]?.pendingAfter?.cleared >= 1 && prow[0].pendingAfter.left === 0 && scene.queued?.length === 0 && cdpStub.open.size === 0, "then every pending app capture is cleared (0 left), and no tab of ours stays open");
check(prow.map((/** @type {any} */ x) => x.board).join() === "aaaa-1111,bbbb-2222,cccc-3333,dddd-4444", "rows come back in board order");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 22))], distinct: 40, queued: ["zzzz-9999"] };
cdpStub.stats.peak = 0;
r = await run(["thumbs", "refresh", "Alpha board", "Beta board", "--apply", "--parallel", "1", "--json"]);
check(r.code === 0 && r.json?.length === 2 && cdpStub.stats.peak === 1 && scene.queued?.includes("zzzz-9999"), "--parallel 1: one tab at a time; named boards (not --all) leave other queued captures alone");
r = await run(["thumbs", "refresh", "Alpha board", "--parallel", "0"]);
check(r.code === 64, "--parallel 0: usage");

// cycle: one process, then the benchmark table
delta.items.push({ id: "9", pos: { x: 3, y: 2 }, link: { href: H("d1").replace("d1", "d9"), title: "d9" } });
JSON.parse(readFileSync(PLAN, "utf8"));
writeFileSync(PLAN, JSON.stringify({ ...JSON.parse(readFileSync(PLAN, "utf8")), [H("d9")]: { url: `${BASE}/px/900x700.jpg`, w: 900, h: 700 } }));
r = await run(["cycle", "Delta rethumb", "--apply"], { ...renv, OPERA_CDP_URL: "http://127.0.0.1:9" });
check(r.code === 3 && delta.items.find((/** @type {any} */ i) => i.id === "9")?.img === undefined, "cycle --apply without live Opera: exit 3 before any write");
r = await run(["cycle", "Delta rethumb", "--apply"]);
check(r.code === 64 && /thumbs\.resolver/.test(r.stderr), "cycle with no thumbs.resolver: exit 64");
posts = log.length;
r = await run(["cycle", "Delta rethumb", "--json"], renv);
check(r.code === 0 && !log.slice(posts).some((l) => l.method !== "GET") && r.json?.benchmark?.[1]?.result === "n/a" && r.json.verify === null, "cycle preview: 0 writes; unmeasured rows say n/a, not PASS");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 23))], distinct: 40, queued: ["zzzz-9999"] };
const placeC = dPlace();
r = await run(["cycle", "Delta rethumb", "--apply"], renv);
const bench = r.stdout.split("\nbenchmark\n")[1] || "";
check(r.code === 0 && /^PASS\s+rethumb keeps id\+pos of swapped pins\s+1\/1 \(100%\)/m.test(bench), "cycle: rethumb row PASS (1/1 kept id+pos)");
check(/^PASS\s+rethumb rerun, no new pins\s+[\d.]+ s, 0 write\(s\), 0 resolver pin\(s\)/m.test(bench), "cycle: the rerun row PASS (0 writes, 0 resolver pins)");
check(/^PASS\s+covers for 1 board\(s\)/m.test(bench) && /^PASS\s+pending app captures left\s+0/m.test(bench) && /^n\/a\s+leak gates/m.test(bench), "cycle: covers and pending rows PASS; the leak-gate row says n/a (a repo check)");
check(/run: opera-pinboards thumbs verify dddd-4444$/m.test(r.stdout) && dPlace() !== placeC, "cycle: prints the `thumbs verify` to run later, and the board was shuffled");
check(leakFree(r), "cycle: no edit URL or token printed");
scene = { states: [READY], snap: [dataUrl(png(1280, 800, 24))], distinct: 40, tabs: [`${APP}/edit/dddd-4444/tok-d`] };
r = await run(["cycle", "Delta rethumb", "--apply"], renv);
const bench2 = r.stdout.split("\nbenchmark\n")[1] || "";
check(r.code === 1 && /^SKIP\s+covers for 1 board\(s\)\s+[\d.]+ s, 0 uploaded, 1 skipped \(OPEN_TAB\)/m.test(bench2) && !/^FAIL/m.test(bench2), "cycle with the board's edit page open: the covers row says SKIP (OPEN_TAB), not a time FAIL; exit 1");
check(/^needs attention\ndddd-4444\tDelta rethumb\tOPEN_TAB: .*close that tab, then: opera-cdp exec -- opera-pinboards thumbs refresh dddd-4444 --apply$/m.test(r.stdout) && leakFree(r), "cycle names the OPEN_TAB board and its one-line remedy in the summary");
r = await run(["cycle", "Delta rethumb", "--all"], renv);
check(r.code === 64, "cycle with a board AND --all: usage");

// doctor
r = await run(["doctor", "--json"]);
check(r.code === 0 && r.json?.ok && r.json.rows.some((/** @type {any} */ x) => x.check === "boards" && x.status === "ok"), "doctor: ok against the stubs");
r = await run(["doctor"], { OPERA_PINBOARDS_BOOKMARKS_CLI: join(tmp, "no-such-cli") });
check(r.code === 1 && /^fail\s+boards/m.test(r.stdout), "doctor: missing opera-bookmarks FAILS");

// nothing at rest carries a token
const rest = [...backups().map((f) => readFileSync(join(BK, f), "utf8")), existsSync(AUDIT) ? readFileSync(AUDIT, "utf8") : ""].join("\n");
const auditText = existsSync(AUDIT) ? readFileSync(AUDIT, "utf8") : "";
check(!SECRET_MARKS().some((t) => rest.includes(t)) && !/eyJ[A-Za-z0-9_-]{4,}\.eyJ/.test(auditText), "no token in any backup or the audit log");
const lines = readFileSync(AUDIT, "utf8").trim().split("\n").map((l) => JSON.parse(l));
check(lines.every((l) => Object.values(l.counts || {}).every((v) => typeof v === "number" || typeof v === "boolean")), "audit: every count is a number or boolean (no NaN serialised as null)");
check(lines.some((l) => l.verb === "rethumb --apply" && l.counts.swapped === 2) && lines.some((l) => l.verb === "cycle --apply"), "audit: rethumb and cycle rows");
check(lines.length > 5 && lines.every((l) => l.ts && l.verb && "exit" in l) && !/example\.invalid|board"/.test(JSON.stringify(lines.map((l) => l.counts))), "audit: one JSON line per write, ids and counts only");

server.close();
console.log(`${n - fail}/${n} opera-pinboards stub-API cases pass`);
process.exit(fail ? 1 : 0);
