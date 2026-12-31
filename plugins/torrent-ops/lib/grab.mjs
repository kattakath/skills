// Turn a chosen Prowlarr result into something qBittorrent can take WITHOUT fetching anything.
// Why (1.0.1): Prowlarr rewrites magnetUrl/downloadUrl to its own loopback proxy link, and
// qBittorrent fetches `urls=` through its own proxy (on the stack: SOCKS5 to the VPN, with
// Proxy\Profiles\Misc=true), so 127.0.0.1:9696 is dialled at the VPN exit and the add is dropped
// silently. The CLI therefore fetches the loopback link itself and hands qBittorrent a magnet
// (no fetch needed) or the .torrent bytes (multipart upload).
//
// Prowlarr's GET /{id}/download (src/Prowlarr.Api.V1/Indexers/NewznabController.cs, GetDownload):
//   - 301 to a magnet: URI when the indexer's download is a magnet;
//   - 200 application/x-bittorrent with the .torrent body;
//   - 301 to the indexer's own (non-loopback) URL when that indexer has "Redirect" on: refused
//     here, since the CLI is loopback-only;
//   - 410 / 429 / 500 with an XML error body: only the status is reported.
import { createHash } from "node:crypto";
import { request, assertLoopback, failureWord, mask } from "./http.mjs";

// GetDownload fetches from the indexer inside the request, so it needs more than the 5 s default.
const DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_HOPS = 3;
const MAX_TORRENT_BYTES = 20 * 1024 * 1024;

function grabFail(message, key) {
  const e = new Error(mask(message, key));
  e.code = "E_GRAB";
  return e;
}

const HEX40 = /^[0-9a-f]{40}$/i;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** btih of a magnet: URI as 40 lowercase hex (a 32-char base32 btih is converted), else undefined. */
export function btihOf(magnet) {
  const m = /[?&]xt=urn:btih:([0-9a-z]{32,40})(?=&|$)/i.exec(String(magnet));
  if (!m) return undefined;
  const v = m[1];
  if (HEX40.test(v)) return v.toLowerCase();
  if (v.length !== 32) return undefined;
  let bits = "";
  for (const c of v.toUpperCase()) {
    const n = B32.indexOf(c);
    if (n < 0) return undefined;
    bits += n.toString(2).padStart(5, "0");
  }
  let hex = "";
  for (let i = 0; i < 160; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

// Index just past the bencoded value starting at i; throws on malformed input.
function skip(buf, i) {
  const c = buf[i];
  if (c === 0x69) {
    const e = buf.indexOf(0x65, i);
    if (e < 0) throw new Error("bad int");
    return e + 1;
  }
  if (c === 0x6c || c === 0x64) {
    i++;
    while (buf[i] !== 0x65) {
      if (i >= buf.length) throw new Error("unterminated");
      i = skip(buf, i);
    }
    return i + 1;
  }
  if (c >= 0x30 && c <= 0x39) {
    const colon = buf.indexOf(0x3a, i);
    if (colon < 0) throw new Error("bad string");
    const len = Number(buf.subarray(i, colon).toString("latin1"));
    if (!Number.isInteger(len) || colon + 1 + len > buf.length) throw new Error("bad string");
    return colon + 1 + len;
  }
  throw new Error("bad token");
}

/** v1 infohash (sha1 of the bencoded `info` dict) of a .torrent, else undefined. */
export function infoHashOf(buf) {
  try {
    if (buf[0] !== 0x64) return undefined;
    let i = 1;
    while (buf[i] !== 0x65 && i < buf.length) {
      const keyEnd = skip(buf, i);
      const colon = buf.indexOf(0x3a, i);
      const k = buf.subarray(colon + 1, keyEnd).toString("latin1");
      const vEnd = skip(buf, keyEnd);
      if (k === "info") return createHash("sha1").update(buf.subarray(keyEnd, vEnd)).digest("hex");
      i = vEnd;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const looksLikeTorrent = (buf, ct) =>
  buf.length > 0 && buf[0] === 0x64 && (/x-bittorrent/i.test(ct) || buf.includes("4:info"));

/**
 * Resolve the chosen result. Order: a raw magnet: in magnetUrl is used as is; otherwise the
 * result's link (magnetUrl, else downloadUrl) is fetched on loopback, following only redirects to
 * the same loopback origin (at most 3), a magnet: Location ending the walk.
 * The result's own 40-hex infoHash is kept as the hash when the target carries none of its own.
 * Throws E_GRAB with an apikey-masked one-line reason; never returns a URL to print.
 * @returns {Promise<{kind:"magnet", magnet:string, hash?:string} | {kind:"torrent", data:Buffer, hash?:string}>}
 */
export async function resolveTarget(result, key, { timeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
  const own = HEX40.test(result.infoHash ?? "") ? result.infoHash.toLowerCase() : undefined;
  const magnetIn = [result.magnetUrl, result.downloadUrl].find((u) => /^magnet:/i.test(u ?? ""));
  if (magnetIn) return { kind: "magnet", magnet: magnetIn, hash: btihOf(magnetIn) ?? own };

  let url = result.magnetUrl || result.downloadUrl || "";
  try {
    assertLoopback(url);
  } catch {
    throw grabFail("indexer link not loopback", key);
  }
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res;
    try {
      res = await request(url, { raw: true, timeoutMs });
    } catch (e) {
      throw grabFail(`prowlarr download ${failureWord(e)}`, key);
    }
    const { status, body, headers } = res;
    if (status >= 300 && status <= 399) {
      const loc = headers.location;
      if (!loc) throw grabFail(`prowlarr download answered HTTP ${status} without a location`, key);
      if (/^magnet:/i.test(loc)) return { kind: "magnet", magnet: loc, hash: btihOf(loc) ?? own };
      let next;
      try {
        const n = new URL(loc, url);
        assertLoopback(n.toString());
        // Follow only within the same loopback origin (Prowlarr itself), never to another local port.
        if (n.origin !== new URL(url).origin) throw new Error("other origin");
        next = n.toString();
      } catch {
        throw grabFail("indexer redirect not loopback", key);
      }
      url = next;
      continue;
    }
    if (status < 200 || status > 299) throw grabFail(`prowlarr download answered HTTP ${status}`, key);
    if (body.length > MAX_TORRENT_BYTES) throw grabFail("prowlarr download too large", key);
    const head = body.subarray(0, 7).toString("latin1");
    if (/^magnet:/i.test(head)) {
      const magnet = body.toString("utf8").trim();
      return { kind: "magnet", magnet, hash: btihOf(magnet) ?? own };
    }
    if (looksLikeTorrent(body, headers["content-type"] || "")) {
      return { kind: "torrent", data: body, hash: infoHashOf(body) ?? own };
    }
    throw grabFail("prowlarr download returned no torrent", key);
  }
  throw grabFail("prowlarr download redirected too many times", key);
}
