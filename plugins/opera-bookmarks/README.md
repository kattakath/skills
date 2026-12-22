# opera-bookmarks

Opera's **bookmarks, Speed Dial and Pinboards** through one deterministic CLI, a guard that
keeps agents on its verbs, a read-only doctor and an id-only audit log. They are one
Chromium bookmark tree, so one CLI covers all three. Writes run through Opera's own
`chrome.bookmarks` API over CDP, so Opera sync carries them.

The CLI moved here from kattakath/nix-config (`packages/opera-bookmarks.mjs`, 44dc5a97) so
it has one home. This repo stays Nix-agnostic; nix-config packages it from this source (see
§ For packagers).

## What it ships

| Piece | Event | What it does |
|---|---|---|
| `scripts/opera-bookmarks` → `lib/cli.mjs` | `${CLAUDE_PLUGIN_ROOT}/scripts/opera-bookmarks`; on the fleet nix-config puts it on PATH | `roots ls tree find mkdir add mv rm dedupe export mode doctor config version`, `--json` on all; exit 0 ok / 1 failure / 3 write needs live Opera / 64 usage |
| `skills/opera-bookmarks` | — | verbs, exit-code actions, the four recipes (`references/recipes.md`) |
| `skills/doctor` | `/opera-bookmarks:doctor` | runs `opera-bookmarks doctor`: Node, settings, CDP bind and exposure, live Opera, roots, sync, audit |
| `scripts/guard.js pre` | `PreToolUse` (Bash, Write/Edit/MultiEdit/NotebookEdit, `mcp__.*`) | denies the shapes below; exit 2, reason on stderr |
| `scripts/guard.js post` | `PostToolUse` (Bash) | records ids from `opera-bookmarks … --json` per session, for the preview rule |
| `config.schema.json` + `lib/config.js` | — | the ONE settings schema and its loader (CLI, guard, doctor) |

## Safe by default (CLI)

- **`rm` moves to Opera's Trash**, never a hard delete. **`dedupe` previews** until `--apply`.
- **`mkdir` and `add` are idempotent**: an existing folder of that title, or bookmark of that
  URL, in the parent is returned (`exists`) instead of a duplicate.
- **`export` writes to stdout only.**
- **Pinboards board tokens are masked in every output.** A board's bookmark URL is
  `https://pinboard.opera.com/edit/<id>/<token>`, and the token writes to the board. `ls`,
  `tree`, `find` and `export` (JSON, text and HTML) print it as `…/edit/<id>/<token>`; any
  other host is untouched. `--unmasked` prints the raw URL for an in-process caller
  (`opera-pinboards` reads its boards that way); the guard denies it on an agent's command line.
- **Roots come from the Bookmarks file's root KEYS** (`custom_root.speedDial`, …), never from
  localized titles. Preferences' `speeddial.bookmarks_folder_guid` resolves to no node at all
  (measured in nix-config), so it is not used.
- **A non-Opera endpoint is refused**: the live backend requires `OPR/` in the User-Agent.
- **Without live Opera, every write exits 3**; reads come from the Bookmarks file.
- **The CDP port is on demand on the fleet** (nix-config `opera-cdp`, since 1.2.0). Reads
  need no CDP (file mode). A write runs under a lease:
  `opera-cdp exec -- opera-bookmarks <verb> …` opens the port if it is closed and exports
  `OPERA_CDP_URL` / `OPERA_CDP_PORT`, which the CLI reads before `cdp.port`. Opening the port
  relaunches Opera (tabs restored, in-page state lost), so **batch several writes in ONE
  exec**. The port stays open after the last lease until idle auto-close (no lease, port
  and user both idle 15 min; operator decision).
- **Exit 3 names the exact command to re-run** under `opera-cdp exec` when that helper is on
  PATH, else the launch flags; doctor's `cdp.live` warning names the same remedy. 1.1.0's
  `opera-cdp restart` self-heal is gone: a restart outside a lease could close the port under
  another session's writes.

## What the guard blocks

| Rule | Blocks | Instead |
|---|---|---|
| i | writing Opera's `Bookmarks` / `Bookmarks.bak` (Write/Edit, or a Bash redirect, cp/mv/rm/tee/…, `sed -i`), or this plugin's own session state and audit log | `opera-bookmarks` verbs; reading the file stays allowed |
| ii | ad-hoc `chrome.bookmarks` / CDP-bookmark code in a Bash segment, an MCP tool input (`evaluate_script`, `browser_evaluate`, …) or a script written to disk | `opera-bookmarks` verbs. A grep, git or read of the text passes, and so do this plugin's own source and `.md` files |
| iii | `rm` of more ids than `guard.previewThreshold` (5) unless every id appeared in a `--json` output earlier in the session; `dedupe --apply` without a `dedupe <same folder> --json` preview; `rm`/`mv` with non-literal ids (`$(…)`, `$VAR`, xargs) | preview with `--json`, then pass the ids literally |
| iv | `opera-bookmarks … --unmasked`: it prints Pinboards board tokens | drop the flag (output masks them); `opera-pinboards` for boards and pins |

- Golden cases: `tests/fixtures/guard-cases.tsv` plus recorder and settings cases in
  `tests/guard-cases.js`, through the real hook entry. The suite prints its own pass count.
- **What counts as a preview:** an `opera-bookmarks … --json` run alone on its command line.
  Its ids are recorded from the JSON, or, when it was piped through `jq` etc., from every
  whole number it printed. A dedupe preview must be the bare JSON, so the ids it trashes
  are on screen.
- It is a command hook, not a prompt hook, so the same input always gets the same answer.

## Settings

<!-- settings:begin (generated by scripts/settings-doc.js from config.schema.json; do not edit) -->
File: `$XDG_CONFIG_HOME/opera-bookmarks/config.json` (JSON, nested by the dots in the key). Each env variable beats the file.

| Setting | Type | Default | Env | What it does |
|---|---|---|---|---|
| `profile` | string | `""` | `OPERA_PROFILE` | Opera profile directory holding the Bookmarks file. Empty = the macOS default, ~/Library/Application Support/com.operasoftware.Opera/Default. |
| `cdp.port` | integer 1–65535 | `9222` | `OPERA_CDP_PORT` | Port Opera listens on (--remote-debugging-port). |
| `cdp.url` | string | `""` | `OPERA_CDP_URL` | Full endpoint, http://host:port, as `opera-cdp exec` exports it. When set, its host and port override bind and port. |
| `cdp.bind` | string | `"127.0.0.1"` | `OPERA_BOOKMARKS_CDP_BIND` | Address the CLI connects to and doctor expects Opera to listen on. Must be loopback unless allowRemote is true. |
| `cdp.allowRemote` | boolean | `false` | `OPERA_BOOKMARKS_CDP_ALLOW_REMOTE` | Accept a non-loopback bind, and a port reachable from another interface. Leave false: CDP gives full control of the browser. |
| `cdp.timeoutMs` | integer 100–600000 | `30000` | `OPERA_BOOKMARKS_CDP_TIMEOUT_MS` | Longest wait, in milliseconds, for Opera to answer one CDP call (and to open the socket). Past it the call fails, the socket closes and the CLI exits 1, so a caller holding an opera-cdp lease gets control back. |
| `guard.enable` | boolean | `true` | `OPERA_BOOKMARKS_GUARD_ENABLE` | Run the guard. Off = every tool call passes it. |
| `guard.previewThreshold` | integer 0–1000 | `5` | `OPERA_BOOKMARKS_PREVIEW_THRESHOLD` | An `rm` of more ids than this needs every id to have appeared in a --json preview earlier in the session. |
| `audit.enable` | boolean | `true` | `OPERA_BOOKMARKS_AUDIT_ENABLE` | Append to the audit log on every write. |
| `audit.path` | string | `""` | `OPERA_BOOKMARKS_AUDIT_PATH` | Audit log file. Empty = $XDG_STATE_HOME/opera-bookmarks/audit.jsonl (~/.local/state when unset). |
<!-- settings:end -->

- **One schema:** `config.schema.json` is the only place a knob, type, default or env name is
  written. `lib/config.js` reads it for the CLI, the guard and doctor, and this table is
  generated from it. CI fails if the table drifts (`settings-doc.js --check`).
- **A broken file cannot widen the guard:** an invalid value falls back to the schema
  default, and doctor and `opera-bookmarks config` report it.
- **Rejected alternatives for settings:**
  - Plugin `userConfig`: Claude Code exports those values to hook processes only
    (`CLAUDE_PLUGIN_OPTION_*`, see kattakath-workspace `scripts/corpus-locator.js:6`), and
    the CLI an agent runs would never see them.
  - `.claude/opera-bookmarks.local.md`: that file is per project, but bookmarks belong to a
    user.

## For packagers (nix-config and others)

Consume these paths from a pinned checkout of this repo. Keep the directory whole: the CLI
reads `../config.schema.json` and `../.claude-plugin/plugin.json` relative to `lib/`.

| What | Path (under `plugins/opera-bookmarks/`) |
|---|---|
| CLI entry | `lib/cli.mjs` (run `node lib/cli.mjs`, Node 22+); `scripts/opera-bookmarks` is the PATH launcher |
| Settings loader | `lib/config.js` |
| Settings schema | `config.schema.json`: JSON Schema 2020-12; each leaf has `type`, `default`, `description`, `x-env` (and `minimum`/`maximum` for integers). Nested objects map to nested options |
| Version | `.claude-plugin/plugin.json` `.version` (also `opera-bookmarks version`) |
| Tests | `tests/file-mode.sh <bin>` (the 22 synthetic asserts), `tests/doctor-audit.sh <bin>`, `tests/run.sh` (all) |

**Contract:**
- **Config file:** `$XDG_CONFIG_HOME/opera-bookmarks/config.json` (`~/.config` when unset).
- **Precedence:** each key's `x-env` variable, then the file, then the default.
  `OPERA_PROFILE` and `OPERA_CDP_PORT` keep their pre-move names.
- **Audit log:** `$XDG_STATE_HOME/opera-bookmarks/audit.jsonl` unless `audit.path` is set.
  One line per write: `{ts, verb, ids, counts, exit}`.
- **Guard state:** `$CLAUDE_PLUGIN_DATA/sessions/` (falls back to the XDG state dir).

## Look first

| Option | Why it lost |
|---|---|
| buku | keeps its own SQLite store (a second copy) and knows nothing of Opera's custom roots |
| chrome-export | export only, and only from Chrome paths |
| rod / chromedp | libraries, not a CLI with fixed verbs |
| The chrome-devtools MCP (page-tools) | reaches Opera, but gives free-form page scripts where agents need fixed verbs; the guard denies `chrome.bookmarks` through it |
| Editing the Bookmarks file | Chromium rewrites it from memory, and how an offline edit reconciles with the checksum and `sync_metadata` is unmeasured |
| A prompt hook | non-deterministic; a command hook answers the same input the same way |

## Known gaps (declared)

- **Scripts run by path** are not opened: a `node ./x.js` that calls `chrome.bookmarks` passes
  unless the guard saw the file being written.
- **Indirect writes** through an interpreter (`python -c "open(…Bookmarks,'w')"`) are not
  parsed.
- **The guard is a habit layer:** a determined agent with shell access can still reach CDP.
  The CLI's own refusals (non-Opera endpoint, roots, Trash-only removal) hold for every
  caller.
- **The sync signal is inferred** from `sync_metadata` in the Bookmarks file, not measured
  against Opera's sync service.
- **No `bin/`** (since 2.0.0, 2026-12-21): claude.ai's marketplace sync SKIPS any plugin with a
  top-level `bin/` ("claude.ai-hosted plugins may not ship bin/ executables"), measured on the
  2026-12-21 sync. The launcher lives in `scripts/`, as in ci-watch.

## Install

```
/plugin install opera-bookmarks --marketplace kattakath/skills
```

- **Without Nix:** run `"${CLAUDE_PLUGIN_ROOT}/scripts/opera-bookmarks"` (the plugin no longer
  puts a `bin/` on PATH). It needs Node 22+ first on PATH. Configure through the settings file or env above.
- **On the fleet (nix-config):** add `"opera-bookmarks@kattakath"` to `operatorIds` in
  `modules/home/claude-plugins.nix` and run `activate`. nix-config sets
  `OPERA_BOOKMARKS_NODE` to a Nix `nodejs_22`, and derives its module options from
  `config.schema.json`.
- **`OPERA_BOOKMARKS_NODE`:** the launcher runs this Node when it is set, and the `node` first
  on PATH otherwise. Set it when a version manager (fnm, nvm) puts an older Node first.
  Claude Code APPENDS a plugin's `bin/` to PATH (measured 2026-12-09: entry 18, after
  `/usr/bin`; code.claude.com/docs/en/plugins/components), so any other `opera-bookmarks` on
  PATH would win over this launcher. Keep only one.

## Requirements

- **Node.js 22+** (global `WebSocket` and `fetch`; no npm dependencies). An older Node exits 64
  with one clear line on every verb except `doctor`, `config` and `version`.
- **Opera with CDP on `cdp.port`, bound to 127.0.0.1**, for writes. Reads work from the file.
- macOS is the default profile path; set `profile` elsewhere.

## Tests

`bash plugins/opera-bookmarks/tests/run.sh` runs every suite. Its header comment is the
one list of suites and what each covers, and each suite prints its own pass count, so this
README keeps no counts to drift. Two notes the header does not carry:
- `doctor-audit.sh` also covers the exit-3 remedy with and without `opera-cdp` on PATH, and
  a `0.0.0.0` listener failing doctor.
- `pipe-drain.sh` (since 1.1.1) sends a ~2.7 MB synthetic export through a slow pipe, 5 times
  per format, and it must arrive byte for byte. 1.1.0 failed it: `process.exit()` dropped
  the undrained pipe writes, cutting output at one pipe buffer.

CI runs it in `validate.yml` ("opera-bookmarks cases") on Node 22.
