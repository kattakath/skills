// A minimal CDP endpoint for the offline suite: a WebSocket on the stub HTTP server that
// answers the calls `thumbs refresh` makes. No browser: each page script carries a
// `/*opb:<step>*/` tag, and `scene` (mutable by the test) decides each step's answer.
import { createHash } from "node:crypto";

/**
 * @typedef {{
 *   states: any[],            // successive /*opb:state*\/ answers; the last one repeats
 *   snap: (string|null)[],    // successive Page.captureScreenshot answers (data URLs or null)
 *   layout?: {vw: number, vh: number, dpr: number, scrollY: number}, // the page's size
 *   look?: Record<string, any>, // overrides of the in-page analysis {w, h, distinct, top}
 *   distinct: number,         // the analyse step's colour count
 *   throwOn?: string,         // a step whose evaluate reports an exception
 *   navigations?: number,     // state polls that fail as a navigation would (context destroyed)
 *   local?: any,              // the saveRemotePinboard step's answer; default {saved, readBack: true}
 *   queued?: string[],        // board ids with an app capture queued (thumb.<id>); mutated
 *   sticky?: string[],        // ids whose thumb.<id> comes back after a removal (an app still writing)
 *   tabs?: string[],          // the operator's open app pages, as URLs (Target.getTargets)
 *   onLocal?: (args: any) => void, // the {id, token, thumb} that step was given
 * }} Scene
 */

/** @param {import("node:http").Server} server @param {() => Scene} scene */
export function attachCdp(server, scene) {
  /** @type {{method: string, params: any}[]} */
  const calls = [];
  /** @type {Set<string>} */
  const open = new Set();
  /** peak = the most background targets open at once (proves `--parallel` runs concurrently) */
  const stats = { peak: 0 };
  let n = 0;
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const sc = scene();
    let si = 0;
    /** @type {Map<string, string>} last Page.navigate url per session */
    const nav = new Map();
    let pi = 0;
    let buf = Buffer.alloc(0);
    const send = (/** @type {unknown} */ obj) => {
      const p = Buffer.from(JSON.stringify(obj));
      const head = p.length < 126 ? Buffer.from([0x81, p.length]) : p.length < 65536 ? Buffer.from([0x81, 126, p.length >> 8, p.length & 255]) : Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(p.length)); return b; })()]);
      socket.write(Buffer.concat([head, p]));
    };
    const answer = (/** @type {any} */ m) => {
      calls.push({ method: m.method, params: m.params });
      const ok = (/** @type {unknown} */ result) => send({ id: m.id, result, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
      switch (m.method) {
        case "Target.createTarget": {
          const targetId = `T${++n}`;
          open.add(targetId);
          stats.peak = Math.max(stats.peak, open.size);
          return ok({ targetId });
        }
        case "Target.attachToTarget":
          return ok({ sessionId: `S-${m.params.targetId}` });
        case "Target.getTargets":
          return ok({ targetInfos: (sc.tabs || []).map((url, i) => ({ targetId: `OP${i}`, type: "page", url, attached: false })) });
        case "Target.closeTarget":
          open.delete(m.params.targetId);
          return ok({ success: true });
        case "Page.captureScreenshot": {
          const d = sc.snap[Math.min(pi++, sc.snap.length - 1)];
          return ok(d ? { data: d.slice(d.indexOf(",") + 1) } : {});
        }
        case "Page.navigate":
          nav.set(m.sessionId, m.params.url);
          return ok({ frameId: "F" });
        case "Runtime.evaluate": {
          const step = (String(m.params.expression).match(/^\/\*opb:(\w+)\*\//) || [])[1] || "";
          if (sc.throwOn === step) return ok({ result: { type: "object" }, exceptionDetails: { text: "boom", exception: { description: `Error: ${step} failed` } } });
          const v = (/** @type {unknown} */ value) => ok({ result: { type: typeof value, value } });
          if (step === "state" && (sc.navigations || 0) > 0) {
            sc.navigations = /** @type {number} */ (sc.navigations) - 1;
            return send({ id: m.id, error: { message: "Execution context was destroyed." } });
          }
          if (step === "state") return v(sc.states[Math.min(si++, sc.states.length - 1)]);
          if (step === "layout") return v(sc.layout ?? { vw: 1452, vh: 861, dpr: 2, scrollY: 0 });
          if (step === "hide") return v(2);
          if (step === "analyse") return v({ w: 964, h: 565, distinct: sc.distinct, top: { mean: 200, sd: 3 }, ...(sc.look || {}) });
          if (step === "loaded") return v("complete");
          if (step === "where") return v(/location\.href/.test(String(m.params.expression)) ? `${nav.get(m.sessionId) ?? ""}|complete` : "complete");
          if (step === "cache") {
            const x = String(m.params.expression);
            const q = (sc.queued ||= []);
            const one = x.match(/removeItem\("thumb\.([^"]+)"\)/);
            if (one) sc.queued = q.filter((id) => id !== one[1] || (sc.sticky || []).includes(id));
            const ids = [...(sc.queued || [])];
            if (/for \(const k of keys\(\)\) localStorage\.removeItem/.test(x)) sc.queued = (sc.queued || []).filter((id) => (sc.sticky || []).includes(id));
            return v({ ids, left: (sc.queued || []).length, api: true });
          }
          if (step === "local") {
            const a = String(m.params.expression).match(/const a = (\{.*?\});/);
            sc.onLocal?.(a ? JSON.parse(a[1]) : null);
            return v(sc.local ?? { saved: true, readBack: true });
          }
          return v(undefined); // clear
        }
        default:
          return send({ id: m.id, error: { message: `stub: ${m.method} unsupported` } });
      }
    };
    socket.on("data", (/** @type {Buffer} */ d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15;
        let len = buf[1] & 127;
        let off = 2;
        if (len === 126) (len = buf.readUInt16BE(2)), (off = 4);
        else if (len === 127) (len = Number(buf.readBigUInt64BE(2))), (off = 10);
        const masked = buf[1] & 128;
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const p = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        if (mask) for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
        buf = buf.subarray(need);
        if (op === 8) return void socket.end();
        if (op === 1) answer(JSON.parse(p.toString()));
      }
    });
    socket.on("error", () => {});
  });
  return { calls, open, stats };
}
