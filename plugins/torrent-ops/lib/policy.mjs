// The policy file (schema v1, owned by nix-config). The plugin reads ONLY `ranking`.
import fs from "node:fs";

function unavailable(why) {
  const e = new Error(`policy unavailable: ${why}`);
  e.code = "E_UNAVAILABLE";
  return e;
}

/**
 * @returns {{sort: "seeders", maxSizeBytes: number}}
 * @throws E_UNAVAILABLE when the path is empty, unreadable, not JSON, has no ranking, sort is not
 *   "seeders", or maxSizeBytes is not an integer >= 0.
 */
export function readRanking(path) {
  if (!path) throw unavailable("no policy file configured");
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    throw unavailable("policy file unreadable or not JSON");
  }
  const r = doc && typeof doc === "object" ? doc.ranking : undefined;
  if (!r || typeof r !== "object" || Array.isArray(r)) throw unavailable("no ranking in policy file");
  if (r.sort !== "seeders") throw unavailable("ranking.sort is not seeders");
  if (!Number.isSafeInteger(r.maxSizeBytes) || r.maxSizeBytes < 0) throw unavailable("ranking.maxSizeBytes is not an integer >= 0");
  return { sort: "seeders", maxSizeBytes: r.maxSizeBytes };
}
