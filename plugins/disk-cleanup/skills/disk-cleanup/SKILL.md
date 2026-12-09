---
name: disk-cleanup
compatibility: "macOS. Requires the `disk-report` CLI (kattakath/nix-config packages/disk-report.py) and Node.js for the guard."
description: Free disk space on a Mac with the operator's approval, item by item, from the read-only `disk-report --json`. Use when the fleet's "Mac: under 10% free" alert fires, or the operator asks to "free up disk space", "clean up the disk", "the disk is full", "what can I delete", or "reclaim space on the Mac". Presents a SAFE / ASK / KEEP plan with each item's native cleaner copied from the report, gets SAFE approved as one batch and every ASK item one by one, runs only the approved cleaners, and shows before/after. Never on a schedule; never without approval.
---

# disk-cleanup

A thin runner over `disk-report` (nix-config, `packages/disk-report.py`). **This skill holds
no map and no rules.** Every category, risk and `cleaner` command comes from the report's
JSON, whose one source is nix-config's `packages/disk-report-rules.toml`. If a cleaner looks
wrong, fix it there, never here.

## Hard rules

- **Run only an approved item's `cleaner`, exactly as the JSON gives it.** No `rm`, no
  improvised command, no "while I'm here". An item with `cleaner: null` is reported with its
  `cleaner_null` reason and left alone.
- **KEEP is never offered.** Not in a batch, not on request in passing. If the operator wants
  a KEEP item gone, that is a change to the rules file, not to this run.
- **An operator reversal halts everything, immediately.** "Stop", "wait", "undo", "no, not
  that" — run `halt` (below) before saying anything else, then report what already ran.
  Nothing more runs until a new plan is approved from scratch.
- **Reclaim is an upper bound.** APFS shares blocks between clones, snapshots and volumes;
  the report says so. Never promise a number; show the before/after free space instead.
- **Trash is not free space.** `trash` (macOS `/usr/bin/trash`) moves to the Trash; the
  bytes return only when the Trash is emptied, which is the operator's step in Finder. Say
  so whenever a `trash` cleaner ran.

## Steps

`PLAN` below is `node "${CLAUDE_PLUGIN_ROOT}/scripts/disk-cleanup-plan.js"`. Never pass
`--session`: the plugin's guard hook adds this session's id, which binds the plan to this
session (the guard stays silent everywhere else).

1. **Measure.** `mkdir -p "${XDG_STATE_HOME:-$HOME/.local/state}/disk-cleanup"`, then
   `disk-report --json > "<that dir>/report-<UTC timestamp>.json"` (add `--deep` only when
   the operator asks: it finds `node_modules`, `.venv` and worktrees). Run it in the
   background; it walks the whole disk. Do **not** use `--redact` here: the plan needs the
   real paths. If the items carry no `cleaner` field, **stop**: the installed `disk-report`
   predates cleaners; tell the operator the fleet needs activating.
2. **Save the plan.** `PLAN save --report <file>`. From now on the guard asks before any
   removal that reaches a KEEP item or leaves the approved paths.
3. **Present** one table per group, largest first, numbered by the plan's item `n`:
   - **SAFE**: size, reclaim, category, path, the exact `cleaner`.
   - **ASK**: the same, plus its `note` (why it needs a decision).
   - **KEEP**: count and total only, never offered.
   - **No cleaner**: count, total, and the `cleaner_null` reasons.
   Head it with the report's free space, purgeable space and the reclaim upper-bound
   caveat. Show Docker's and Nix's own reclaim figures where the report has them.
4. **Approve** with AskUserQuestion: SAFE as ONE batch (approve all / pick / none); then
   EACH ASK item as its own question, with its path, size, note and cleaner in the
   description. Record each yes with `PLAN approve --items <n>[,<n>...]`.
5. **Before a cleaner that removes files** (`trash <path>`, anything taking a path): list the
   folder's FULL contents (`ls -la`, and `du -sh` per child) and check every entry against
   the approved scope. Anything that is not obviously regenerable gets surfaced, not swept.
   For anything that cannot be re-created — a git repo or worktree, a database, a VM —
   capture it first: `git -C <repo> for-each-ref --format='%(refname) %(objectname)'` and
   `git -C <repo> bundle create <state dir>/<name>.bundle --all`. Prefer the Trash over any
   permanent removal; the report's cleaners already do.
6. **Run** the approved cleaners one at a time, exactly as written. Report each one's result
   in one line. On a failure, stop that item and ask; do not retry with a different command.
7. **Re-measure.** Run `disk-report --json` again and show BEFORE / AFTER: container free,
   purgeable, and per approved item. Then `PLAN end`.

## Reversal

`PLAN halt` drops every approval and keeps the guard asking on every removal for the rest
of the session. Then report exactly which cleaners already ran, which `trash` moves can be
put back from the Trash, and what cannot be undone (a `prune`, a runtime removal).

## Why these lessons are rules

Each is from a real cleanup: an approved bulk removal was reversed by the operator minutes
later and could not be recovered, because nobody had listed the folder against the approved
scope, captured branch-to-sha or bundled the repos, or used the Trash.
