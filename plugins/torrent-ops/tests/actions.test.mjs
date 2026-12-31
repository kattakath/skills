// pause | resume | recheck | reannounce | remove against the loopback stub. Hermetic (R9).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "scripts", "torrent-ops");

function run(args, extra = {}) {
  const home = mkdtempSync(join(tmpdir(), "to-home-"));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TORRENT_OPS_")));
  const env = { ...clean, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), ...extra };
  return new Promise((resolve) =>
    execFile("/bin/sh", [bin, ...args], { env, encoding: "utf8" }, (err, stdout, stderr) =>
      resolve({ status: err ? err.code : 0, stdout, stderr }),
    ),
  );
}

const H1 = "aaaaaaaa" + "1".repeat(32);
const H2 = "bbbbbbbb" + "2".repeat(32);
const H3 = "bbbbbbbb" + "3".repeat(32); // shares the 8-char prefix with H2
const LIST = [H1, H2, H3].map((hash) => ({ hash, name: "SECRET NAME", state: "stalledUP", size: 1, ratio: 1, added_on: 1, tags: "" }));

function routes(version = "2.11.4", extra = {}) {
  const ok = { status: 200, body: "" };
  return {
    "GET /api/v2/app/webapiVersion": typeof version === "string" ? { body: version } : version,
    "GET /api/v2/torrents/info": { body: LIST },
    "POST /api/v2/torrents/stop": ok,
    "POST /api/v2/torrents/start": ok,
    "POST /api/v2/torrents/pause": ok,
    "POST /api/v2/torrents/resume": ok,
    "POST /api/v2/torrents/recheck": ok,
    "POST /api/v2/torrents/reannounce": ok,
    "POST /api/v2/torrents/delete": ok,
    ...extra,
  };
}
async function withStub(r, fn) {
  const stub = await startStub(r);
  try {
    return await fn(stub, { TORRENT_OPS_QBT_URL: stub.url });
  } finally {
    await stub.close();
  }
}
const posts = (s) => s.requests.filter((q) => q.method === "POST");

test("qBittorrent >= 2.11: pause/resume post stop/start; recheck/reannounce unchanged; hashes joined by |", () =>
  withStub(routes("2.11.4"), async (s, env) => {
    const cases = [
      ["pause", "stop", "pause sent 2"],
      ["resume", "start", "resume sent 2"],
      ["recheck", "recheck", "recheck sent 2"],
      ["reannounce", "reannounce", "reannounce sent 2"],
    ];
    for (const [verb, ep, out] of cases) {
      const before = posts(s).length;
      const r = await run([verb, H1.toUpperCase(), H2], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), out);
      const p = posts(s).slice(before);
      assert.equal(p.length, 1);
      assert.equal(p[0].path, `/api/v2/torrents/${ep}`);
      assert.equal(p[0].form.hashes, `${H1}|${H2}`);
    }
    // 1.0.2: even a full hash is mapped to the current id through the list (one read per call).
    assert.equal(s.requests.filter((q) => q.path === "/api/v2/torrents/info").length, cases.length);
  }));

// A hybrid torrent added by v1 magnet: after metadata qBittorrent's id is the truncated v2 hash
// (SessionImpl::handleTorrentInfoHashChanged), while `add` and `list` show the stable v1 hash.
const V1 = "9a3f34eb" + "4".repeat(32);
const V2 = "df3a778b" + "5".repeat(56);
const HYBRID = { hash: V2.slice(0, 40), infohash_v1: V1, infohash_v2: V2, name: "hy", state: "downloading", size: 1, ratio: 0, added_on: 2, tags: "" };

test("hybrid: the v1 hash, a v1 prefix, the full v2 and the id all resolve to the current id", () =>
  withStub(routes("2.11.4", { "GET /api/v2/torrents/info": { body: [...LIST, HYBRID] } }), async (s, env) => {
    for (const arg of [V1, V1.slice(0, 8), V2, V2.slice(0, 40), "df3a778b"]) {
      const before = posts(s).length;
      const r = await run(["recheck", arg], env);
      assert.equal(r.status, 0, `${arg}: ${r.stderr}`);
      assert.equal(posts(s).slice(before)[0].form.hashes, V2.slice(0, 40), arg);
    }
  }));

test("a 41-64 hex argument that matches nothing exits 2; over 64 hex is usage", () =>
  withStub(routes(), async (s, env) => {
    assert.equal((await run(["pause", H1 + "0"], env)).status, 2);
    assert.equal((await run(["pause", "a".repeat(65)], env)).status, 2);
    assert.equal(posts(s).length, 0);
  }));

test("qBittorrent < 2.11: pause/resume post pause/resume", () =>
  withStub(routes("2.9.3"), async (s, env) => {
    assert.equal((await run(["pause", H1], env)).status, 0);
    assert.equal((await run(["resume", H1], env)).status, 0);
    assert.deepEqual(posts(s).map((q) => q.path), ["/api/v2/torrents/pause", "/api/v2/torrents/resume"]);
  }));

test("webapiVersion non-2xx or unparseable: could not measure, exit 1, 0 posts", async () => {
  for (const v of [{ status: 403, body: "no" }, "garbage"]) {
    await withStub(routes(v), async (s, env) => {
      const r = await run(["pause", H1], env);
      assert.equal(r.status, 1);
      assert.match(r.stdout, /could not measure/);
      assert.equal(posts(s).length, 0);
    });
  }
});

test("remove posts deleteFiles=false to torrents/delete and prints removed N", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["remove", H1], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "remove sent 1");
    const p = posts(s);
    assert.equal(p.length, 1);
    assert.equal(p[0].path, "/api/v2/torrents/delete");
    assert.equal(p[0].form.deleteFiles, "false");
    assert.equal(p[0].form.hashes, H1);
  }));

test("remove has no flag that changes deleteFiles: unknown flag exits 2, 0 posts", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["remove", H1, "--delete-files"], env);
    assert.equal(r.status, 2);
    assert.equal(posts(s).length, 0);
  }));

test("8+ hex prefix matching exactly one torrent resolves it; list fetched only then", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["pause", "AAAAAAAA", H2], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(posts(s)[0].form.hashes, `${H1}|${H2}`);
    assert.equal(s.requests.filter((q) => q.path === "/api/v2/torrents/info").length, 1);
  }));

test("ambiguous prefix exits 2 with 0 posts; names never printed", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["remove", H1, "bbbbbbbb"], env);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /ambiguous/);
    assert.equal(posts(s).length, 0);
    assert.doesNotMatch(r.stdout + r.stderr, /SECRET NAME/);
  }));

test("no-match prefix exits 2 with 0 posts, even when another argument is valid", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["pause", H1, "deadbeef"], env);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /no torrent/);
    assert.equal(posts(s).length, 0);
  }));

test("non-hex, short, or missing arguments exit 2 with 0 requests", () =>
  withStub(routes(), async (s, env) => {
    for (const args of [["pause", "not-a-hash"], ["pause", "abcdef1"], ["pause", H1, "zz"], ["pause", "g".repeat(40)], ["remove", "a".repeat(65)], ["resume"]]) {
      const r = await run(args, env);
      assert.equal(r.status, 2, args.join(" "));
    }
    assert.equal(s.requests.length, 0);
  }));

test("duplicate arguments collapse (case-insensitively)", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["recheck", H1, H1.toUpperCase(), "aaaaaaaa"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "recheck sent 1");
    assert.equal(posts(s)[0].form.hashes, H1);
  }));

test("action non-2xx: exit 1, one failed line", () =>
  withStub(routes("2.11.4", { "POST /api/v2/torrents/delete": { status: 403, body: "Forbidden" } }), async (_s, env) => {
    const r = await run(["remove", H1], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /remove failed/);
  }));

test("qBittorrent down: could not measure, exit 1", async () => {
  const r = await run(["recheck", H1], { TORRENT_OPS_QBT_URL: "http://127.0.0.1:1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /could not measure/);
});

test("non-loopback URL exits 2", async () => {
  const r = await run(["recheck", H1], { TORRENT_OPS_QBT_URL: "http://example.com:8080" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /E_NONLOOPBACK/);
});

test("a full 40-hex hash absent from the list is still sent, and the line says sent (never overclaims)", () =>
  withStub(routes(), async (s, env) => {
    const ghost = "c".repeat(40);
    const r = await run(["pause", ghost], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "pause sent 1");
    assert.equal(posts(s)[0].form.hashes, ghost);
  }));

test("action verbs take --json: {verb, sent}; --json alone is still usage (exit 2)", () =>
  withStub(routes(), async (s, env) => {
    const r = await run(["pause", H1, "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { verb: "pause", sent: 1 });
    const bare = await run(["remove", "--json"], env);
    assert.equal(bare.status, 2);
    assert.equal(posts(s).length, 1);
  }));

test("qbtAction itself refuses an empty list, `all` and any non-40-hex item before any request", async () => {
  const { qbtAction } = await import("../lib/qbt.mjs");
  await withStub(routes(), async (s) => {
    for (const bad of [[], ["all"], [H1, "all"], ["abcdef12"], [H1.toUpperCase()], [H1 + "0"], ["a|b"]]) {
      await assert.rejects(() => qbtAction(s.url, "remove", bad), (e) => e.code === "E_BAD_HASHES");
    }
    assert.equal(s.requests.length, 0);
    await qbtAction(s.url, "recheck", [H1]);
    assert.equal(posts(s).length, 1);
  });
});
