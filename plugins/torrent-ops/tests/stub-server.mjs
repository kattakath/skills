// Loopback stub for qBittorrent/Prowlarr APIs. Routes: "METHOD /path" -> handler(req) | static.
// A handler returns {status, body, headers}; objects/arrays in body are sent as JSON.
import http from "node:http";

export function startStub(routes = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const u = new URL(req.url, "http://stub");
      const rawBuf = Buffer.concat(chunks);
      const raw = rawBuf.toString("utf8");
      const ct = req.headers["content-type"] || "";
      const form = /x-www-form-urlencoded/.test(ct) ? Object.fromEntries(new URLSearchParams(raw)) : undefined;
      const rec = {
        method: req.method,
        path: u.pathname,
        query: Object.fromEntries(u.searchParams),
        headers: req.headers,
        form,
        raw,
        rawBuf,
      };
      requests.push(rec);
      const route = routes[`${req.method} ${u.pathname}`];
      let out = typeof route === "function" ? route(rec) : route;
      if (out === undefined) out = { status: 404, body: "not found" };
      const { status = 200, body = "", headers = {} } = out;
      if (Buffer.isBuffer(body)) {
        res.writeHead(status, { "content-type": "application/octet-stream", ...headers });
        return res.end(body);
      }
      const isObj = body !== null && typeof body === "object";
      res.writeHead(status, { "content-type": isObj ? "application/json" : "text/plain", ...headers });
      res.end(isObj ? JSON.stringify(body) : String(body));
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))),
      }),
    ),
  );
}
