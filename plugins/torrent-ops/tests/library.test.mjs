// library and library sync against loopback stubs of Radarr/Sonarr (v3 API) and Jackett, and a
// fake torrent-library-sync. Hermetic (R9): HOME and XDG_CONFIG_HOME are an empty temp dir; PATH
// is a temp bin dir plus this node's dir. Every case asserts the API keys and the fixture title
// never reach stdout or stderr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "scripts", "torrent-ops");
const NODE_DIR = dirname(process.execPath);
const RKEY = "radarrfix"; // synthetic fixture, low entropy so the leak gate stays quiet
const SKEY = "sonarrfix";
const TITLE = "Some Film Title 2026";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
function configXml(key) {
  const p = join(tmp("to-lib-"), "config.xml");
  writeFileSync(p, `<Config><Port>7878</Port><ApiKey>${key}</ApiKey></Config>`);
  return p;
}
function fakeBin(tools = {}) {
  const dir = tmp("to-bin-");
  for (const [name, body] of Object.entries(tools)) {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  }
  return dir;
}
function run(args, extra = {}, tools = {}) {
  const home = tmp("to-home-");
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TORRENT_OPS_")));
  const env = { ...clean, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: `${fakeBin(tools)}:${NODE_DIR}`, ...extra };
  return new Promise((resolve) =>
    execFile("/bin/sh", [bin, ...args], { env, encoding: "utf8" }, (err, stdout, stderr) => {
      for (const secret of [RKEY, SKEY, TITLE]) {
        assert.ok(!stdout.includes(secret), `stdout leaked ${secret}: ${stdout}`);
        assert.ok(!stderr.includes(secret), `stderr leaked ${secret}: ${stderr}`);
      }
      resolve({ status: err ? err.code : 0, stdout, stderr });
    }),
  );
}

// A Radarr/Sonarr stub: answers only with the right X-Api-Key (401 otherwise, as the apps do).
function arrRoutes(key, { missing = 4, queue = 2, imported = 3, health = [], over = {} } = {}) {
  const guard = (fn) => (rec) => (rec.headers["x-api-key"] === key ? fn(rec) : { status: 401, body: "Unauthorized" });
  return {
    "GET /api/v3/wanted/missing": guard(() => ({ body: { page: 1, pageSize: 1, totalRecords: missing, records: [{ title: TITLE }] } })),
    "GET /api/v3/queue": guard(() => ({ body: { page: 1, pageSize: 1, totalRecords: queue, records: [{ title: TITLE }] } })),
    "GET /api/v3/history/since": guard(() => ({ body: Array.from({ length: imported }, () => ({ sourceTitle: TITLE, eventType: "downloadFolderImported" })) })),
    "GET /api/v3/health": guard(() => ({ body: health })),
    ...over,
  };
}

async function withLibrary(opts, fn) {
  const radarr = await startStub(arrRoutes(RKEY, opts.radarr ?? {}));
  const sonarr = await startStub(arrRoutes(SKEY, opts.sonarr ?? {}));
  const jackett = await startStub({ "GET /": { status: 301, headers: { location: "/UI/Dashboard" } } });
  try {
    const env = {
      TORRENT_OPS_RADARR_URL: radarr.url,
      TORRENT_OPS_RADARR_CONFIG: configXml(RKEY),
      TORRENT_OPS_SONARR_URL: sonarr.url,
      TORRENT_OPS_SONARR_CONFIG: configXml(SKEY),
      TORRENT_OPS_JACKETT_URL: jackett.url,
      ...(opts.env ?? {}),
    };
    return await fn({ radarr, sonarr, jackett, env });
  } finally {
    await radarr.close();
    await sonarr.close();
    await jackett.close();
  }
}

const ERR_HEALTH = [
  { source: "IndexerStatusCheck", type: "error", message: "Indexers unavailable due to failures", wikiUrl: "x" },
  { source: "RemotePathMappingCheck", type: "warning", message: `Remote client places ${TITLE} in /downloads`, wikiUrl: "x" },
  { source: "UpdateCheck", type: "notice", message: "n" },
];

test("library: counts per app, Jackett reachable, CLEAN exit 0; queries are the v3 endpoints with the key header", () =>
  withLibrary({}, async ({ radarr, env }) => {
    const r = await run(["library"], env);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trimEnd().split("\n");
    assert.deepEqual(lines[0].split(/\s+/), ["APP", "WANTED", "QUEUED", "IMPORTED_7D", "HEALTH"]);
    assert.match(lines[1], /^radarr\s+4\s+2\s+3\s+0 error, 0 warning$/);
    assert.match(lines[2], /^sonarr\s+4\s+2\s+3\s+0 error, 0 warning$/);
    assert.match(lines[3], /^jackett\s+-\s+-\s+-\s+reachable$/);
    assert.equal(lines.at(-1), "CLEAN");
    const since = radarr.requests.find((q) => q.path === "/api/v3/history/since");
    assert.equal(since.query.eventType, "3");
    const ageDays = (Date.now() - Date.parse(since.query.date)) / 86400000;
    assert.ok(ageDays > 6.99 && ageDays < 7.01, `date is ${ageDays} days back`);
    assert.equal(radarr.requests.find((q) => q.path === "/api/v3/queue").query.pageSize, "1");
    assert.ok(radarr.requests.every((q) => !q.query.apikey), "the key never goes in the query string");
  }));

test("library: an error-level health item is FINDINGS exit 1; only type counts and source names print, never messages", () =>
  withLibrary({ radarr: { health: ERR_HEALTH } }, async ({ env }) => {
    const r = await run(["library"], env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^radarr\s+4\s+2\s+3\s+1 error \(IndexerStatusCheck\), 1 warning \(RemotePathMappingCheck\)$/m);
    assert.equal(r.stdout.trimEnd().split("\n").at(-1), "FINDINGS");
    assert.doesNotMatch(r.stdout, /Indexers unavailable|downloads/);
  }));

test("library: warnings alone stay CLEAN (spec D4: warnings do not fail)", () =>
  withLibrary({ sonarr: { health: [ERR_HEALTH[1]] } }, async ({ env }) => {
    const r = await run(["library"], env);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /CLEAN\n$/);
  }));

test("library --json: status and per-app counts; a junk source becomes `other`", () =>
  withLibrary({ radarr: { health: [{ source: "Bad Source; rm", type: "error", message: TITLE }] } }, async ({ env }) => {
    const r = await run(["library", "--json"], env);
    assert.equal(r.status, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.status, "FINDINGS");
    assert.deepEqual(j.apps.radarr, { status: "ok", wanted: 4, queued: 2, imported7d: 3, health: { error: 1, warning: 0, notice: 0, sources: { error: ["other"], warning: [] } } });
    assert.equal(j.apps.sonarr.status, "ok");
    assert.deepEqual(j.apps.jackett, { status: "reachable" });
  }));

test("library: no API key for either app is UNAVAILABLE exit 3, with no request made", () =>
  withLibrary({}, async ({ radarr, sonarr, env }) => {
    const none = join(tmp("to-none-"), "config.xml");
    const r = await run(["library"], { ...env, TORRENT_OPS_RADARR_CONFIG: none, TORRENT_OPS_SONARR_CONFIG: none });
    assert.equal(r.status, 3);
    assert.match(r.stdout, /UNAVAILABLE\n$/);
    assert.match(r.stdout, /radarr .*unavailable: no API key/);
    assert.equal(radarr.requests.length + sonarr.requests.length, 0);
  }));

test("library: one app without a key does not fail the other (a stranger may run one app)", () =>
  withLibrary({}, async ({ env }) => {
    const r = await run(["library"], { ...env, TORRENT_OPS_SONARR_CONFIG: join(tmp("to-none-"), "config.xml") });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /^sonarr\s+-\s+-\s+-\s+unavailable/m);
  }));

test("library: an unreachable app or Jackett is COULD_NOT_MEASURE exit 1", async () => {
  await withLibrary({}, async ({ env }) => {
    const r = await run(["library"], { ...env, TORRENT_OPS_SONARR_URL: "http://127.0.0.1:1" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^sonarr\s+-\s+-\s+-\s+unreachable: unreachable$/m);
    assert.match(r.stdout, /COULD_NOT_MEASURE\n$/);
  });
  await withLibrary({}, async ({ env }) => {
    const r = await run(["library"], { ...env, TORRENT_OPS_JACKETT_URL: "http://127.0.0.1:1" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /COULD_NOT_MEASURE\n$/);
  });
});

test("library: a wrong key (401) or a 500 echoing the key is COULD_NOT_MEASURE, key masked", () =>
  withLibrary({ radarr: { over: { "GET /api/v3/health": { status: 500, body: `boom ${RKEY}` } } } }, async ({ env }) => {
    const r = await run(["library"], { ...env, TORRENT_OPS_SONARR_CONFIG: configXml("wrongkey") });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^radarr .*odd: HTTP 500$/m);
    assert.match(r.stdout, /^sonarr .*odd: HTTP 401$/m);
  }));

test("library: a non-loopback app URL exits 2 E_NONLOOPBACK", () =>
  withLibrary({}, async ({ env }) => {
    const r = await run(["library"], { ...env, TORRENT_OPS_RADARR_URL: "http://example.invalid:7878" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /E_NONLOOPBACK/);
  }));

test("library: unknown arguments exit 2", async () => {
  for (const args of [["library", "frob"], ["library", "sync", "now"], ["library", "--all"]]) {
    assert.equal((await run(args)).status, 2, args.join(" "));
  }
});

test("library sync: UNAVAILABLE exit 3 when torrent-library-sync is not on PATH", async () => {
  const r = await run(["library", "sync"]);
  assert.equal(r.status, 3);
  assert.equal(r.stdout, "UNAVAILABLE: torrent-library-sync is not on PATH\n");
});

test("library sync: runs the tool, relays none of its output; exit 0 is done, non-zero is failed", async () => {
  const ok = await run(["library", "sync"], {}, { "torrent-library-sync": `printf '%s\\n' '${TITLE}'; printf '%s\\n' '${RKEY}' >&2; exit 0` });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, "library sync done\n");
  const bad = await run(["library", "sync", "--json"], {}, { "torrent-library-sync": `printf '%s\\n' '${TITLE}'; exit 4` });
  assert.equal(bad.status, 1);
  assert.deepEqual(JSON.parse(bad.stdout), { status: "FAILED", exit: 4 });
});
