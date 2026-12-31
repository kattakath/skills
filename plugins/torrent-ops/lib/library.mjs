// `library`: counts and health of the library apps (Radarr, Sonarr: v3 API) plus Jackett
// reachability. Counts only, never a title, never a health message: health messages can carry
// paths that name a release (e.g. a remote-path-mapping check), so only each item's `type` and
// its `source` (the check's class name) leave this module.
//
// Endpoints (Radarr/Sonarr src/*.Api.V3):
//   GET /api/v3/wanted/missing?page=1&pageSize=1   -> PagingResource.totalRecords
//   GET /api/v3/queue?page=1&pageSize=1            -> PagingResource.totalRecords
//   GET /api/v3/history/since?date=&eventType=3    -> HistoryResource[]; 3 = DownloadFolderImported
//                                                     (MovieHistoryEventType / EpisodeHistoryEventType)
//   GET /api/v3/health                             -> [{source, type: ok|notice|warning|error, ...}]
// Jackett has no health API; any HTTP answer on its URL counts as reachable.
import { request, mask } from "./http.mjs";
import { readApiKey } from "./prowlarr-key.mjs";

const IMPORTED = 3;
const WEEK_MS = 7 * 24 * 3600 * 1000;
const SOURCE = /^[A-Za-z0-9_]{1,64}$/;

function odd(why) {
  const e = new Error(why);
  e.code = "E_UNMEASURED";
  return e;
}

async function getJson(base, path, key) {
  const { status, body } = await request(`${base}${path}`, { headers: { "X-Api-Key": key, accept: "application/json" } });
  if (status < 200 || status > 299) throw odd(`HTTP ${status}`);
  return body;
}

const total = (b) => {
  const n = b && typeof b === "object" ? Number(b.totalRecords) : NaN;
  if (!Number.isInteger(n) || n < 0) throw odd("unexpected response shape");
  return n;
};

/**
 * One servarr app. Never throws: the result says what was measured.
 * @returns {Promise<{status:"ok", wanted:number, queued:number, imported7d:number, health:{error:number, warning:number, notice:number, sources:{error:string[], warning:string[]}}} | {status:"unavailable"|"unreachable"|"odd", reason:string}>}
 */
export async function arrCounts(app, url, configPath, now = Date.now()) {
  let key;
  try {
    key = readApiKey(configPath, app);
  } catch {
    return { status: "unavailable", reason: "no API key (config.xml unreadable or without ApiKey)" };
  }
  const base = url.replace(/\/+$/, "");
  try {
    const since = new Date(now - WEEK_MS).toISOString();
    const [missing, queue, history, health] = await Promise.all([
      getJson(base, "/api/v3/wanted/missing?page=1&pageSize=1", key),
      getJson(base, "/api/v3/queue?page=1&pageSize=1", key),
      getJson(base, `/api/v3/history/since?date=${encodeURIComponent(since)}&eventType=${IMPORTED}`, key),
      getJson(base, "/api/v3/health", key),
    ]);
    if (!Array.isArray(history) || !Array.isArray(health)) throw odd("unexpected response shape");
    const h = { error: 0, warning: 0, notice: 0, sources: { error: [], warning: [] } };
    for (const item of health) {
      const type = String(item?.type ?? "").toLowerCase();
      if (type !== "error" && type !== "warning" && type !== "notice") continue;
      h[type]++;
      if (type === "error" || type === "warning") {
        const src = SOURCE.test(String(item?.source ?? "")) ? String(item.source) : "other";
        if (!h.sources[type].includes(src)) h.sources[type].push(src);
      }
    }
    return { status: "ok", wanted: total(missing), queued: total(queue), imported7d: history.length, health: h };
  } catch (e) {
    if (e.code === "E_NONLOOPBACK") throw e;
    if (e.code === "E_UNREACHABLE") return { status: "unreachable", reason: e.timedOut ? "timed out" : "unreachable" };
    return { status: "odd", reason: mask(String(e.message), key) };
  }
}

/** Jackett: reachable on any HTTP answer. */
export async function jackettReach(url) {
  try {
    await request(url.replace(/\/+$/, "") + "/");
    return { status: "reachable" };
  } catch (e) {
    if (e.code === "E_NONLOOPBACK") throw e;
    return { status: "unreachable", reason: e.timedOut ? "timed out" : "unreachable" };
  }
}

/**
 * Overall status. UNAVAILABLE (exit 3) when no app could be asked at all; COULD_NOT_MEASURE
 * (exit 1) when an app with a key, or Jackett, did not answer properly; FINDINGS (exit 1) on any
 * error-level health item; else CLEAN (exit 0). Warnings never fail (spec rev 5, D4).
 * An app without a key is shown and does not fail the rest: a stranger may run one app only.
 */
export function overall(apps) {
  const arr = [apps.radarr, apps.sonarr];
  if (arr.every((a) => a.status === "unavailable")) return { status: "UNAVAILABLE", exit: 3 };
  if (arr.some((a) => a.status === "unreachable" || a.status === "odd") || apps.jackett.status === "unreachable")
    return { status: "COULD_NOT_MEASURE", exit: 1 };
  if (arr.some((a) => a.status === "ok" && a.health.error > 0)) return { status: "FINDINGS", exit: 1 };
  return { status: "CLEAN", exit: 0 };
}
