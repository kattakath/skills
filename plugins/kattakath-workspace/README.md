# `kattakath-workspace` — Claude Code plugin

Google Workspace in Claude through **one** connector, **Kattakath Workspace**: a Cloudflare
MCP portal at `https://mcp.kattakath.com/mcp` that holds one server per Google app behind one
sign-in page. The app list lives in `.claude-plugin/plugin.json`'s description; the tool list
is generated (below). Kattakath Workspace cannot send mail: Claude drafts. Once you approve a message, Claude may send
it through the claude.ai Gmail connector, the one foreign Google write `foreign-guard` lets through
(operator ruling 2026-12-23); every other write by another Google connector stays denied.

Install: `/plugin install kattakath-workspace@kattakath`

Served from the `kattakath` marketplace (`github:kattakath/skills`). Delivery and enablement
are documented once, in this repo's `CLAUDE.md`.

## What it ships

| Part | Path | Does |
|---|---|---|
| Router skill | `skills/kattakath-workspace/` | Policy, the confirm table, intent → tool. Edits in `references/editing.md`, detail in `references/` |
| Tool list | `skills/kattakath-workspace/references/allowlist.json` | **GENERATED** from nix-config. Do not edit |
| `/kattakath-workspace:where` | `skills/where/` | User-only: one cross-app search as a locator table |
| `/kattakath-workspace:status` | `skills/status/` | User-only: which apps are missing, and where to Authorize |
| Write guard | `scripts/write-guard.js` | PreToolUse `ask` for the risky writes C1–C18 (the router's confirm table) |
| Guarded list | `skills/kattakath-workspace/references/guarded.json` | **GENERATED** from RULES (`scripts/gen-guarded.js`); nix-config's `mcp-portal-posture` reads it |
| Locator | `scripts/corpus-locator.js` | Gates `workspace_search_corpus` and reduces its ~100k-char result to a table |
| Foreign guard | `scripts/foreign-guard.js` | PreToolUse **deny** for the write tools of every other Google connector (the claude.ai Google Drive and Gmail connectors), naming the Kattakath call to use instead. Reads stay allowed; any non-read verb counts as a write. Added 2026-11-28, after a Doc uploaded through the claude.ai Google Drive connector landed in a different account |
| Native-doc guard (G1) | `scripts/native-doc-guard.js` | PreToolUse **deny** on `drive_create_file` for every non-native Doc route: a base64 upload that is not a PDF or an image, any Word/ODF/Office type, a .md or Word-named file kept unconverted. Unreadable arguments are refused |
| Root deny (G4) | `scripts/native-doc-guard.js` | Only when the `drive_inbox` setting is set: PreToolUse **deny** on a `drive_create_file` (folders included) with no parent, a blank parent or `root`; the reason names the inbox id to retry with. Unset: off |
| Drive-sync guard (G2 + G3) | `scripts/drive-sync-guard.js` | PreToolUse **deny** on writing a .docx/.doc/.odt, or a human-read .md, into the Google Drive sync folder. Only script-parsed files pass, and the host names them: `DRIVE_SYNC_ALLOWED_MD` holds `:`-separated path patterns (`*` = one segment, matched at the path's end, e.g. `applications/*/*/status.md`). Unset, no `.md` passes. G2 covers Write, Edit, MultiEdit and desktop-commander's write_file, edit_block and move_file. G3 covers Bash and is **heuristic**: it reads write targets from the command text. Since 3.7.4 it starts only for a Bash command that names `GoogleDrive-` or `JOBSEEK_DRIVE_DIR` (two `if:` rules, a superset of what it refuses, pinned in its test); about 23% fewer spawns |
| Connector | `.mcp.json` | `Kattakath Workspace` → `https://mcp.kattakath.com/mcp` |

## Google Workspace first: the deny guards

The operator's rule, verbatim (2026-11-28): **"ABSOLUTELY THERE SHOULD NEVER BE AN OVERRIDE TO MY
KATTAKAKATH GOOGLE WORKSPACE FIRST RULE UNDER NO CIRCUMSTANCES, AMONG WHICH NATIVE GOOGLE DOCS
USAGE AND NEVER DOCX ROUTE IS THE CORE."**

- **Kattakath Workspace is the only connector for every Google app.** foreign-guard denies the
  others' writes.
- **Claude Docs** (not a Google connector) **may hold personal docs** (operator ruling
  2026-12-23: "Allow all personal docs"). Its writes (`batch`, `create`, `update`, …) follow
  the `claude_docs` setting: `allow` (the default, and when unset) passes them everywhere;
  `employer` passes them only in an employer project, where the repo's effective git
  `user.email` comes from an include file listed in `employer_identities`. A mistyped value
  acts as `employer`. Native Google Docs stay the route for anything that belongs in Google.
- **A Doc is native:** `drive_create_file` with `textContent` and `text/markdown` (G1). Never a
  .docx, never a human-read .md in the Drive folder (G2/G3). A PDF may be uploaded as bytes.
  The whole Doc route (prepare, create, style the code blocks, the HTML-export check, and
  revise by create → verify → relink → retire) has ONE home: the `house-style` plugin's
  skill, § 2a. This plugin guards the route; it does not restate it.
- **Every one is a DENY, never an ask,** because an ask is approved silently under bypass
  (below). **Measured 2026-11-28 on CLI 2.1.323:**
  - Setup: `claude -p --permission-mode bypassPermissions` with this plugin and a mock MCP
    server exposing `drive_create_file`.
  - A base64 .docx call reached the mock **0 times** and came back with G1's reason.
  - The control, a `text/markdown` call, reached it once.
- **Before these guards:** a Kattakath `drive_create_file` carrying a base64 .docx passed
  write-guard and foreign-guard with exit 0 and no output.

## The write guard

- **Why a hook:** a settings-file `mcp__…` permission rule matches a tool name, never its
  arguments, so it cannot tell a task "complete" from a task "delete".
- **Matcher:** `^mcp__.+__<bare name>$` for the 40 guarded tools, so every surface prefix
  matches. Every matched call is treated as this connector's: `mcp_server` is not read,
  because a server name proves nothing and a wrong guess would ask too little.
- **Silence needs positive evidence.** C6 is silent only when every request kind is
  `createItem`, `moveItem` or `updateFormInfo`; C8 only when every label-ish value is a user
  label `Label_<digits>`; C10 only when no parent-like key carries a value, or every parent is
  the `drive_inbox` folder or a trusted parent. Keys are matched
  case- and underscore-insensitively (`label_ids`, `parent_id`, `delete_item`).
- **C10's one carve-out: trusted parents** (operator, 2026-11-29, for agentic-jobseek's
  unattended weekly run, where an ask is refused).
  - **When it applies:** only to `drive_create_file`, and only when EVERY parent is a string
    that exactly equals an id in `$KATTAKATH_WS_TRUSTED_PARENTS` (comma-separated).
  - **Where the value lives:** the caller's own run environment sets it (for example
    agentic-jobseek's `weekly-strategy.sh`, which sources its own env file, exports it, and
    fails preflight if it is unset), so no id is in this repo. The launchd agent that starts
    that run passes no environment (verified in nix-config 62892d95).
  - **When it still asks:**
    - the variable is unset or empty;
    - any parent is untrusted, or there's a mix of trusted and untrusted;
    - a parent is a prefix or substring of a trusted id, or isn't a string;
    - the call is a `drive_copy_file`.
  - **No effect on documents:** native-doc-guard (G1) still denies a .docx or base64 document
    in any folder.
  - **Why `drive_copy_file` gets an ask, not a deny:** its schema has only `fileId`,
    `parentId`, `title` and `pregeneratedId`, with **no `mimeType` or conversion field**. So a
    copy cannot make a Doc, convert to a .docx, or upload bytes; it only duplicates a file that
    already exists, with that file's type. A hook cannot see the source's type without a Drive
    lookup, so a deny by type would be a guess. C10 asks on every copy, naming the file id
    and the folder it lands in.
- **The Drive inbox and the root deny (G4)** (operator, 2026-12-23). Before it, filing in a
  folder cost a click (C10) and a save with no folder landed silently at the top level of My
  Drive.
  - **Setting:** `drive_inbox` (a Drive folder id; Claude Code exports it to the hooks as
    `CLAUDE_PLUGIN_OPTION_DRIVE_INBOX`). Set it with `/plugin configure`, or
    `claude plugin configure <id> --values-stdin`. No id is in this repo.
  - **Set:** a `drive_create_file` with no parent, a blank one or `root` (any case) is
    **denied** and told to pass the inbox id; folders count too. A save into the inbox needs
    no prompt (it joins C10's trusted set). Any other folder asks, as before.
  - **Unset or blank (the default, other installs, CI):** G4 is off, and a save with no folder
    lands in My Drive root as before.
  - **Why a deny, not an ask:** an ask gets no prompt under bypass (§ Enforcement by surface).
  - **Why a new setting, not `KATTAKATH_WS_TRUSTED_PARENTS`:** that variable is a list the
    caller's own run environment sets, so an interactive session's hooks never see it, and a
    list cannot name the one folder a deny should send Claude to.
  - **Known gap:** an explicit real root folder id passed as `parentId` is not recognised; it
    asks (C10) like any other folder.
- **Fails closed:** unreadable input, a missing or unknown `action`, unparseable arguments,
  or a tool with no rule → `ask`. It never emits `allow`, and always exits 0.
- **Prompt text is sanitized** by `scripts/sanitize.js`, shared with the locator: no
  control, bidi or zero-width characters; every address in full with its whole domain;
  `*_mode` named; names quoted as data.
- **`onFailure: "block"`** on both PreToolUse hooks (guard and search gate), so a missing
  `node`, a crash or a timeout blocks the call. It needs 2.1.295+. `engines` says
  `>=2.1.295` but is enforced only from 2.1.323, so it is advisory.
- **Depends on managed settings.** Without them, a non-organization mod's approval can skip a
  hook prompt (nix-config `modules/darwin/claude-managed-settings.nix`).
- **Exempt writes**, each with its reason, are `EXEMPT_WRITES` in the script.

## Settings are per installed copy

- **A copy reads only its own id's options.** Claude Code keeps them in
  `~/.claude/settings.json` under `pluginConfigs."<plugin>@<source>".options`. Here the source
  is `kattakath` (a marketplace install), `synced` (claude.ai's synced copy) or `inline`.
  - Measured on CLI 2.1.336: `kattakath-workspace@synced` reported every option "not set"
    while `@inline` and `@kattakath` entries held values.
- **Set them on the copy that runs.** `claude plugin list` names it. Then use
  `/plugin configure`, or `claude plugin configure <id> --values-stdin`.
  `claude plugin configure <id>` shows what that copy actually sees.
- **An option no copy sees falls back to its `default`** in `.claude-plugin/plugin.json`
  `userConfig`, the one source for every default. Two empty defaults have effects:
  an empty `employer_identities` makes `claude_docs = employer` deny everywhere, and an
  empty `drive_inbox` turns G4 off.

## The locator

- **Gate:** the `locator_mode` setting (`/config`): `ask` (default), `auto` (silent) or `off`
  (refuse). It replaces 2.x's `KATTAKATH_WORKSPACE_LOCATOR` env var.
  - The gate reads it from `CLAUDE_PLUGIN_OPTION_LOCATOR_MODE`, never `${user_config.…}` in the
    hook args. On CLI 2.1.323 a setting the user never saved makes Claude Code skip a hook
    that substitutes it, even with a `default` declared, and `onFailure: block` then refuses
    every search. The env var is just absent, so the gate asks (probe plugin, 2026-11-19).
- **Reducer:** writes `updatedToolOutput`. Rows are grouped per app and open tool, bodies and
  snippets are dropped, and the table is capped at 10,000 chars (a token-budget choice).
  Measured on 2.x: 96,169 → 12,632 chars.
- **Fails open:** on anything it cannot parse, the raw result passes through and a
  `systemMessage` says why.

## Enforcement by surface

| Surface | Allowlist | Skill | Hooks (guard + locator) | `locator_mode` |
|---|---|---|---|---|
| Claude Code CLI / Desktop Code tab | yes | yes | yes | `/config` |
| Cowork | yes | yes | yes | fixed at `ask` |
| claude.ai chat / phone | yes | if the plugin is enabled on the account | **no** | — |
| Cloud sessions / routines | yes | per spike S5 | **no** | — |
| Headless `-p`, scheduled | yes | yes | guarded writes **refused** | — |
| Org per-tool ask (if S9 passes) | applies everywhere except Desktop local/SSH sessions | | | |

- **Only the portal allowlist holds on every surface.** Every rule is also in the skill text.
- **Bypass mode (spike S1, measured 2026-11-19 on CLI 2.1.323): a hook `ask` does NOT
  prompt under bypassPermissions.**
  - **Interactive bypass approves it silently.** A `tasks_manage_task` delete ran with no
    dialog, although `write-guard.js` emits the C1 ask for it (checked by piping the same
    call into the script).
  - **Headless `-p` refuses it.** The same call under `-p --permission-mode
    bypassPermissions` came back as a tool error carrying the C1 reason, and the task
    survived. The search gate's ask behaves the same way.
  - So nix-config adds name-only `permissions.ask` entries **only for the high-risk
    tools** (C3, C5, C7, C9): operator decision D6, which supersedes the design's "all 16
    guarded tools". They take effect once nix-config is pushed and activated.
  - The others (C1, C2, C4, C6, C8, C10) get **no prompt under bypass**. They rest on the
    skill's own rule: name the change and get an explicit yes, unless a permission prompt
    for that exact call was just shown.
- **3.1.0 (2026-11-19, operator: ALL, GUARDED):** every Google-hosted tool is enabled.
  The 23 new writes (C11–C17) ALWAYS ask, and nix-config gives each an explicit ask rule,
  so they prompt under bypass too. nix-config's `mcp-portal-posture` fails when the portal
  enables an outward or edit tool that has no ask rule or is missing from `guarded.json`.
- **Later step (D4):** set claude.ai per-tool "ask" on the C1–C18 tools for chat and phone,
  once S9 shows the account can.

## Regenerating the tool list

```bash
plugins/kattakath-workspace/scripts/gen-allowlist.sh <nix-config checkout>          # rewrite
plugins/kattakath-workspace/scripts/gen-allowlist.sh <nix-config checkout> --check  # drift?
```

It runs `nix eval --json --file infra/cloudflare/workspace-mcp-apps.nix` and keeps
`apps.<app>.tools`. Order of a change: regenerate and push here, then in ONE nix-config
commit change the apps file and bump the `kattakath-skills` pin, then `cf-mcp-portals-apply`.

- **skills CI** runs `--check` against nix-config's `main` and **warns** on drift (between
  the two pushes this copy may lead).
- **nix-config's `checks.<system>.workspace-plugin-parity`** compares the apps file with its
  pinned copy, plus the `.mcp.json` key with the `deniedMcpServers` entry. It **blocks**.

## Tests

```bash
node --test plugins/kattakath-workspace/tests/*.test.js
```

- `write-guard.test.js`: a positive and a negative case per rule, plus every fail-closed path.
- `corpus-locator.test.js`: gate modes, prefixes, the mimeType open map, the 10k cap.
- `consistency.test.js`: allowlist ↔ skills ↔ RULES ↔ hooks.json ↔ descriptions.
- **Evals** (`evals/`, 10 cases, mocks in `evals/mocks/Kattakath_Workspace/`) run locally
  before a release, not in CI: `claude plugin eval plugins/kattakath-workspace`. A machine
  whose user-scope (Home Manager) `deniedMcpServers` lists `plugin:kattakath-workspace:Kattakath Workspace`
  blocks the mock stand-in, so the run needs that entry lifted for the eval.
- **Fixtures are not live captures.** `tests/fixtures/tools-list/` holds annotations read from
  the pinned workspace-mcp 2.5.0 source (self-hosted apps only). `tests/fixtures/tool-inputs/`
  is schema-derived. Re-capture both when the Cloud Run image is bumped.

## Requires

The **Kattakath Workspace** custom connector on the Claude account for chat and cloud
sessions; local Claude Code can use this plugin's `.mcp.json`. Connect once, then press
**Authorize** per app on the portal page. The portal is infrastructure in
`kattakath/nix-config` (`infra/cloudflare/mcp-portals.nix`): the operator's own portal, not
one this plugin can stand up for another account.

`KATTAKATH_WS_TRUSTED_PARENTS` (set by the caller's own run environment, e.g. agentic-jobseek's `weekly-strategy.sh`) and the `drive_inbox` setting are the only folder carve-outs in
the write guard (`scripts/write-guard.js`). Both unset or empty, every create or copy into a
folder asks. With `drive_inbox` set, a create with no folder is denied (G4).

## History

- **3.0.0:** write guard; `/where` and `/status` as user-only skills (commands/ removed);
  `locator_mode` setting replaces the env var; generated allowlist.
- **2.1.0:** the plugin declares the connector. 1.x used empty URLs because Google's servers
  do no dynamic client registration, and a bare URL displaced the claude.ai connector. The
  Cloudflare portal in front of them does DCR.
- **A green tick is not a sign-in.** These servers answer `initialize` and `tools/list` with
  no token, so `/mcp` can show tools for an entry that fails on the first real call.
