---
name: doctor
compatibility: "Requires Node.js 22+ (or OPERA_PINBOARDS_NODE) and the opera-bookmarks CLI."
description: >-
  This skill should be used to check that opera-pinboards can work on this machine: the user
  runs /opera-pinboards:doctor, or says "is opera-pinboards set up", "why do pinboard writes
  fail", "opera-pinboards exits 1 / 3 / 64", "thumbnails fail on WebP", or a pinboard verb
  keeps failing. Read-only; changes nothing.
---

# opera-pinboards doctor

Run `opera-pinboards doctor` (add `--json` to parse) and report its rows. It is read-only and
exits 1 when any row is `fail`.

| Row | ok | warn | fail |
|---|---|---|---|
| `version` | the CLI version | — | — |
| `node` | global fetch, FormData and WebSocket (Node 22+) | — | older Node: every verb but doctor/config/version exits 64 |
| `config` | settings file valid, or defaults | — | invalid or unknown keys (defaults used) |
| `boards` | boards found under the `pinboard` bookmark root | none found | `opera-bookmarks` missing or failing (`bookmarks.cli`) |
| `api` | the API answers a public read of the first board | not checked (no board) | the API is unreachable or refuses |
| `cdp.live` | Opera answers on the CDP port | not running: only `create` needs it | — |
| `thumbs.convert` | the converter is on PATH | missing: WebP/AVIF thumbnails fail, JPEG/PNG work | — |
| `backups` / `audit` | the directory is writable | — | not writable |

## Acting on it

- **`node` fail:** report the path and version it printed; the fix is the user's (or their
  machine config's).
- **`boards` fail:** check that `opera-bookmarks` runs (`opera-bookmarks doctor`); a
  different command name goes in `bookmarks.cli`.
- **`cdp.live` warn:** normal when the port is closed; `create` names the
  `opera-cdp exec` remedy. Never run `opera-cdp restart`, `on` or `off`.
- **`api` fail:** run it again once; a lasting failure may mean the undocumented API
  changed. Report it with the row's detail.

Never print board names, pin URLs or anything token-shaped while diagnosing; ids and counts
are enough.
