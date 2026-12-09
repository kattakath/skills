---
name: opera-bookmarks
description: >-
  This skill should be used to read or change Opera's bookmarks, Speed Dial or Pinboards with
  the `opera-bookmarks` CLI: list, search, organise, file, move, remove, deduplicate or export
  them. Triggers: "bookmark this", "add to my bookmarks", "save these links in a folder",
  "make a bookmark folder", "put it on Speed Dial", "add to a Pinboard", "organise / clean up
  my bookmarks", "find the bookmark for", "move these bookmarks", "remove duplicate
  bookmarks", "delete these bookmarks", "export my bookmarks", "what's in my Speed Dial",
  "opera://bookmarks". Never for ad-hoc CDP or chrome.bookmarks scripts, or editing Opera's
  Bookmarks file: the plugin's guard blocks both.
---

# opera-bookmarks — Opera's bookmark tree through fixed verbs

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
| 3 | a write needs live Opera (file mode is read-only); usually Opera was reopened from the Dock without CDP | **self-heal**, see below |
| 64 | usage, or a Node without global WebSocket | fix the arguments; for the runtime line, run `/opera-bookmarks:doctor` |

### Exit 3: self-heal, then retry once

1. If `command -v opera-cdp` succeeds, run `opera-cdp restart` **without asking**: it quits
   and reopens Opera with CDP, and Opera restores its tabs (operator decision).
2. Poll `opera-cdp status` (exit 0 = live; exit 2 = not on yet) for up to ~20 s.
3. Retry the original command **once**. If it exits 3 again, stop and report both outputs.
4. Without `opera-cdp` (not the fleet): do not restart anything. Report the exact flags:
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
