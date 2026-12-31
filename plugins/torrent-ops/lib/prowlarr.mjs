// Prowlarr search. The API key travels only in the X-Api-Key header; the query goes in the URL
// query string. Errors are coded (E_UNMEASURED) and masked, so no message can carry the key.
import { request, mask } from "./http.mjs";

function unmeasured(reason, key) {
  const e = new Error(mask(reason, key));
  e.code = "E_UNMEASURED";
  return e;
}

// /api/v1/search answers only after every indexer has returned, so it needs far more than the
// client's 5 s default (R28).
const SEARCH_TIMEOUT_MS = 120000;

const str = (v) => (typeof v === "string" && v !== "" ? v : undefined);

/**
 * GET /api/v1/search?query=&type=search, normalised. Throws E_UNREACHABLE (timedOut: true after
 * `timeoutMs`, default 120 s) / E_NONLOOPBACK from the client, or E_UNMEASURED for a non-2xx status or a body that is not an array of objects.
 * magnetUrl and downloadUrl are Prowlarr proxy links that carry the apikey (R15): never printed,
 * and never handed to qBittorrent (1.0.1): `add` resolves them on loopback in ./grab.mjs.
 * @returns {Promise<Array<{id:any,guid:string,title:string,size:number|undefined,seeders:number,protocol?:string,indexer:string,infoHash?:string,magnetUrl?:string,downloadUrl?:string}>>}
 */
export async function prowlarrSearch(base, key, query, { timeoutMs = SEARCH_TIMEOUT_MS } = {}) {
  const url = `${base.replace(/\/+$/, "")}/api/v1/search?query=${encodeURIComponent(query)}&type=search`;
  const { status, body } = await request(url, { headers: { "X-Api-Key": key }, timeoutMs });
  if (status < 200 || status > 299) throw unmeasured(`HTTP ${status}`, key);
  if (!Array.isArray(body) || body.some((r) => r === null || typeof r !== "object" || Array.isArray(r)))
    throw unmeasured("unexpected response shape", key);
  return body.map((r) => ({
    id: r.id,
    guid: String(r.guid ?? ""),
    title: String(r.title ?? ""),
    size: Number.isFinite(Number(r.size)) && r.size !== null && r.size !== "" ? Number(r.size) : undefined,
    seeders: Number(r.seeders) || 0,
    protocol: str(r.protocol),
    indexer: String(r.indexer ?? ""),
    infoHash: str(r.infoHash),
    magnetUrl: str(r.magnetUrl),
    downloadUrl: str(r.downloadUrl),
  }));
}
