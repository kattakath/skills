// torrent-ops: the torrent stack in sentences. Fixed verbs over the loopback qBittorrent and
// Prowlarr APIs. Exit codes: 0 ok, 1 error or could not measure, 2 usage / guard deny,
// 3 UNAVAILABLE (a fleet-only input is absent). Later tasks replace the stubs below.

// Runtime check first (R3): older Node exits 1 with one line, before anything else loads.
const found = process.versions.node;
if (Number(found.split(".")[0]) < 22) {
  console.error(`torrent-ops: needs Node >= 22 (found ${found})`);
  process.exit(1);
}

const VERBS = ["status", "list", "search", "add", "pause", "resume", "recheck", "reannounce", "remove", "policy", "doctor"];

const USAGE = `usage: torrent-ops <verb> [args] [--json]

verbs:
  status      one-line health of the stack: counts by state, findings
  list        torrents, capped at output.maxRows
  search      query Prowlarr
  add         add a torrent (by --pick, or ranked by the policy file)
  pause       pause torrents
  resume      resume torrents
  recheck     recheck torrents
  reannounce  reannounce torrents
  remove      remove torrents
  policy      run the policy tooling (dry-run)
  doctor      check the stack and this plugin's settings

exit: 0 ok, 1 error or could not measure, 2 usage, 3 UNAVAILABLE
`;

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
  const [verb] = argv;
  if (verb === "--help" || verb === "-h" || verb === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (verb === undefined) {
    process.stderr.write(USAGE);
    return 2;
  }
  if (!VERBS.includes(verb)) {
    process.stderr.write(`torrent-ops: unknown verb '${verb}'\n${USAGE}`);
    return 2;
  }
  const rest = argv.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (verb === "status" || verb === "list") {
    const bad = rest.find((a) => a !== "--json");
    if (bad !== undefined) {
      process.stderr.write(`torrent-ops: ${verb}: unknown argument '${bad}'\n${USAGE}`);
      return 2;
    }
    return readVerb(verb, rest.includes("--json"));
  }
  process.stderr.write(`torrent-ops: ${verb}: not implemented\n`);
  return 1;
}

/** status and list: read qBittorrent, render. Failure to measure is one stdout line, exit 1. */
async function readVerb(verb, json) {
  const { loadSettings } = await import("./settings.mjs");
  const { qbtTorrents } = await import("./qbt.mjs");
  const { renderTable, sanitize, sanitizeDeep, humanSize, humanAge } = await import("./table.mjs");
  const { values } = loadSettings();
  let torrents;
  try {
    torrents = await qbtTorrents(values["qbittorrent.url"]);
  } catch (e) {
    if (e.code === "E_NONLOOPBACK") {
      process.stderr.write(`torrent-ops: E_NONLOOPBACK: ${sanitize(e.message)}\n`);
      return 2;
    }
    const coded = e.code === "E_UNREACHABLE" || e.code === "E_UNMEASURED";
    if (!coded) process.stderr.write(`torrent-ops: ${sanitize(e?.message ?? e)}\n`);
    const why = e.code === "E_UNREACHABLE" ? "unreachable" : e.code === "E_UNMEASURED" ? sanitize(e.message) : "failed";
    process.stdout.write(`could not measure: qbittorrent ${why}\n`);
    return 1;
  }
  const print = (v) => process.stdout.write(JSON.stringify(sanitizeDeep(v)) + "\n");

  if (verb === "list") {
    const max = values["output.maxRows"];
    const sorted = [...torrents].sort((a, b) => b.addedOn - a.addedOn);
    if (json) {
      print({ total: sorted.length, torrents: sorted.slice(0, max) });
      return 0;
    }
    const rows = sorted.map((t) => ({
      hash: t.hash.slice(0, 8),
      state: t.state,
      size: humanSize(t.size),
      ratio: (Number.isFinite(t.ratio) ? t.ratio : 0).toFixed(2),
      age: humanAge(t.addedOn),
      name: t.name,
    }));
    const cols = [["hash", "HASH"], ["state", "STATE"], ["size", "SIZE"], ["ratio", "RATIO"], ["age", "AGE"], ["name", "NAME"]];
    process.stdout.write(rows.length ? renderTable(rows, cols.map(([key, title]) => ({ key, title })), max) : "no torrents\n");
    return 0;
  }

  // status: counts by state, counts by tag (the qbit_manage error tags always present, R4).
  const states = new Map();
  const counts = new Map([["issue", 0], ["unregistered", 0]]);
  for (const t of torrents) {
    const s = sanitize(t.state);
    states.set(s, (states.get(s) ?? 0) + 1);
    for (const tag of new Set(t.tags.map(sanitize).filter(Boolean))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const status = counts.get("issue") > 0 || counts.get("unregistered") > 0 ? "FINDINGS" : "CLEAN";
  if (json) {
    print({ total: torrents.length, states: Object.fromEntries(states), counts: Object.fromEntries(counts), status });
  } else {
    const lines = [`torrents ${torrents.length}`, ...[...states].map(([k, n]) => `${k} ${n}`), ...[...counts].map(([k, n]) => `${k} ${n}`), status];
    process.stdout.write(lines.join("\n") + "\n");
  }
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
