// opera-pinboards: OPT-IN live test against the real Pinboards service. $1 = the binary.
//
// Runs only with OPERA_PINBOARDS_LIVE=1, under a CDP lease (create needs live Opera):
//   OPERA_PINBOARDS_LIVE=1 opera-cdp exec -- node tests/live.mjs "$PWD/scripts/opera-pinboards"
// It creates ONE throwaway board (named "opera-pinboards live test <timestamp>"), runs every
// write verb on it, then deletes it: DELETE /boards with its token, read in-process from the
// pinboard bookmarks and never printed, and its sidebar bookmark moved to Opera's Trash.
// The thumbnail URLs default to Google's public WebP gallery (a JPEG and a WebP);
// OPERA_PINBOARDS_LIVE_JPEG / OPERA_PINBOARDS_LIVE_WEBP override them.
//
// It also MEASURES what the offline suite cannot: whether PATCH /boards {theme} persists a
// layout, whether a deleted pin's img.src key still serves after `restore`, whether `rethumb`'s
// in-place swap keeps id and pos on the real service (with tests/fixtures/resolver-stub.mjs as
// thumbs.resolver), and whether a PARALLEL `thumbs refresh` of two boards (a second throwaway
// board) leaves any of the app's own captures queued — the weakest assumption of 1.8.0.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../lib/config.js";

const { loadConfig } = config;

if (process.env.OPERA_PINBOARDS_LIVE !== "1") {
  console.log("live: skipped (set OPERA_PINBOARDS_LIVE=1, under opera-cdp exec)");
  process.exit(0);
}
const bin = process.argv[2];
const API = String(loadConfig().values["api.base"]).replace(/\/+$/, ""); // config.schema.json: api.base / OPERA_PINBOARDS_API
const JPEG = process.env.OPERA_PINBOARDS_LIVE_JPEG || "https://www.gstatic.com/webp/gallery/1.jpg";
const WEBP = process.env.OPERA_PINBOARDS_LIVE_WEBP || "https://www.gstatic.com/webp/gallery/2.webp";
const NAME = `opera-pinboards live test ${new Date().toISOString().replace(/[:.]/g, "-")}`;
let fail = 0;
let n = 0;
const check = (/** @type {boolean} */ c, /** @type {string} */ m) => (n++, c ? console.log(`ok   ${m}`) : (fail++, console.error(`FAIL ${m}`)));
/** Every token seen; output is scanned for each. @type {Set<string>} */
const secrets = new Set();
const run = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
  const r = spawnSync(bin, args, { encoding: "utf8", env: { ...process.env, ...env } });
  const all = `${r.stdout}${r.stderr}`;
  if ([...secrets].some((t) => all.includes(t)) || /eyJ[A-Za-z0-9_-]{4,}\.eyJ/.test(all)) check(false, `no token printed by ${args[0]}`);
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* text */
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
};
/**
 * The board's token and bookmark id, read from the pinboard root in-process and never printed.
 * `--unmasked`, as the CLI's own listBoards does: opera-bookmarks 2.1+ masks the token as
 * `<token>` otherwise, and the cleanup's DELETE then got a 401 and left both throwaway boards
 * on the service (measured 2026-12-30). A masked token is refused here instead of sent.
 */
function own(/** @type {string} */ id) {
  const r = spawnSync("opera-bookmarks", ["ls", "pinboard", "--json", "--unmasked"], { encoding: "utf8" });
  const hit = JSON.parse(r.stdout).find((/** @type {any} */ x) => typeof x.url === "string" && x.url.includes(`/edit/${id}/`));
  if (!hit) return null;
  const token = decodeURIComponent(hit.url.split(`/edit/${id}/`)[1].replace(/[/?#].*$/, ""));
  if (!token || token === "<token>") throw new Error(`opera-bookmarks returned a masked token for board ${id}; cleanup cannot delete it`);
  secrets.add(token);
  return { token, bookmarkId: String(hit.id) };
}

/** @type {string | null} */
let boardId = null;
/** @type {string | null} */
let board2 = null;
try {
  let r = run(["create", NAME, "--json"]);
  check(r.code === 0 && r.json?.created === true, `create: ${r.code} ${r.stderr.trim()}`);
  boardId = r.json?.id ?? null;
  if (!boardId) throw new Error("no board to test on");
  own(boardId);
  r = run(["create", NAME, "--json"]);
  check(r.code === 0 && r.json?.created === false && r.json.id === boardId, "create again: exists");
  r = run(["boards", "--json"]);
  check(r.json?.some((/** @type {any} */ b) => b.id === boardId && b.pins === 0), "boards: the new board, 0 pins");

  r = run(["add", boardId, "https://example.com/", "--title", "Example Domain", "--thumb", JPEG, "--json"]);
  check(r.code === 0 && r.json?.created && r.json.thumb, `add with a JPEG thumbnail: ${r.stderr.trim()}`);
  r = run(["add", boardId, "https://example.org/", "--thumb", WEBP, "--json"]);
  check(r.code === 0 && r.json?.thumb, `add with a WebP thumbnail (converted): ${r.stderr.trim()}`);
  r = run(["add", boardId, "https://example.com/", "--json"]);
  check(r.code === 0 && r.json?.created === false, "add again: exists");
  r = run(["ls", boardId, "--json"]);
  const pins = r.json || [];
  check(pins.length === 2 && pins.every((/** @type {any} */ p) => !p.title && p.link?.title && p.img?.src), "ls: two organic pins (no headline), each with an image");

  // Control for the restore measurement: a fresh upload serves (retrying for CDN lag).
  const UPLOADS = String(loadConfig().values["api.images"]).replace(/\/+$/, ""); // config.schema.json: api.images / OPERA_PINBOARDS_IMAGES
  const head = async (/** @type {string} */ key) => {
    let s = 0;
    for (let i = 0; i < 6 && s !== 200; i++) {
      if (i) await new Promise((res) => setTimeout(res, 2000));
      s = (await fetch(`${UPLOADS}/${key}`, { method: "HEAD" }).catch(() => ({ status: 0 }))).status;
    }
    return s;
  };
  for (const p of pins) check((await head(p.img.src)) === 200, "control: a fresh pin image serves from the uploads host");

  r = run(["layout", boardId, "dense", "--json"]);
  check(r.code === 0 && r.json?.verified === true, `MEASURE layout via PATCH /boards {theme}: ${r.code === 0 ? "persists" : r.stderr.trim()}`);
  r = run(["layout", boardId, "default", "--json"]);
  check(r.code === 0, "layout back to default");

  r = run(["normalize", boardId, "--json"]);
  check(r.code === 0 && r.json?.[0]?.headlines === 0, "normalize preview: no headlines on organic pins");

  const victim = pins.find((/** @type {any} */ p) => p.link.href === "https://example.com/");
  r = run(["rm", boardId, String(victim.id), "--json"]);
  check(r.code === 0 && r.json?.deleted?.length === 1 && r.json.backup, "rm: deleted, backup written");
  r = run(["restore", r.json.backup, "--apply", "--json"]);
  check(r.code === 0 && r.json?.recreate === 1, "restore --apply: the pin is recreated");
  const back = (run(["ls", boardId, "--json"]).json || []).find((/** @type {any} */ p) => p.link?.href === "https://example.com/");
  check(Boolean(back?.img?.src), "restore: the pin carries its old img.src key");
  // The app's production image host (its bundle's `get image()`) serves <host>/<img.src>.
  if (back?.img?.src) console.log(`info MEASURE a deleted pin's image after restore: HTTP ${await head(back.img.src)}`);

  // rethumb, live: a pin with no image, a stub resolver that offers the JPEG for it
  r = run(["add", boardId, "https://example.net/", "--json"]);
  check(r.code === 0 && r.json?.created, "add a pin with no thumbnail (for rethumb)");
  const pinBefore = (run(["ls", boardId, "--json"]).json || []).find((/** @type {any} */ p) => p.link?.href === "https://example.net/");
  const tmp = mkdtempSync(join(tmpdir(), "opb-live-"));
  const plan = join(tmp, "plan.json");
  writeFileSync(plan, JSON.stringify({ "https://example.net/": { url: JPEG, w: 1, h: 1 } }));
  const stub = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "resolver-stub.mjs");
  const renv = { OPERA_PINBOARDS_THUMB_RESOLVER: `${process.execPath} ${stub}`, STUB_RESOLVER_PLAN: plan, STUB_RESOLVER_LOG: join(tmp, "resolver.log") };
  r = run(["rethumb", boardId, "--apply", "--json"], renv);
  const pinAfter = (run(["ls", boardId, "--json"]).json || []).find((/** @type {any} */ p) => p.id === pinBefore?.id);
  check(r.code === 0 && r.json?.[0]?.swapped >= 1 && r.json[0].kept === r.json[0].swapped, `rethumb --apply: swapped and kept id+pos (${r.json?.[0]?.kept}/${r.json?.[0]?.swapped}) ${r.stderr.trim()}`);
  check(Boolean(pinAfter?.img?.src) && JSON.stringify(pinAfter.pos) === JSON.stringify(pinBefore?.pos), "MEASURE rethumb in place on the real service: same id, same pos, an image now");
  const t0 = Date.now();
  r = run(["rethumb", boardId, "--apply", "--json"], renv);
  check(r.code === 0 && r.json?.[0]?.asked === 0 && r.json[0].swapped === 0, `rethumb rerun: 0 asked, 0 swapped, ${Date.now() - t0} ms`);

  // parallel thumbs refresh of two throwaway boards, then: is anything of theirs queued?
  r = run(["create", `${NAME} b`, "--json"]);
  board2 = r.json?.id ?? null;
  if (board2) own(board2);
  check(Boolean(board2), "create a second throwaway board (parallel refresh)");
  if (board2) {
    run(["add", board2, "https://example.com/", "--thumb", JPEG, "--json"]);
    const t1 = Date.now();
    r = run(["thumbs", "refresh", boardId, board2, "--apply", "--json"]);
    const ms = Date.now() - t1;
    check(r.code === 0 && (r.json || []).length === 2 && r.json.every((/** @type {any} */ x) => x.uploaded), `MEASURE parallel thumbs refresh of 2 boards: ${ms} ms ${r.code ? r.stderr.trim() : ""}`);
    const q = run(["thumbs", "pending", "--json"]).json;
    check(Array.isArray(q?.pending) && !q.pending.includes(boardId) && !q.pending.includes(board2), "MEASURE after a parallel refresh, neither board's app capture is queued");
  }
} finally {
  if (board2) {
    const o = own(board2);
    if (o) {
      const d = await fetch(`${API}/boards`, { method: "DELETE", headers: { Authorization: `Bearer ${o.token}` } });
      check(d.ok, `cleanup: DELETE the second board -> HTTP ${d.status}`);
      const rm = spawnSync("opera-bookmarks", ["rm", o.bookmarkId], { encoding: "utf8" });
      check(rm.status === 0, `cleanup: the second board's bookmark moved to Trash${rm.status === 0 ? "" : ` (trash bookmark ${o.bookmarkId} by hand)`}`);
    } else check(false, `cleanup: board ${board2} has no bookmark; delete it by hand`);
  }
  if (boardId) {
    const o = own(boardId);
    if (o) {
      const d = await fetch(`${API}/boards`, { method: "DELETE", headers: { Authorization: `Bearer ${o.token}` } });
      check(d.ok, `cleanup: DELETE /boards -> HTTP ${d.status}`);
      const g = await fetch(`${API}/boards/${boardId}?reactions`);
      check(!g.ok, `cleanup: the board is gone (GET -> HTTP ${g.status})`);
      const rm = spawnSync("opera-bookmarks", ["rm", o.bookmarkId], { encoding: "utf8" });
      check(rm.status === 0, `cleanup: sidebar bookmark moved to Opera's Trash${rm.status === 0 ? "" : ` (exit ${rm.status}: ${String(rm.stderr).trim().split("\n")[0]}; trash bookmark ${o.bookmarkId} by hand)`}`);
    } else check(false, `cleanup: board ${boardId} has no bookmark; delete it by hand`);
  }
}
console.log(`${n - fail}/${n} opera-pinboards live cases pass`);
process.exit(fail ? 1 : 0);
