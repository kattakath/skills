# disk-cleanup

Operator-approved disk cleanup on a Mac. The skill is thin on purpose: it runs the fleet's
read-only `disk-report --json`, presents the plan grouped **SAFE / ASK / KEEP** with each
item's native `cleaner` copied from the JSON, gets approval, runs only the approved cleaners
and re-measures.

## What it ships

| Part | What it does |
|---|---|
| `skills/disk-cleanup` | The procedure: measure, save the plan, present, approve (SAFE as one batch, every ASK item alone, KEEP never offered), list before removing, run, re-measure, end. |
| `scripts/disk-cleanup-plan.js` | Plan state (`save`, `approve`, `halt`, `show`, `end`) in `$XDG_STATE_HOME/disk-cleanup/`, one file per session. Refuses a report without `cleaner`, a redacted report, and approving KEEP or a null cleaner. |
| `scripts/disk-cleanup-guard.js` | PreToolUse (Bash). Adds the session id to a plan call; then, only in a session with a plan, ASKS before a removal that reaches KEEP or leaves the approved paths, and before a cleaner that is not the approved string. |

## The guard

| Command, while this session has a plan | Result |
|---|---|
| an approved item's exact `cleaner` | allow |
| `rm -r` / `rmdir` / `srm` / `trash` / `unlink` / `find … -delete` inside an item approved for removal (its cleaner is `trash <path>`) | allow |
| the same under an item approved for a native cleaner (`uv cache prune`, `nh clean all …`) | **ask** |
| any of those reaching a KEEP item (inside it, or an ancestor such as `rm -rf ~`) | **ask** |
| any of those outside every approved item (a plain `rm` only asks for KEEP) | **ask** |
| a target it cannot resolve (`$VAR`, a glob, `xargs rm`) | **ask** |
| a report cleaner's verb (`docker system prune …`) that is not the approved string | **ask** |
| anything after `halt` | **ask** |
| reads, `grep 'rm -rf'`, `echo trash`, `docker system df` | allow |
| any session without a plan | allow, silent |

It asks, never denies: the operator is the gate. On an internal error it asks if the text
names a removal and otherwise fails open, like `mac-app-send`'s guard.

## Requires

- macOS, Node.js.
- `disk-report` with the per-item `cleaner` field (kattakath/nix-config, `packages/disk-report.py`).
  Its categories, risks and cleaners live in one data file there, `packages/disk-report-rules.toml`;
  this plugin holds no copy. Without it the plugin is unusable off the fleet; a SessionStart hook
  (`scripts/path-check.sh`) says so once, naming `activate`, and is silent when it is on PATH.

## Kept in sync with nix-config

nix-config's skills-cli-contracts check (b3c9bb85) reads this plugin at its pin. It takes every
flag the skill passes to disk-report from SKILL.md and asserts disk-report's help offers it, and
every field the Requires line above names in backticks and asserts disk-report emits it. So keep
two shapes: write a flag inside the same code span as the tool name (or as a lone flag code
span on that line or the next two), and backtick only real output fields in the Requires line.
A flag written any other way is simply not checked.

## Tests

`node --test plugins/disk-cleanup/tests/guard.test.js` — must-ASK, must-ALLOW, session
binding, plan refusals, halt/end, and never-throws, on synthetic fixtures only.
