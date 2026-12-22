---
name: opera-bookmarks
compatibility: "Requires Node.js 22+ (or OPERA_BOOKMARKS_NODE) and Opera; writes need Opera with CDP on 127.0.0.1 (the fleet's opera-cdp starts it)."
description: >-
  This skill should be used to read or change Opera's bookmarks, Speed Dial or Pinboards with
  the `opera-bookmarks` CLI: list, search, organise, file, move, remove, deduplicate or export
  them. Triggers: "bookmark this", "add to my bookmarks", "save these links in a folder",
  "make a bookmark folder", "put it on Speed Dial", "organise / clean up my bookmarks",
  "find the bookmark for", "move these bookmarks", "remove duplicate bookmarks", "delete
  these bookmarks", "export my bookmarks", "what's in my Speed Dial", "opera://bookmarks".
  The PINS on a Pinboard live in Opera's Pinboards service, not in bookmarks: "add to a
  Pinboard" and every other pin change belong to the opera-pinboards skill. Never for ad-hoc
  CDP or chrome.bookmarks scripts, or editing Opera's Bookmarks file: the plugin's guard
  blocks both.
---

# opera-bookmarks — Opera's bookmark tree through fixed verbs

`opera-bookmarks` below means the command on PATH (nix-config installs it), or else
`"${CLAUDE_PLUGIN_ROOT}/scripts/opera-bookmarks"`.

**Rule: every bookmark read or change goes through `opera-bookmarks`.** Bookmarks, Speed
Dial and Pinboards are ONE Chromium bookmark tree. Writes run through Opera's own
`chrome.bookmarks` API over CDP, so Opera sync carries them. Never write a CDP or
`chrome.bookmarks` script, and never edit `…/com.operasoftware.Opera/Default/Bookmarks`:
the guard denies both, and an offline file edit is overwritten by Opera anyway.

Writes are expected work, not an exception: every verb is safe by design. `rm` and
`dedupe --apply` only ever move nodes to Opera's Trash, and `mkdir`/`add` never duplicate.

## Verbs (append `--json` to every one when parsing)

| Verb | Does | Notes |
|---|---|---|
| `roots` | root name → id, child count | roots: `bar other speeddial pinboard unsynced-pinboard unsorted trash user` |
| `ls <folder>` / `tree [<folder>] [--depth N]` | children / indented tree | `<folder>` = a root name or a node id |
| `find <text> [--in <folder>]` | title or URL contains text (case-insensitive) | **exit 1 = no hit**, not an error |
| `mkdir <parent> <title>` | folder; returns the existing one if present | idempotent: prints `<id>\tcreated` or `<id>\texists` |
| `add <parent> <title> <url>` | bookmark; returns the existing one for that URL | idempotent |
| `mv <id>... --to <folder> [--index N]` | move nodes | refuses roots; **literal ids only** (no `$(…)`, `$VAR`, xargs) |
| `rm <id>...` | move to Opera's Trash, never a hard delete | **literal ids only**; more than 5 need every id shown by a `--json` run first |
| `dedupe [<folder>] [--apply]` | same-URL bookmarks; preview until `--apply` | `--apply` needs a bare `dedupe <folder> --json` first, with the folder spelled the same way |

**What counts as a preview (guard):** an `opera-bookmarks … --json` run alone on its command
line, earlier in the same session. Piping it through `jq` is fine for `rm` (the ids printed
count), but a dedupe preview must be the bare `--json` output.
| `export [<folder>] [--format json\|html]` | to stdout only | |
| `mode` / `config` / `doctor` / `version` | backend, settings, health, version | read-only |

## Exit codes and what to do

| Exit | Meaning | Do |
|---|---|---|
| 0 | ok | — |
| 1 | failure (no such node, refused root, `find` with no hit) | read stderr; for `find`, treat as "none" |
| 3 | a write needs live Opera (file mode is read-only); on the fleet the CDP port is closed until a lease opens it | re-run under `opera-cdp exec`, see below |
| 64 | usage, or a Node without global WebSocket | fix the arguments; for the runtime line, run `/opera-bookmarks:doctor` |

### Reads, writes and the CDP port

- **Reads need no CDP.** `ls`, `tree`, `find`, `export`, `mode` read the Bookmarks file when
  the port is closed. Never open the port for a read.
- **Writes run under a lease:** `opera-cdp exec -- opera-bookmarks <verb> …`. It opens the
  port if closed and exports `OPERA_CDP_URL` / `OPERA_CDP_PORT`, which the CLI uses.
- **Batch several writes in ONE exec.** Opening a closed port relaunches Opera (tabs
  restored, in-page state lost), so one lease around the whole batch costs at most one
  relaunch:
  `opera-cdp exec -- sh -c 'F=$(opera-bookmarks mkdir bar "<folder>" | cut -f1) && opera-bookmarks add "$F" "<t1>" "<u1>" && opera-bookmarks add "$F" "<t2>" "<u2>"'`
- **Never run `opera-cdp restart`, `on` or `off` yourself.** The port stays open after the
  last lease and closes on its own when idle; `off` would cut another session's writes.

### Exit 3: re-run under a lease

1. The error names the exact command: `opera-cdp exec -- opera-bookmarks <verb> …`. Run that
   (folding in the rest of the batch if more writes follow). Do not ask first.
2. If it exits 3 again, stop and report both outputs.
3. Without `opera-cdp` (not the fleet): do not restart anything. Report the exact flags:
   `--remote-debugging-port=<cdp.port, default 9222> --remote-debugging-address=127.0.0.1`.

## The four recipes

1. **File links into a folder (idempotent):**
   `F=$(opera-bookmarks mkdir bar "<folder>" | cut -f1)`, then
   `opera-bookmarks add "$F" "<title>" "<url>"` per link. Re-running creates nothing twice.
2. **Deduplicate:** `opera-bookmarks dedupe [<folder>] --json` (bare; show the groups), then
   `opera-bookmarks dedupe [<folder>] --apply`. The first of each group is kept.
3. **Move:** find ids with `ls`/`find … --json`, then `mv <id> <id> … --to <folder>` with the
   ids written out.
4. **Remove more than 5:** list them with `--json` first (`ls`/`find`/`tree`), then
   `rm <id> <id> …` with exactly those ids, written out.

Worked versions, Speed Dial and Pinboard specifics, and parsing snippets:
**`references/recipes.md`**.

## Never

- Put a real bookmark title or URL into a repo, doc, fixture or commit. Examples use
  `*.example.invalid` only.
- Reword a denied command to get past the guard (another wrapper, a script file, an MCP
  `evaluate_script`). Use the verb the deny message names, or ask the user.

## Additional resources

- **`references/recipes.md`**: the recipes in full, with `--json` parsing and edge cases.
- **`/opera-bookmarks:doctor`**: read-only health check (Node, CDP bind, roots, sync, audit).
- Settings (CDP port and bind, guard threshold, audit log): `opera-bookmarks config` shows
  each value and its source; the table in the plugin README is generated from the plugin
  root's `config.schema.json`.
