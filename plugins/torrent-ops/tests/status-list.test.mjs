// status and list against the loopback stub. Hermetic (R9): HOME and XDG_CONFIG_HOME are an empty
// temp dir. The CLI runs async (execFile) because the stub lives in this process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub-server.mjs";
import { renderTable, sanitize, humanSize, humanAge } from "../lib/table.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "scripts", "torrent-ops");
const NOW = Math.floor(Date.now() / 1000);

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

const t = (hash, name, state, tags, over = {}) => ({
  hash, name, state, size: 1.5 * 1024 ** 3, ratio: 1.234, added_on: NOW - 3 * 86400, tags, ...over,
});
const THREE = [
  t("aaaaaaaa11111111", "Alpha", "stalledUP", ""),
  t("bbbbbbbb22222222", "Beta", "downloading", "unregistered, other"),
  t("cccccccc33333333", "Gamma", "stalledUP", "", { added_on: NOW - 5 * 3600 }),
];
const info = (rows) => ({ "GET /api/v2/torrents/info": { body: rows } });
async function withStub(routes, fn) {
  const stub = await startStub(routes);
  try {
    return await fn(stub, { TORRENT_OPS_QBT_URL: stub.url });
  } finally {
    await stub.close();
  }
}

test("status: FINDINGS with unregistered 1, state counts, exit 0", () =>
  withStub(info(THREE), async (_s, env) => {
    const r = await run(["status"], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /FINDINGS/);
    assert.match(r.stdout, /unregistered 1/);
    assert.match(r.stdout, /stalledUP 2/);
    assert.match(r.stdout, /downloading 1/);
    assert.equal(r.stdout.trim().split("\n").pop(), "FINDINGS");
  }));

test("status --json: counts.unregistered, counts.issue, states, status", () =>
  withStub(info(THREE), async (_s, env) => {
    const r = await run(["status", "--json"], env);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.counts.unregistered, 1);
    assert.equal(j.counts.issue, 0);
    assert.equal(j.counts.other, 1);
    assert.deepEqual(j.states, { stalledUP: 2, downloading: 1 });
    assert.equal(j.status, "FINDINGS");
  }));

test("status: no error tags is CLEAN; the issue tag alone is FINDINGS (R4)", async () => {
  await withStub(info([t("a1", "A", "stalledUP", ""), t("b1", "B", "uploading", "keep")]), async (_s, env) => {
    const j = JSON.parse((await run(["status", "--json"], env)).stdout);
    assert.equal(j.status, "CLEAN");
    assert.equal(j.counts.unregistered, 0);
    assert.equal(j.counts.issue, 0);
    assert.match((await run(["status"], env)).stdout, /CLEAN\s*$/);
  });
  await withStub(info([t("a1", "A", "stalledUP", "issue")]), async (_s, env) => {
    const j = JSON.parse((await run(["status", "--json"], env)).stdout);
    assert.equal(j.status, "FINDINGS");
    assert.equal(j.counts.issue, 1);
  });
});

test("list: 3 rows with hash(8) state size ratio age name", () =>
  withStub(info(THREE), async (_s, env) => {
    const r = await run(["list"], env);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trimEnd().split("\n");
    assert.deepEqual(lines[0].split(/\s+/), ["HASH", "STATE", "SIZE", "RATIO", "AGE", "NAME"]);
    const rows = lines.slice(1);
    assert.equal(rows.length, 3);
    const beta = rows.find((l) => l.includes("Beta")).split(/\s+/);
    assert.deepEqual(beta, ["bbbbbbbb", "downloading", "1.5G", "1.23", "3d", "Beta"]);
    assert.match(rows.find((l) => l.includes("Gamma")), /\b5h\b/);
  }));

test("list: ANSI escapes and newlines in a name collapse to one row", () =>
  withStub(info([t("dddddddd44444444", "a\x1b[31mb\nc", "stalledUP", "")]), async (_s, env) => {
    const r = await run(["list"], env);
    const rows = r.stdout.trimEnd().split("\n").slice(1);
    assert.equal(rows.length, 1);
    assert.match(rows[0], /\sabc$/);
    assert.ok(!r.stdout.includes("\x1b"));
  }));

test("list --json: sanitised string fields, capped, tags as an array", () =>
  withStub(info([t("dd\x1b[1mdd", "x\x07y\u009bz", "stalledUP", "p\x1b[0mq, r"), ...THREE]), async (_s, env) => {
    const r = await run(["list", "--json"], { ...env, TORRENT_OPS_MAX_ROWS: "2" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(r.stdout.replace(/\n$/, "")));
    const j = JSON.parse(r.stdout);
    assert.equal(j.total, 4);
    assert.equal(j.torrents.length, 2);
    const first = j.torrents.find((x) => x.name === "xyz");
    assert.equal(first.hash, "dddd");
    assert.deepEqual(first.tags, ["pq", "r"]);
    assert.equal(typeof first.addedOn, "number");
  }));

test("list: output.maxRows caps the table with a (+N more) line", () =>
  withStub(info(THREE), async (_s, env) => {
    const r = await run(["list"], { ...env, TORRENT_OPS_MAX_ROWS: "2" });
    const lines = r.stdout.trimEnd().split("\n");
    assert.equal(lines.length, 1 + 2 + 1);
    assert.equal(lines.at(-1), "(+1 more)");
  }));

test("qBittorrent unreachable: exit 1, one line naming qbittorrent, no table, both verbs", async () => {
  const stub = await startStub({});
  const url = stub.url;
  await stub.close();
  for (const verb of ["status", "list"]) {
    const r = await run([verb], { TORRENT_OPS_QBT_URL: url });
    assert.equal(r.status, 1, verb);
    assert.match(r.stdout, /^could not measure: qbittorrent/);
    assert.equal(r.stdout.trimEnd().split("\n").length, 1);
    assert.ok(!/HASH|CLEAN|FINDINGS/.test(r.stdout));
  }
});

test("non-2xx or a non-array body is could not measure, never a table (R12)", async () => {
  const bad = [
    { status: 403, body: "Forbidden" },
    { status: 500, body: [] },
    { body: { error: "x" } },
    { body: [1, "x"] },
    { headers: { "content-type": "application/json" }, body: "{not json" },
    { body: "plain text" },
  ];
  for (const route of bad) {
    await withStub({ "GET /api/v2/torrents/info": route }, async (_s, env) => {
      for (const verb of ["status", "list"]) {
        const r = await run([verb], env);
        assert.equal(r.status, 1, `${verb} ${JSON.stringify(route)}`);
        assert.match(r.stdout, /^could not measure: qbittorrent/);
        assert.equal(r.stdout.trimEnd().split("\n").length, 1);
      }
    });
  }
});

test("a non-loopback qbittorrent.url exits 2 with E_NONLOOPBACK, no stdout", async () => {
  for (const url of ["http://10.0.0.24:8080", "https://127.0.0.1:8080"]) {
    const r = await run(["status"], { TORRENT_OPS_QBT_URL: url });
    assert.equal(r.status, 2, url);
    assert.match(r.stderr, /E_NONLOOPBACK/);
    assert.equal(r.stdout, "");
  }
});

test("usage: unknown flag exits 2; <verb> --help prints usage, exit 0", async () => {
  const r = await run(["list", "--bogus"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: torrent-ops/);
  for (const v of ["status", "list", "search", "doctor"]) {
    const h = await run([v, "--help"]);
    assert.equal(h.status, 0, v);
    assert.match(h.stdout, /usage: torrent-ops/);
  }
});

test("table helpers: sanitize, sizes, ages, renderTable cap", () => {
  assert.equal(sanitize("a\x1b[31mb\nc\x1b]0;title\x07d\u009be\x00"), "abcde");
  assert.equal(sanitize("a\u202eb\u2066c\u2069d\u2028e\u2029f\u202ag"), "abcdefg");
  assert.equal(humanSize(1.5 * 1024 ** 3), "1.5G");
  assert.equal(humanSize(0), "0B");
  assert.equal(humanSize(2048), "2.0K");
  assert.equal(humanAge(NOW - 90, NOW), "1m");
  assert.equal(humanAge(NOW - 7200, NOW), "2h");
  assert.equal(humanAge(NOW - 2 * 86400, NOW), "2d");
  assert.equal(humanAge(0, NOW), "-");
  const out = renderTable([{ a: "x" }, { a: "y" }, { a: "z" }], [{ key: "a", title: "A" }], 2);
  assert.equal(out, "A\nx\ny\n(+1 more)\n");
});
