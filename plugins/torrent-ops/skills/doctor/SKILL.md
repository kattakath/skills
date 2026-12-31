---
name: doctor
compatibility: "Requires Node.js 22+ (or TORRENT_OPS_NODE). Full checks need nix-config's torrent-stack-check on PATH."
description: >-
  This skill should be used to check that the torrent stack is healthy: the user runs
  /torrent-ops:doctor, or says "is the torrent stack healthy", "check the torrent stack",
  "is qBittorrent set up right", "is the VPN leaking", "leak test the torrents",
  "torrent-ops says UNAVAILABLE", "why does torrent-ops exit 3". Read-only; changes nothing.
---

# torrent-ops doctor

Run `torrent-ops doctor` (add `--json` to parse) and relay what it prints. `torrent-ops`
means the command on PATH, or else `"${CLAUDE_PLUGIN_ROOT}/scripts/torrent-ops"`. It relays
nix-config's `torrent-stack-check` and re-implements nothing.

| Status | Exit | Meaning |
|---|---|---|
| `CLEAN` | 0 | the stack check found nothing |
| `FINDINGS` | 1 | one line per finding: its class, then the detail. Library-app classes (`ARR-*`, `LIBRARY-INSIDE-SAVEPATH`, `JACKETT-*`) come through the same way |
| `VACUOUS` | 1 | the check could not prove anything (an input unreadable); not a pass |
| `UNAVAILABLE` | 3 | `torrent-stack-check` is not on PATH (not on the fleet); the output lists whether qBittorrent, Prowlarr, Radarr, Sonarr and Jackett answer on their loopback URLs, and any settings errors |
| `could not measure` | 1 | the check crashed, timed out or printed no usable status |

The verdict keys on the check's `status`, never its exit code.

## Leak test, on request only

`torrent-ops doctor --leak` runs nix-config's `torrent-leak-proof` with inherited
terminal I/O and passes its exit code through. It is interactive and needs `sudo`, so run it
only when the user asks for a leak test, never as part of a plain health check. Exit 3
`UNAVAILABLE` means the helper is not on PATH. `--leak` takes no `--json`.

## Acting on it

- **Never print a torrent title** while diagnosing; counts and classes are enough.
- **Do not fix the stack from here.** A finding about the qBittorrent binding or
  authentication is a change to the machine config, not to `qBittorrent.ini` by hand
  (the guard denies that edit).
- **`UNAVAILABLE` off the fleet is normal.** Report which of qBittorrent and Prowlarr
  answered and stop.
