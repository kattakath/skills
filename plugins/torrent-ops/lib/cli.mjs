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
  if (verb === "search" || verb === "add") return searchAdd(verb, rest);
  if (ACTIONS[verb]) return actionVerb(verb, rest);
  process.stderr.write(`torrent-ops: ${verb}: not implemented\n`);
  return 1;
}

/**
 * Failure to reach or read a service, one place for every verb: E_NONLOOPBACK is a usage-class
 * exit 2 on stderr; anything else is `could not measure` (exit 1, one stdout line).
 */
async function measureFail(e, service, key) {
  const { sanitize: clean } = await import("./table.mjs");
  const { mask } = await import("./http.mjs");
  const sanitize = (t) => clean(mask(t, key));
  if (e.code === "E_NONLOOPBACK") {
    process.stderr.write(`torrent-ops: E_NONLOOPBACK: ${sanitize(e.message)}\n`);
    return 2;
  }
  const coded = e.code === "E_UNREACHABLE" || e.code === "E_UNMEASURED";
  if (!coded) process.stderr.write(`torrent-ops: ${sanitize(e?.message ?? e)}\n`);
  const why = e.code === "E_UNREACHABLE" ? "unreachable" : e.code === "E_UNMEASURED" ? sanitize(e.message) : "failed";
  process.stdout.write(`could not measure: ${service} ${why}\n`);
  return 1;
}

function usage(msg) {
  process.stderr.write(`torrent-ops: ${msg}\n${USAGE}`);
  return 2;
}

const ACTIONS = { pause: "paused", resume: "resumed", recheck: "rechecked", reannounce: "reannounced", remove: "removed" };

/**
 * pause | resume | recheck | reannounce | remove <hash|prefix>...: every argument is validated
 * (40-hex, or an 8+ hex prefix matching exactly one torrent) before anything is posted. There is
 * no flag: `remove` never deletes files. Output is a count only, never a name.
 */
async function actionVerb(verb, args) {
  const bad = args.find((a) => !/^[0-9a-f]{8,40}$/i.test(a));
  if (bad !== undefined) {
    return usage(/^-/.test(bad) ? `${verb}: unknown argument '${bad.slice(0, 40)}'` : `${verb}: not a hash or 8+ hex prefix`);
  }
  if (!args.length) return usage(`${verb}: needs at least one <hash|prefix>`);
  const wanted = [...new Set(args.map((a) => a.toLowerCase()))];
  const { loadSettings } = await import("./settings.mjs");
  const { qbtTorrents, qbtAction } = await import("./qbt.mjs");
  const { values } = loadSettings();
  const base = values["qbittorrent.url"];
  const resolved = new Set();
  try {
    let all;
    for (const w of wanted) {
      if (w.length === 40) {
        resolved.add(w);
        continue;
      }
      all ??= (await qbtTorrents(base)).map((t) => t.hash.toLowerCase());
      const hits = all.filter((h) => h.startsWith(w));
      if (hits.length !== 1) {
        return usage(`${verb}: ${hits.length ? "ambiguous prefix" : "no torrent matches prefix"} ${w}`);
      }
      resolved.add(hits[0]);
    }
    await qbtAction(base, verb, [...resolved]);
  } catch (e) {
    if (e.code === "E_ACTION_FAILED") {
      process.stdout.write(`${verb} failed: qbittorrent answered ${e.message}\n`);
      return 1;
    }
    return measureFail(e, "qbittorrent");
  }
  process.stdout.write(`${ACTIONS[verb]} ${resolved.size}\n`);
  return 0;
}

/** search "<query>" and add "<query>" [--pick N]: Prowlarr, rank, then (add) qBittorrent. */
async function searchAdd(verb, args) {
  let json = false;
  let pick;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") json = true;
    else if (a === "--pick" && verb === "add") {
      const v = args[++i] ?? "";
      if (!/^[1-9][0-9]*$/.test(v)) return usage(`${verb}: --pick needs a positive integer`);
      pick = Number(v);
    } else if (a.startsWith("-") && a.length > 1) return usage(`${verb}: unknown argument '${a}'`);
    else words.push(a);
  }
  if (words.length !== 1 || words[0].trim() === "") return usage(`${verb}: needs exactly one "<query>"`);
  const query = words[0];

  const { loadSettings } = await import("./settings.mjs");
  const { readProwlarrKey } = await import("./prowlarr-key.mjs");
  const { readRanking } = await import("./policy.mjs");
  const { prowlarrSearch } = await import("./prowlarr.mjs");
  const { rank, link } = await import("./rank.mjs");
  const { request } = await import("./http.mjs");
  const { renderTable, sanitize, sanitizeDeep, humanSize } = await import("./table.mjs");
  const { values } = loadSettings();

  // search ranks with the policy cap when the file is valid, no cap otherwise. add without --pick
  // needs a valid policy (exit 3); add --pick works without one (non-fleet).
  let ranking = null;
  try {
    ranking = readRanking(values["policy.path"]);
  } catch (e) {
    if (verb === "add" && pick === undefined) {
      process.stdout.write(`UNAVAILABLE: ${sanitize(e.message)}\n`);
      return 3;
    }
  }

  let key;
  try {
    key = readProwlarrKey(values["prowlarr.configPath"]);
  } catch (e) {
    process.stdout.write(`UNAVAILABLE: ${sanitize(e.message)}\n`);
    return 3;
  }
  let ranked;
  try {
    ranked = rank(await prowlarrSearch(values["prowlarr.url"], key, query), ranking);
  } catch (e) {
    return measureFail(e, "prowlarr", key);
  }

  if (verb === "search") {
    const max = values["output.maxRows"];
    if (!ranked.length) {
      process.stdout.write(json ? JSON.stringify({ total: 0, results: [] }) + "\n" : "no eligible result\n");
      return 0;
    }
    // Rows carry no URL and no guid (R6): only what a person needs to pick.
    const rows = ranked.map((r, i) => ({ n: i + 1, seeders: r.seeders, size: r.size, indexer: r.indexer, title: r.title }));
    if (json) {
      process.stdout.write(JSON.stringify(sanitizeDeep({ total: rows.length, results: rows.slice(0, max) })) + "\n");
      return 0;
    }
    const cols = [["n", "#"], ["seeders", "SEEDERS"], ["size", "SIZE"], ["indexer", "INDEXER"], ["title", "TITLE"]];
    const shown = rows.map((r) => ({ ...r, size: humanSize(r.size) }));
    process.stdout.write(renderTable(shown, cols.map(([k, title]) => ({ key: k, title })), max));
    return 0;
  }

  // add
  if (!ranked.length) {
    process.stdout.write("no eligible result\n");
    return 1;
  }
  const chosen = ranked[(pick ?? 1) - 1];
  if (!chosen) return usage(`add: --pick ${pick} is out of range (1..${ranked.length})`);
  const target = link(chosen);
  const addFailed = (why) => {
    process.stdout.write(`add failed: ${why}\n`);
    return 1;
  };
  let qbtId;
  try {
    const base = values["qbittorrent.url"].replace(/\/+$/, "");
    const { status, body } = await request(`${base}/api/v2/torrents/add`, { method: "POST", form: { urls: target } });
    // R20: <5.2 answers 200 "Ok."/"Fails."; >=5.2 answers JSON counts, 200 (none pending) or 202 (pending).
    if (status !== 200 && status !== 202) return addFailed(`qbittorrent answered HTTP ${status}`);
    const j = body !== null && typeof body === "object" && !Array.isArray(body) ? body : null;
    const ok = j
      ? j.failure_count === 0 && Number(j.success_count) + Number(j.pending_count) > 0
      : status === 200 && String(body).trim() === "Ok.";
    if (!ok) return addFailed("qbittorrent refused the torrent");
    if (j && Array.isArray(j.added_torrent_ids) && /^[0-9a-f]{40}$/i.test(String(j.added_torrent_ids[0]))) {
      qbtId = String(j.added_torrent_ids[0]).toLowerCase();
    }
  } catch (e) {
    if (e.code === "E_NONLOOPBACK") {
      process.stderr.write(`torrent-ops: E_NONLOOPBACK: ${sanitize(e.message)}\n`);
      return 2;
    }
    return addFailed(e.code === "E_UNREACHABLE" ? "qbittorrent unreachable" : "qbittorrent request failed");
  }
  const hash = qbtId ?? hashOf(chosen, target);
  process.stdout.write(json ? JSON.stringify({ added: true, hash }) + "\n" : `added ${hash}\n`);
  return 0;
}

/** The torrent's hash for display (R15): infoHash if 40-hex, else btih of a magnet: URI, else `queued`. Never a URL. */
function hashOf(result, target) {
  if (/^[0-9a-f]{40}$/i.test(result.infoHash ?? "")) return result.infoHash.toLowerCase();
  if (/^magnet:/i.test(target)) {
    const m = /[?&]xt=urn:btih:([0-9a-z]{32,40})(?=&|$)/i.exec(target);
    if (m) return /^[0-9a-f]{40}$/i.test(m[1]) ? m[1].toLowerCase() : m[1];
  }
  return "queued";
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
    return measureFail(e, "qbittorrent");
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
