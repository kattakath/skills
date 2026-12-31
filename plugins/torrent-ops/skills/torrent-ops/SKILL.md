---
name: torrent-ops
compatibility: "Requires Node.js 22+ (or TORRENT_OPS_NODE), qBittorrent with its Web UI on loopback (LocalHostAuth off), Prowlarr on loopback for search and add, and Radarr/Sonarr on loopback for library."
description: >-
  This skill should be used to run the local qBittorrent and Prowlarr stack with the
  `torrent-ops` CLI: what is downloading or seeding, search for something, add a download,
  pause, resume, recheck, reannounce or remove a torrent, or a dry-run of the share-limit and
  orphan policy. Triggers: "download X", "get me X", "add that torrent", "search for X",
  "search the indexers", "what's downloading", "what's seeding", "list my torrents",
  "how are the torrents doing", "pause that torrent", "resume the downloads", "recheck it",
  "reannounce it", "remove that torrent", "what would the policy clean up", "dry-run the
  torrent policy", "how is the library doing", "what is Radarr/Sonarr waiting for",
  "anything imported this week", "sync the quality profiles". For "is the torrent stack
  healthy" use the doctor skill. Never for raw curl to the qBittorrent, Prowlarr, Radarr,
  Sonarr or Jackett APIs, setPreferences, initialize.json or edits to qBittorrent.ini or the
  apps' config files: the plugin's guard blocks all of them.
---

# torrent-ops — the torrent stack through fixed verbs

`torrent-ops` below means the command on PATH (nix-config installs it), or else
`"${CLAUDE_PLUGIN_ROOT}/scripts/torrent-ops"`.

**Rule: every torrent read or change goes through `torrent-ops`.** Never `curl` the
qBittorrent, Prowlarr, Radarr, Sonarr or Jackett APIs (the guard denies it), never edit
`qBittorrent.ini` or the apps' config files, and never relay qbit_manage's or the apps' logs:
they carry titles. The library apps grab on their own (nix-config's TMDb lists); this plugin
only reads their counts.

**Content rule: relay output; never judge or choose by title.** Show the user what a verb
printed. Do not rank, filter, recommend or pick a result because of what its title says.
`add` without `--pick` uses the declared rule (the policy file's ranking, by seeders under a
size cap); `add --pick <id>` takes the result whose `id` the user named from `search`.

## Sentence to verb (every verb takes `--json` to parse, except `doctor --leak`; tables are capped at `output.maxRows`)

| The user says | Run | Prints |
|---|---|---|
| "how are the torrents", "what's seeding" | `torrent-ops status` | counts by state and by tag, then `CLEAN` or `FINDINGS` |
| "list my torrents", "what's downloading", "which one is healthy" | `torrent-ops list` | hash (8 chars), state, progress %, down speed, seeds, ETA, size, ratio, age, name |
| "search for X" | `torrent-ops search "X"` | numbered rows: id (8 hex), seeders, size, indexer, title; waits up to 120 s for the indexers |
| "download X" | `torrent-ops add "X"` | `added <hash>` once qBittorrent lists it (up to 15 s), `already in qBittorrent: <hash>` (exit 0) if it was there, else exit 1 `add failed: …`; ranks by the policy file, exit 3 without one |
| "download result 3" | `torrent-ops add "X" --pick <id>` | `added <hash>` (confirmed listed, as above); `<id>` is the `id` column of that row in the same `search`, not the row number (unknown or malformed id: exit 2, nothing added) |
| "pause / resume that" | `torrent-ops pause\|resume <hash>...` | `<verb> sent N` (`--json`: `{"verb","sent"}`) |
| "recheck / reannounce it" | `torrent-ops recheck\|reannounce <hash>...` | `<verb> sent N` |
| "remove that torrent" | `torrent-ops remove <hash>...` | `remove sent N`; **the guard asks the human first** |
| "what would the policy do" | `torrent-ops policy dry-run` | counts only, then `DRY-RUN`; never runs the live policy |
| "how is the library", "anything new imported" | `torrent-ops library` | per app: wanted, queued, imported in 7 days, health counts with check names; then `CLEAN` / `FINDINGS` / `COULD_NOT_MEASURE`. Never names a title |
| "sync the quality profiles" | `torrent-ops library sync` | `library sync done` or `failed`; exit 3 off the fleet |

- **`<hash>`** is an 8+ hex prefix that matches exactly one torrent (else exit 2), or a full
  hash. Take it from `list` or `add`'s output: both show the same stable hash (the v1 infohash
  when there is one), and every verb maps it to qBittorrent's current id. There is no `all`.
- **`remove` keeps the files.** qBittorrent drops the torrent and qbit_manage's orphan bin
  moves the leftover files aside, purged after 7 days. There is no flag to delete files and
  no restore verb. Say this when the user asks to remove something.
- **`sent N`** means N hashes were posted and qBittorrent answered 2xx. A full hash no torrent
  answers to is still sent as given, so `sent` never proves it matched.

## Exit codes and status words

| Exit | Meaning | Do |
|---|---|---|
| 0 | ok | relay the output |
| 1 | error, `could not measure` (a service is down or answered oddly), `add failed: …` (including `not in qBittorrent after 15s`: the add did NOT happen), or `add` finding `no eligible result` (`search` prints that line too, with exit 0) | relay the one line; never describe an empty table as "nothing there" |
| 2 | usage, guard deny, or `E_NONLOOPBACK` (a configured URL is not loopback) | fix the arguments or the setting; do not route around the guard |
| 3 | `UNAVAILABLE`: an input is absent (no policy file, no Prowlarr config, no fleet helper) | say which input, on the line printed |

Status words: `CLEAN`, `FINDINGS`, `UNAVAILABLE` and `VACUOUS` (a check that proved
nothing counts as not clean); `policy dry-run` adds `DRY-RUN`, `REFUSED` (the policy run
refused; its one reason line follows) and `SKIPPED` (defensive only: the plugin passes `--dry-run`, which runs even when the policy is disabled, so a disabled policy still shows `DRY-RUN`). With `--json`,
only `policy dry-run` and `doctor` print a JSON object with a `status` on non-success paths;
every other verb prints its one text line (`could not measure: …`, `add failed: …`,
`UNAVAILABLE: …`) and the exit code.

## Notes

- Output never carries a download URL or the Prowlarr key; control characters are stripped.
- Titles appear only in `search` and `list`. Do not copy them into commit messages, issues
  or other files.
- Settings are in the plugin README (qBittorrent and Prowlarr URLs, policy file, row cap).
