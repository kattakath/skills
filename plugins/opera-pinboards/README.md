# opera-pinboards

Opera **Pinboards** through one deterministic CLI, plus a guard that keeps agents on its verbs.
Pinboards have no documented API and no off-the-shelf tool; every search hit for "pinboard"
is Pinboard.in, an unrelated service. This CLI replaces one-off scripts with fixed, idempotent
verbs that back a board up before every write and never print a token.

Modelled on [`opera-bookmarks`](../opera-bookmarks): the same launcher, settings loader,
schema-generated settings table, guard shape, exit codes and test layout. It depends on that
plugin at run time (`dependencies` in `plugin.json`), because board ids and tokens are read
from Opera's `pinboard` bookmark root through `opera-bookmarks`.

## What it ships

| Piece | Event | What it does |
|---|---|---|
| `scripts/opera-pinboards` → `lib/cli.mjs` | `${CLAUDE_PLUGIN_ROOT}/scripts/opera-pinboards`; a packager may put it on PATH | the verbs below, `--json` on all; exit 0 ok / 1 failure / 3 needs live Opera / 64 usage |
| `skills/opera-pinboards` | — | verbs, exit-code actions, recipes |
| `skills/doctor` | `/opera-pinboards:doctor` | runs `opera-pinboards doctor` |
| `scripts/guard.js pre` | `PreToolUse` (Bash, Write/Edit/MultiEdit/NotebookEdit, `mcp__.*`) | denies the shapes below; exit 2, reason on stderr |
| `config.schema.json` + `lib/config.js` | — | the ONE settings schema and its loader (CLI, guard, doctor) |

## Verbs

| Verb | Does | Writes? |
|---|---|---|
| `boards` | every board: id, name, pin count, layout | no |
| `ls <board>` | pins in reading order: `id  section.order  href  link.title  img|-  [headline]` | no |
| `export <board>` | the board as JSON (details + items) to stdout | no |
| `create <name>` | a new board AND its sidebar bookmark (`opera-bookmarks add pinboard …`); idempotent by exact name | yes; needs live Opera |
| `add <board> <url> [--title T] [--thumb URL] [--referer R] [--section N]` | one pin in the ORGANIC shape; idempotent by `link.href`; re-running retries only a failed thumbnail | yes |
| `rm <board> <pin-id>…` | delete pins; every id must be on the board | yes |
| `normalize <board>\|--all [--apply]` | move each headline into `link.title` and drop it; preview until `--apply` | with `--apply` |
| `layout <board> default\|dense\|spacious` | set the layout; verified on a fresh GET | yes |
| `restore <backup-file> [--apply]` | put a backup's pins and theme back; never deletes a pin; preview until `--apply` | with `--apply` |
| `shuffle <board>\|--all [--apply] [--seed N] [--no-thumbs]` | a random pin order: within each section (`pos.y`), the section's own `pos.x` values dealt by Fisher–Yates (seeded PRNG; the seed is printed, so a preview's order is reproducible). Verified on a fresh GET (same pin set, every pin where planned, order changed), then `thumbs refresh` unless `--no-thumbs`. Undo: `restore <backup> --apply` | with `--apply`; needs live Opera unless `--no-thumbs` (checked before any write) |
| `rethumb <board>\|--all [--apply] [--force]` | swap each linked pin's image for the largest one `thumbs.resolver` finds, IN PLACE (same id, same pos: `POST /images/<pin id>` + `PATCH /items` with the full item), when it is **strictly larger in pixel area**. Current size: header-sniffed from the image host; candidate size: measured from the downloaded bytes (the resolver's `w`/`h` is a claim). Cached per pin (below), so a rerun with no new pins makes 0 resolver calls and 0 writes. Preview until `--apply`; backup first; verified on a fresh GET | with `--apply`; exit 64 if `thumbs.resolver` is unset |
| `cycle <board>\|--all [--apply] [--parallel N]` | `rethumb` → a second `rethumb` (the cache check) → `shuffle --no-thumbs` → `thumbs refresh` (parallel) → `clear-pending`, in ONE process (one `opera-cdp exec --` lease); prints per-step times and writes, a benchmark table, and the `thumbs verify` to run once the CDN's 10 min have passed (it never polls) | with `--apply`; needs live Opera (checked before any write) |
| `thumbs refresh <board>…\|--all [--apply] [--force] [--parallel N]` | re-take the board's thumbnail (a 964x565 PNG screenshot of its page in a BACKGROUND tab, full width; `thumbs.hide` elements hidden) and upload it; preview until `--apply`. The image CDN may serve the old copy for up to 10 min. A board whose edit page is open in Opera is skipped as `OPEN_TAB` (with the count; exit 1) unless `--force`: that tab's own capture would replace ours. The operator's tabs are only listed, never touched. Boards run CONCURRENTLY, one background tab each (`--parallel N`, default: all of them); `--all --apply` then clears every pending app capture once all our tabs are closed | with `--apply`; needs live Opera |
| `thumbs verify <board>…\|--all` | does the CDN serve the last upload yet? `verified`, `pending` (inside the 10 min), `OVERWRITTEN` (served is neither ours nor the image before it: another upload won; `OVERWRITTEN (open tab)` when the board's edit page is open), or `STALE`; exit 1 unless all verified | no |
| `thumbs pending` | board ids with an app capture queued (`thumb.<id>`) for the next All Pinboards visit to upload, and the app's open pages (kind and board id, never a URL); ids only | no; needs live Opera |
| `thumbs watch <board> [--seconds N]` | diagnostic: opens the board's edit page in OUR OWN background tab and logs, for N s (5–600), the API and upload calls the page and the app's shared worker make (ids redacted) and whether `thumb.<id>` is queued; clears what it queued | app storage only; needs live Opera |
| `thumbs clear-pending` | remove every queued `thumb.*` (ids printed); idempotent; exit 1 if any comes back. Run it after anything that opens board edit pages | yes (app storage only); needs live Opera |
| `doctor` / `config` / `version` | health, settings, version | no |

`<board>` is a board id or its exact name (a unique case-insensitive match also works).

## Safe by default

- **One source for boards.** Each board is a bookmark under Opera's `pinboard` root whose URL
  is `<app>/edit/<board id>/<board token>`; that bookmark is also the board's sidebar entry.
  The CLI reads it with `opera-bookmarks ls pinboard --json --unmasked` (no CDP needed;
  opera-bookmarks 2.1+ masks the token as `<token>` in every other run, and its guard
  denies `--unmasked` on an agent's command line). There is no token file; tokens live only
  in the CLI's memory.
- **Tokens are never printed.** Two redactors, by path:
  - **Data** (stdout, backups): every token the CLI knows (each board's, the user's) is
    replaced literally. Nothing else is touched, so a pin whose own data only LOOKS like a
    secret (an `/edit/x/y` link, a JWT in a query string, a "Bearer …" title) survives
    export, backup and restore byte for byte.
  - **Diagnostics** (stderr, the audit log, doctor): the known tokens plus any JWT,
    edit-URL token or Bearer value, so an error body that echoes an unknown token is masked.
  - The thumbnail upload to S3 carries no Authorization header. The offline suite asserts
    all of this on every run, error paths included.
- **Every write backs the board up first** to `backups.dir`
  (`$XDG_STATE_HOME/opera-pinboards/backups`, dir 0700, files 0600): `{format, version,
  verb, takenAt, board:{id,name}, details, items}`, no token. `restore` reads it.
- **Idempotent writes:** `add` returns an existing pin with the same `link.href`; `create`
  returns an existing board of that name; `layout` with the current value writes nothing.
- **Previews before bulk:** `normalize` and `restore` change nothing without `--apply`.
- **`create` never orphans a board.** It checks for live Opera before the POST (the board
  token exists only in the POST's answer), and if the bookmark add fails afterwards it
  deletes the new board again.
- **The ORGANIC pin shape** is what Opera's own "add to Pinboard" makes, and what the
  operator requires: no headline (`title`), the page title in `link.title`. `add` writes that
  shape (`--title`, else the URL's host); `normalize` converts older pins. A pin with a
  headline but no link keeps it: the headline is its content, with nowhere to move it.
- **Thumbnails:** fetched with `Accept: image/jpeg,image/png;q=0.9,image/*;q=0.5` (and
  `--referer` when the host needs one), typed by magic bytes, and anything not JPEG or PNG is
  converted to JPEG by `thumbs.convert` (macOS `sips` by default) before upload.

## rethumb, the resolver contract, and cycle

**`thumbs.resolver`** (env `OPERA_PINBOARDS_THUMB_RESOLVER`) is the command that finds a pin's
largest image. This plugin ships none: finding images is site-specific, so it lives with the
caller. Split like a shell line and run without a shell (one command; no pipes or redirects).

| Direction | Shape (NDJSON, one object per line) |
|---|---|
| stdin, one line per pin asked | `{"id":"<pin id>","href":"<link.href>","w":<current w>,"h":<current h>}` (0x0 = no image) |
| stdout, one line per pin found | `{"id":"<pin id>","url":"<image url>","w":N,"h":N,"referer":"<url or null>"}` |
| no line for a pin | no better image |
| exit 0 / non-zero | ok / a resolver failure: reported (exit 1); the lines it printed still count; nothing is written or cached for the pins it did not answer |

- **Trust, but verify.** A line naming an id that was not sent, or a url that is not http(s),
  is ignored and counted (`resolver.ignoredLines`). Every candidate is downloaded and
  measured; a resolver that claims 2000x2000 for a 50x50 image swaps nothing.
- **Pin ids are unique per board.** One resolver run covers every board; when two boards share
  a pin id, the asks are split into id-unique runs.
- **The cache** (`<state>/rethumb-cache.json`, 0600, no token or name): per `<board>/<pin>`,
  the href, the resolver's answer and the pin's current image (`src`, w, h). A pin whose id
  and href match an entry younger than `thumbs.cacheTtlDays` (default 7) is not sent to the
  resolver; one whose `img.src` still matches is not measured either. The size after a swap
  is RECORDED, never re-read: the CDN serves the old bytes for up to 10 min. `--force`
  ignores the cache once; TTL 0 asks every time.
- **Concurrency:** `thumbs.concurrency` (default 8) fetches, measurements and uploads at once.

**`cycle`'s benchmark** (each row PASS / FAIL / n/a; n/a = not measured by this run). The
covers row says **SKIP** when a board was skipped as `OPEN_TAB` (its edit page is open) and
nothing failed or ran slow; the summary's "needs attention" block names each such board with
its one-line remedy (close the tab, then `thumbs refresh <board> --apply`). Exit stays 1.
First real run (2026-12-30, 5 boards, 1,056 pins): 4 min 29 s; rethumb 219 s (paced by the
resolver), 220/220 swaps kept id+pos; rerun 1.0 s, 0 writes; covers 13.1 s for 5 boards in
parallel (one skipped as OPEN_TAB, read as FAIL by 1.8.1, hence SKIP).

| Row | Target |
|---|---|
| rethumb keeps id+pos of swapped pins | 100% |
| rethumb rerun, no new pins | < 10 s, 0 writes |
| covers for N boards | < 4 s per board (20 s for 5) |
| pending app captures left | 0 |
| leak gates (no real host/URL) | a repo check (CI), always n/a at run time |

## What the guard blocks

| Rule | Blocks | Instead |
|---|---|---|
| i | writing this plugin's backups or audit log (Write/Edit, or a Bash redirect, cp/mv/rm/tee/…, `sed -i`) | the CLI writes them; reading stays allowed |
| ii | a raw call to the Pinboards API host (`pinboard.opera-api.com`, plus `api.base`'s host): curl, wget, node/python, `sh -c`, an MCP tool input, a script written to disk | `opera-pinboards` verbs |
| iii | ad-hoc CDP pinboard code (a DevTools WebSocket, `Runtime.evaluate`, `Input.dispatch…`, `/json/new`… aimed at Pinboards) and any read of the app's `user_token` | `opera-pinboards` verbs |

- A search or read (grep, rg, git, cat with no redirect) passes, and so do this plugin's own
  source and `.md` files.
- **One named exemption from iii, for a Write/Edit only:** a file whose path ends in
  `/packages/opera-pinboard-check.mjs`, nix-config's read-only Pinboards style canary, which
  needs hover (`Input.dispatchMouseEvent`) and Tab (`Input.dispatchKeyEvent`) for its
  layout-shift and Tab-reach benchmark (operator's choice, 2026-12-22). The same code from
  the shell or an MCP input is still denied; so is any other path holding it.
- Golden cases: `tests/fixtures/guard-cases.tsv` plus settings cases in `tests/guard-cases.js`,
  through the real hook entry.
- The shell splitter is `scripts/shell-split.js`, a byte-identical copy of opera-bookmarks'
  (a plugin installs as its own subtree and cannot require a sibling's file). Both are
  vendored from `kattakath/plugin-lib`; the repo's `plugin-lib-parity` flake check fails on
  drift, and `nix run .#sync-plugin-lib` re-syncs them.

## The service, and how each fact is known

| Fact | Source |
|---|---|
| `GET /boards/<id>?reactions` is public and returns `{details:{id,name,product,theme,img}, items}`; no `groups` key | **measured** (2026-12-22) |
| `details.theme` is a JSON **string** `{layout, color, background}` | **measured** on every board read; the CLI also accepts an object, as relayed |
| items carry `id`, `pos.{x,y}`, `link.{href,title}`, `img.src`; organic pins have no `title` | **measured** |
| `POST /boards {name, product}` with the USER token (`.token` of the app's `localStorage.user_token`, read over CDP) returns `{id, token}` | **measured** by `tests/live.mjs` (2026-12-22); "the whole JSON is a 401" relayed |
| `PATCH /boards {theme}` with the board token persists a layout on a fresh GET; theme is a string (`console.assert`ed by the app) | **measured** by the live test; the string rule **read from the app's bundle** |
| `DELETE /boards` with the board token: 204, then the public GET is a 404 | **measured** by the live test |
| `POST /items`, `DELETE /items/<id>`, `POST /images/<itemId> {extension}` → presigned S3 POST, `img.src = fields.Key` | **measured** by the live test (two organic pins, JPEG and converted WebP thumbnails, one deleted and restored) |
| `PATCH /items` takes the full shape; an omitted `title` deletes the headline | relayed as measured; the call **read from the app's bundle** |
| images serve from `https://pinboard-uploads-production.operacdn.com/<img.src>` (the app's `get image()`); a deleted pin's key still serves after `restore` | **measured** by the live test (a HEAD retried up to 6 times, 2 s apart, returned 200). One earlier single HEAD on a just-restored key returned 404; why (propagation, or something else) is unmeasured, so the test retries |
| the image upload takes JPEG and PNG only (AVIF and WebP got a 400) | relayed as measured |
| a board's thumbnail is `opr.pinboardPrivate.getSnapshot({tabId, clearCache})` on the edit page, cached as `localStorage["thumb.<id>"]`; the overview uploads it (`POST /images {type:"thumb"}`, S3, `PATCH /boards {img:{thumb}}`) and then `saveRemotePinboard({id, token, name, thumb})` updates Opera's own record | **read from the app's bundle** (2026-12-22) |
| ANY visit to a board's edit page queues the app's own capture (1 s after state settles, no image wait) as `thumb.<id>`; ANY All Pinboards visit uploads every queued one, so a probe that opens edit pages can overwrite a refreshed thumbnail with a half-loaded one | **read from the bundle**; **measured**: a queued capture for a board we never touched appeared during other sessions' probes. That our own refresh left ITS key queued was **not** reproduced (0 of 3 runs). So `thumbs refresh` moves its tab to the same-origin `robots.txt` (no app code) before clearing, confirms the key is gone after uploading, writes Opera's record from `robots.txt` (the pinboard API is there, measured) and never loads the overview; `thumbs clear-pending` is for other callers |
| an OPEN edit tab that stays hidden uploads nothing on its own: it queues `thumb.<id>` within ~5 s of loading, and over 120 s neither the page nor the app's shared worker made an upload call (two reads only). A refresh uploaded with 2 hidden edit tabs of the board open stayed `verified` for 16 min | **measured** 2026-12-22 (`thumbs watch`, then `thumbs verify` x3). What makes an open tab's capture reach the server (the operator using the tab, or the app moving to All Pinboards inside that tab) is **not measured**. So `thumbs refresh` treats an open edit tab as a risk, not a certainty: it skips the board as `OPEN_TAB` unless `--force` |
| `getSnapshot` answers in a BACKGROUND target with no focus emulation, but its size is FIXED: 582x341 at device scale 1 or 2 (byte-identical), 591x343 at a 1920 px viewport. `Page.captureScreenshot` in the same background tab answers at full device pixels (2904x1722 at 1452x861, DPR 2) and takes a `clip` with a `scale` (output = clip width x scale x DPR) | **measured** 2026-12-22. So `thumbs refresh` uploads a 964x565 PNG screenshot (the app's 582:341 aspect at about the overview tile's ~481 CSS px at DPR 2; 739–749 KB vs 322 KB for the app's capture; webp would be 102 KB, but the app's own key is `image.png`). Operator's choice, 2026-12-22; 1164x682 (1.0 MB) and a crop of the 582 px snapshot (~544 px wide, less detail) were the alternatives |
| a user stylesheet's floating buttons (v17.1's Back/Layout over the wall's top corners) would show in the thumbnail; v17.1's wall is full-bleed (2 px inset), so 1.6.0's crop of v17's 48 px side rails would cut cards | **reported** by the stylesheet's owner (wall x 2..1438 at 1452 px, buttons 4..44 from the top and each side). So `thumbs refresh` never crops (full width, top-anchored 582:341) and hides `thumbs.hide`'s elements with `visibility:hidden` in its own tab (nothing moves). The row reports `hidden` (count) and the top row's luminance (`topRow` mean and sd) |
| the edit page virtualises its pins (16 of 220 pin images in the DOM) and navigates once while loading | **measured**; so `thumbs refresh` waits for the images IN VIEW, never scrolls, and treats a destroyed context as "not ready" |
| letting the overview upload a cached capture did not show as uploaded in 3 of 4 runs, and those 3 made no API call the CLI could see | **measured** (part of that is the CDN below); so `thumbs refresh --apply` makes the overview's writes itself (operator's choice, 2026-12-22) |
| the thumbnail key is fixed per board (`images/<board>/thumb/image.png`); the image host is **Akamai** (CNAME to edgekey.net) in front of that S3 bucket, with a **10 min TTL** and a cache key **without the query string** (the app's own `?no-cache=` does not bust it). It passes S3's `server` and `last-modified` through | **measured** with Akamai's debug headers (`TCP_HIT`, `10m`, true cache key) and a 30 s watch: an upload S3 answered 204 showed up 6.5 min later, byte-identical. So `thumbs refresh --apply` succeeds on S3 2xx + a fresh `img.thumb` + Opera's record read back, and `thumbs verify` checks the served bytes later (operator's choice) |

## Settings

<!-- settings:begin (generated by scripts/settings-doc.js from config.schema.json; do not edit) -->
File: `$XDG_CONFIG_HOME/opera-pinboards/config.json` (JSON, nested by the dots in the key). Each env variable beats the file.

| Setting | Type | Default | Env | What it does |
|---|---|---|---|---|
| `api.base` | string | `"https://pinboard.opera-api.com/v1"` | `OPERA_PINBOARDS_API` | API base URL. Change it only to point the CLI at a test server. |
| `api.app` | string | `"https://pinboard.opera.com"` | `OPERA_PINBOARDS_APP` | The Pinboards web app origin: board edit URLs live under it, and `create` reads the signed-in user's token from its localStorage. |
| `api.images` | string | `"https://pinboard-uploads-production.operacdn.com"` | `OPERA_PINBOARDS_IMAGES` | Where uploaded images are served: `<images>/<img path>` (the app's `get image()`). `thumbs refresh` reads a board's thumbnail here to hash it before and after. |
| `api.timeoutMs` | integer 1000–600000 | `60000` | `OPERA_PINBOARDS_HTTP_TIMEOUT_MS` | Longest wait, in milliseconds, for one HTTP request (API, thumbnail or upload). |
| `bookmarks.cli` | string | `"opera-bookmarks"` | `OPERA_PINBOARDS_BOOKMARKS_CLI` | Command that runs opera-bookmarks (name on PATH, or a path). |
| `cdp.port` | integer 1–65535 | `9222` | `OPERA_CDP_PORT` | Port Opera listens on (--remote-debugging-port). |
| `cdp.url` | string | `""` | `OPERA_CDP_URL` | Full endpoint, http://host:port, as `opera-cdp exec` exports it. When set, it overrides cdp.port. |
| `cdp.timeoutMs` | integer 100–600000 | `30000` | `OPERA_PINBOARDS_CDP_TIMEOUT_MS` | Longest wait, in milliseconds, for Opera to answer one CDP call. |
| `thumbs.convert` | string | `"sips"` | `OPERA_PINBOARDS_CONVERT` | Converter for other formats (WebP, AVIF, …) to JPEG, run as `<convert> -s format jpeg <in> --out <out>` (macOS sips's arguments). `none` = no conversion: such a thumbnail fails with a clear error. |
| `thumbs.marker` | string | `""` | `OPERA_PINBOARDS_THUMB_MARKER` | `thumbs refresh`: a CSS custom property (e.g. `--my-style`) that a user stylesheet sets on <html>. The capture waits until it is set, so the board thumbnail shows the styled page. Empty: no wait. |
| `thumbs.hide` | string | `""` | `OPERA_PINBOARDS_THUMB_HIDE` | `thumbs refresh`: a CSS selector list for elements to leave out of the capture (e.g. floating buttons a user stylesheet adds), hidden with visibility:hidden in OUR background tab only, so nothing moves. Empty: nothing hidden. An invalid selector fails the capture. |
| `thumbs.resolver` | string | `""` | `OPERA_PINBOARDS_THUMB_RESOLVER` | `rethumb` / `cycle`: the command that finds a pin's largest image (split like a shell line, run without a shell). Contract: NDJSON on stdin, one {"id","href","w","h"} per pin (w/h = the current image, 0 when none); NDJSON on stdout, one {"id","url","w","h","referer"} per pin it found something for (no line = no better image). Exit 0 = ok; non-zero = a failure (nothing is written for the pins it did not answer). Empty: `rethumb` exits 64. |
| `thumbs.resolverTimeoutMs` | integer 1000–3600000 | `600000` | `OPERA_PINBOARDS_THUMB_RESOLVER_TIMEOUT_MS` | Longest run, in milliseconds, of one thumbs.resolver call; past it the resolver is killed and counts as failed. |
| `thumbs.cacheTtlDays` | integer 0–365 | `7` | `OPERA_PINBOARDS_RETHUMB_TTL_DAYS` | `rethumb`: how long a pin's resolver answer (pin id + href -> image url, w, h) is reused before the resolver is asked again. 0 = ask every time. `--force` ignores the cache once. |
| `thumbs.concurrency` | integer 1–64 | `8` | `OPERA_PINBOARDS_CONCURRENCY` | `rethumb`: how many image fetches, measurements and uploads run at once. |
| `backups.dir` | string | `""` | `OPERA_PINBOARDS_BACKUP_DIR` | Backup directory (mode 0700, files 0600). Empty = $XDG_STATE_HOME/opera-pinboards/backups (~/.local/state when unset). |
| `guard.enable` | boolean | `true` | `OPERA_PINBOARDS_GUARD_ENABLE` | Run the guard. Off = every tool call passes it. |
| `audit.enable` | boolean | `true` | `OPERA_PINBOARDS_AUDIT_ENABLE` | Append to the audit log on every write. |
| `audit.path` | string | `""` | `OPERA_PINBOARDS_AUDIT_PATH` | Audit log file. Empty = $XDG_STATE_HOME/opera-pinboards/audit.jsonl (~/.local/state when unset). |
<!-- settings:end -->

- **One schema:** `config.schema.json` is the only place a knob, type, default or env name is
  written; this table is generated from it, and CI fails if it drifts.
- **`OPERA_PINBOARDS_USER_TOKEN`** (not a setting: a secret) skips the CDP read of the user
  token in `create`. The offline suite uses it; nothing else needs it.

## For packagers (nix-config and others)

Keep the directory whole: the CLI reads `../config.schema.json` and
`../.claude-plugin/plugin.json` relative to `lib/`.

| What | Path (under `plugins/opera-pinboards/`) |
|---|---|
| CLI entry | `lib/cli.mjs` (Node 22+); `scripts/opera-pinboards` is the PATH launcher |
| Settings loader / schema | `lib/config.js` / `config.schema.json` (each leaf: `type`, `default`, `description`, `x-env`) |
| Version | `.claude-plugin/plugin.json` `.version` (also `opera-pinboards version`) |
| Tests | `tests/run.sh` (offline; live is opt-in) |

- **`OPERA_PINBOARDS_NODE`** pins the runtime, like `OPERA_BOOKMARKS_NODE`.
- **Config file:** `$XDG_CONFIG_HOME/opera-pinboards/config.json`. **Audit log:**
  `$XDG_STATE_HOME/opera-pinboards/audit.jsonl`, one line per write:
  `{ts, verb, board, ids, counts, exit}`, never a name, URL or token.
- **`opera-bookmarks` must be reachable** as `bookmarks.cli` (default: on PATH).

## Look first

| Option | Why it lost |
|---|---|
| Pinboard.in clients | a different service with the same name |
| `rethumb`'s in-place swap keeps the pin's id and pos: the same `POST /images/<pin id>` + `PATCH /items {img:{src}}` pair as `add --thumb` on an existing pin | the pair is **measured** by the live test (`add --thumb`); `rethumb` verifies id, pos and the new key on a fresh GET after every swap. **Measured** live 2026-12-30 (`tests/live.mjs`): a pin with no image got one, same id, same pos; the rerun asked 0 pins and swapped 0 (500 ms). Every upload gets a NEW key (`images/<board>/<pin>/<uuid>.jpeg`); the cache records the applied state anyway, so a rerun never depends on the CDN |
| parallel `thumbs refresh` leaves none of the app's own captures queued | **measured** live 2026-12-30: two boards refreshed at once with `--apply` in 9.9 s (process start to exit), both uploaded, and `thumbs pending` listed neither (the one capture it listed was a board whose edit page the operator had open). The 5-board target (< 20 s) is **not measured**: 2 boards are the evidence |
| a BROKEN pin image (load failed) is final: the page never retries it | **measured** live 2026-12-30: a restored pin whose old image key had gone 404 held its board's refresh for the full 60 s readiness wait, and the board refreshed in seconds once broken images counted as settled. So readiness = nothing pending and at least one image loaded; the row reports `broken` |
| The app's own UI over CDP (real `Input.dispatchMouseEvent` clicks on its Appearance panel) | the scratch route for `layout`: tied to the UI's English labels and layout, and needs a CDP lease; `PATCH /boards {theme}` persists the same setting (measured), so the UI route was not built |
| Ad-hoc scripts against the API | what this replaces: no backups, tokens in files and argv, drift between copies |
| A token file next to the scripts | a second copy of a secret the bookmarks already hold |

## Known gaps (declared)

- **`create` passes the new edit URL to `opera-bookmarks add` as an argument**, so the board
  token is in that child's argv for its lifetime (visible to the same user's `ps`). The
  opera-bookmarks CLI takes the URL only as an argument.
- **`restore` cannot keep a deleted pin's id**: it comes back as a new item with the old
  `img.src` key. That key served right after the restore, then returned 404 minutes later
  (measured 2026-12-30): the service removes a deleted pin's image, so a restored pin can
  come back without one. `rethumb` treats a 404 image as 0x0, so it is the repair.
- **A deleted board's sidebar bookmark reappeared once** under the `pinboard` root after the
  live test moved it to Trash (1 of 3 runs; a second `rm` held). The cause is unmeasured;
  Opera's own Pinboards sync re-adding it is a guess.
- **The guard is a habit layer**: a script run by path is not opened unless the guard saw it
  being written.
- **A resolver is the caller's**: this plugin defines the contract and verifies every answer,
  but finds no images itself.
- **No undocumented API is stable.** If a call starts failing, `doctor` and the live test are
  the first checks.

## Install

```
/plugin install opera-pinboards --marketplace kattakath/skills
```

- It pulls in `opera-bookmarks` (a declared dependency). Without a packager, run
  `"${CLAUDE_PLUGIN_ROOT}/scripts/opera-pinboards"` with Node 22+ first on PATH, or set
  `OPERA_PINBOARDS_NODE`.

## Requirements

- **Node.js 22+** (global `fetch`, `FormData`, `WebSocket`; no npm dependencies).
- **opera-bookmarks** (this marketplace) for board discovery and `create`'s bookmark.
- **A `thumbs.resolver` command** for `rethumb` and `cycle` (the contract above).
- **Opera with CDP** on `cdp.port` (127.0.0.1) for `create`, `thumbs refresh` and `cycle --apply`; on the fleet, run it under
  `opera-cdp exec -- opera-pinboards create <name>`.
- **macOS `sips`** (or another converter in `thumbs.convert`) for WebP/AVIF thumbnails.

## Tests

`bash plugins/opera-pinboards/tests/run.sh` runs every suite; its header lists them, and each
prints its own pass count. The live suite runs only with `OPERA_PINBOARDS_LIVE=1`, under a
CDP lease, and creates and deletes one throwaway board. CI runs the offline suites in
`validate.yml` ("opera-pinboards cases") on Node 22.
