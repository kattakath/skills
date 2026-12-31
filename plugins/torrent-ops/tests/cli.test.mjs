// Scaffold behaviour: usage, verb dispatch, settings. Hermetic (R9): XDG_CONFIG_HOME and HOME
// point at an empty temp dir, so a seeded ~/.config/torrent-ops/config.json cannot leak in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "scripts", "torrent-ops");
const VERBS = "status list search add pause resume recheck reannounce remove policy doctor".split(" ");

function env(extra = {}) {
  const home = mkdtempSync(join(tmpdir(), "to-home-"));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TORRENT_OPS_")));
  return { ...clean, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), ...extra };
}
const run = (args, extra) => spawnSync("/bin/sh", [bin, ...args], { env: env(extra), encoding: "utf8" });

test("--help exits 0 and lists every verb", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0);
  for (const v of VERBS) assert.match(r.stdout, new RegExp(`\\b${v}\\b`), `verb ${v}`);
});

test("no arguments: usage on stderr, exit 2", () => {
  const r = run([]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: torrent-ops/);
  assert.equal(r.stdout, "");
});

test("unknown verb: usage, exit 2", () => {
  const r = run(["frobnicate"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown verb 'frobnicate'/);
});

// TEMPORARY: pins the Task 1 stub. Later tasks implement `status` and remove this test.
test("a not-yet-built verb says so and exits 1", () => {
  const r = run(["status"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /status: not implemented/);
});

test("expandHome expands ~/ only at the start, against HOME", async () => {
  const { expandHome } = await import("../lib/settings.mjs");
  assert.equal(expandHome("~/a/b", "/h"), "/h/a/b");
  assert.equal(expandHome("~", "/h"), "/h");
  assert.equal(expandHome("/x/~/y", "/h"), "/x/~/y");
  assert.equal(expandHome("~other/z", "/h"), "~other/z");
  assert.equal(expandHome("", "/h"), "");
});

test("loadSettings: defaults, flat dotted keys, path leaves expanded", () => {
  const code = `import("${join(here, "..", "lib", "settings.mjs")}").then(m => console.log(JSON.stringify(m.loadSettings())))`;
  const home = mkdtempSync(join(tmpdir(), "to-home-"));
  const r = spawnSync(process.execPath, ["-e", code], {
    env: { ...env(), HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.deepEqual(s.errors, []);
  assert.equal(s.values["qbittorrent.url"], "http://127.0.0.1:8080");
  assert.equal(s.values["qbittorrent.ini"], `${home}/.config/qBittorrent/qBittorrent.ini`);
  assert.equal(s.values["prowlarr.url"], "http://127.0.0.1:9696");
  assert.equal(s.values["prowlarr.configPath"], `${home}/.local/state/prowlarr/config.xml`);
  assert.equal(s.values["policy.path"], "");
  assert.equal(s.values["output.maxRows"], 20);
});

test("env beats default; an invalid maxRows falls back and is reported", () => {
  const code = `import("${join(here, "..", "lib", "settings.mjs")}").then(m => console.log(JSON.stringify(m.loadSettings())))`;
  const r = spawnSync(process.execPath, ["-e", code], {
    env: env({ TORRENT_OPS_QBT_URL: "http://localhost:9", TORRENT_OPS_MAX_ROWS: "0" }),
    encoding: "utf8",
  });
  const s = JSON.parse(r.stdout);
  assert.equal(s.values["qbittorrent.url"], "http://localhost:9");
  assert.equal(s.values["output.maxRows"], 20);
  assert.equal(s.errors.length, 1);
});
