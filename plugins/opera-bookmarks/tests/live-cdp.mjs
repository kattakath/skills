// opera-bookmarks: the LIVE write verbs against a stub CDP server. $1 = the binary under test.
//
// The stub is a real HTTP + WebSocket (RFC 6455) server on 127.0.0.1, so the CLI runs its own
// discovery (/json/version via OPERA_CDP_URL), its Opera check (User-Agent "OPR/") and its
// CDP client unchanged. Runtime.evaluate runs the CLI's expression in a node:vm context whose
// `chrome.bookmarks` is an in-memory model with the callback API (getTree, getChildren,
// create, move) and `chrome.runtime.lastError`. Nothing else is faked: no lease is involved,
// because the CLI itself takes none (a lease is opera-cdp's, around the CLI).
//
// Asserts: mkdir and add are idempotent; rm moves into the Trash root; mv moves; a socket
// dropped mid-write exits 1 promptly with a clear message and an audit line; a call Opera
// never answers times out (cdp.timeoutMs) the same way. No npm dependencies (Node 22+).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const bin = process.argv[2];
let fail = 0;
let n = 0;
const ok = (m) => (n++, console.log(`ok   ${m}`));
const no = (m) => (n++, fail++, console.error(`FAIL ${m}`));

// ---------------------------------------------------------------- the fake model ------
const ROOTS = [
  ["1", "Bar", "bookmark_bar"],
  ["2", "Imported", "other"],
  ["4", "Unsorted", "unsorted"],
  ["5", "Other", "userRoot"],
  ["6", "Speed Dials", "speedDial"],
  ["7", "Pinboard", "pinboard"],
  ["8", "Unsynced Pinboard", "unsyncedPinboard"],
  ["9", "Trash", "trash"],
];
const model = { nodes: new Map(), nextId: 100 };
function resetModel() {
  model.nodes = new Map([["0", { id: "0", title: "", parentId: undefined, children: [] }]]);
  model.nextId = 100;
  for (const [id, title] of ROOTS) {
    model.nodes.set(id, { id, title, parentId: "0", children: [] });
    model.nodes.get("0").children.push(id);
  }
  const a = { id: "20", parentId: "1", title: "Alpha", url: "https://a.example.invalid/" };
  model.nodes.set("20", a);
  model.nodes.get("1").children.push("20");
}
const view = (id) => {
  const n = model.nodes.get(id);
  const out = { id: n.id, parentId: n.parentId, title: n.title };
  if (n.url !== undefined) out.url = n.url;
  else out.children = n.children.map(view);
  return out;
};
const flat = (id) => {
  const { children, ...rest } = view(id);
  return rest;
};
function chromeApi() {
  const runtime = { lastError: undefined };
  const call = (cb, fn) => {
    try {
      runtime.lastError = undefined;
      const r = fn();
      queueMicrotask(() => cb(r));
    } catch (e) {
      runtime.lastError = { message: e.message };
      queueMicrotask(() => cb(undefined));
    }
  };
  const bookmarks = {
    getTree: (cb) => call(cb, () => [view("0")]),
    getChildren: (id, cb) =>
      call(cb, () => {
        const n = model.nodes.get(String(id));
        if (!n || !n.children) throw new Error("Can't find parent bookmark for id.");
        return n.children.map(flat);
      }),
    create: (spec, cb) =>
      call(cb, () => {
        const p = model.nodes.get(String(spec.parentId));
        if (!p || !p.children) throw new Error("Can't find parent bookmark for id.");
        const id = String(model.nextId++);
        const node = { id, parentId: p.id, title: spec.title ?? "", ...(spec.url ? { url: spec.url } : { children: [] }) };
        model.nodes.set(id, node);
        p.children.push(id);
        return flat(id);
      }),
    move: (id, dest, cb) =>
      call(cb, () => {
        const node = model.nodes.get(String(id));
        const to = model.nodes.get(String(dest.parentId));
        if (!node || !to || !to.children) throw new Error("Can't find bookmark for id.");
        const from = model.nodes.get(node.parentId);
        from.children = from.children.filter((c) => c !== node.id);
        const at = dest.index === undefined ? to.children.length : Math.min(dest.index, to.children.length);
        to.children.splice(at, 0, node.id);
        node.parentId = to.id;
        return flat(node.id);
      }),
  };
  return { bookmarks, runtime };
}

// ---------------------------------------------------------------- WebSocket -----------
function frame(text) {
  const p = Buffer.from(text);
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : p.length < 65536 ? Buffer.from([0x81, 126, p.length >> 8, p.length & 255]) : null;
  if (!head) {
    const h = Buffer.alloc(10);
    h[0] = 0x81;
    h[1] = 127;
    h.writeBigUInt64BE(BigInt(p.length), 2);
    return Buffer.concat([h, p]);
  }
  return Buffer.concat([head, p]);
}
/** Parse complete client frames out of buf; returns [messages, rest, closed]. */
function unframe(buf) {
  const msgs = [];
  let closed = false;
  for (;;) {
    if (buf.length < 2) break;
    const op = buf[0] & 15;
    let len = buf[1] & 127;
    let off = 2;
    if (len === 126) {
      if (buf.length < 4) break;
      len = buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (buf.length < 10) break;
      len = Number(buf.readBigUInt64BE(2));
      off = 10;
    }
    const masked = buf[1] & 128;
    const need = off + (masked ? 4 : 0) + len;
    if (buf.length < need) break;
    let data = buf.subarray(off + (masked ? 4 : 0), need);
    if (masked) {
      const key = buf.subarray(off, off + 4);
      data = Buffer.from(data.map((b, i) => b ^ key[i % 4]));
    }
    if (op === 1) msgs.push(data.toString("utf8"));
    if (op === 8) closed = true;
    buf = buf.subarray(need);
  }
  return [msgs, buf, closed];
}

// ---------------------------------------------------------------- the stub ------------
/** mode: "normal" | "drop-on-write" | "hang-on-write" */
let mode = "normal";
const isWrite = (expr) => /B\('(create|move)'/.test(expr);
const server = createServer((req, res) => {
  if (req.url === "/json/version") {
    const port = server.address().port;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        Browser: "Opera/141.0.0.0",
        "User-Agent": "Mozilla/5.0 (Macintosh) Chrome/141.0.0.0 Safari/537.36 OPR/141.0.0.0",
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/stub`,
      }),
    );
  } else {
    res.statusCode = 404;
    res.end();
  }
});
server.on("upgrade", (req, sock) => {
  const accept = createHash("sha1")
    .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let buf = Buffer.alloc(0);
  const reply = (obj) => sock.write(frame(JSON.stringify(obj)));
  sock.on("error", () => {});
  sock.on("data", async (chunk) => {
    let msgs, closed;
    [msgs, buf, closed] = unframe(Buffer.concat([buf, chunk]));
    if (closed) return sock.end(Buffer.from([0x88, 0]));
    for (const raw of msgs) {
      const m = JSON.parse(raw);
      const { id, method, params } = m;
      if (method === "Target.getTargets") reply({ id, result: { targetInfos: [{ type: "page", url: "opera://bookmarks/", targetId: "T1" }] } });
      else if (method === "Target.attachToTarget") reply({ id, result: { sessionId: "S1" } });
      else if (method === "Target.closeTarget") reply({ id, result: { success: true } });
      else if (method === "Runtime.evaluate") {
        if (mode !== "normal" && isWrite(params.expression)) {
          if (mode === "drop-on-write") sock.destroy();
          return; // hang-on-write: never answer
        }
        try {
          const ctx = vm.createContext({ chrome: chromeApi(), queueMicrotask, setTimeout });
          const value = await vm.runInContext(params.expression, ctx);
          reply({ id, sessionId: m.sessionId, result: { result: { type: typeof value, value } } });
        } catch (e) {
          reply({ id, sessionId: m.sessionId, result: { result: { type: "undefined" }, exceptionDetails: { text: "Uncaught", exception: { description: String(e && e.message) } } } });
        }
      } else reply({ id, error: { message: `stub: unknown method ${method}` } });
    }
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// ---------------------------------------------------------------- the CLI -------------
const dir = mkdtempSync(join(tmpdir(), "ob-live-"));
const profile = join(dir, "profile");
mkdirSync(profile, { recursive: true });
const fileRoots = Object.fromEntries(ROOTS.filter(([, , k]) => ["bookmark_bar", "other"].includes(k)).map(([id, name, k]) => [k, { id, name, type: "folder", children: [] }]));
const custom = Object.fromEntries(ROOTS.filter(([, , k]) => !["bookmark_bar", "other"].includes(k)).map(([id, name, k]) => [k, { id, name, type: "folder", children: [] }]));
writeFileSync(join(profile, "Bookmarks"), JSON.stringify({ checksum: "0", version: 1, roots: { ...fileRoots, custom_root: custom } }));
const auditPath = join(dir, "state", "audit.jsonl");
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  OPERA_PROFILE: profile,
  XDG_CONFIG_HOME: join(dir, "config"),
  XDG_STATE_HOME: join(dir, "state-xdg"),
  OPERA_BOOKMARKS_AUDIT_PATH: auditPath,
  OPERA_CDP_URL: `http://127.0.0.1:${port}`,
  OPERA_BOOKMARKS_CDP_TIMEOUT_MS: "800",
};
function cli(...args) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const kill = setTimeout(() => p.kill("SIGKILL"), 15000);
    p.on("close", (code, sig) => (clearTimeout(kill), resolve({ code, sig, out, err, ms: Date.now() - t0 })));
  });
}
const auditLines = () => (existsSync(auditPath) ? readFileSync(auditPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const childrenOf = (id) => model.nodes.get(id).children;

resetModel();
let r = await cli("mode");
r.code === 0 && /^live:/.test(r.out) ? ok("mode: live against the stub (real discovery + OPR check)") : no(`mode: ${r.code} ${r.out}${r.err}`);

r = await cli("mkdir", "bar", "Folder", "--json");
const f1 = r.code === 0 ? JSON.parse(r.out) : null;
r = await cli("mkdir", "bar", "Folder", "--json");
const f2 = r.code === 0 ? JSON.parse(r.out) : null;
f1?.created === true && f2?.created === false && f1.id === f2.id && childrenOf("1").filter((id) => model.nodes.get(id).title === "Folder").length === 1
  ? ok("mkdir is idempotent: one folder, second call returns it")
  : no(`mkdir idempotency: ${JSON.stringify([f1, f2])} ${r.err}`);

r = await cli("add", f1?.id ?? "1", "Beta", "https://b.example.invalid/", "--json");
const b1 = r.code === 0 ? JSON.parse(r.out) : null;
r = await cli("add", f1?.id ?? "1", "Beta again", "https://b.example.invalid/", "--json");
const b2 = r.code === 0 ? JSON.parse(r.out) : null;
b1?.created === true && b2?.created === false && b1.id === b2.id && childrenOf(f1?.id ?? "1").length === 1
  ? ok("add is idempotent by URL: one bookmark, second call returns it")
  : no(`add idempotency: ${JSON.stringify([b1, b2])} ${r.err}`);

r = await cli("mv", "20", "--to", "speeddial");
r.code === 0 && model.nodes.get("20").parentId === "6" ? ok("mv moves the node into the target folder") : no(`mv: ${r.code} ${r.err} parent=${model.nodes.get("20").parentId}`);

r = await cli("rm", b1?.id ?? "x");
r.code === 0 && model.nodes.get(b1?.id)?.parentId === "9" && model.nodes.has(b1?.id)
  ? ok("rm moves into the Trash root, never a hard delete")
  : no(`rm: ${r.code} ${r.err}`);

const before = auditLines().length;
auditLines().slice(-1)[0]?.verb === "rm" ? ok("audit: a successful write appends a line") : no("audit success line");

mode = "drop-on-write";
r = await cli("mkdir", "bar", "Dropped");
const dropLine = auditLines()[before];
r.code === 1 && /CDP connection (closed|error) before Runtime\.evaluate answered/.test(r.err) && /partly applied/.test(r.err)
  ? ok(`socket dropped mid-write: exit 1, clear message (${r.ms} ms)`)
  : no(`drop: code=${r.code} sig=${r.sig} err=${JSON.stringify(r.err)}`);
r.ms < 5000 ? ok("socket dropped mid-write: exits promptly") : no(`drop took ${r.ms} ms`);
dropLine?.verb === "mkdir" && dropLine.exit === 1 && !("title" in dropLine) && !JSON.stringify(dropLine).includes("Dropped")
  ? ok("socket dropped mid-write: audit line with exit 1, id-only (no title)")
  : no(`drop audit: ${JSON.stringify(dropLine)}`);

mode = "hang-on-write";
r = await cli("add", "bar", "Never", "https://n.example.invalid/");
const hangLine = auditLines()[before + 1];
r.code === 1 && /did not answer Runtime\.evaluate within 800 ms/.test(r.err)
  ? ok(`never-answered call times out: exit 1, clear message (${r.ms} ms)`)
  : no(`hang: code=${r.code} sig=${r.sig} err=${JSON.stringify(r.err)}`);
r.ms < 5000 ? ok("never-answered call: control returns promptly") : no(`hang took ${r.ms} ms`);
hangLine?.verb === "add" && hangLine.exit === 1 && !JSON.stringify(hangLine).includes("example.invalid")
  ? ok("never-answered call: audit line with exit 1, no URL")
  : no(`hang audit: ${JSON.stringify(hangLine)}`);

mode = "normal";
r = await cli("ls", "bar");
r.code === 0 ? ok("a fast read exits at once (timers cleared on settle)") : no(`ls: ${r.code} ${r.err}`);
r.ms < 3000 ? ok(`fast read took ${r.ms} ms`) : no(`fast read took ${r.ms} ms: a timer kept Node alive`);

server.close();
console.log(`${n - fail}/${n} opera-bookmarks live CDP cases pass`);
process.exit(fail ? 1 : 0);
