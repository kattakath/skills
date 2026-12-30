# project-sessions

One named background Claude Code session per git repo. The main interactive session hands
work to it with `SendMessage` and keeps only coordination.

```
/plugin install project-sessions --marketplace kattakath/skills
```

## What it ships

| Part | What it does |
|---|---|
| `scripts/project-session` | `name`, `ensure`, `status`, `role`, `live`. bash 3.2 + `git` + `jq`; macOS and Linux; no Nix. `live` prints the repo's live local session and its permission mode, and exits 9 when that mode differs from `--permission-mode` (a message between them is held) |
| `scripts/ghostty-split` | Runs (or types, `--type-only`) a command in a Ghostty split below the focused pane; macOS (`osascript`). `ensure` uses it for the trust prompt. Ported from kattakath/nix-config `packages/ghostty-split.nix` (b4c732a5), with the exit codes moved to nix-dev-toolkit's CLI contract: **2** usage (was 64), **3** Ghostty unavailable (was 69), **4** `--wait` timed out (`--timeout SECS`, default 3600; new here), and `--help` on stdout with exit 0 (it was a usage error). |
| `hooks/session-start` | SessionStart: in auto mode, resumes a stopped session (detached) and names it; otherwise names it and the skill |
| `hooks/user-prompt-submit` | UserPromptSubmit, auto mode only: one line when the session's state changes (failures every prompt); creates a missing session in the caller's mode (detached) |
| `hooks/lib.sh` | Shared by the two: the gate, the 2 s bound, the detached `ensure` |
| `hooks/task-list.js` | Keeps the native task list live in EVERY top-level session, never a subagent (§ Task-list conduct) |
| `conduct.md` | The one home of the task-list rule and of every line `task-list.js` emits |
| `scripts/replay-task-list-stop.js` | Replays the Stop check over whole transcripts; prints counts and timestamps only |
| `hooks/pre-tool-use` | PreToolUse (Bash): adds the caller's `--permission-mode` to a `project-session ensure` call that names none |
| `hooks/launch-guard.js` | PreToolUse (Bash): asks before a command that runs the host's sandboxed runner, unless `role` confirms the caller is this repo's project session (§ Host settings) |
| `skills/project-sessions` | Hand the task over with SendMessage and relay the result; `ensure` by hand when not in auto mode |
| `skills/project-shape` | Check the repo's `CLAUDE.md` and `.claude/settings.json`; scaffold them on a yes |

## The name

`<host>:<owner>/<repo>` from `git remote get-url origin`: https, `git@host:o/r` and
`ssh://user@host:port/o/r` all give the same name, nested groups kept, `.git` dropped.
No remote: `local:<repo root>`. A worktree maps to its main repo through
`git rev-parse --git-common-dir`, so it shares the main repo's session.

## Facts it is built on (measured on Claude Code 2.1.330)

- **Session names are not unique.** `ensure` matches the name **and** the repo root of each
  row's `cwd`, and reports duplicates on stderr. It never stops or deletes one.
- **Resume continues the same session only as `claude --bg --resume <full sessionId>` with
  no other flag.** By name, by short id or with any extra flag it starts a copy, and by name
  the copy also loses the name. `ensure` uses only the bare form.
- **No id is stored.** `claude agents --json --all` already holds the state; a second copy
  would drift. Ids never reach stdout unless `--debug`.
- **`--bg` refuses an untrusted folder.** The operator trusts the folder once by running
  `claude` there.
  - **On macOS with Ghostty,** `ensure` opens that `claude` itself through this plugin's own
    [`scripts/ghostty-split`](scripts/ghostty-split), in a
    Ghostty split below his focused pane (`ghostty-split --cwd <repo> -- claude`). It exits
    **6** with "the trust prompt is open in a Ghostty split below; accept it there, then
    retry". It never waits: `claude` stays open, so `--wait` would block on it.
  - **Only with an operator present:** never when `CI` is set, and only with a TTY on stdin
    or `TERM_PROGRAM=ghostty`. The Bash tool and the hooks have no TTY, so the inherited
    `TERM_PROGRAM` is the signal there.
  - **At most one split per repo per 10 min** (`PROJECT_SESSION_SPLIT_QUIET_S`), so a retry
    can't loop.
  - **Otherwise** (CI, no operator, a recent split, or `ghostty-split` failing,
    e.g. exit 3 with Ghostty not running or no osascript), Claude Code's message passes through verbatim, as
    before.
  - A plain run is right only because the line is always `claude`, which no deny or ask rule
    guards. A guarded command would have to go through `ghostty-split --type-only`, so the
    split is never a way around a guard.
- **Task lists are Claude Code's default per session; they survive stop/resume and reset
  when a session is removed and recreated.** `ensure` sets no task list (since 1.4.0).
- **While the daemon runs, the client env does not reach a `--bg` session, but it can reach
  the daemon.**
  `claude --bg` hands the session to the long-lived `claude daemon` (or a spare it
  pre-started).
  - History: 1.3.0 passed an env prefix, and the session read back the daemon's value instead
    (measured 2.1.330). 1.3.1 then used `--settings`, and 1.4.0 dropped the custom list.
  - **Measured, the daemon's env only:** on 2026-11-28, `ps eww` on the running daemon showed
    `CLAUDE_CODE_TASK_LIST_ID=github.com:kattakath/nix-config`, inherited from the 00:31
    `claude --bg` that started it.
  - **Inferred, not measured for this variable:** every later session that daemon started
    would then get that one list. The basis is the 1.3.0 read-back above: a session saw the
    daemon's value, not the client's.
  - That is why `ensure` still scrubs the variable (`env -u`) on create and resume.
- **A session created without `--permission-mode` runs in default mode**, even when user
  settings set `permissions.defaultMode`. A `SendMessage` to it from a bypass-mode session is
  then held, not delivered. Created with `--permission-mode bypassPermissions`, it receives.
  No env var exposes the caller's mode; the PreToolUse hook input's `permission_mode` does.

## Decision table for `ensure`

| Matching background rows | Action | stdout |
|---|---|---|
| any `working` / `blocked` / `idle` | none | `live <name>` |
| only `done` / `failed` / `stopped` | resume the newest by `startedAt`, bare | `resumed <name>` |
| none | create from the repo root, with `--permission-mode` when given | `created <name>` |
| any other state, none live | nothing, exit 3 | — |

Interactive sessions never match. A row whose `cwd` no longer exists is skipped. Creation and
resume run under a per-repo lock in `${XDG_STATE_HOME:-~/.local/state}/project-sessions/`
(stale after 120 s).

## Auto mode — the hooks start the session

**Why hooks, not the skill:** a measured eval (10 fresh `claude -p` runs, 2.1.330) saw the
SessionStart line reach the agent **10/10**, the skill loaded **2/10**, and `ensure` run
**0/10** — even agents that loaded the skill skipped it. So the hooks run it.

**Why `/ps`:** with the hooks creating the session (1.2.0), the handover is still the model's
choice, and the CLI cannot give a task to a running session (`--bg --resume <id> "<task>"`
starts a copy). Measured: SendMessage handovers **0/10** under `-p`, **1/3** in real
interactive sessions (that one worked end to end). `/ps <task>` makes the handover the user's
decision instead.

| Env | Effect |
|---|---|
| `CLAUDE_CODE_SESSION_ATTENDED=1` | Auto mode on. Measured 2.1.330: interactive `1`, `-p` `0` (`CLAUDE_CODE_ENTRYPOINT`: `cli` vs `sdk-cli`) |
| `PROJECT_SESSIONS_AUTO=1` | Force auto mode on (evals under `-p`) |
| `PROJECT_SESSIONS_AUTO=0` | Force it off: SessionStart only names the session, UserPromptSubmit is silent |
| `PROJECT_SESSIONS_UPS_DEDUPE=0` | UserPromptSubmit repeats its line on every prompt (default: only when `(session, name, state)` changes; marker under `$TMPDIR/project-sessions-ups/`) |

Both hooks stay silent outside git, inside any background session, past a 2 s bound, and on
any error. The background check is `status --session`: the hook's `session_id` matches a
`kind: background` row of `claude agents`.
- The suite proves it with `PROJECT_SESSIONS_AUTO=1` and no task list, across every state
  that row can hold.
- Removing the check turns those 18 cases red.

- **SessionStart has no `permission_mode` in its input** (measured 2.1.330, `-p`, `startup`;
  UserPromptSubmit has it). A create without the mode would run in default mode for good, so
  SessionStart **resumes** a stopped session (bare, it keeps its own mode) but leaves a
  **missing** one to the first prompt. If a future input carries the mode, it creates then.
- **UserPromptSubmit** creates a missing session with `--permission-mode <caller's mode>`.
  `plan` and unknown modes are not mirrored: nothing is created, and the line says why.
- **Detached:** `( ( ensure …; echo $? >rc ) </dev/null >/dev/null 2>&1 & )`, all three fds
  redirected so Claude Code does not wait. Measured with a real `claude -p` and an 8 s stubbed
  `--bg`: the run ended in 7 s, and `ensure` finished afterwards (rc 0, lock released).
- Not stacked: no spawn while the repo's `ensure` lock is held.
- The session it creates keeps its own hooks out through `status --session` alone. 1.4.0
  also passed `PROJECT_SESSIONS_AUTO=0` as an env prefix, but it did not arrive while the
  daemon was running. The session's `printenv PROJECT_SESSIONS_AUTO` printed nothing (exit 1),
  measured live on 2.1.330 with the daemon up. 1.4.1 dropped the prefix.
- **Result files** per repo in `${XDG_STATE_HOME:-~/.local/state}/project-sessions/`:
  `<name>.ensure.{out,err,rc}`. A failure shows as one line, `could not start: <reason>`
  (ensure's own last stderr line, or claude's message when ensure only says "claude
  exited N"). After a spawn, either hook waits up to 1 s for a fast answer, so an untrusted
  folder is reported on the same prompt; a standing failure keeps showing.
- **Exit 5 is never retried:** a resume that started a copy would start more. Delete
  `<name>.ensure.rc` once the duplicate is sorted out.

## The mode hook

[PreToolUse](https://code.claude.com/docs/en/hooks#pretooluse-decision-control), matcher
`Bash`. When the command runs `project-session ensure` in command position (start, or after
`;` `&` `|` `(`) and names no `--permission-mode`, it returns `updatedInput` with the flag
added right after `ensure`. It sets **no** `permissionDecision`, so the normal permission flow
still decides; `updatedInput` replaces the whole `tool_input`, so the other fields are carried
over. The mode passes verbatim (`default`, the hook's name for Manual, is accepted on 2.1.323 and
2.1.330). A multi-line command is never touched, since a heredoc could hold the words.
`plan` is not mirrored: a plan-mode worker cannot execute, and a bare resume keeps its mode.
Any doubt — no jq, bad JSON, an unknown mode — and it prints nothing. A wrapped call
(`"$P" ensure` via a variable, `env X=1 … ensure`, inside `if`) gets no flag: pass it yourself.

## Task-list conduct

**Why:** nothing on a session's own side kept the native task list live, and an ask in a brief
did not survive a long queue, a brief rewrite and a compaction (incident 2026-12-11). The
measured precedent (ADR-019 § 6: a context line seen 10/10, acted on 0/10) says deterministic
triggers first, a standing line only as support.

**Scope:** every top-level session: interactive, a named project session, an ad-hoc `--bg`
job. **Never a subagent:** `task-list.js` exits silently when the input carries `agent_id`
(hooks reference: "the subagent or in-process teammate the hook fires in"). `agent_type` alone
is a `claude --agent` main session and counts as top-level. No `git` and no `claude agents`
call: it runs on every prompt, write and stop.

| Event | Fires when | Emits (a `conduct.md` section) |
|---|---|---|
| UserPromptSubmit | the prompt is ≤ 200 chars, does not start with `<`, and names the task list or panel | `task-list-ask` |
| PostToolUse (Write\|Edit\|MultiEdit\|Bash) | a write to `*ledger*`, `.claude/plans/*` or `FIRST-MESSAGE*` (for Bash: a `>`, `>>` or `tee [-a]` target); once per session, re-armed by compaction; not in plan mode | `plan-file` |
| Stop | this turn wrote such a file and no `TaskCreate`/`TaskUpdate`/`TodoWrite` since the last compaction; once per session; not in plan mode | `stop-warn`, as a `systemMessage` (**warn only**) |
| SessionStart (startup\|resume\|compact) | always; `compact` also re-arms the two once-per-session markers | `core`, plus `project-session` and `hub` when `project-session role` says the caller is THIS repo's project session, else `coordinator` (the executing session asks its own decisions; the coordinator never re-asks them), then `delegation` |
| PreCompact | always; stdout becomes compaction instructions | `precompact` |

- **Stop is warn-only.** `PROJECT_SESSIONS_TASK_LIST_STOP=0` turns it off; `=block` continues
  the turn with `decision: "block"` instead. Block is not the default: the operator decides
  after the replay count. The log, `task-list.jsonl` in the plugin data dir, holds `ts`, `case`
  and `session_id` only.
- **The precise name check** is `project-session role <dir> --session <id>`: `project <name>`
  only when the caller's row is background AND carries this repo's name (an ad-hoc `--bg`
  job is `other`). It runs at SessionStart only, one `claude agents` call within 3 s, so the
  progress-line duty survives a resume and a compaction. `status --session` keeps its looser
  `background` answer, which the delegation hooks rely on.
- **A refused or failed write is not a write:** a tool call whose result is an error does not
  count (found by a real `claude -p` smoke run, where a denied `echo >> ledger` warned).
- **Reading the list is not keeping it.** `TaskList`/`TaskGet` do not count: in the incident
  the only post-compaction task call was a `TaskList` that returned nothing.
- **Plan mode is skipped:** plan mode writes its plan to `~/.claude/plans/` before approval,
  and tasks then would be premature.
- **Replay** (`node scripts/replay-task-list-stop.js <transcript>...`), 2026-12-11: on the
  incident transcript, 1 warn, on the turn of its first post-compaction plan-file Write; the
  pre-compaction brief rewrite stays quiet, as it should. On the 40 most recent transcripts,
  4 warns (3 distinct events), 0 while native tasks were open.
- **Bash writes count.** The incident's ledger was written through Bash (`cat >> … <<'EOF'`,
  `echo … >>`): 44 such writes in its transcript, the first at its creation. A redirect or
  `tee` target that is a plan file counts as a plan write for both the nudge and Stop. A write
  hidden behind a variable (`> "$F"`) or a script is not seen.
- **Known noise:** `*ledger*` also matches accounting ledgers and source files
  (`ledger.beancount`, `ledger.py`), which the replay sample may not cover; markers are keyed
  by session id, so a resumed project session gets the nudge once per compaction, not per task;
  node starts on every Bash, Write and Edit, subagents included (they exit at the gate).
- **One source:** `skills/project-sessions/SKILL.md`, `commands/ps.md` and the launch prompt
  point at `conduct.md` (the launch prompt appends its `project-session` section).
  `tests/task-list.test.js` fails when any sentence of 40+ chars from it shows up in another
  tracked file.

## Host settings

The plugin names no sandbox runner. A host that has one says so through env. Every
variable is empty by default, and empty means that part is off.

| Variable | Read by | What it does when set |
|---|---|---|
| `PROJECT_SESSIONS_RUNNER` | `hooks/task-list.js` (the `hub` section's `{runner}`), `hooks/launch-guard.js` | The runner's command prefix (`[A-Za-z0-9._-]{1,40}`). The hub section names it, and the launch guard asks before a command that runs it outside the project session. Unset or invalid: the section uses generic words and the guard does nothing |
| `PROJECT_SESSIONS_RUNNER_BRANCH_PREFIX` | `hooks/task-list.js` (`{branch}`) | The prefix of a job's branch name (`[A-Za-z0-9._/-]{1,40}`), so the hub finds the job's PR with `gh pr list --head <prefix><job id>` |
| `PROJECT_SESSIONS_SANDBOX_ROOTS` | `scripts/project-session` (`status`, `ensure`), so both hooks | Colon-separated absolute directories holding worker clones (G13). In a repo under one, `status` prints `sandbox <name>`, `ensure` exits 7, and the hooks start nothing, so a host session opened in a worker clone never takes the hub's name. A relative, missing or `/` entry is ignored; paths compare physically on a `/` boundary |
| `PROJECT_SESSIONS_LAUNCH_GUARD_TIMEOUT_MS` | `hooks/launch-guard.js` | The `role` check's bound (default 3000). A test seam |

- **Delivery.** A project session is a `--bg` session. Its hooks see the `claude daemon`'s env,
  not the env of the shell that asked for it (§ Facts). So put the variables in Claude Code's
  settings `env` block, which every session and hook gets, not in a shell profile.
- **The launch guard fails toward asking.** A failed or timed-out `role` check asks, and so
  does input with no session id; unreadable input has no command to judge and stays silent. It never denies, and it stays silent in the confirmed project session.
  It matches the prefix at a command position (the start, or after `;`, `&`, `|`, `(`, `$(` or a
  backtick), past `env`, `sudo`, `nohup` and `NAME=value` words, with or without a directory.
  It misses a runner reached through an alias, a variable or `bash -c`. The rule itself lives
  in the host's config. Missing `node` skips it, as it skips `task-list.js`.

## Tests

`bash plugins/project-sessions/tests/run.sh`: a stubbed `claude` on `PATH` logs every call;
the suite asserts the exact create and resume argv, that no id reaches stdout, the lock, the
auto-mode gating matrix, that SessionStart returns while a slow `--bg` still runs, the
UserPromptSubmit lines, fail-open on garbage input, and what the mode hook amends and leaves
alone. It also runs `tests/ghostty-split-cases.sh`: 18 cases against a stub `osascript`.
Those are nix-config's 16, moved to the new exit codes, plus `--help` and an unknown option.
They check that the command reaches AppleScript only as an argv item, never as script text.
It also runs `tests/task-list.test.js` (node:test): the subagent gate, the task-list ask, the
plan-file nudge and its compaction re-arm, the Stop predicate and its modes, the SessionStart
and PreCompact sections (the hub section in a project session only, its env words valid or
dropped), fail-open, and the conduct.md drift check. `tests/launch-guard.test.js` covers the
guard: the confirmed project session passes; a non-project session, a failed check and a
timed-out check ask; a non-runner command and an unset runner stay silent. The G13 cases in
`run.sh` cover a sandbox root, a symlink to it, a same-prefix sibling, bad roots and unset.

## Known gaps

- **The mode comes from an undocumented file.**
  - `claude agents --json --all` exposes no permission mode. Measured on 2.1.330 and 2.1.337:
    its keys are `cwd`, `id`, `kind`, `name`, `pid`, `sessionId`, `startedAt`, `state`, `status`.
  - So `live` and `ensure` read the job's `~/.claude/jobs/<id>/state.json` `respawnFlags`,
    falling back to the settings `defaultMode`. That file is not a published contract.
  - Any doubt reads `unknown`, and `unknown` never reports a mismatch.
  - Recreating a mismatched session stays the operator's call.
- **The mode match is exact.** Claude Code holds a peer message when the permission-mode
  "class" differs, but does not publish the classes. Measured 2026-12-30: bypass → default was
  held, bypass → bypass was delivered. Matching exactly can only over-report, never miss.
- **The `[ref]` is not the session id.** SendMessage's `[ref]` cannot be derived from anything
  the CLI prints, and Remote Control rows never appear in `claude agents`. So `live` cannot
  print the ref. It prints the local session's id and mode; the coordinator picks the ref from
  the local row in its own agent listing (conduct.md § coordinator).
- `stopped` and `failed` as reboot states come from the agent-view docs; `failed` was measured
  in `--json`, `stopped` was not.

- Pinning a session in the agent view stays manual: there is no CLI flag.
- Each new repo needs one trust click.
- Task-list folders replace characters outside `[A-Za-z0-9_-]` with `-`, so two names can
  share one list.
