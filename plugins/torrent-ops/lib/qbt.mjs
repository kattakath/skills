// qBittorrent Web API reads. LocalHostAuth is off on the stack (R12), so there is no login flow.
import { request } from "./http.mjs";

function unmeasured(reason) {
  const e = new Error(reason);
  e.code = "E_UNMEASURED";
  return e;
}

/**
 * Torrents from /api/v2/torrents/info, normalised (R17).
 * Throws E_UNREACHABLE / E_NONLOOPBACK from the client, or E_UNMEASURED for any non-2xx status
 * or a body that is not an array of objects. Callers must never print a table after a throw.
 * @returns {Promise<Array<{hash:string,name:string,state:string,size:number,ratio:number,addedOn:number,tags:string[]}>>}
 */
export async function qbtTorrents(base) {
  const { status, body } = await request(`${base.replace(/\/+$/, "")}/api/v2/torrents/info`);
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
