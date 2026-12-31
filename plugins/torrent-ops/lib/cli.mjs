// torrent-ops: the torrent stack in sentences. Fixed verbs over the loopback qBittorrent,
// Prowlarr, Radarr and Sonarr APIs. Exit codes: 0 ok, 1 error or could not measure, 2 usage / guard deny,
// 3 UNAVAILABLE (a fleet-only input is absent).

// Runtime check first (R3): older Node exits 1 with one line, before anything else loads.
const found = process.versions.node;
if (Number(found.split(".")[0]) < 22) {
  console.error(`torrent-ops: needs Node >= 22 (found ${found})`);
  process.exit(1);
}

const VERBS = ["status", "list", "search", "add", "pause", "resume", "recheck", "reannounce", "remove", "library", "policy", "doctor"];

const USAGE = `usage: torrent-ops <verb> [args] [--json]

verbs:
  status      one-line health of the stack: counts by state, findings
  list        torrents, capped at output.maxRows
  search      query Prowlarr
  add         add a torrent (--pick <id> from search, or top-ranked under the policy)
  pause       pause torrents
  resume      resume torrents
  recheck     recheck torrents
  reannounce  reannounce torrents
  remove      remove torrents
  library     Radarr/Sonarr counts (wanted, queued, imported in 7 days) and health; Jackett
              reachability. Counts only. \`library sync\` runs torrent-library-sync (Recyclarr)
  policy      policy dry-run: counts only (the watcher runs the live policy)
  doctor      check the stack (fleet torrent-stack-check); --leak runs torrent-leak-proof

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
  if (verb === "policy") return policyVerb(rest);
  if (verb === "library") return libraryVerb(rest);
  if (verb === "doctor") return doctorVerb(rest);
  return actionVerb(verb, rest);
}

/** Recyclarr syncs against several apps; a timeout is could not measure. */
const SYNC_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * library [--json]: counts and health per library app, never a title or a health message.
 * library sync [--json]: runs nix-config's torrent-library-sync (Recyclarr against a pinned,
 * local copy of the TRaSH guides); both of its streams are captured and never relayed.
 */
async function libraryVerb(args) {
  const sync = args[0] === "sync";
  const rest = sync ? args.slice(1) : args;
  const bad = rest.find((a) => a !== "--json");
  if (bad !== undefined) return usage(`library: unknown argument '${bad.slice(0, 40)}'`);
  const json = rest.includes("--json");
  const { sanitize, sanitizeDeep, renderTable } = await import("./table.mjs");
  const out = (s) => process.stdout.write(s);

  if (sync) {
    const { which, runCapture } = await import("./fleet.mjs");
    const tool = which("torrent-library-sync");
    if (!tool) {
      out(json ? JSON.stringify({ status: "UNAVAILABLE", reason: "torrent-library-sync is not on PATH" }) + "\n" : "UNAVAILABLE: torrent-library-sync is not on PATH\n");
      return 3;
    }
    const r = runCapture(tool, [], SYNC_TIMEOUT_MS);
    if (r.timedOut || r.failed || typeof r.status !== "number") {
      const reason = `torrent-library-sync ${r.timedOut ? "timed out" : "did not run"}`;
      out(json ? JSON.stringify({ status: "COULD_NOT_MEASURE", reason }) + "\n" : `could not measure: ${reason}\n`);
      return 1;
    }
    if (r.status === 0) {
      out(json ? JSON.stringify({ status: "DONE" }) + "\n" : "library sync done\n");
      return 0;
    }
    out(json ? JSON.stringify({ status: "FAILED", exit: r.status }) + "\n" : `library sync failed: torrent-library-sync exited ${r.status}\n`);
    return 1;
  }

  const { loadSettings } = await import("./settings.mjs");
  const { arrCounts, jackettReach, overall } = await import("./library.mjs");
  const { values } = loadSettings();
  let apps;
  try {
    const [radarr, sonarr, jackett] = await Promise.all([
      arrCounts("radarr", values["radarr.url"], values["radarr.configPath"]),
      arrCounts("sonarr", values["sonarr.url"], values["sonarr.configPath"]),
      jackettReach(values["jackett.url"]),
    ]);
    apps = { radarr, sonarr, jackett };
  } catch (e) {
    process.stderr.write(`torrent-ops: E_NONLOOPBACK: ${sanitize(e.message)}\n`);
    return 2;
  }
  const { status, exit } = overall(apps);
  if (json) {
    out(JSON.stringify(sanitizeDeep({ status, apps })) + "\n");
    return exit;
  }
  const healthText = (h) => {
    const part = (t) => `${h[t]} ${t}${h.sources[t].length ? ` (${h.sources[t].join(", ")})` : ""}`;
    return `${part("error")}, ${part("warning")}`;
  };
  const rows = ["radarr", "sonarr"].map((name) => {
    const a = apps[name];
    if (a.status !== "ok") return { app: name, wanted: "-", queued: "-", imported: "-", health: `${a.status}: ${a.reason}` };
    return { app: name, wanted: String(a.wanted), queued: String(a.queued), imported: String(a.imported7d), health: healthText(a.health) };
  });
  rows.push({ app: "jackett", wanted: "-", queued: "-", imported: "-", health: apps.jackett.status === "reachable" ? "reachable" : `unreachable: ${apps.jackett.reason}` });
  const cols = [["app", "APP"], ["wanted", "WANTED"], ["queued", "QUEUED"], ["imported", "IMPORTED_7D"], ["health", "HEALTH"]];
  out(renderTable(rows, cols.map(([key, title]) => ({ key, title })), 10) + status + "\n");
  return exit;
}

/** The policy runs qbit_manage can take minutes; a timeout is could not measure. */
const POLICY_TIMEOUT_MS = 15 * 60 * 1000;
const CHECK_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * policy dry-run [--json]: asks nix-config's torrent-policy-run (the one starter of qbit_manage;
 * this plugin never runs qbit_manage and only ever passes --dry-run). Both streams are captured
 * and never relayed (qbit_manage logs carry titles): only whitelisted counts are parsed (R22).
 */
async function policyVerb(args) {
  if (args[0] !== "dry-run") return usage(`policy: needs the subcommand dry-run`);
  const bad = args.slice(1).find((a) => a !== "--json");
  if (bad !== undefined) return usage(`policy dry-run: unknown argument '${bad.slice(0, 40)}'`);
  const json = args.includes("--json");
  const { loadSettings } = await import("./settings.mjs");
  const { which, runCapture, parseSummary } = await import("./fleet.mjs");
  const { sanitize } = await import("./table.mjs");
  const { existsSync, statSync } = await import("node:fs");
  const { values } = loadSettings();

  const tool = which("torrent-policy-run");
  const file = values["policy.path"];
  const isFile = (p) => {
    try {
      return existsSync(p) && statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const out = (s) => process.stdout.write(s);
  if (!tool || !file || !isFile(file)) {
    const why = !tool ? "torrent-policy-run is not on PATH" : "the policy file (policy.path) does not exist";
    out(json ? JSON.stringify({ status: "UNAVAILABLE", reason: why }) + "\n" : `UNAVAILABLE: ${why}\n`);
    return 3;
  }

  const r = runCapture(tool, ["--dry-run"], POLICY_TIMEOUT_MS);
  const couldNot = (why) => {
    const reason = `policy dry-run ${why}`;
    out(json ? JSON.stringify({ status: "COULD_NOT_MEASURE", reason }) + "\n" : `could not measure: ${reason}\n`);
    return 1;
  };
  if (r.timedOut) return couldNot("timed out");
  if (r.failed || r.status === null) return couldNot("failed to run");
  if (r.status === 78) {
    const line = r.stderr.split("\n").map((l) => l.trim()).find((l) => l.startsWith("torrent-policy-run: refused:"));
    const reason = line ? sanitize(line).slice(0, 300) : "";
    out(json ? JSON.stringify({ status: "REFUSED", reason }) + "\n" : `REFUSED\n${reason ? reason + "\n" : ""}`);
    return 1;
  }
  if (r.status === 0 && r.stdout.trim() === "" && r.stderr.trim() === "torrent-policy-run: policy disabled; skipped") {
    out(json ? JSON.stringify({ status: "SKIPPED" }) + "\n" : "SKIPPED\n");
    return 0;
  }
  if (r.status !== 0) return couldNot(`exited ${r.status}`);
  const counts = parseSummary(`${r.stderr}\n${r.stdout}`);
  if (!counts) return couldNot("printed no summary");
  const result = { status: "DRY-RUN", ...counts };
  out(json ? JSON.stringify(result) + "\n" : Object.entries(counts).map(([k, n]) => `${k} ${n}`).concat("DRY-RUN").join("\n") + "\n");
  return 0;
}

/**
 * doctor: relays nix-config's torrent-stack-check (E15 and friends, never re-implemented here);
 * without it, UNAVAILABLE plus a reachability line per configured URL. doctor --leak runs
 * torrent-leak-proof (interactive, needs sudo) with inherited stdio.
 */
async function doctorVerb(args) {
  const bad = args.find((a) => a !== "--json" && a !== "--leak");
  if (bad !== undefined) return usage(`doctor: unknown argument '${bad.slice(0, 40)}'`);
  const json = args.includes("--json");
  const { which, runCapture } = await import("./fleet.mjs");
  const { sanitize, sanitizeDeep } = await import("./table.mjs");
  const out = (s) => process.stdout.write(s);

  if (args.includes("--leak")) {
    if (json) return usage("doctor: --leak takes no --json");
    const tool = which("torrent-leak-proof");
    if (!tool) {
      out("UNAVAILABLE: torrent-leak-proof is not on PATH\n");
      return 3;
    }
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(tool, [], { stdio: "inherit" });
    return typeof r.status === "number" ? r.status : 1;
  }

  const check = which("torrent-stack-check");
  if (check) {
    const r = runCapture(check, ["--json"], CHECK_TIMEOUT_MS);
    let doc = null;
    try {
      doc = JSON.parse(r.stdout);
    } catch {
      // handled below
    }
    const STATUSES = ["CLEAN", "FINDINGS", "VACUOUS"];
    // Key on `status`, never the exit code: an uncaught exception exits 1, the same as FINDINGS.
    if (r.timedOut || r.failed || !doc || typeof doc !== "object" || !STATUSES.includes(doc.status)) {
      const reason = `torrent-stack-check ${r.timedOut ? "timed out" : "gave no usable status"}`;
      out(json ? JSON.stringify({ status: "COULD_NOT_MEASURE", reason }) + "\n" : `could not measure: ${reason}\n`);
      return 1;
    }
    const findings = (Array.isArray(doc.findings) ? doc.findings : []).map((f) => ({
      class: sanitize(f?.class),
      detail: sanitize(f?.detail),
    }));
    const vacuous = (Array.isArray(doc.vacuous) ? doc.vacuous : []).map((v) => sanitize(v));
    if (json) out(JSON.stringify(sanitizeDeep({ status: doc.status, findings, vacuous })) + "\n");
    else {
      const lines = [doc.status, ...findings.map((f) => `${f.class} ${f.detail}`.trim()), ...vacuous];
      out(lines.join("\n") + "\n");
    }
    return doc.status === "CLEAN" ? 0 : 1;
  }

  // No fleet check: report what this plugin can see on its own.
  const { loadSettings } = await import("./settings.mjs");
  const { request } = await import("./http.mjs");
  const { values, errors } = loadSettings();
  const probe = async (name, base, path) => {
    try {
      await request(`${base.replace(/\/+$/, "")}${path}`);
      return `${name} reachable`;
    } catch (e) {
      return e.code === "E_NONLOOPBACK" ? `${name} refused (non-loopback)` : `${name} unreachable`;
    }
  };
  const lines = [
    "UNAVAILABLE",
    await probe("qbittorrent", values["qbittorrent.url"], "/api/v2/app/version"),
    await probe("prowlarr", values["prowlarr.url"], "/ping"),
    // v2 library apps: /ping answers without a key on Radarr and Sonarr; Jackett on any path.
    await probe("radarr", values["radarr.url"], "/ping"),
    await probe("sonarr", values["sonarr.url"], "/ping"),
    await probe("jackett", values["jackett.url"], "/"),
    ...errors.map((e) => `settings: ${sanitize(e)}`),
  ];
  if (json) {
    out(JSON.stringify({ status: "UNAVAILABLE", lines: lines.slice(1) }) + "\n");
  } else out(lines.join("\n") + "\n");
  return 3;
}

/**
 * Failure to reach or read a service, one place for every verb: E_NONLOOPBACK is a usage-class
 * exit 2 on stderr; anything else is `could not measure` (exit 1, one stdout line).
 */
async function measureFail(e, service, key) {
  const { sanitize: clean } = await import("./table.mjs");
  const { mask, failureWord } = await import("./http.mjs");
  const sanitize = (t) => clean(mask(t, key));
  if (e.code === "E_NONLOOPBACK") {
    process.stderr.write(`torrent-ops: E_NONLOOPBACK: ${sanitize(e.message)}\n`);
    return 2;
  }
  const coded = e.code === "E_UNREACHABLE" || e.code === "E_UNMEASURED";
  if (!coded) process.stderr.write(`torrent-ops: ${sanitize(e?.message ?? e)}\n`);
  const why = e.code === "E_UNREACHABLE" ? failureWord(e) : e.code === "E_UNMEASURED" ? sanitize(e.message) : "failed";
  process.stdout.write(`could not measure: ${service} ${why}\n`);
  return 1;
}

function usage(msg) {
  process.stderr.write(`torrent-ops: ${msg}\n${USAGE}`);
  return 2;
}

/**
 * pause | resume | recheck | reannounce | remove <hash|prefix>...: every argument is validated
 * (an 8-64 hex prefix of exactly one torrent's v1 hash, id or v2 hash; or a full 40-hex hash,
 * which is sent as given when nothing answers to it) before anything is posted. There is
 * no flag: `remove` never deletes files. Output is a count only, never a name.
 */
async function actionVerb(verb, rawArgs) {
  const json = rawArgs.includes("--json");
  const args = rawArgs.filter((a) => a !== "--json");
  const bad = args.find((a) => !/^[0-9a-f]{8,64}$/i.test(a));
  if (bad !== undefined) {
    return usage(/^-/.test(bad) ? `${verb}: unknown argument '${bad.slice(0, 40)}'` : `${verb}: not a hash or 8+ hex prefix`);
  }
  if (!args.length) return usage(`${verb}: needs at least one <hash|prefix>`);
  const wanted = [...new Set(args.map((a) => a.toLowerCase()))];
  const { loadSettings } = await import("./settings.mjs");
  const { qbtTorrents, qbtAction, keysOf } = await import("./qbt.mjs");
  const { values } = loadSettings();
  const base = values["qbittorrent.url"];
  const resolved = new Set();
  try {
    // 1.0.2: every argument is mapped to qBittorrent's CURRENT id through the list, matching the
    // stable hash (v1), the id or the v2 hash: the API's getTorrent() matches the exact id only,
    // and a hybrid's id moves from v1 to the truncated v2 once its metadata arrives.
    const all = await qbtTorrents(base);
    for (const w of wanted) {
      const hits = [...new Set(all.filter((t) => keysOf(t).some((k) => k.startsWith(w))).map((t) => t.id))];
      if (hits.length === 1) {
        resolved.add(hits[0]);
        continue;
      }
      // A full 40-hex hash no torrent answers to is still sent as given (the line says `sent`).
      if (!hits.length && w.length === 40) {
        resolved.add(w);
        continue;
      }
      return usage(`${verb}: ${hits.length ? "ambiguous prefix" : "no torrent matches prefix"} ${w.slice(0, 64)}`);
    }
    await qbtAction(base, verb, [...resolved]);
  } catch (e) {
    if (e.code === "E_ACTION_FAILED") {
      process.stdout.write(`${verb} failed: qbittorrent answered ${e.message}\n`);
      return 1;
    }
    return measureFail(e, "qbittorrent");
  }
  // `sent`, not a past tense: a full hash is posted without being checked against the list.
  process.stdout.write(json ? JSON.stringify({ verb, sent: resolved.size }) + "\n" : `${verb} sent ${resolved.size}\n`);
  return 0;
}

/** search "<query>" and add "<query>" [--pick <id>]: Prowlarr, rank, then (add) qBittorrent. */
async function searchAdd(verb, args) {
  let json = false;
  let pick;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") json = true;
    else if (a === "--pick" && verb === "add") {
      const v = args[++i] ?? "";
      if (!/^[0-9a-f]{8}$/i.test(v)) return usage(`${verb}: --pick needs an 8-hex id from the search table`);
      pick = v.toLowerCase();
    } else if (a.startsWith("-") && a.length > 1) return usage(`${verb}: unknown argument '${a}'`);
    else words.push(a);
  }
  if (words.length !== 1 || words[0].trim() === "") return usage(`${verb}: needs exactly one "<query>"`);
  const query = words[0];

  const { loadSettings } = await import("./settings.mjs");
  const { readProwlarrKey } = await import("./prowlarr-key.mjs");
  const { readRanking } = await import("./policy.mjs");
  const { prowlarrSearch } = await import("./prowlarr.mjs");
  const { rank, idOf } = await import("./rank.mjs");
  const { request, assertLoopback, mask } = await import("./http.mjs");
  const { resolveTarget } = await import("./grab.mjs");
  const { qbtTorrents, keysOf } = await import("./qbt.mjs");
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
    const rows = ranked.map((r, i) => ({ n: i + 1, id: idOf(r), seeders: r.seeders, size: r.size, indexer: r.indexer, title: r.title }));
    if (json) {
      process.stdout.write(JSON.stringify(sanitizeDeep({ total: rows.length, results: rows.slice(0, max) })) + "\n");
      return 0;
    }
    const cols = [["n", "#"], ["id", "ID"], ["seeders", "SEEDERS"], ["size", "SIZE"], ["indexer", "INDEXER"], ["title", "TITLE"]];
    const shown = rows.map((r) => ({ ...r, size: humanSize(r.size) }));
    process.stdout.write(renderTable(shown, cols.map(([k, title]) => ({ key: k, title })), max));
    return 0;
  }

  // add
  if (!ranked.length) {
    process.stdout.write("no eligible result\n");
    return 1;
  }
  // --pick <id> picks from the FRESH ranking by id, so a re-rank cannot move the row (R27).
  const chosen = pick === undefined ? ranked[0] : ranked.find((r) => idOf(r) === pick);
  if (!chosen) return usage(`add: no eligible result has id ${pick}`);
  const addFailed = (why) => {
    process.stdout.write(`add failed: ${why}\n`);
    return 1;
  };
  const base = values["qbittorrent.url"].replace(/\/+$/, "");
  try {
    assertLoopback(base);
  } catch (e) {
    process.stderr.write(`torrent-ops: E_NONLOOPBACK: ${sanitize(e.message)}\n`);
    return 2;
  }
  // 1.0.1: never hand qBittorrent a Prowlarr loopback link (it fetches urls= through its proxy and
  // drops the add silently). The CLI fetches it and posts a magnet or the .torrent bytes.
  let target;
  try {
    target = await resolveTarget(chosen, key);
  } catch (e) {
    return addFailed(e.code === "E_GRAB" ? sanitize(mask(e.message, key)) : "prowlarr download failed");
  }
  // Every key the new torrent may be listed under: the target's own hash now, qBittorrent's
  // added_torrent_ids[0] (>=5.2) after the post. A torrent matches when any of its keysOf() is in
  // the set: a hybrid answers to v1, its id and v2, and its id moves from v1 to v2 on metadata.
  const wanted = new Set(target.hash ? [target.hash] : []);
  const match = (list) => list.find((t) => keysOf(t).some((k) => wanted.has(k)));
  const already = (t) => {
    process.stdout.write(json ? JSON.stringify({ added: false, already: true, hash: t.hash }) + "\n" : `already in qBittorrent: ${t.hash}\n`);
    return 0;
  };
  let before;
  try {
    // The pre-add snapshot: catches a torrent that is already there (exit 0, nothing posted) and,
    // without a known hash, makes success "a torrent that was not here before".
    const snap = await qbtTorrents(base);
    const present = wanted.size ? match(snap) : undefined;
    if (present) return already(present);
    before = new Set(snap.map((t) => t.id));
    const opts =
      target.kind === "magnet"
        ? { method: "POST", form: { urls: target.magnet } }
        : { method: "POST", upload: { field: "torrents", filename: "add.torrent", contentType: "application/x-bittorrent", data: target.data } };
    const { status, body } = await request(`${base}/api/v2/torrents/add`, opts);
    // R28: do not rely on qBittorrent's content-type; a text body that is a JSON object is JSON.
    let parsed = body;
    if (typeof body === "string") {
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = body;
      }
    }
    const j = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    if (j && Array.isArray(j.added_torrent_ids)) {
      for (const id of j.added_torrent_ids) if (/^[0-9a-f]{40}$/i.test(String(id))) wanted.add(String(id).toLowerCase());
    }
    // R20: <5.2 answers 200 "Ok."/"Fails."; >=5.2 answers JSON counts, 200 (none pending),
    // 202 (pending) or 409 (all failed, e.g. the torrent is already there from another indexer).
    const ok =
      (status === 200 || status === 202) &&
      (j ? j.failure_count === 0 && Number(j.success_count) + Number(j.pending_count) > 0 : status === 200 && String(body).trim() === "Ok.");
    if (!ok) {
      // A refusal is "already there" only when the list proves it; anything else stays a failure.
      if (wanted.size) {
        const dup = match(await qbtTorrents(base));
        if (dup) return already(dup);
      }
      return addFailed(status === 200 || status === 202 ? "qbittorrent refused the torrent" : `qbittorrent answered HTTP ${status}`);
    }
  } catch (e) {
    return addFailed(e.code === "E_UNREACHABLE" ? "qbittorrent unreachable" : "qbittorrent request failed");
  }
  // "Ok." only means accepted for processing: confirm the torrent is listed before saying added.
  const secs = values["qbittorrent.addConfirmSeconds"];
  const deadline = Date.now() + secs * 1000;
  for (;;) {
    try {
      const list = await qbtTorrents(base);
      const hit = wanted.size ? match(list) : list.find((t) => !before.has(t.id));
      if (hit) {
        // The stable hash (v1 when there is one): the one `list` shows and every verb accepts.
        process.stdout.write(json ? JSON.stringify({ added: true, hash: hit.hash }) + "\n" : `added ${hit.hash}\n`);
        return 0;
      }
    } catch {
      // a transient read failure is retried until the deadline
    }
    if (Date.now() >= deadline) return addFailed(`not in qBittorrent after ${secs}s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** ETA for the table: "-" when complete or none (qBittorrent's 8640000 s cap), else 45s / 12m / 3h20m / 2d. */
function humanEta(eta, progress) {
  if (progress >= 1 || !Number.isFinite(eta) || eta < 0 || eta >= 8640000) return "-";
  if (eta < 60) return `${Math.floor(eta)}s`;
  if (eta < 3600) return `${Math.floor(eta / 60)}m`;
  if (eta < 86400) return `${Math.floor(eta / 3600)}h${String(Math.floor((eta % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(eta / 86400)}d`;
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
    // 1.0.2: progress (percent, 1 decimal), dlspeed (bytes/s), numSeeds (connected seeds) and eta
    // (seconds; qBittorrent's 8640000 means none) answer "which one is healthy".
    const pct = (p) => Math.round(p * 1000) / 10;
    if (json) {
      const torrents = sorted.slice(0, max).map(({ v2, ...t }) => ({ ...t, progress: pct(t.progress) }));
      print({ total: sorted.length, torrents });
      return 0;
    }
    const rows = sorted.map((t) => ({
      hash: t.hash.slice(0, 8),
      state: t.state,
      progress: `${pct(t.progress).toFixed(1)}%`,
      down: t.dlspeed > 0 ? `${humanSize(t.dlspeed)}/s` : "-",
      seeds: String(t.numSeeds),
      eta: humanEta(t.eta, t.progress),
      size: humanSize(t.size),
      ratio: (Number.isFinite(t.ratio) ? t.ratio : 0).toFixed(2),
      age: humanAge(t.addedOn),
      name: t.name,
    }));
    const cols = [
      ["hash", "HASH"], ["state", "STATE"], ["progress", "PROGRESS"], ["down", "DOWN"], ["seeds", "SEEDS"], ["eta", "ETA"],
      ["size", "SIZE"], ["ratio", "RATIO"], ["age", "AGE"], ["name", "NAME"],
    ];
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
