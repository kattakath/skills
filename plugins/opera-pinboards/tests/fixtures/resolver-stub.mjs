#!/usr/bin/env node
// A stand-in for thumbs.resolver, speaking the contract (config.schema.json, thumbs.resolver):
// NDJSON {id, href, w, h} on stdin, NDJSON {id, url, w, h, referer} on stdout per pin found.
//   STUB_RESOLVER_PLAN  JSON file: { "<href>": {url, w, h, referer} } — a pin whose href is not
//                       in it gets no line (= no better image)
//   STUB_RESOLVER_LOG   every input line is appended here, so a test counts resolver calls
//   STUB_RESOLVER_EXIT  exit code after answering (default 0): non-zero = a resolver failure
//   STUB_RESOLVER_JUNK  "1": also print lines the CLI must ignore (unknown id, non-http url, junk)
// Synthetic only: every URL is *.example.invalid or 127.0.0.1.
import { appendFileSync, readFileSync } from "node:fs";

const plan = JSON.parse(readFileSync(String(process.env.STUB_RESOLVER_PLAN), "utf8"));
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const lines = input.split("\n").filter((l) => l.trim());
  if (process.env.STUB_RESOLVER_LOG) appendFileSync(process.env.STUB_RESOLVER_LOG, lines.map((l) => `${l}\n`).join(""));
  const out = [];
  for (const l of lines) {
    const pin = JSON.parse(l);
    const hit = plan[pin.href];
    if (hit) out.push(JSON.stringify({ id: pin.id, url: hit.url, w: hit.w, h: hit.h, referer: hit.referer ?? null }));
  }
  if (process.env.STUB_RESOLVER_JUNK === "1") out.push('{"id":"no-such-pin","url":"https://x.example.invalid/a.png","w":9999,"h":9999}', '{"id":"1","url":"file:///etc/hosts","w":9999,"h":9999}', "not json");
  process.stdout.write(out.map((l) => `${l}\n`).join(""));
  process.exitCode = Number(process.env.STUB_RESOLVER_EXIT || 0);
});
