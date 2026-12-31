// Loopback-only HTTP client (node:http, no deps). Every request is loopback-checked.
import http from "node:http";
import { randomBytes } from "node:crypto";

const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
const TIMEOUT_MS = 5000;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** The one word `could not measure: <service> <word>` uses for a failed request (R28). */
export function failureWord(e) {
  return e?.timedOut ? "timed out" : "unreachable";
}

export function assertLoopback(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw fail("E_NONLOOPBACK", "not a loopback URL");
  }
  if (u.protocol !== "http:") {
    throw fail("E_NONLOOPBACK", `refusing scheme ${u.protocol} (loopback http only)`);
  }
  if (!LOOPBACK.has(u.hostname)) {
    throw fail("E_NONLOOPBACK", `refusing non-loopback host ${u.hostname}`);
  }
}

// Resolves {status, body} for ANY HTTP response (callers judge non-2xx);
// rejects E_UNREACHABLE on connection failure or timeout (a timeout also carries timedOut: true).
// `raw: true` resolves the body as a Buffer, untouched (a .torrent is binary). `upload` sends one
// multipart/form-data file part: {field, filename, contentType, data: Buffer}. Every response also
// carries its `headers` (lowercased names), so a caller can read a 30x Location; redirects are
// never followed here.
export function request(url, { method = "GET", form, upload, raw = false, headers = {}, timeoutMs = TIMEOUT_MS } = {}) {
  try {
    assertLoopback(url);
  } catch (e) {
    return Promise.reject(e);
  }
  const u = new URL(url);
  const h = { ...headers };
  let payload;
  if (form) {
    payload = new URLSearchParams(form).toString();
    h["content-type"] = "application/x-www-form-urlencoded";
    h["content-length"] = Buffer.byteLength(payload);
  } else if (upload) {
    const boundary = `----torrent-ops-${randomBytes(12).toString("hex")}`;
    const safe = (v) => String(v).replace(/["\r\n]/g, "_");
    payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="${safe(upload.field)}"; filename="${safe(upload.filename)}"\r\n` +
          `content-type: ${safe(upload.contentType)}\r\n\r\n`,
      ),
      upload.data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    h["content-type"] = `multipart/form-data; boundary=${boundary}`;
    h["content-length"] = payload.length;
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: u.hostname.replace(/^\[|\]$/g, ""),
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: h,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("error", () => reject(fail("E_UNREACHABLE", "connection lost")));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (raw) return resolve({ status: res.statusCode, body: buf, headers: res.headers });
          const text = buf.toString("utf8");
          let body = text;
          if (/json/i.test(res.headers["content-type"] || "")) {
            try {
              body = JSON.parse(text);
            } catch {
              body = text;
            }
          }
          resolve({ status: res.statusCode, body, headers: res.headers });
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      const e = fail("E_UNREACHABLE", "request timed out");
      e.timedOut = true;
      req.destroy(e);
    });
    req.on("error", (e) =>
      reject(e.code === "E_UNREACHABLE" ? e : fail("E_UNREACHABLE", `cannot reach ${u.host}`)),
    );
    if (payload) req.write(payload);
    req.end();
  });
}

export function mask(text, secret) {
  if (!secret) return String(text);
  return String(text).split(secret).join("***");
}
