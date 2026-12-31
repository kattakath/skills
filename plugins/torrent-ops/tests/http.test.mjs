import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { assertLoopback, request, mask } from "../lib/http.mjs";
import { readProwlarrKey } from "../lib/prowlarr-key.mjs";
import { startStub } from "./stub-server.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "to-http-"));

test("assertLoopback rejects a LAN host with E_NONLOOPBACK", () => {
  assert.throws(() => assertLoopback("http://10.0.0.24:8080"), { code: "E_NONLOOPBACK" });
  assert.throws(() => assertLoopback("http://example.com"), { code: "E_NONLOOPBACK" });
});

test("assertLoopback accepts 127.0.0.1, [::1], localhost", () => {
  for (const u of ["http://127.0.0.1:1", "http://[::1]:1", "http://localhost:1"]) assertLoopback(u);
});

test("assertLoopback requires scheme http:", () => {
  for (const u of ["https://127.0.0.1:1", "file:///etc/passwd", "ftp://localhost/", "ws://127.0.0.1:1"])
    assert.throws(() => assertLoopback(u), { code: "E_NONLOOPBACK" }, u);
});

test("assertLoopback rejects lookalike hosts", () => {
  for (const u of ["http://127.0.0.1.evil.com", "http://localhost.evil.com", "http://127.0.0.1@10.0.0.24/", "http://[::2]/"])
    assert.throws(() => assertLoopback(u), { code: "E_NONLOOPBACK" }, u);
});

test("request refuses non-loopback before any connection", async () => {
  await assert.rejects(request("http://10.0.0.24:1/"), { code: "E_NONLOOPBACK" });
});

test("request to a closed port throws E_UNREACHABLE", async () => {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  await assert.rejects(request(`http://127.0.0.1:${port}/`), { code: "E_UNREACHABLE" });
});

test("request to a hung port times out as E_UNREACHABLE", async () => {
  const s = http.createServer(() => {});
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  try {
    await assert.rejects(request(`http://127.0.0.1:${s.address().port}/`, { timeoutMs: 200 }), { code: "E_UNREACHABLE" });
  } finally {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

test("request parses JSON, returns text otherwise, and returns non-2xx as a result", async () => {
  const stub = await startStub({
    "GET /j": { body: { a: 1 } },
    "GET /t": { body: "hello" },
    "GET /forbidden": { status: 403, body: "Forbidden" },
  });
  try {
    const sb = ({ status, body }) => ({ status, body });
    assert.deepEqual(sb(await request(`${stub.url}/j`)), { status: 200, body: { a: 1 } });
    assert.deepEqual(sb(await request(`${stub.url}/t`)), { status: 200, body: "hello" });
    assert.deepEqual(sb(await request(`${stub.url}/forbidden`)), { status: 403, body: "Forbidden" });
  } finally {
    await stub.close();
  }
});

test("request returns headers, never follows a redirect, and raw: true keeps binary bytes", async () => {
  const bin = Buffer.from([0x64, 0xff, 0x00, 0xc3, 0x28, 0x65]);
  const stub = await startStub({
    "GET /r": { status: 301, headers: { location: "magnet:?xt=urn:btih:abc" } },
    "GET /b": { body: bin, headers: { "content-type": "application/x-bittorrent" } },
  });
  try {
    const r = await request(`${stub.url}/r`);
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, "magnet:?xt=urn:btih:abc");
    assert.equal(stub.requests.length, 1);
    const b = await request(`${stub.url}/b`, { raw: true });
    assert.ok(Buffer.isBuffer(b.body));
    assert.ok(b.body.equals(bin));
    assert.equal(b.headers["content-type"], "application/x-bittorrent");
  } finally {
    await stub.close();
  }
});

test("request upload sends one multipart file part, bytes intact", async () => {
  const bin = Buffer.from([0x64, 0xff, 0xfe, 0x00, 0x65]);
  const stub = await startStub({ "POST /api/v2/torrents/add": { body: "Ok." } });
  try {
    await request(`${stub.url}/api/v2/torrents/add`, {
      method: "POST",
      upload: { field: "torrents", filename: "a.torrent", contentType: "application/x-bittorrent", data: bin },
    });
    const rec = stub.requests[0];
    const m = /^multipart\/form-data; boundary=(\S+)$/.exec(rec.headers["content-type"]);
    assert.ok(m);
    assert.ok(rec.rawBuf.includes(bin));
    assert.match(rec.raw, /content-disposition: form-data; name="torrents"; filename="a\.torrent"/);
    assert.ok(rec.raw.trimEnd().endsWith(`--${m[1]}--`));
  } finally {
    await stub.close();
  }
});

test("request sends form bodies urlencoded, with headers and query recorded", async () => {
  const stub = await startStub({ "POST /api/v2/torrents/add": { body: "Ok." } });
  try {
    const r = await request(`${stub.url}/api/v2/torrents/add?x=1`, {
      method: "POST",
      form: { urls: "magnet:?xt=urn:btih:abc", category: "a b" },
      headers: { "x-test": "yes" },
    });
    assert.equal(r.body, "Ok.");
    const rec = stub.requests[0];
    assert.equal(rec.method, "POST");
    assert.deepEqual(rec.query, { x: "1" });
    assert.match(rec.headers["content-type"], /application\/x-www-form-urlencoded/);
    assert.equal(rec.headers["x-test"], "yes");
    assert.deepEqual(rec.form, { urls: "magnet:?xt=urn:btih:abc", category: "a b" });
  } finally {
    await stub.close();
  }
});

test("readProwlarrKey returns the key from a fixture", () => {
  const f = path.join(tmp, "config.xml");
  fs.writeFileSync(f, "<Config><ApiKey>abc123</ApiKey></Config>");
  assert.equal(readProwlarrKey(f), "abc123");
});

test("readProwlarrKey throws E_UNAVAILABLE on missing, garbled or empty, without leaking", () => {
  assert.throws(() => readProwlarrKey(path.join(tmp, "nope.xml")), { code: "E_UNAVAILABLE" });
  const g = path.join(tmp, "garbled.xml");
  fs.writeFileSync(g, "<Config><ApiKey>sekrit");
  assert.throws(() => readProwlarrKey(g), (e) => e.code === "E_UNAVAILABLE" && !e.message.includes("sekrit"));
  const e0 = path.join(tmp, "empty.xml");
  fs.writeFileSync(e0, "<Config><ApiKey></ApiKey></Config>");
  assert.throws(() => readProwlarrKey(e0), { code: "E_UNAVAILABLE" });
  const e1 = path.join(tmp, "blank.xml");
  fs.writeFileSync(e1, "<Config><ApiKey>  </ApiKey></Config>");
  assert.throws(() => readProwlarrKey(e1), { code: "E_UNAVAILABLE" });
});

test("mask replaces every occurrence and tolerates an empty secret", () => {
  assert.equal(mask("x abc123 y", "abc123"), "x *** y");
  assert.equal(mask("abc123 abc123", "abc123"), "*** ***");
  assert.equal(mask("plain", ""), "plain");
});
