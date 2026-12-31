// policy dry-run and doctor against fake fleet tools. Hermetic (R9): HOME and XDG_CONFIG_HOME are
// an empty temp dir, and PATH is the temp bin dir plus only the dir of this node, so the real
// torrent-stack-check / torrent-policy-run / torrent-leak-proof can never be found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "scripts", "torrent-ops");
const NODE_DIR = dirname(process.execPath);

/** A temp bin dir holding fake tools: { name: "sh script body" }. */
function fakeBin(tools = {}) {
  const dir = mkdtempSync(join(tmpdir(), "to-bin-"));
  for (const [name, body] of Object.entries(tools)) {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  }
  return dir;
}

function run(args, { tools = {}, extra = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), "to-home-"));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TORRENT_OPS_")));
  const env = { ...clean, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: `${fakeBin(tools)}:${NODE_DIR}`, ...extra };
  return new Promise((resolve) =>
    execFile("/bin/sh", [bin, ...args], { env, encoding: "utf8" }, (err, stdout, stderr) =>
      resolve({ status: err ? err.code : 0, stdout, stderr, home }),
    ),
  );
}

const policyFile = () => {
  const d = mkdtempSync(join(tmpdir(), "to-pol-"));
  const p = join(d, "policy.json");
  writeFileSync(p, "{}");
  return p;
};

// printf-only shell (no external commands exist on the temp PATH). The text is single-quoted.
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const dry = (stderrText, code = 0, stdoutText = "") =>
  `[ "$1" = "--dry-run" ] || exit 64\nprintf '%s\\n' ${q(stderrText)} >&2\nprintf '%s\\n' ${q(stdoutText)}\nexit ${code}`;

// ---- policy ----

test("policy with no or an unknown subcommand: usage, exit 2; there is no live `policy run`", async () => {
  for (const args of [["policy"], ["policy", "frobnicate"], ["policy", "run"], ["policy", "dry-run", "extra"]]) {
    const r = await run(args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /usage: torrent-ops/);
  }
});

test("policy dry-run: UNAVAILABLE (exit 3) when torrent-policy-run is not on PATH", async () => {
  const r = await run(["policy", "dry-run"], { extra: { TORRENT_OPS_POLICY: policyFile() } });
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^UNAVAILABLE/);
});

test("policy dry-run: UNAVAILABLE (exit 3) when the policy file is missing, and the tool is never started", async () => {
  const marker = join(mkdtempSync(join(tmpdir(), "to-mk-")), "ran");
  const tools = { "torrent-policy-run": `printf x > ${marker}` };
  for (const extra of [{}, { TORRENT_OPS_POLICY: "/nonexistent/policy.json" }]) {
    const r = await run(["policy", "dry-run"], { tools, extra });
    assert.equal(r.status, 3);
    assert.match(r.stdout, /^UNAVAILABLE/);
  }
  assert.equal(existsSync(marker), false);
});

// A qbit_manage run as it really looks (R22): console log on STDERR, summary inside a `| … |` box
// after "Finished Run". Titles appear in the log and must never reach our output.
const TITLE = "Secret.Movie.Title.2024.1080p";
const SUMMARY = [
  `| Checking for torrent ${TITLE} |`,
  "| Finished Run |",
  "| Total Torrents Removed from Meeting Share Limits: 3 |",
  "| Total Share Limits Updated: 5 |",
  "| Total Orphaned Files: 2 |",
  "| Total issue Torrents Tagged: 1 |",
  `| Total Torrents Tagged: 99 ${TITLE} |`,
  "| Run Time: 0:00:04 |",
].join("\n");

test("policy dry-run: counts only, no title, every line is `Label N` or the status word", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry(SUMMARY) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes(TITLE) && !r.stderr.includes(TITLE), "no title anywhere");
  const lines = r.stdout.trim().split("\n");
  for (const l of lines) assert.match(l, /^(?:[A-Za-z]+ \d+|DRY-RUN)$/, l);
  assert.deepEqual(lines, ["shareLimitsCleaned 3", "shareLimitsUpdated 5", "orphans 2", "trackerErrorTagged 1", "DRY-RUN"]);
});

test("policy dry-run --json: the same counts, a status, nothing else", async () => {
  const r = await run(["policy", "dry-run", "--json"], {
    tools: { "torrent-policy-run": dry(SUMMARY) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), {
    status: "DRY-RUN", shareLimitsCleaned: 3, shareLimitsUpdated: 5, orphans: 2, trackerErrorTagged: 1,
  });
  assert.ok(!r.stdout.includes(TITLE));
});

test("policy dry-run: a label qbit_manage omits (zero) counts as 0; the summary may arrive on stdout", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry("", 0, "| Finished Run |\n| Total Orphaned Files: 4 |") },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), ["shareLimitsCleaned 0", "shareLimitsUpdated 0", "orphans 4", "trackerErrorTagged 0", "DRY-RUN"]);
});

test("policy dry-run: exit 0 with no `Finished Run` marker is could not measure (no false zeros)", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry(`starting ${TITLE}`) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^could not measure/);
  assert.ok(!r.stdout.includes(TITLE) && !r.stderr.includes(TITLE));
});

test("policy dry-run: qbit_manage exit != 0 is could not measure, exit 1", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry(SUMMARY, 2) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^could not measure/);
  assert.doesNotMatch(r.stdout, /shareLimits/);
});

test("policy dry-run: exit 78 is REFUSED with the one sanitised reason line, exit 1, never zero counts", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry("torrent-policy-run: refused: qBittorrent API down \u001b[31mred\u001b[0m", 78) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines[0], "REFUSED");
  assert.equal(lines[1], "torrent-policy-run: refused: qBittorrent API down red");
  assert.doesNotMatch(r.stdout, /orphans/);
});

test("policy dry-run: exit 0, empty stdout and the skipped stderr line is SKIPPED, exit 0", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry("torrent-policy-run: policy disabled; skipped") },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "SKIPPED");
});

test("policy dry-run: exit 64 (usage) is an internal error, exit 1", async () => {
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry("usage", 64) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^could not measure/);
});

test("fleet.runCapture: a timeout is reported, not hung", async () => {
  const { runCapture } = await import("../lib/fleet.mjs");
  const p = join(fakeBin({ slow: "while :; do :; done" }), "slow");
  const r = runCapture(p, [], 300);
  assert.equal(r.timedOut, true);
});

test("fleet.which: executable regular files on process.env.PATH only", async () => {
  const { which } = await import("../lib/fleet.mjs");
  const dir = fakeBin({ good: "exit 0" });
  writeFileSync(join(dir, "plain"), "x");
  mkdirSync(join(dir, "adir"));
  const saved = process.env.PATH;
  process.env.PATH = `/nonexistent:${dir}`;
  try {
    assert.equal(which("good"), join(dir, "good"));
    assert.equal(which("plain"), null);
    assert.equal(which("adir"), null);
    assert.equal(which("absent"), null);
    assert.equal(which("../good"), null);
  } finally {
    process.env.PATH = saved;
  }
});

// ---- doctor ----

const check = (json, code = 0) => `printf '%s\\n' ${q(json)}\nexit ${code}`;

test("doctor: a CLEAN check exits 0 and prints CLEAN", async () => {
  const r = await run(["doctor"], {
    tools: { "torrent-stack-check": `[ "$1" = "--json" ] || exit 64\n${check('{"status":"CLEAN","findings":[],"vacuous":[]}')}` },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "CLEAN");
});

test("doctor: FINDINGS exits 1, relays class and sanitised detail", async () => {
  const j = '{"status":"FINDINGS","findings":[{"class":"E15","detail":"bind \\u001b[31m0.0.0.0\\u001b[0m bad"}],"vacuous":[]}';
  const r = await run(["doctor"], { tools: { "torrent-stack-check": check(j, 1) } });
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines[0], "FINDINGS");
  assert.equal(lines[1], "E15 bind 0.0.0.0 bad");
});

test("doctor: VACUOUS exits 1 (not clean) and relays the reasons", async () => {
  const j = '{"status":"VACUOUS","findings":[],"vacuous":["ini unreadable"]}';
  const r = await run(["doctor"], { tools: { "torrent-stack-check": check(j, 2) } });
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines[0], "VACUOUS");
  assert.equal(lines[1], "ini unreadable");
});

test("doctor keys on status, not the exit code: CLEAN with exit 1 is still CLEAN", async () => {
  const r = await run(["doctor"], { tools: { "torrent-stack-check": check('{"status":"CLEAN","findings":[],"vacuous":[]}', 1) } });
  assert.equal(r.status, 0);
});

test("doctor: unparseable JSON, a missing or unknown status, and a crash are could not measure, exit 1", async () => {
  for (const body of ["printf 'Traceback boom\\n' >&2\nexit 1", check("not json", 0), check('{"findings":[]}', 0), check('{"status":"GREEN"}', 0)]) {
    const r = await run(["doctor"], { tools: { "torrent-stack-check": body } });
    assert.equal(r.status, 1, body);
    assert.match(r.stdout, /^could not measure/, body);
  }
});

test("doctor without torrent-stack-check: UNAVAILABLE, reachability per URL, exit 3", async () => {
  const stub = await startStub({
    "GET /api/v2/app/version": { body: "v5.3.1" },
    "GET /ping": { body: { status: "OK" } },
    "GET /": { status: 301, headers: { location: "/UI/Dashboard" } },
  });
  try {
    const u = stub.url;
    const r = await run(["doctor"], {
      extra: { TORRENT_OPS_QBT_URL: u, TORRENT_OPS_PROWLARR_URL: u, TORRENT_OPS_RADARR_URL: u, TORRENT_OPS_SONARR_URL: u, TORRENT_OPS_JACKETT_URL: u },
    });
    assert.equal(r.status, 3);
    const lines = r.stdout.trim().split("\n");
    assert.equal(lines[0], "UNAVAILABLE");
    for (const app of ["qbittorrent", "prowlarr", "radarr", "sonarr", "jackett"]) assert.ok(lines.includes(`${app} reachable`), r.stdout);
    assert.deepEqual(stub.requests.map((x) => x.path).sort(), ["/", "/api/v2/app/version", "/ping", "/ping", "/ping"]);
    assert.ok(stub.requests.every((x) => !x.headers["x-api-key"]), "no key needed or sent");
  } finally {
    await stub.close();
  }
});

test("doctor without the check: unreachable, non-loopback refused (no request), settings errors listed", async () => {
  const r = await run(["doctor"], {
    extra: {
      TORRENT_OPS_QBT_URL: "http://127.0.0.1:1",
      TORRENT_OPS_PROWLARR_URL: "http://10.1.2.3:9696",
      TORRENT_OPS_RADARR_URL: "http://127.0.0.1:1",
      TORRENT_OPS_SONARR_URL: "http://127.0.0.1:1",
      TORRENT_OPS_JACKETT_URL: "http://127.0.0.1:1",
      TORRENT_OPS_MAX_ROWS: "0",
    },
  });
  assert.equal(r.status, 3);
  const lines = r.stdout.trim().split("\n");
  assert.ok(lines.includes("qbittorrent unreachable"), r.stdout);
  assert.ok(lines.includes("radarr unreachable") && lines.includes("jackett unreachable"), r.stdout);
  assert.ok(lines.includes("prowlarr refused (non-loopback)"), r.stdout);
  assert.ok(lines.some((l) => /^settings: /.test(l)), r.stdout);
});

test("doctor --leak: no torrent-leak-proof exits 3 UNAVAILABLE", async () => {
  const r = await run(["doctor", "--leak"]);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^UNAVAILABLE/);
});

test("doctor --leak: runs torrent-leak-proof with inherited stdio and propagates its exit code", async () => {
  const r = await run(["doctor", "--leak"], { tools: { "torrent-leak-proof": "printf 'leak ok\\n'\nexit 7" } });
  assert.equal(r.status, 7);
  assert.match(r.stdout, /leak ok/);
});

test("doctor: unknown argument is usage, exit 2", async () => {
  const r = await run(["doctor", "--frob"]);
  assert.equal(r.status, 2);
});

// ---- review minors (R25): forged labels, --json on every non-success path ----

// A title line BEFORE the marker carries a whitelisted label, and a title itself says `Finished Run`.
test("policy dry-run: forged labels in titles (before and around the marker) never win; the real post-marker count does", async () => {
  const forged = [
    "| Checking torrent Total Orphaned Files: 99 |",
    "| Checking torrent Fake Finished Run Total Orphaned Files: 77 |",
    "| Finished Run |",
    "| Total Orphaned Files: 2 |",
    "| Run Time: 0:00:04 |",
  ].join("\n");
  const r = await run(["policy", "dry-run"], {
    tools: { "torrent-policy-run": dry(forged) },
    extra: { TORRENT_OPS_POLICY: policyFile() },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), ["shareLimitsCleaned 0", "shareLimitsUpdated 0", "orphans 2", "trackerErrorTagged 0", "DRY-RUN"]);
  assert.ok(!/Fake|Checking|99|77/.test(r.stdout + r.stderr));
});

test("policy dry-run --json: UNAVAILABLE, REFUSED, SKIPPED and could-not-measure each print a JSON object", async () => {
  const pf = { TORRENT_OPS_POLICY: policyFile() };
  const refused = "torrent-policy-run: refused: qBittorrent API down";
  const cases = [
    [{}, {}, 3, "UNAVAILABLE"],
    [{ "torrent-policy-run": dry(refused, 78) }, pf, 1, "REFUSED"],
    [{ "torrent-policy-run": dry("torrent-policy-run: policy disabled; skipped") }, pf, 0, "SKIPPED"],
    [{ "torrent-policy-run": dry("no summary here") }, pf, 1, "COULD_NOT_MEASURE"],
    [{ "torrent-policy-run": dry("x", 2) }, pf, 1, "COULD_NOT_MEASURE"],
  ];
  for (const [tools, extra, code, status] of cases) {
    const r = await run(["policy", "dry-run", "--json"], { tools, extra });
    assert.equal(r.status, code, status);
    const j = JSON.parse(r.stdout);
    assert.equal(j.status, status);
    if (status !== "SKIPPED") assert.equal(typeof j.reason, "string", status);
    if (status === "REFUSED") assert.equal(j.reason, refused);
  }
});

test("doctor --json: could-not-measure prints a JSON object, exit 1", async () => {
  for (const body of ["exit 1", check("not json", 0), check('{"status":"GREEN"}', 0)]) {
    const r = await run(["doctor", "--json"], { tools: { "torrent-stack-check": body } });
    assert.equal(r.status, 1, body);
    const j = JSON.parse(r.stdout);
    assert.equal(j.status, "COULD_NOT_MEASURE");
    assert.equal(typeof j.reason, "string");
  }
});
