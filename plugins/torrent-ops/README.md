# torrent-ops

Run the local torrent stack in sentences: fixed verbs over the loopback **qBittorrent** and
**Prowlarr** APIs, plus counts from the library apps (**Radarr**, **Sonarr**, and **Jackett**
reachability). Output is a table capped at `output.maxRows` (plus `--json`), control
characters and ANSI escapes are stripped from every field, and every API key is read
in-process and never printed.

## What it ships

| Piece | Invocation | What it does |
|---|---|---|
| `scripts/torrent-ops` → `lib/cli.mjs` | `${CLAUDE_PLUGIN_ROOT}/scripts/torrent-ops` | verbs `status list search add pause resume recheck reannounce remove library policy doctor`; exit 0 ok / 1 error or could not measure / 2 usage or guard deny / 3 UNAVAILABLE |
| `config.schema.json` + `lib/config.js` | — | the ONE settings schema and its loader |
| `hooks/hooks.json` → `scripts/guard.js` | PreToolUse on Bash, Write, Edit, MultiEdit | keeps agents on the CLI (see Guard) |
| `torrent-ops:torrent-ops` skill | sentence → verb map | "download X", "what's seeding", "remove that torrent" |
| `torrent-ops:doctor` skill | `/torrent-ops:doctor` | "is the torrent stack healthy" |

## Verbs

Every verb takes `--json` (except `doctor --leak`). `<hash>` is an 8–64 hex prefix of exactly one
torrent's hash as `list` shows it, its qBittorrent id or its v2 hash; a full 40-hex hash nothing
answers to is sent as given. Titles appear only in `search` and `list`.

**Hash identity (1.0.2):** `add` and `list` show a torrent's **v1 infohash** when it has one, else
qBittorrent's id. The id is libtorrent's `get_best()`, the truncated v2 hash for a hybrid torrent,
and a hybrid added by v1 magnet is re-keyed from v1 to v2 once its metadata arrives
(qBittorrent `SessionImpl::handleTorrentInfoHashChanged`), so the id is not stable and the v1
hash is. Every action verb reads the list and maps its argument to the current id before
posting, because the Web API's `getTorrent()` matches the exact id only. `list --json` carries
both: `hash` (stable) and `id` (qBittorrent's current id).

| Verb | Does |
|---|---|
| `status` | counts by state and by tag (`issue`, `unregistered`), then `CLEAN` or `FINDINGS` |
| `list` | hash, state, progress, down (speed), seeds, ETA, size, ratio, age, name; newest first, capped at `output.maxRows`. `--json` adds `progress` (percent), `dlspeed` (bytes/s), `numSeeds`, `eta` (seconds; 8640000 = none) and `id` |
| `search "<query>"` | Prowlarr results, ranked, numbered, each with an 8-hex `id`; no URL is printed. Waits up to 120 s for the indexers (`could not measure: prowlarr timed out` after that) |
| `add "<query>" [--pick <id>]` | adds the top-ranked result, or the fresh result whose `id` (from `search`) matches; an unknown or malformed id exits 2 with nothing posted. Without `--pick` it needs a valid policy file (exit 3 otherwise) |
| `pause`, `resume`, `recheck`, `reannounce <hash>...` | one action on those torrents; prints `<verb> sent N` |
| `remove <hash>...` | drops the torrents and keeps their files (see Undo); the guard asks the human |
| `library` | per app (Radarr, Sonarr): wanted (monitored and missing), queued, imported in the last 7 days, and health as error/warning counts with the check names; Jackett reachable or not. Counts only: no title, no health message. Then `CLEAN`, `FINDINGS` (an error-level health item; warnings never fail), `COULD_NOT_MEASURE` (an app with a key, or Jackett, did not answer properly) or `UNAVAILABLE` (exit 3: neither app has a readable API key). An app without a key shows as `unavailable` and does not fail the other |
| `library sync` | runs nix-config's `torrent-library-sync` (Recyclarr against a pinned, local copy of the TRaSH guides); prints `library sync done` or `library sync failed: … exited N`, never the tool's output. Exit 3 when it is not on PATH |
| `policy dry-run` | runs nix-config's `torrent-policy-run --dry-run` and prints counts only |
| `doctor [--leak]` | relays `torrent-stack-check`, every class as it comes (v2's `ARR-*`, `LIBRARY-INSIDE-SAVEPATH` and `JACKETT-*` included); without it, probes each configured URL (qBittorrent, Prowlarr, Radarr, Sonarr, Jackett). `--leak` runs `torrent-leak-proof` (interactive, needs sudo) |

**Content rule:** an agent relays output and never judges or chooses by title. `add` without
`--pick` uses the declared ranking (policy file: sort by seeders under `maxSizeBytes`).
`--pick <id>` re-searches and selects by `id` (the first 8 hex of the infoHash, else of
`sha1(guid)`), not by row number, so a re-rank between `search` and `add` cannot move the
choice. The `maxSizeBytes` cap still applies when the policy is valid, so an over-cap id exits 2.
If two results share an infoHash they share an id; the better-ranked one is added.

## Requirements

- **Node 22+**, no npm dependencies. A version manager's older `node` first on PATH makes the
  CLI exit 1 with `needs Node >= 22`; set `TORRENT_OPS_NODE` to pin one.
- **qBittorrent** with its Web UI on loopback and `LocalHostAuth` off (there is no login
  flow; a 403 is `could not measure`). Per the qBittorrent WebAPI changelog (2.14.0), qBittorrent 5.2 and later answers `add` with
  JSON counts and HTTP 200, 202 (pending) or 409 (all failed); older versions answer
  `Ok.` / `Fails.`. WebAPI 2.11 and later (qBittorrent 5.0+) uses `stop` / `start` where older
  versions use `pause` / `resume`; the CLI reads `/app/webapiVersion` and picks.
- **Prowlarr** on loopback, for `search` and `add`. Its API key is read from `config.xml`
  in-process; if that file is unreadable, `search` and `add` exit 3 and the other verbs still work.
- **Radarr and Sonarr** (v3 API) on loopback, for `library`. Each API key is read from the
  app's `config.xml` in-process and sent only in the `X-Api-Key` header. **Jackett** is only
  checked for an answer: it has no health API. A Jackett-backed indexer failing behind a
  running Jackett surfaces in Prowlarr's indexer health, which nix-config's hourly heartbeat
  reads; this plugin does not.
- **Optional fleet helpers**, used only when on PATH: `torrent-stack-check` (doctor),
  `torrent-policy-run` (policy dry-run), `torrent-leak-proof` (doctor --leak),
  `torrent-library-sync` (library sync). Without them
  the verb exits 3 `UNAVAILABLE`. The plugin is not `requires-fleet`.
- A **policy file** (schema v1, owned by nix-config) at `policy.path`. The plugin reads only
  `ranking.sort` and `ranking.maxSizeBytes`.

## Exit codes and status words

| Exit | Meaning |
|---|---|
| 0 | ok |
| 1 | error, or `could not measure` (a service is down or answered oddly; never an empty table) |
| 2 | usage, a guard deny, or `E_NONLOOPBACK` (a configured URL is not loopback) |
| 3 | `UNAVAILABLE`: a fleet-only or optional input is absent |

Status words: `CLEAN`, `FINDINGS`, `UNAVAILABLE`, `VACUOUS` (a check that proved nothing is
not clean), plus `DRY-RUN`, `REFUSED` and `SKIPPED` from `policy dry-run`. The plugin only ever passes
`--dry-run`, which runs even when the policy is disabled, so a disabled policy still prints
`DRY-RUN`; `SKIPPED` is defensive and appears only if the wrapper ever skips.

With `--json`, only `policy dry-run` and `doctor` print a JSON object on non-success paths;
every other verb prints its one text line and the exit code. The shapes:

- `policy dry-run`: `{"status","reason"}` for `UNAVAILABLE`, `REFUSED` and `COULD_NOT_MEASURE`;
  `{"status":"SKIPPED"}`; `{"status":"DRY-RUN", …counts}` on success.
- `doctor`: `{"status","findings","vacuous"}` relaying the stack check; `{"status":"UNAVAILABLE","lines"}`
  without it; `{"status":"COULD_NOT_MEASURE","reason"}` when the check gave no usable status.
- Action verbs: `{"verb","sent"}`.
- `library`: `{"status","apps":{"radarr":{"status":"ok","wanted","queued","imported7d","health":{"error","warning","notice","sources":{"error":[],"warning":[]}}}|{"status":"unavailable|unreachable|odd","reason"},"sonarr":…,"jackett":{"status":"reachable"}|{"status":"unreachable","reason"}}}`, on every path.
- `library sync`: `{"status":"DONE"}`, `{"status":"FAILED","exit"}`, `{"status":"UNAVAILABLE"|"COULD_NOT_MEASURE","reason"}`.

## Undo: where removed files go

`remove` always sends `deleteFiles=false`; there is no flag to change that. The torrent is
gone from qBittorrent, its files stay on disk until qbit_manage moves them.

- **`remove`:** qbit_manage's `rem_orphaned` moves the leftover files to its `orphaned`
  directory under qBittorrent's save path, and purges that directory after 7 days.
- **Policy deletes** (share limits) go to the recycle bin under the save path, also kept 7 days.
- **There is no restore verb.** To undo, move the files back from the orphaned or recycle
  directory, then `add` the torrent again. Both directories are on the host's disk, not in this repo.

## Output and secrets

- Control characters and ANSI escapes are stripped from every field, so one torrent is one row.
- The Prowlarr key is never printed, logged or put on argv, and is masked as `***` in errors.
- Search output carries no magnet or download URL. `add` prints `added <hash>` only once
  qBittorrent lists the torrent (polled up to `qbittorrent.addConfirmSeconds`, default 15 s);
  otherwise it exits 1 with `add failed: <reason>`, e.g. `not in qBittorrent after 15s`.
  A torrent that is already listed (under any of its hashes, checked before posting and again
  after a refusal such as qBittorrent 5.2's 409) prints `already in qBittorrent: <hash>` with
  **exit 0**: the requested end state holds (`--json`: `{"added":false,"already":true,"hash"}`).
  A refusal with no listed torrent stays `add failed`.
- Every HTTP request goes to a loopback host; anything else exits 2 with `E_NONLOOPBACK`.
  `add` fetches the chosen result's Prowlarr download link itself, on loopback, and never hands
  that link to qBittorrent: qBittorrent fetches `urls=` through its own proxy (on the stack, the
  VPN's SOCKS5), where `127.0.0.1:9696` is unreachable and the add is dropped silently (1.0.0's
  `added queued` with nothing listed). Per Prowlarr's `GetDownload`, a 301 to a `magnet:` is posted
  as `urls=`, a `.torrent` body is uploaded as multipart `torrents`, and a 301 to the indexer's own
  host (an indexer with **Redirect** on) is refused: `add failed: indexer redirect not loopback`.
  A raw `magnet:` in the search result is posted as is.
- **qbit_manage logs are never relayed.** They carry torrent titles. `policy dry-run` captures
  both streams of the run (qbit_manage 5.0.0 logs its summary to stderr), parses only the
  whitelisted `Total <label>: N` lines after the last `Finished Run` marker, and prints counts.
  A run with no marker is `could not measure`, never zero.

## Settings

<!-- settings:begin (generated by scripts/settings-doc.js from config.schema.json; do not edit) -->
File: `$XDG_CONFIG_HOME/torrent-ops/config.json` (JSON, nested by the dots in the key). Each env variable beats the file.

| Setting | Type | Default | Env | What it does |
|---|---|---|---|---|
| `qbittorrent.url` | string | `"http://127.0.0.1:8080"` | `TORRENT_OPS_QBT_URL` | Base URL of the qBittorrent Web UI. The host must be loopback (127.0.0.1, ::1, localhost); anything else exits 2. |
| `qbittorrent.ini` | string | `"~/.config/qBittorrent/qBittorrent.ini"` | `TORRENT_OPS_QBT_INI` | The qBittorrent ini the guard refuses to let an agent write (Write, Edit or a shell redirect); the plugin itself never reads it. |
| `qbittorrent.addConfirmSeconds` | integer 1–120 | `15` | `TORRENT_OPS_ADD_CONFIRM_SECONDS` | How long `add` polls /api/v2/torrents/info for the new torrent before it exits 1 `add failed: not in qBittorrent after <n>s`. `added <hash>` is printed only once the torrent is listed. |
| `prowlarr.url` | string | `"http://127.0.0.1:9696"` | `TORRENT_OPS_PROWLARR_URL` | Base URL of Prowlarr. The host must be loopback (127.0.0.1, ::1, localhost); anything else exits 2. |
| `prowlarr.configPath` | string | `"~/.local/state/prowlarr/config.xml"` | `TORRENT_OPS_PROWLARR_CONFIG` | Prowlarr's config.xml, where the API key is read in-process. The key is never printed, logged or put on argv. |
| `radarr.url` | string | `"http://127.0.0.1:7878"` | `TORRENT_OPS_RADARR_URL` | Base URL of Radarr. The host must be loopback (127.0.0.1, ::1, localhost); anything else exits 2. Its port is also blocked for raw HTTP by the guard. |
| `radarr.configPath` | string | `"~/.local/state/radarr/config.xml"` | `TORRENT_OPS_RADARR_CONFIG` | Radarr's config.xml: the API key is read in-process (never printed), and the guard refuses agent writes to it. |
| `sonarr.url` | string | `"http://127.0.0.1:8989"` | `TORRENT_OPS_SONARR_URL` | Base URL of Sonarr. The host must be loopback (127.0.0.1, ::1, localhost); anything else exits 2. Its port is also blocked for raw HTTP by the guard. |
| `sonarr.configPath` | string | `"~/.local/state/sonarr/config.xml"` | `TORRENT_OPS_SONARR_CONFIG` | Sonarr's config.xml: the API key is read in-process (never printed), and the guard refuses agent writes to it. |
| `jackett.url` | string | `"http://127.0.0.1:9117"` | `TORRENT_OPS_JACKETT_URL` | Base URL of Jackett. The host must be loopback (127.0.0.1, ::1, localhost); anything else exits 2. Its port is also blocked for raw HTTP by the guard. |
| `jackett.configPath` | string | `"~/.local/state/jackett/ServerConfig.json"` | `TORRENT_OPS_JACKETT_CONFIG` | Jackett's ServerConfig.json (it holds the API key and the proxy). The plugin never reads it; the guard refuses agent writes to it. |
| `policy.path` | string | `""` | `TORRENT_OPS_POLICY` | Policy file (schema v1). Only ranking.sort and ranking.maxSizeBytes are read. Empty, missing or invalid = `add` without --pick exits 3 (UNAVAILABLE). |
| `output.maxRows` | integer 1–1000 | `20` | `TORRENT_OPS_MAX_ROWS` | Cap on table rows for list and search; the rest is summarised as a count. `list --json` is capped at maxRows and carries `total`; `status --json` is unaffected. |
<!-- settings:end -->

- **One schema:** `config.schema.json` is the only place a knob, type, default or env name is
  written. `lib/config.js` reads it, and this table is generated from it. CI fails if the
  table drifts (`settings-doc.js --check`).
- **Paths:** a leading `~/` in a path setting is expanded by the CLI (`lib/settings.mjs`).
- **Without Nix:** run `"${CLAUDE_PLUGIN_ROOT}/scripts/torrent-ops"`. It needs Node 22+ first
  on PATH, or `TORRENT_OPS_NODE` pointing at one.

## Guard

Denies (exit 2): raw HTTP (curl, wget, httpie, nc and the like, `/dev/tcp`) to the configured
qBittorrent, Prowlarr, Radarr, Sonarr or Jackett host and port; `initialize.json` and
`setPreferences` inside a network client or a URL; a Prowlarr `config/host` write; any write
onto `qBittorrent.ini`, Radarr's or Sonarr's `config.xml`, or Jackett's `ServerConfig.json`
(each holds the app's API key and the posture nix-config's setup owns). Asks the
human before `torrent-ops remove`. Every other verb is allowed. Reasons never echo the command.

**Known over-block:** a line that feeds a shell on stdin (`… | sh`, `bash <<< …`, a heredoc
into a shell) denies when any segment of that line holds a bare posture term or a configured
`host:port`, because the script text cannot be seen. Run the pieces as separate commands.
Single-quoted text is scanned too: backticks and `$(` inside single quotes count as
substitutions, so a `git commit -m` whose text contains a backticked `curl localhost:8080`
denies. Reword the message or put it in a file.

## Guard gaps

`hooks/hooks.json` runs `scripts/guard.js` before Bash, Write, Edit and MultiEdit. It is a
lane-keeper for agents, not a sandbox: it reads the command text. It fails open on hook input
it cannot parse, and denies nesting deeper than 8 levels. It does not see:

- **Scripts run by path:** `./probe.sh` whose file holds the `curl` call.
- **Interpreter-indirect calls:** `python -c`, `python -m http.client`, `node -e` and
  `perl -e` reaching the API through a library. `initialize.json` and `setPreferences` are
  still caught when they sit in a URL (`scheme://…`), including in a heredoc body.
- **Wrappers it does not model:** anything beyond sudo, doas, env, timeout, nice, nohup,
  time, command, exec, xargs, stdbuf, arch, caffeinate, busybox, watch and nix's known global
  value flags. An unknown value-taking flag on a known wrapper can hide the command word.
- **Working directory changes:** `cd ~/.config/qBittorrent && echo x > qBittorrent.ini`. A
  relative path resolves against the hook's `cwd`, not a `cd` earlier on the line.
- **Input redirects and config files:** `cat </dev/tcp/…` (only output redirects and `exec`
  lines count) and `curl -K file`.
- **MCP shell tools:** a shell or HTTP tool served over MCP. The hook matches only Bash,
  Write, Edit and MultiEdit.
- **Remapped or aliased hosts:** curl `--resolve` and `--connect-to` (a different name routed
  to loopback) and DNS names that resolve to loopback (`localtest.me`). The guard matches the
  literal host; it does canonicalise numeric spellings (`0`, `2130706433`, `0x7f000001`,
  `[0:0:0:0:0:0:0:1]`).
- **Obfuscated or generated commands:** base64, `printf` escapes, variables that build the URL
  at run time (`x=127.0.0.1:8080; curl $x`), and `eval "$(echo …)"` running generated text.
