# opera-bookmarks recipes

Every example uses synthetic `*.example.invalid` URLs. Replace them with the user's own at
run time; never write a real title or URL into a file.

## Find a node's id

```sh
opera-bookmarks roots --json                     # [{name, id, children}]
opera-bookmarks find example --json | jq -r '.[] | [.id, .title, .url] | @tsv'
opera-bookmarks ls speeddial --json | jq -r '.[] | select(.children) | .id'   # Speed Dial groups
```

`find` exits **1** when nothing matches; under `set -e`, write `opera-bookmarks find x || true`.

## File links into a folder (idempotent)

```sh
F=$(opera-bookmarks mkdir bar "Reading list" | cut -f1)
for u in https://a.example.invalid/ https://b.example.invalid/; do
  opera-bookmarks add "$F" "$u" "$u"
done
```

- `mkdir` returns the existing folder of that title in that parent; `add` returns the
  existing bookmark with that URL in that parent. Re-running is safe.
- `--json` form: `opera-bookmarks mkdir bar "Reading list" --json | jq -r .id` and
  `{id, created}`.
- Nested path: call `mkdir` per level, feeding each id into the next.

## Speed Dial and Pinboards

They are bookmark folders: `speeddial` holds dials and dial groups (sub-folders), `pinboard`
and `unsynced-pinboard` hold boards. A board's bookmark is only its sidebar entry: its URL
carries the board's token, and its pins live in the Pinboards service. Read and change
boards and pins with `opera-pinboards` (its guard denies listing the `pinboard` root here).
The same verbs apply to Speed Dial:

```sh
G=$(opera-bookmarks mkdir speeddial "Work" | cut -f1)    # a Speed Dial group
opera-bookmarks add "$G" "Docs" https://docs.example.invalid/
```

## Deduplicate

```sh
opera-bookmarks dedupe bar --json        # bare: the guard records the groups from this output
opera-bookmarks dedupe bar --apply       # moves the extras (not the first of each group) to Trash
```

- Same-URL only; the first in tree order is kept; anything already in Trash is ignored.
- The guard requires that bare `--json` preview of the **same folder, spelled the same way**
  (`bar` and its id `1` are different keys) earlier in the session. A preview piped through
  `jq` does not count for dedupe: the ids it trashes must be on screen.

## Move and remove

```sh
opera-bookmarks mv 20 21 --to unsorted --index 0
opera-bookmarks rm 20 21                       # up to 5 ids: no preview needed
opera-bookmarks ls 21 --json | jq -r '[.[].id] | join(" ")'   # step 1: preview, read the ids
opera-bookmarks rm 22 23 24 25 26 27           # step 2: exactly those ids, written literally
```

- `rm` moves to Opera's Trash; restore with `mv <id> --to <folder>`.
- `rm` and `mv` take **literal** ids only: `rm $(…)`, `rm $IDS` and `… | xargs … rm` are
  denied, because they hide how many nodes change.
- More than 5 ids (`guard.previewThreshold`): every id must have appeared in a `--json`
  output (`ls`, `find`, `tree`, `export`, `roots`) earlier in the same session. Piping that
  output through `jq` is fine (the printed ids count). Run the preview as its own command:
  two CLI runs on one command line are not recorded.

## Export

```sh
opera-bookmarks export bar --format html > "$S/bar.html"   # Netscape bookmark file
opera-bookmarks export speeddial | jq '.children | length'
```

Exports go to stdout only; write them under a scratch dir, never into a repo.

## When a write exits 3

File mode is read-only. On the fleet the CDP port is on demand: closed until a lease opens it.
Wrap the write, or better the whole batch, in ONE `opera-cdp exec`:

```sh
if command -v opera-cdp >/dev/null; then
  # one lease, one possible relaunch, every write of the batch
  opera-cdp exec -- sh -c '
    F=$(opera-bookmarks mkdir bar "<folder>" | cut -f1) &&
    opera-bookmarks add "$F" "<title>" "<url>"'
else
  echo "start Opera with --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1"
fi
```

- `opera-cdp exec` exports `OPERA_CDP_URL` and `OPERA_CDP_PORT`; the CLI reads them before
  `cdp.port`. It passes the command's exit code through.
- Never `opera-cdp restart`/`off`: the port closes itself when idle, and `off` would cut
  another session's lease.

- `opera-bookmarks mode` says why a write would exit 3: no listener, or a non-Opera browser
  on the port.
- If the retry exits 3 again, stop and report; do not loop.
