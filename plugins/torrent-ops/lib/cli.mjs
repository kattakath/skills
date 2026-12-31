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
  process.stderr.write(`torrent-ops: ${verb}: not implemented\n`);
  return 1;
}

process.exitCode = await main(process.argv.slice(2));
