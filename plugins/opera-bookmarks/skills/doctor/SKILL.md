---
name: doctor
compatibility: "Requires Node.js 22+ (or OPERA_BOOKMARKS_NODE) and Opera."
description: >-
  This skill should be used to check that opera-bookmarks can work on this machine: the user
  runs /opera-bookmarks:doctor, or says "is opera-bookmarks set up", "why do bookmark writes
  fail", "check the Opera CDP port", "is Opera's debugging port exposed", "opera-bookmarks
  exits 3 / 64", or a write keeps exiting 3. Read-only; changes nothing.
---

# opera-bookmarks doctor

Run `opera-bookmarks doctor` (add `--json` to parse) and report its rows. It is read-only
and exits 1 when any row is `fail`, so CI and scripts can gate on it.

| Row | ok | warn | fail |
|---|---|---|---|
| `version` | the CLI version (from plugin.json) | — | — |
| `node` | the resolved node path and version has a global WebSocket | — | Node < 22: every verb but doctor/config/version exits 64 |
| `config` | settings file valid, or defaults | — | invalid or unknown keys in `config.json` (defaults used) |
| `cdp.bind` | loopback, or `cdp.allowRemote` set | — | non-loopback without `cdp.allowRemote` |
| `cdp.exposure` | the port is unreachable from every non-loopback interface | reachable, `allowRemote` set | reachable from another interface (Opera bound to 0.0.0.0) |
| `cdp.live` | Opera answers on the port | nothing listening, or not Opera: writes exit 3 | — |
| `roots` | all 8 roots resolve from the Bookmarks file's keys | — | Bookmarks file unreadable or a root missing |
| `sync` | the Bookmarks file carries `sync_metadata` | none: Opera sync may be off (an inferred signal) | — |
| `audit` | the audit log path is writable | `audit.enable` is false | not writable |

## Acting on it

- **`node` fail:** report the path and version it printed. Do not change the user's Node
  manager or PATH; the fix is theirs (or their machine config's).
- **`cdp.exposure` fail:** say plainly that anyone on the network can drive the browser, and
  that Opera must be restarted with `--remote-debugging-address=127.0.0.1`.
- **`cdp.live` warn:** normal on the fleet, where the port is closed until a lease opens it;
  reads still work. The row names the remedy for writes: run them under
  `opera-cdp exec -- opera-bookmarks <verb> …` when that helper is on PATH (batch several
  writes in one exec), otherwise the exact launch flags to report. Never `opera-cdp restart`.
- **`cdp.url` fail:** `OPERA_CDP_URL` (or `cdp.url`) is not `http(s)://host:port`; the CLI
  ignores it and falls back to `cdp.bind` + `cdp.port`.
- **`config` fail:** run `opera-bookmarks config --json` to show each value and its source.

Never print bookmark titles or URLs while diagnosing; ids and counts are enough.
