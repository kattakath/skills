---
name: opera-pinboards
compatibility: "Requires Node.js 22+ (or OPERA_PINBOARDS_NODE), the opera-bookmarks plugin's CLI, and Opera; `create` needs Opera with CDP on 127.0.0.1 (the fleet's opera-cdp starts it)."
description: >-
  This skill should be used to read or change the pins on Opera's Pinboards with the
  `opera-pinboards` CLI: list boards and pins, create a board, add a link or page to a board
  (with a thumbnail), remove pins, restore a backup, move headlines into the link title, or
  set a board's layout. Triggers: "add to a Pinboard", "pin this", "put these links on my
  pinboard", "make a new pinboard", "what's on my pinboard", "remove these pins", "undo the
  pinboard change", "restore the pinboard", "clean up pin titles", "make the pinboard dense /
  spacious", "export my pinboard", "reshuffle pins", "reshuffle pinboards", "ensure all
  pins have the largest thumbnail", "fix pin thumbnails", "sharper pin images", "regenerate
  board thumbnails", "refresh the pinboard covers", "pinboard.opera.com". Never for raw calls to
  pinboard.opera-api.com, CDP scripts against the Pinboards app, or listing the pinboard
  bookmarks (their URLs carry tokens): the plugin's guard blocks all three.
---

# opera-pinboards — Opera's Pinboards through fixed verbs

`opera-pinboards` below means the command on PATH (a packager installs it), or else
`"${CLAUDE_PLUGIN_ROOT}/scripts/opera-pinboards"`.

**Rule: every Pinboards read or change goes through `opera-pinboards`.** The board ids and
tokens come from Opera's `pinboard` bookmark root, read by the CLI itself; a token is never
printed, so never try to see one. Never call `pinboard.opera-api.com` directly, never script
the app over CDP, and never list the pinboard bookmarks with `opera-bookmarks`: the guard
denies all three.

Writes are expected work, not an exception: every write snapshots the board first, `add` and
`create` never duplicate, and `normalize`/`restore` preview until `--apply`.

## Verbs (append `--json` to every one when parsing)

| Verb | Does | Notes |
|---|---|---|
| `boards` | id, name, pin count, layout per board | start here to get a `<board>` |
| `ls <board>` / `export <board>` | pins in reading order / the whole board as JSON | `<board>` = id or exact name |
| `create <name>` | board + its sidebar bookmark | idempotent by name; **needs live Opera** (exit 3) |
| `add <board> <url> [--title T] [--thumb URL] [--referer R] [--section N]` | one pin, organic shape: no headline, page title in link.title | idempotent by URL; re-run retries a failed thumbnail |
| `rm <board> <pin-id>...` | delete pins | backup first; prints its path |
| `normalize <board>\|--all [--apply]` | headline → link.title | preview, then `--apply` |
| `layout <board> default\|dense\|spacious` | set the layout | verified on a fresh GET |
| `restore <backup-file> [--apply]` | put a backup back | preview, then `--apply`; never deletes |
| `shuffle <board>\|--all [--apply] [--seed N] [--no-thumbs]` | random pin order within each section, then a thumbnail refresh | preview, then `--apply` (backup first; prints the seed and backup); undo with `restore <backup> --apply` |
| `rethumb <board>\|--all [--apply] [--force]` | swap each pin's image for the largest one `thumbs.resolver` finds, in place (same id, same pos), when strictly larger | preview, then `--apply` (backup first); cached per pin, so a rerun is ~0 work; `--force` asks the resolver again. **exit 64** if `thumbs.resolver` is unset: report it, never write a resolver yourself |
| `cycle <board>\|--all [--apply] [--parallel N]` | the full reshuffle: rethumb, shuffle, parallel thumbnail refresh, clear-pending, then a benchmark table | **the one command for "reshuffle"**; run `opera-cdp exec -- opera-pinboards cycle --all --apply`; it prints the `thumbs verify` to run after up to 10 min: run it then, never poll |
| `thumbs refresh <board>…\|--all [--apply] [--force] [--parallel N]` | re-take a stale board thumbnail (964x565 PNG, full width; set `thumbs.hide` to keep floating buttons out); prints the image hash before and captured | preview, then `--apply` per board; **needs live Opera** (exit 3); set `thumbs.marker` when a user stylesheet must be applied first. **`OPEN_TAB`** (exit 1): the board's edit page is open, see below |
| `thumbs verify <board>…\|--all` | is the uploaded thumbnail served yet (CDN, up to 10 min); `OVERWRITTEN` means another upload replaced it, `OVERWRITTEN (open tab)` that the board's edit page is open | read-only; exit 1 unless verified |
| `thumbs pending` / `thumbs clear-pending` | list / remove the app's queued captures (`thumb.*`), which the next All Pinboards visit would upload | needs live Opera; run `clear-pending` after anything that opens board edit pages |
| `doctor` / `config` / `version` | health, settings, version | read-only |

## A board's edit page is open (`OPEN_TAB`)

The Pinboards app re-takes a board's thumbnail itself whenever its edit page loads or changes
(1 s after it settles, without waiting for images), so an open edit tab of a board replaces
what `thumbs refresh` uploads. Never close, reload or activate the operator's tabs. Either:

- **ask the operator to close that board's edit tabs**, then refresh again (the usual fix); or
- **accept the app's own capture** when the page it captured was fully loaded: it is a valid
  thumbnail, just not ours. Then skip that board, or `--force` and expect `OVERWRITTEN`.

`thumbs pending` lists the open edit pages by board id.

## Exit codes and what to do

| Exit | Meaning | Do |
|---|---|---|
| 0 | ok | — |
| 1 | failure (no such board/pin, an API error, a thumbnail that failed) | read stderr; a failed thumbnail leaves the pin, and re-running the same `add` retries it |
| 3 | `create`, `thumbs refresh`, `shuffle --apply` or `cycle --apply` needs the running Opera over CDP | re-run under `opera-cdp exec -- opera-pinboards create <name>`; without `opera-cdp`, report the launch flags it names |
| 64 | usage, Node older than 22, or `rethumb`/`cycle` with no `thumbs.resolver` | fix the arguments; for the runtime, run `/opera-pinboards:doctor`; for the resolver, tell the operator the setting is unset |

Every error after a write began says a backup exists: `restore <backup> --json` previews
putting it back.

## Frequent asks — ONE command each, no preview, no question in between

The operator says these often and wants speed. Every write backs each board up first, so run
the command straight away; report only failures and its summary.

| The operator says | Run |
|---|---|
| "reshuffle pins", "reshuffle pinboards" | `opera-cdp exec -- opera-pinboards cycle --all --apply` (the FULL pipeline: rethumb, shuffle, board covers, clear-pending) |
| "ensure all pins have the largest thumbnail", "fix pin thumbnails" | `opera-pinboards rethumb --all --apply`, then `opera-cdp exec -- opera-pinboards thumbs refresh --all --apply` (the covers show the pins) |
| "regenerate board thumbnails", "refresh the pinboard covers" | `opera-cdp exec -- opera-pinboards thumbs refresh --all --apply` |

- **Exit 64 from `rethumb` or `cycle`:** `thumbs.resolver` is unset. It lives in the user's
  `$XDG_CONFIG_HOME/opera-pinboards/config.json` (or `OPERA_PINBOARDS_THUMB_RESOLVER`),
  never in a repo. Tell the operator; never write a resolver yourself.
- **Exit 3:** it needs the running Opera: re-run the same command under `opera-cdp exec --`.
- **After `cycle` or `thumbs refresh`:** the image CDN serves the new covers within up to
  10 min. `opera-pinboards thumbs verify --all` checks it LATER, when the operator asks or
  the next session starts. Never wait, sleep or poll for it.

## Recipes

1. **Pin links:** `opera-pinboards add "<board>" "<url>" --title "<page title>" --thumb "<image url>"`
   per link. Re-running is safe.
2. **Undo:** find the backup path in the write's output (stderr `backup: …`), then
   `opera-pinboards restore <file> --json` (preview) and `… --apply`.
3. **Clean up headlines:** `opera-pinboards normalize --all --json`, show the counts, then
   `opera-pinboards normalize --all --apply`.
4. **New board:** `opera-cdp exec -- opera-pinboards create "<name>"`, then `add` to it.

## Never

- Print, log or paste a board token, the user token or an edit URL. If one reaches the
  transcript, say so to the user.
- Put a real board name, pin title or URL into a repo, doc, fixture or commit. Examples use
  `*.example.invalid` only.
- Reword a denied command to get past the guard (another tool, a script file, an MCP
  evaluate). Use the verb the deny message names, or ask the user.

## Additional resources

- **`/opera-pinboards:doctor`**: Node, settings, boards, API, CDP, converter, backups, audit.
- The plugin README: how each API fact is known (measured, read from the app, or relayed),
  the settings table, and the declared gaps.
