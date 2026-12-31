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

const PROXY = (n) => `http://127.0.0.1:9696/1/download?apikey=${KEY}&link=${n}`;
const RESULTS = [
  { guid: "g1", id: 1, title: "Low seeds", size: 2 * GB, seeders: 10, protocol: "torrent", indexer: "idxA", infoHash: HASH_A, magnetUrl: PROXY("one"), downloadUrl: PROXY("one") },
  { guid: "g2", id: 2, title: "Top seeds", size: 3 * GB, seeders: 99, protocol: "torrent", indexer: "idxB", magnetUrl: `magnet:?xt=urn:btih:${HASH_B}&apikey=${KEY}` },
  { guid: "g3", id: 3, title: "No link", size: GB, seeders: 500, protocol: "torrent", indexer: "idxC" },
  { guid: "g4", id: 4, title: "No size", seeders: 400, protocol: "torrent", indexer: "idxD", magnetUrl: PROXY("four") },
  { guid: "g5", id: 5, title: "Oversize", size: 50 * GB, seeders: 300, protocol: "torrent", indexer: "idxE", magnetUrl: PROXY("five") },
  { guid: "g6", id: 6, title: "Usenet", size: GB, seeders: 200, protocol: "usenet", indexer: "idxF", downloadUrl: PROXY("six") },
];

async function withStack(opts, fn) {
  const { results = RESULTS, add = { body: "Ok." }, search } = opts;
  const prow = await startStub({ "GET /api/v1/search": search ?? { body: results } });
  const qbt = await startStub({ "POST /api/v2/torrents/add": add });
  try {
    const env = {
      TORRENT_OPS_PROWLARR_URL: prow.url,
      TORRENT_OPS_PROWLARR_CONFIG: configXml(),
      TORRENT_OPS_QBT_URL: qbt.url,
      TORRENT_OPS_POLICY: fx("policy.valid.json"),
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

test("add --pick <id> posts that result and prints its infoHash (R15, R27)", () =>
  withStack({}, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_A.toUpperCase()], env);
    assert.equal(r.status, 0, r.stderr);
    const p = posts(qbt);
    assert.equal(p.length, 1);
    assert.equal(p[0].form.urls, PROXY("one"));
    assert.match(r.stdout, new RegExp(HASH_A));
  }));

test("add --pick works without a policy (non-fleet); ranks with no size cap", () =>
  withStack({ env: { TORRENT_OPS_POLICY: "" } }, async ({ qbt, env }) => {
    const r = await run(["add", "q", "--pick", ID_G5], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(posts(qbt)[0].form.urls, PROXY("five"));
    assert.match(r.stdout, /queued/);
  }));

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

test("add: qBittorrent >=5.2 JSON, 200 success prints added_torrent_ids[0] (R20)", () =>
  withStack({ add: { body: { success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: ["c".repeat(40)] } } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`added ${"c".repeat(40)}`));
  }));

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
  withStack({ add: { body: JSON.stringify({ success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: ["d".repeat(40)] }) } }, async ({ env }) => {
    const r = await run(["add", "q"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`added ${"d".repeat(40)}`));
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
