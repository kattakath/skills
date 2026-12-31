// Ranking of Prowlarr results (spec: sort "seeders"). `search` and `add --pick <id>` both call this
// and both derive the id with idOf, so the id a person reads in the table is the one add resolves,
// however the live ranking drifts between the two calls (R27).
import { createHash } from "node:crypto";

// Plain code-unit compare: deterministic across locales (localeCompare is not).
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const link = (r) => r.magnetUrl || r.downloadUrl || "";

/**
 * Eligible results, best first. Dropped: no magnetUrl/downloadUrl, no usable size, a protocol that
 * is present and not "torrent" (R16: usenet must never reach qBittorrent), and, when `ranking`
 * carries a maxSizeBytes, anything larger. Order: seeders descending, then size ascending, then
 * guid (R15: Prowlarr's `id` is not meaningful, `guid` is unique).
 * @param {Array<Record<string, any>>} results
 * @param {{sort?: string, maxSizeBytes?: number} | null | undefined} ranking  null = no size cap
 */
export function rank(results, ranking) {
  const cap = ranking && Number.isFinite(ranking.maxSizeBytes) ? ranking.maxSizeBytes : Infinity;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return results
    .filter((r) => {
      if (!link(r)) return false;
      const size = Number(r.size);
      if (!Number.isFinite(size) || size <= 0) return false;
      if (r.protocol !== undefined && r.protocol !== null && r.protocol !== "torrent") return false;
      return size <= cap;
    })
    .sort((a, b) => num(b.seeders) - num(a.seeders) || num(a.size) - num(b.size) || cmp(String(a.guid ?? ""), String(b.guid ?? "")));
}

/**
 * Stable short id (R27): the first 8 hex of the infoHash, lowercased, else of sha1(guid).
 * Two results sharing an infoHash share an id; `add --pick` takes the better-ranked one.
 */
export function idOf(r) {
  const h = /^[0-9a-f]{8}/i.exec(String(r.infoHash ?? ""));
  return h ? h[0].toLowerCase() : createHash("sha1").update(String(r.guid ?? "")).digest("hex").slice(0, 8);
}

export { link };
