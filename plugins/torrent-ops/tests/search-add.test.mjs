// search and add against loopback stubs. Hermetic (R9): HOME and XDG_CONFIG_HOME are an empty temp
// dir. The Prowlarr API key (abc123) is embedded in the stub's links and must never surface in
// any CLI output: run() asserts that on every case in this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub-server.mjs";
import http from "node:http";
import { createHash } from "node:crypto";
import { rank } from "../lib/rank.mjs";
import { prowlarrSearch } from "../lib/prowlarr.mjs";
import { failureWord } from "../lib/http.mjs";
import { btihOf, infoHashOf } from "../lib/grab.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "scripts", "torrent-ops");
const fx = (n) => join(here, "fixtures", n);
const KEY = "abc123";
const GB = 1024 ** 3;
const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);
const ID_A = "aaaaaaaa"; // g1 has infoHash HASH_A
const ID_G2 = createHash("sha1").update("g2").digest("hex").slice(0, 8); // g2 has no infoHash
const ID_G5 = createHash("sha1").update("g5").digest("hex").slice(0, 8);

function tmp() {
  return mkdtempSync(join(tmpdir(), "to-sa-"));
}
function configXml(key = KEY) {
  const p = join(tmp(), "config.xml");
  writeFileSync(p, `<Config><ApiKey>${key}</ApiKey></Config>`);
  return p;
}

// Every case in this file goes through here: no output ever carries the key.
function run(args, extra = {}) {
  const home = tmp();
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TORRENT_OPS_")));
  const env = { ...clean, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), ...extra };
  return new Promise((resolve) =>
    execFile("/bin/sh", [bin, ...args], { env, encoding: "utf8" }, (err, stdout, stderr) => {
      assert.ok(!stdout.includes(KEY), `stdout leaked the key: ${stdout}`);
      assert.ok(!stderr.includes(KEY), `stderr leaked the key: ${stderr}`);
      resolve({ status: err ? err.code : 0, stdout, stderr });
    }),
  );
}

// Prowlarr rewrites every link to its own loopback proxy (R15). In tests the proxy is the stub
// itself: PROXY_BASE is swapped for the stub's URL when the search route answers, so no case ever
// dials a live Prowlarr on 127.0.0.1:9696.
const PROXY_BASE = "http://prowlarr.invalid";
const PROXY = (n) => `${PROXY_BASE}/1/download?apikey=${KEY}&link=${n}`;
const HASH_5 = "5".repeat(40);
const RESULTS = [
  { guid: "g1", id: 1, title: "Low seeds", size: 2 * GB, seeders: 10, protocol: "torrent", indexer: "idxA", infoHash: HASH_A, magnetUrl: PROXY("one"), downloadUrl: PROXY("one") },
  { guid: "g2", id: 2, title: "Top seeds", size: 3 * GB, seeders: 99, protocol: "torrent", indexer: "idxB", magnetUrl: `magnet:?xt=urn:btih:${HASH_B}&apikey=${KEY}` },
  { guid: "g3", id: 3, title: "No link", size: GB, seeders: 500, protocol: "torrent", indexer: "idxC" },
  { guid: "g4", id: 4, title: "No size", seeders: 400, protocol: "torrent", indexer: "idxD", magnetUrl: PROXY("four") },
  { guid: "g5", id: 5, title: "Oversize", size: 50 * GB, seeders: 300, protocol: "torrent", indexer: "idxE", magnetUrl: PROXY("five") },
  { guid: "g6", id: 6, title: "Usenet", size: GB, seeders: 200, protocol: "usenet", indexer: "idxF", downloadUrl: PROXY("six") },
];
// Prowlarr's GetDownload for a magnet release: 301 to the magnet (NewznabController.cs).
const LINK_HASH = { one: HASH_A, five: HASH_5 };
const magnetRedirect = (rec) => {
  const h = LINK_HASH[rec.query.link];
  return h ? { status: 301, headers: { location: `magnet:?xt=urn:btih:${h}&tr=udp%3A%2F%2Ft.example%3A1` } } : { status: 404 };
};

// A real-shaped .torrent with non-UTF-8 bytes in `pieces`, so a UTF-8 round trip would corrupt it.
const PIECES = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0xa0, 0xa1, 0xf0, 0x28, 0x8c, 0xbc, 0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
const INFO = Buffer.concat([Buffer.from("d6:lengthi1024e4:name5:a.bin12:piece lengthi16384e6:pieces20:"), PIECES, Buffer.from("e")]);
const TORRENT = Buffer.concat([Buffer.from("d8:announce19:udp://t.example:1/a4:info"), INFO, Buffer.from("e")]);
const TORRENT_HASH = createHash("sha1").update(INFO).digest("hex");

// A stateful qBittorrent: an accepted add shows up in /torrents/info unless `drop` (the live bug:
// "Ok." answered, torrent never listed). The listed hash is the magnet's btih or the uploaded
// torrent's infohash, else `fallbackHash`.
function qbtRoutes({ add, drop, fallbackHash, listAs, preexisting = [], lateDup }) {
  const row = (h) => (typeof h === "string" ? { hash: h } : h);
  const listed = preexisting.map((h) => ({ name: "x", state: "stalledUP", size: 1, ratio: 0, added_on: 1, ...row(h) }));
  return {
    "POST /api/v2/torrents/add": (rec) => {
      // lateDup: the same torrent lands from elsewhere between the snapshot and this post.
      if (lateDup) listed.push({ name: "dup", state: "stalledDL", size: 1, ratio: 0, added_on: 1, ...row(lateDup) });
      // qBittorrent lists only what it accepted: a refusal (non-2xx, "Fails.", or JSON failures) adds nothing.
      const st = add?.status ?? 200;
      const b = add?.body;
      const accepted =
        (st === 200 || st === 202) &&
        b !== "Fails." &&
        !(b && typeof b === "object" && (b.failure_count > 0 || Number(b.success_count) + Number(b.pending_count) === 0));
      if (!drop && accepted) {
        let hash;
        if (rec.form?.urls) hash = btihOf(rec.form.urls);
        else {
          const at = rec.rawBuf.indexOf("\r\n\r\n");
          if (at >= 0) hash = infoHashOf(rec.rawBuf.subarray(at + 4));
        }
        // listAs: a hash string, or a whole row (e.g. a hybrid whose id is not the magnet's btih).
        if (listAs && typeof listAs === "object") listed.push({ name: "new", state: "metaDL", size: 0, ratio: 0, added_on: 2, ...listAs });
        else {
          hash = listAs ?? hash ?? fallbackHash;
          if (hash) listed.push({ hash, name: "new", state: "metaDL", size: 0, ratio: 0, added_on: 2 });
        }
      }
      return add;
    },
    "GET /api/v2/torrents/info": (rec) => ({
      body: rec.query.hashes ? listed.filter((t) => rec.query.hashes.split("|").includes(t.hash)) : listed,
    }),
  };
}

async function withStack(opts, fn) {
  const { results = RESULTS, add = { body: "Ok." }, search, download = magnetRedirect, drop = false, fallbackHash, listAs, preexisting, lateDup } = opts;
  let prow;
  const withBase = (rs) => JSON.parse(JSON.stringify(rs).split(PROXY_BASE).join(prow.url));
  prow = await startStub({
    "GET /api/v1/search": search ?? (() => ({ body: withBase(results) })),
    "GET /1/download": download,
    "GET /2/download": download,
  });
  const qbt = await startStub(qbtRoutes({ add, drop, fallbackHash, listAs, preexisting, lateDup }));
  try {
    const env = {
      TORRENT_OPS_PROWLARR_URL: prow.url,
      TORRENT_OPS_PROWLARR_CONFIG: configXml(),
      TORRENT_OPS_QBT_URL: qbt.url,
      TORRENT_OPS_POLICY: fx("policy.valid.json"),
      TORRENT_OPS_ADD_CONFIRM_SECONDS: "1",
      ...(opts.env ?? {}),
    };
    return await fn({ prow, qbt, env });
  } finally {
    await prow.close();
    await qbt.close();
  }
}
const posts = (qbt) => qbt.requests.filter((r) => r.method === "POST" && r.path === "/api/v2/torrents/add");

test("rank: drops no-link, no-size, oversize and non-torrent; seeders descending", () => {
  const out = rank(RESULTS, { sort: "seeders", maxSizeBytes: 10 * GB });
  assert.deepEqual(out.map((r) => r.guid), ["g2", "g1"]);
});

test("rank: no ranking means no size cap", () => {
  assert.deepEqual(rank(RESULTS, null).map((r) => r.guid), ["g5", "g2", "g1"]);
});

test("rank: ties break on size ascending, then guid", () => {
  const mk = (guid, size, seeders = 5) => ({ guid, size, seeders, magnetUrl: "magnet:?xt=urn:btih:x" });
  const out = rank([mk("b", 2), mk("a", 2), mk("c", 1), mk("z", 9, 6)], null);
  assert.deepEqual(out.map((r) => r.guid), ["z", "c", "a", "b"]);
});

test("rank: protocol absent is kept; non-torrent protocol is dropped", () => {
  const out = rank([{ guid: "x", size: 1, seeders: 1, magnetUrl: "m" }, { guid: "y", size: 1, seeders: 9, protocol: "usenet", downloadUrl: "d" }], null);
  assert.deepEqual(out.map((r) => r.guid), ["x"]);
});

test("search: numbered table with an id column, rank order, no URLs, key only in the header", () =>
  withStack({}, async ({ prow, env }) => {
    const r = await run(["search", "some query"], env);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split("\n");
    assert.match(lines[0], /^#\s+ID\s+SEEDERS\s+SIZE\s+INDEXER\s+TITLE$/);
    assert.match(lines[1], new RegExp(`^1\\s+${ID_G2}\\s+99\\s+3\\.0G\\s+idxB\\s+Top seeds$`));
    assert.match(lines[2], new RegExp(`^2\\s+${ID_A}\\s+10\\s+2\\.0G\\s+idxA\\s+Low seeds$`));
    assert.equal(lines.length, 3);
    assert.doesNotMatch(r.stdout, /magnet|apikey|http/i);
    const req = prow.requests[0];
    assert.equal(req.query.query, "some query");
    assert.equal(req.query.type, "search");
    assert.equal(req.headers["x-api-key"], KEY);
    assert.ok(!req.query.apikey);
  }));

test("search --json: no magnetUrl/downloadUrl anywhere", () =>
  withStack({}, async ({ env }) => {
    const r = await run(["search", "q", "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    const doc = JSON.parse(r.stdout);
    const rows = doc.results ?? doc;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].n, 1);
    assert.equal(rows[0].title, "Top seeds");
    assert.equal(rows[0].id, ID_G2);
    assert.equal(rows[1].id, ID_A);
    assert.doesNotMatch(r.stdout, /magnet|download|apikey|http/i);
  }));

test("search: no policy configured still ranks (no size cap)", () =>
  withStack({ env: { TORRENT_OPS_POLICY: "" } }, async ({ env }) => {
    const r = await run(["search", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout.split("\n")[1], new RegExp(`^1\\s+${ID_G5}\\s+300\\s+50\\.0G\\s+idxE\\s+Oversize$`));
  }));

test("search: query with specials is percent-encoded in the URL", () =>
  withStack({}, async ({ prow, env }) => {
    const r = await run(["search", "a&b=c d"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(prow.requests[0].query.query, "a&b=c d");
    assert.equal(prow.requests[0].query.type, "search");
  }));

test("search: missing Prowlarr config exits 3 UNAVAILABLE", () =>
  withStack({}, async ({ prow, env }) => {
    const r = await run(["search", "q"], { ...env, TORRENT_OPS_PROWLARR_CONFIG: join(tmp(), "nope.xml") });
    assert.equal(r.status, 3);
    assert.match(r.stdout, /UNAVAILABLE/);
    assert.equal(prow.requests.length, 0);
  }));

test("search: garbled Prowlarr config exits 3", () =>
  withStack({}, async ({ env }) => {
    const p = join(tmp(), "config.xml");
    writeFileSync(p, "<Config><NoKey/></Config>");
    const r = await run(["search", "q"], { ...env, TORRENT_OPS_PROWLARR_CONFIG: p });
    assert.equal(r.status, 3);
  }));

test("search: Prowlarr non-2xx exits 1 could not measure", () =>
  withStack({ search: { status: 500, body: "boom" } }, async ({ env }) => {
    const r = await run(["search", "q"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /could not measure/);
  }));

test("search: non-array body exits 1 could not measure", () =>
  withStack({ search: { body: { error: "x" } } }, async ({ env }) => {
    const r = await run(["search", "q"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /could not measure/);
  }));

test("search: Prowlarr unreachable exits 1 could not measure", async () => {
  const r = await run(["search", "q"], {
    TORRENT_OPS_PROWLARR_URL: "http://127.0.0.1:1",
    TORRENT_OPS_PROWLARR_CONFIG: configXml(),
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /could not measure/);
});

test("search: non-loopback Prowlarr exits 2 E_NONLOOPBACK", async () => {
  const r = await run(["search", "q"], {
    TORRENT_OPS_PROWLARR_URL: "http://example.com:9696",
    TORRENT_OPS_PROWLARR_CONFIG: configXml(),
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /E_NONLOOPBACK/);
});

test("search: nothing eligible prints a one-line note, exit 0", () =>
  withStack({ results: [] }, async ({ env }) => {
    const r = await run(["search", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no eligible result/);
  }));

test("usage: search/add need exactly one query; bad --pick exits 2", async () => {
  for (const args of [["search"], ["add"], ["search", "a", "b"], ["add", "a", "--pick"], ["add", "a", "--pick", "0"], ["add", "a", "--pick", "1"], ["add", "a", "--pick", "x"], ["add", "a", "--pick", "abc"], ["add", "a", "--pick", "aaaaaaaaa"], ["add", "a", "--pick", "gggggggg"], ["add", "a", "--bogus"]]) {
    const r = await run(args);
    assert.equal(r.status, 2, args.join(" "));
  }
});

test("add: valid policy posts the top magnet exactly once and prints its hash", () =>
  withStack({}, async ({ qbt, env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    const p = posts(qbt);
    assert.equal(p.length, 1);
    assert.equal(p[0].form.urls, `magnet:?xt=urn:btih:${HASH_B}&apikey=${KEY}`);
    assert.match(r.stdout, new RegExp(HASH_B));
    assert.doesNotMatch(r.stdout, /magnet|http/i);
  }));

test("add --pick <id>: fetches the Prowlarr link, posts the magnet it redirects to, never the proxy link (1.0.1)", () =>
  withStack({}, async ({ qbt, prow, env }) => {
    const r = await run(["add", "q", "--pick", ID_A.toUpperCase()], env);
    assert.equal(r.status, 0, r.stderr);
    const dl = prow.requests.filter((q) => q.path === "/1/download");
    assert.equal(dl.length, 1);
    assert.equal(dl[0].query.link, "one");
    const p = posts(qbt);
    assert.equal(p.length, 1);
    assert.match(p[0].form.urls, new RegExp(`^magnet:\\?xt=urn:btih:${HASH_A}&`));
    assert.doesNotMatch(p[0].form.urls, /download|apikey/);
    assert.equal(r.stdout, `added ${HASH_A}\n`);
  }));

test("add --pick works without a policy (non-fleet); ranks with no size cap", () =>
  withStack({ env: { TORRENT_OPS_POLICY: "" } }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_G5], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(posts(qbt)[0].form.urls, new RegExp(HASH_5));
    assert.equal(r.stdout, `added ${HASH_5}\n`);
  }));

test("add: a .torrent body is uploaded byte-for-byte as multipart `torrents`; prints its infohash", () =>
  withStack(
    { download: () => ({ body: TORRENT, headers: { "content-type": "application/x-bittorrent" } }) },
    async ({ qbt, env }) => {
      const r = await run(["add", "q", "--pick", ID_A], env);
      assert.equal(r.status, 0, r.stderr);
      const p = posts(qbt);
      assert.equal(p.length, 1);
      assert.equal(p[0].form, undefined);
      assert.match(p[0].headers["content-type"], /^multipart\/form-data; boundary=/);
      assert.match(p[0].raw, /name="torrents"; filename="add\.torrent"/);
      assert.ok(p[0].rawBuf.includes(TORRENT), "uploaded bytes differ from the .torrent");
      assert.equal(r.stdout, `added ${TORRENT_HASH}\n`);
    },
  ));

test("add: a bencoded body without the x-bittorrent type is still a torrent", () =>
  withStack({ download: () => ({ body: TORRENT }) }, async ({ env }) => {
    const r = await run(["add", "q", "--pick", ID_A], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `added ${TORRENT_HASH}\n`);
  }));

test("add: an off-loopback redirect (indexer Redirect on) is refused, 0 posts, key never printed", () =>
  withStack(
    { download: () => ({ status: 301, headers: { location: `https://tracker.example/get.torrent?apikey=${KEY}` } }) },
    async ({ qbt, env }) => {
      const r = await run(["add", "q", "--pick", ID_A], env);
      assert.equal(r.status, 1);
      assert.equal(r.stdout, "add failed: indexer redirect not loopback\n");
      assert.equal(posts(qbt).length, 0);
    },
  ));

test("add: a loopback redirect is followed to the magnet", () =>
  withStack(
    {
      download: (rec) =>
        rec.path === "/1/download"
          ? { status: 302, headers: { location: `/2/download?apikey=${KEY}&link=one` } }
          : magnetRedirect(rec),
    },
    async ({ qbt, prow, env }) => {
      const r = await run(["add", "q", "--pick", ID_A], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(prow.requests.filter((q) => q.path === "/2/download").length, 1);
      assert.match(posts(qbt)[0].form.urls, new RegExp(HASH_A));
    },
  ));

test("add: a Prowlarr download error (429, XML body) prints the status only, 0 posts", () =>
  withStack({ download: () => ({ status: 429, body: `<error code="429" description="limit for ${KEY}"/>` }) }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_A], env);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "add failed: prowlarr download answered HTTP 429\n");
    assert.equal(posts(qbt).length, 0);
  }));

test("add: a 200 that is neither a torrent nor a magnet fails, 0 posts", () =>
  withStack({ download: () => ({ body: "<html>login</html>" }) }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_A], env);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "add failed: prowlarr download returned no torrent\n");
    assert.equal(posts(qbt).length, 0);
  }));

test("add: a non-loopback indexer link is refused before any fetch", () =>
  withStack({ results: [{ ...RESULTS[0], magnetUrl: `http://indexer.example/dl?apikey=${KEY}`, downloadUrl: undefined }] }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_A], env);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "add failed: indexer link not loopback\n");
    assert.equal(posts(qbt).length, 0);
  }));

test("add: qBittorrent answers Ok. but drops the torrent: exit 1 after the confirm window, never `added` (1.0.1)", () =>
  withStack({ drop: true }, async ({ qbt, env }) => {
    const t0 = Date.now();
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "add failed: not in qBittorrent after 1s\n");
    assert.doesNotMatch(r.stdout, /added|queued/);
    assert.equal(posts(qbt).length, 1);
    assert.ok(Date.now() - t0 >= 1000, "gave up before the confirm window");
    const polls = qbt.requests.filter((q) => q.path === "/api/v2/torrents/info");
    assert.ok(polls.length >= 3, `snapshot + ${polls.length - 1} poll(s)`);
  }));

test("add: no hash knowable (magnet without btih): success is a torrent new since the pre-add snapshot", () =>
  withStack(
    {
      results: [{ ...RESULTS[1], magnetUrl: "magnet:?dn=nohash" }],
      fallbackHash: "e".repeat(40),
      preexisting: ["f".repeat(40)],
    },
    async ({ qbt, env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `added ${"e".repeat(40)}\n`);
      const info = qbt.requests.filter((q) => q.path === "/api/v2/torrents/info");
      assert.ok(info[0].query.hashes === undefined);
      assert.ok(qbt.requests.indexOf(info[0]) < qbt.requests.indexOf(posts(qbt)[0]), "snapshot was not taken before the post");
    },
  ));

test("add: qBittorrent's added_torrent_ids[0] wins over the computed hash (v2-only / wrong infoHash)", () =>
  withStack(
    {
      listAs: "9".repeat(40),
      add: { body: { success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: ["9".repeat(40)] } },
    },
    async ({ env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `added ${"9".repeat(40)}\n`);
    },
  ));

test("add: a loopback redirect to another origin (port) is refused", () =>
  withStack({ download: () => ({ status: 302, headers: { location: `http://127.0.0.1:1/x?apikey=${KEY}` } }) }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_A], env);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "add failed: indexer redirect not loopback\n");
    assert.equal(posts(qbt).length, 0);
  }));

test("btihOf: hex is lowercased, base32 converts to hex, junk is undefined", () => {
  assert.equal(btihOf(`magnet:?xt=urn:btih:${"A".repeat(40)}`), "a".repeat(40));
  // base32 of 20 zero bytes is 32 'A's; of 20 0xff bytes is 32 '7's
  assert.equal(btihOf(`magnet:?xt=urn:btih:${"A".repeat(32)}&dn=x`), "0".repeat(40));
  assert.equal(btihOf(`magnet:?xt=urn:btih:${"7".repeat(32)}`), "f".repeat(40));
  assert.equal(btihOf("magnet:?dn=x"), undefined);
});

test("infoHashOf: sha1 of the bencoded info dict; malformed input is undefined", () => {
  assert.equal(infoHashOf(TORRENT), TORRENT_HASH);
  assert.equal(infoHashOf(Buffer.from("d4:infod")), undefined);
  assert.equal(infoHashOf(Buffer.from("not bencode")), undefined);
});

test("add --pick with an unknown id exits 2 with 0 posts", () =>
  withStack({}, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", "deadbeef"], env);
    assert.equal(r.status, 2);
    assert.equal(posts(qbt).length, 0);
  }));

test("add --pick: the size cap still applies when the policy is valid (R19)", () =>
  withStack({}, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_G5], env); // the 50G result is over the cap
    assert.equal(r.status, 2);
    assert.equal(posts(qbt).length, 0);
  }));

test("add --pick: the id survives a re-rank (seeders drift between search and add)", () =>
  withStack({ results: RESULTS.map((r) => (r.guid === "g1" ? { ...r, seeders: 1000 } : r)) }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_G2], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(posts(qbt)[0].form.urls, new RegExp(HASH_B));
  }));

test("add without --pick and TORRENT_OPS_POLICY empty exits 3 UNAVAILABLE, 0 posts", () =>
  withStack({ env: { TORRENT_OPS_POLICY: "" } }, async ({ qbt, prow, env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 3);
    assert.match(r.stdout, /UNAVAILABLE/);
    assert.equal(posts(qbt).length, 0);
    assert.equal(prow.requests.length, 0);
  }));

test("add: invalid policy exits 3, 0 posts", () =>
  withStack({ env: { TORRENT_OPS_POLICY: fx("policy.invalid.json") } }, async ({ qbt, env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 3);
    assert.equal(posts(qbt).length, 0);
  }));

test("add: missing, non-JSON, ranking-less and fractional-cap policy files exit 3", () =>
  withStack({}, async ({ qbt, env }) => {
    const d = tmp();
    const junk = join(d, "junk.json");
    writeFileSync(junk, "not json");
    const noRank = join(d, "norank.json");
    writeFileSync(noRank, JSON.stringify({ version: 1 }));
    const frac = join(d, "frac.json");
    writeFileSync(frac, JSON.stringify({ ranking: { sort: "seeders", maxSizeBytes: 1.5 } }));
    for (const p of [join(d, "missing.json"), junk, noRank, frac]) {
      const r = await run(["add", "q"], { ...env, TORRENT_OPS_POLICY: p });
      assert.equal(r.status, 3, p);
    }
    assert.equal(posts(qbt).length, 0);
  }));

test("add: every result ineligible exits 1 no eligible result, 0 posts", () =>
  withStack({ results: [RESULTS[2], RESULTS[3], RESULTS[4], RESULTS[5]] }, async ({ qbt, env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /no eligible result/);
    assert.equal(posts(qbt).length, 0);
  }));

test("add: qBittorrent answering Fails. exits 1 add failed, no URL printed", () =>
  withStack({ add: { body: "Fails." } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /add failed/);
    assert.doesNotMatch(r.stdout + r.stderr, /magnet|http/i);
  }));

test("add: qBittorrent 415 and unreachable exit 1 add failed", async () => {
  await withStack({ add: { status: 415, body: "bad" } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /add failed/);
  });
  await withStack({}, async ({ env }) => {
    const r = await run(["add", "q"], { ...env, TORRENT_OPS_QBT_URL: "http://127.0.0.1:1" });
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /add failed/);
  });
});

test("add: qBittorrent >=5.2 JSON, 200 success is confirmed by the magnet's btih (R20)", () =>
  withStack({ add: { body: { success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: [HASH_B] } } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `added ${HASH_B}\n`);
  }));

test("add: with no hash of its own, qBittorrent's added_torrent_ids[0] is the poll key (R20)", () =>
  withStack(
    {
      results: [{ ...RESULTS[1], magnetUrl: "magnet:?dn=nohash" }],
      fallbackHash: "c".repeat(40),
      add: { body: { success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: ["C".repeat(40)] } },
    },
    async ({ env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `added ${"c".repeat(40)}\n`);
    },
  ));

// The live 1.0.1 bug: a hybrid added by v1 magnet is listed under a v2-derived id; `add` must print
// the stable v1 hash that `list` shows and every verb accepts.
const HY_V2 = "df3a778b" + "6".repeat(56);
const HYBRID_ROW = { hash: HY_V2.slice(0, 40), infohash_v1: HASH_B, infohash_v2: HY_V2 };

test("add: a hybrid listed under its v2 id is matched by infohash_v1 and printed as v1 (1.0.2)", () =>
  withStack(
    { listAs: HYBRID_ROW, add: { body: { success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: [HY_V2.slice(0, 40)] } } },
    async ({ env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `added ${HASH_B}\n`);
    },
  ));

test("add: a hybrid matched only by qBittorrent's added id (no v1 in the result) still prints v1", () =>
  withStack(
    {
      results: [{ ...RESULTS[1], magnetUrl: "magnet:?dn=nohash" }],
      listAs: HYBRID_ROW,
      add: { body: { success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: [HY_V2.slice(0, 40)] } },
    },
    async ({ env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `added ${HASH_B}\n`);
    },
  ));

test("add: already listed (under any of its hashes) prints already in qBittorrent, exit 0, nothing posted", () =>
  withStack({ preexisting: [HYBRID_ROW] }, async ({ qbt, env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `already in qBittorrent: ${HASH_B}\n`);
    assert.equal(posts(qbt).length, 0);
    const j = await run(["add", "q", "--json"], env);
    assert.deepEqual(JSON.parse(j.stdout), { added: false, already: true, hash: HASH_B });
  }));

test("add: a 409 whose torrent is now listed (landed from another indexer) is already in qBittorrent, exit 0", () =>
  withStack(
    { lateDup: HYBRID_ROW, add: { status: 409, body: { success_count: 0, pending_count: 0, failure_count: 1, added_torrent_ids: [] } } },
    async ({ qbt, env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `already in qBittorrent: ${HASH_B}\n`);
      assert.equal(posts(qbt).length, 1);
    },
  ));

test("add: qBittorrent >=5.2 JSON, 202 pending is success; falls back to the btih", () =>
  withStack({ add: { status: 202, body: { success_count: 0, pending_count: 1, failure_count: 0, added_torrent_ids: [] } } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`added ${HASH_B}`));
  }));

test("add: qBittorrent >=5.2 JSON, 409 all failed exits 1 add failed", () =>
  withStack({ add: { status: 409, body: { success_count: 0, pending_count: 0, failure_count: 1, added_torrent_ids: [] } } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /add failed/);
  }));

test("add: JSON 200 with failure_count > 0 or nothing added is a failure", async () => {
  for (const body of [{ success_count: 1, pending_count: 0, failure_count: 1 }, { success_count: 0, pending_count: 0, failure_count: 0 }]) {
    await withStack({ add: { body } }, async ({ env }) => {
      const r = await run(["add", "q"], env);
      assert.equal(r.status, 1);
      assert.match(r.stdout, /add failed/);
    });
  }
});

test("search: a Prowlarr 500 whose body echoes the key leaks nothing", () =>
  withStack({ search: { status: 500, body: `error for apikey ${KEY}` } }, async ({ env }) => {
    const r = await run(["search", "q"], env);
    assert.equal(r.status, 1);
  }));

test("add --json: hash only, no URL", () =>
  withStack({}, async ({ env }) => {
    const r = await run(["add", "q", "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { added: true, hash: HASH_B });
  }));

test("search: a title with ANSI/newline cannot fake rows", () =>
  withStack({ results: [{ ...RESULTS[0], title: "evil\u001b[31m\nfake row" }] }, async ({ env }) => {
    const r = await run(["search", "q"], env);
    assert.equal(r.stdout.trim().split("\n").length, 2);
    assert.doesNotMatch(r.stdout, /\u001b/);
  }));

test("add: a text/plain body that parses as a JSON object is treated as JSON (R28)", () =>
  withStack({ add: { body: JSON.stringify({ success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: [HASH_B] }) } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `added ${HASH_B}\n`);
  }));

test("prowlarrSearch: a slow answer past the injected timeout throws a timed-out E_UNREACHABLE (R28)", async () => {
  const server = http.createServer(() => {}); // accepts, never answers
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    await assert.rejects(prowlarrSearch(url, KEY, "q", { timeoutMs: 100 }), (e) => e.code === "E_UNREACHABLE" && e.timedOut === true);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test("failureWord: a timeout reads timed out, a connection error reads unreachable (R28)", () => {
  assert.equal(failureWord(Object.assign(new Error("x"), { code: "E_UNREACHABLE", timedOut: true })), "timed out");
  assert.equal(failureWord(Object.assign(new Error("x"), { code: "E_UNREACHABLE" })), "unreachable");
});

test("search: a refused connection stays could not measure: prowlarr unreachable", async () => {
  const r = await run(["search", "q"], { TORRENT_OPS_PROWLARR_URL: "http://127.0.0.1:1", TORRENT_OPS_PROWLARR_CONFIG: configXml() });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /could not measure: prowlarr unreachable/);
});
