// qBittorrent Web API reads. LocalHostAuth is off on the stack (R12), so there is no login flow.
import { request } from "./http.mjs";

function unmeasured(reason) {
  const e = new Error(reason);
  e.code = "E_UNMEASURED";
  return e;
}

/**
 * Torrents from /api/v2/torrents/info, normalised (R17); `hashes` narrows the list server-side.
 * Throws E_UNREACHABLE / E_NONLOOPBACK from the client, or E_UNMEASURED for any non-2xx status
 * or a body that is not an array of objects. Callers must never print a table after a throw.
 * @returns {Promise<Array<{hash:string,name:string,state:string,size:number,ratio:number,addedOn:number,tags:string[]}>>}
 */
export async function qbtTorrents(base, { hashes } = {}) {
  const q = hashes ? `?hashes=${encodeURIComponent(hashes)}` : "";
  const { status, body } = await request(`${base.replace(/\/+$/, "")}/api/v2/torrents/info${q}`);
  if (status < 200 || status > 299) throw unmeasured(`HTTP ${status}`);
  if (!Array.isArray(body) || body.some((t) => t === null || typeof t !== "object" || Array.isArray(t)))
    throw unmeasured("unexpected response shape");
  return body.map((t) => ({
    hash: String(t.hash ?? ""),
    name: String(t.name ?? ""),
    state: String(t.state ?? ""),
    size: Number(t.size) || 0,
    ratio: Number(t.ratio) || 0,
    addedOn: Number(t.added_on) || 0,
    tags: String(t.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  }));
}

const ACTION_PATH = { recheck: "recheck", reannounce: "reannounce", remove: "delete" };

/**
 * Run one action over already-resolved 40-hex hashes. qBittorrent WebAPI 2.11 (qBittorrent 5.0)
 * renamed pause/resume to stop/start, so pause/resume read /app/webapiVersion once per call
 * (unreadable or non-2xx is E_UNMEASURED, with no action posted). `remove` ALWAYS sends
 * deleteFiles=false: the files are left for qbit_manage's orphan bin.
 * Throws E_ACTION_FAILED on a non-2xx action response, and E_BAD_HASHES (before any request) unless
 * `hashes` is non-empty and every item is a lowercase 40-hex hash: qBittorrent reads `all` as every
 * torrent, so the invariant lives here, not only in the CLI.
 * @param {string} base
 * @param {"pause"|"resume"|"recheck"|"reannounce"|"remove"} action
 * @param {string[]} hashes
 */
export async function qbtAction(base, action, hashes) {
  if (!Array.isArray(hashes) || !hashes.length || !hashes.every((h) => typeof h === "string" && /^[0-9a-f]{40}$/.test(h))) {
    const e = new Error("qbtAction needs a non-empty list of 40-hex hashes");
    e.code = "E_BAD_HASHES";
    throw e;
  }
  const root = base.replace(/\/+$/, "");
  let ep = ACTION_PATH[action];
  if (action === "pause" || action === "resume") {
    const { status, body } = await request(`${root}/api/v2/app/webapiVersion`);
    if (status < 200 || status > 299) throw unmeasured(`webapiVersion HTTP ${status}`);
    const m = /^\s*"?(\d+)\.(\d+)/.exec(String(body));
    if (!m) throw unmeasured("unreadable webapiVersion");
    const modern = Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 11);
    ep = action === "pause" ? (modern ? "stop" : "pause") : modern ? "start" : "resume";
  }
  if (!ep) throw new Error(`unknown action ${action}`);
  const form = { hashes: hashes.join("|") };
  if (action === "remove") form.deleteFiles = "false";
  const { status } = await request(`${root}/api/v2/torrents/${ep}`, { method: "POST", form });
  if (status < 200 || status > 299) {
    const e = new Error(`HTTP ${status}`);
    e.code = "E_ACTION_FAILED";
    throw e;
  }
}
