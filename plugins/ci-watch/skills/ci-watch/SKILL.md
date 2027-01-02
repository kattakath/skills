---
name: ci-watch
description: >-
  Land a change by pushing straight to the default branch and keep working, while a
  background hook waits on the CI it triggered and wakes the session when it ends —
  a one-line FYI on green, a resolved report when something is wrong. Use when the user says "push to main", "don't wait for the checks", "watch CI
  in the background", "interrupt me only if it fails", "no PR, just push", or when a
  `ci-watch GREEN` / `RED` / `SUPERSEDED` / `NO_RUNS` / `STILL_RUNNING` / `QUOTA_EXHAUSTED` / `WATCH_FAILED` reminder arrives and has to be acted on.
  Also use to watch a commit by hand: "is CI green for <sha>", "watch the checks on main";
  and to watch a pull request after opening or arming it ("watch this PR", "wait for the
  auto-merge", "tell me if the PR goes red"), or when a `pr-watch` line arrives.
  Covers the pre-push leak gates, what each wake-up means, and how to fix forward.
---

# ci-watch — push, keep working, hear how it ended

The plugin's `PostToolUse` hook runs after every Bash command that pushes. It waits on
**every** GitHub Actions run the pushed commit triggered — or, for a `gitlab.com` remote,
every GitLab pipeline, through `glab`. Other GitLab hosts stay quiet (unwatched). All green → it wakes the
session with ONE `ci-watch GREEN` line, an FYI with nothing to act on. Anything else → it
wakes the session with a summary and a path to the full JSON report. Every outcome writes
a report, so a green push and a lost watch never look the same.

## Landing a change

**Before landing:** work in a worktree off `origin/<default>`, never on a branch of the main
checkout. **Check only what you touched** (stage it, format it, build the output you
changed); the full suite runs in CI on the push.

**Use the landing command:** `"${CLAUDE_PLUGIN_ROOT}/scripts/ci-land"`, run from the checkout
(`-C <dir>` elsewhere, `--dry-run` for the plan, `--help` for the rest). It is never on PATH:
a plugin `bin/` would make ci-watch uninstallable on claude.ai and Cowork. In one process it
refuses a dirty tree, fetches and rebases, runs the repo's own `.ci-land/check` if there is
one, runs the leak gates (`scripts/ci-gates`), then pushes the sha those gates scanned to `<default>`. The gates
are gitleaks plus the client-literal list, and nothing skips them. It uses SSH when workflow
files changed, because a `gh` token without the `workflow` scope cannot push them. It never
force-pushes; the default branch's `non_fast_forward` rule stays on. This hook watches a
`ci-land` run like any push.
- Exit **3**: a leak gate refused, and nothing was pushed. Fix the commit, never the gate.
- Exit **4**: the tree is dirty.
- Exit **1**: git or the repo check failed.
- To start work, `ci-land worktree <name>` creates `.claude/worktrees/<name>` off
  `origin/<default>` and prints the path for `EnterWorktree`.

The same steps by hand, where the command can't run:

1. **Run the leak gates first.** A push to a public repo publishes every pushed commit,
   and that cannot be undone. Use whatever the repo names. The gates `ci-land` runs are
   `"${CLAUDE_PLUGIN_ROOT}/scripts/ci-gates" --range origin/<branch>..HEAD` (for a new
   branch, `--range <sha> --not --remotes`). Exit 0 means clean. Exit 3 means it found
   something or could not run. `--no-literals` skips the client-literal list.
2. **Fast-forward onto the remote:** `git fetch && git rebase origin/<branch>`.
3. **Push from a Bash tool call:** `git push origin HEAD:<branch>`. Do not wait on CI;
   go on with the next task. **Never force-push the default branch.** A red build gets a
   fix-forward commit.
4. **Green is a one-line FYI.** A `ci-watch GREEN` wake-up needs no action: don't poll,
   don't re-check, just carry on. Mention it only where a landing is being reported anyway.

A push run in the **background** (`run_in_background`) is waited for quietly: once the remote
tip equals the checkout's sha (up to `CI_WATCH_BG_WAIT_S`, 15 min) it is watched as usual; if it
never lands, nothing wakes.

The hook fires only for pushes **the agent** runs. A push the user types (`! git push`)
or makes outside the session is unwatched, and so is a commit only a PR ever ran. Watch it
by hand (below).

**After landing, nothing waits.** Follow-up steps (activating a host, the next task) start
straight away; only a step whose input CI produces, such as a deploy that needs a warmed
binary cache, waits for that one workflow.

**An armed PR is NOT a wait that ends on its own.** GitHub neither merges nor closes an
auto-merge PR whose required check went red, and a PR the merge queue ejects stays open,
unarmed and silent. Measured: nix-config #1184's required check went red 20 s after opening,
and a watcher that ended only on merged/closed hid it until the operator looked
(2027-01-02). Queue ejections on `failed_checks`: skills #175 and #204, nix-config #1131 and
#1157. So after opening or arming a PR, start ONE `pr-watch.js` in the background
(§ Watching a PR).

**Never poll CI in the foreground**: no `sleep` loop, no foreground `gh pr checks --watch` or
`gh run watch`, no re-running `gh pr view`. A foreground poll blocks the user's keyboard for
the whole run and the run ends no sooner. Report only failures and follow-ups: `RED` with the
check name and run URL, or "landed, needs a follow-up".

## When a wake-up arrives

It arrives as a system reminder that Claude Code labels a **"Stop hook blocking error"**
from `PostToolUse:Bash`. That is just how an `asyncRewake` exit 2 is shown, so it isn't a
broken hook. The text starts `ci-watch <STATUS>: <owner/repo>@<sha12> "<subject>"`.

| Status | Meaning | Do |
|---|---|---|
| `GREEN` | Every run passed, and at least one succeeded | Nothing. Carry on |
| `SUPERSEDED` | GitHub only. Every non-passing run and job ended `cancelled`, and the branch has since moved past the sha: a newer push cancelled it through a per-ref `concurrency` group | Nothing. A one-line FYI, like GREEN. The newer push has its own watch |
| `RED` | A run ended `failure`, `cancelled` (with the sha still the tip, or any job failed), `timed_out` or similar; on GitLab `failed`, `canceled`, or `manual` (blocked on a manual job that may not fail) | Read the report; fix forward; push again. `manual` needs a human to play the job |
| `NO_RUNS` | Nothing ran on the commit within the appear window, or every run was skipped | The repo has no `push` trigger for this branch, or every workflow was path-filtered or `if:`-gated out. Tell the user. This is not a pass |
| `STILL_RUNNING` | A run was still going at the 45-min ceiling | Watch it by hand with the same sha; don't assume either outcome |
| `QUOTA_EXHAUSTED` | GitHub refused on its REST quota (5,000/h, shared by every `gh` call on the account) or a secondary rate limit, and the reset falls after the 45-min ceiling. The line names the reset time | The watch is NOT broken. Run the resume command it prints once the reset passes. Don't retry before it: every call fails |
| `NOT_LANDED` | The command ran, but the remote branch tip is not its sha (`git ls-remote`): a ci-land that died on a rebase conflict or a leak gate, a refused push. The line quotes the command's last output | Read that line; fix and land again. Nothing was watched |
| `WATCH_FAILED` | The push landed (the remote tip is its sha), but a GitHub or GitLab lookup failed (network, expired login, a 5xx) | Watch it by hand once `gh` / `glab` works again |

**The report has everything the next step needs**, so don't look anything up:

- the full sha, subject, commit URL and changed files;
- for each failed job: run id and URL, job id and URL, the failing step's number, name
  and times;
- the numbered log lines around `##[error]`, cut to that step's time window;
- ready `gh run view … --log-failed` and `gh run rerun … --failed` commands (on GitLab,
  `glab ci trace <job>` and `glab ci retry <job>`).

On GitLab a pipeline is the "run" and its jobs have no steps, so `step` is `null` and the
excerpt is cut around the trace's `ERROR:` lines. A job with `allow_failure: true` is never
reported.

Diagnose from the excerpt and the changed files first. Reach for the full log only if the
excerpt doesn't explain it. A rerun is right only for a flake; a real failure needs a fix.

### RED with several failures: one fix per cause, one push

1. **Group `failures[]` by error signature first.** One cause that turns several jobs red
   (e.g. `gate` failing because `build` did) is ONE cause.
2. **One cause:** fix it in the main thread, with no subagent. A flake gets
   `gh run rerun … --failed`, with no agent at all. `NO_RUNS` and `STILL_RUNNING` never fan out.
3. **Two or more distinct causes:** use `superpowers:dispatching-parallel-agents`. Run one
   **background, read-only** diagnoser per cause, and give each the report path and its job
   id(s). Use a fresh subagent by default. Use a fork only when the fix depends on intent
   the commit message doesn't carry.
4. **Diagnosers never push.** Each returns a root cause and a proposed patch. The main
   thread applies them and makes **one** fix-forward push. Parallel pushes race on the
   branch, each push sets off another watch, and they make each other's runs compete.

This is orchestrator-workers
(<https://www.anthropic.com/engineering/building-effective-agents>). Subagent results return
to the spawner (<https://code.claude.com/docs/en/sub-agents>). The PR-lane alternative,
`anthropics/claude-code-action`'s `examples/ci-failure-auto-fix.yml`, does not apply here:
it is gated on `pull_requests[0]`, and a direct push has no PR.

## Watching by hand

```bash
node "<plugin>/scripts/ci-watch.js" --sha <sha> [--repo owner/name | gitlab.com/<path>] [--cwd <checkout>]
```

Without `--repo`, the checkout's `origin` URL picks the forge. Run it with `run_in_background`. Exit codes: 0 green (prints the one GREEN line on stdout), 1 red, 3 no runs,
4 still running, 5 quota exhausted, 6 superseded (its line on stdout; never 0, so a script
cannot read a cancelled build as green), 64 usage or lookup error. The report lands in `$CLAUDE_PLUGIN_DATA`, or
`<tmp>/ci-watch` outside a hook.

## Watching a PR

```bash
node "<plugin>/scripts/pr-watch.js" --pr <number | PR url> [--repo owner/name] [--timeout <s>]
```

Run it with `run_in_background: true`: its exit is the wake-up, so nothing polls in the
foreground. It polls every 30 s (one GraphQL read, plus `gh pr checks --required`) and ends
on the FIRST of these, printing one line `pr-watch <STATUS>: <owner/repo>#<n> "<title>" — …`:

| Status | Exit | Meaning | Do |
|---|---|---|---|
| `MERGED` | 0 | Merged | Nothing. A one-line FYI |
| `RED` | 1 | A required check's bucket is `fail` or `cancel`, even while others still run. The line names each one with its link | Fix forward on the PR branch, then start a NEW watch: this one has ended |
| `DEQUEUED` | 1 | It was armed or queued, and is now open with neither for two polls running. The line names the queue's removal reason (`failed_checks`, `checks_timed_out`, `manual`) | A merge-queue check failed where the PR's own checks can't show it: read the `merge_group` run. Fix, re-arm, then start a new watch |
| `CONFLICT` | 1 | GitHub reads the PR as conflicting with its base (`mergeStateStatus` `DIRTY`) two polls running | Rebase or resolve, push, then start a new watch |
| `STILL_RUNNING` | 4 | Still open at the timeout (default 2700 s). The line names what is still pending, and whether it is armed. An armed, green PR that something else holds (a required review, a branch behind its base) ends here | Read the PR; watch it again; don't assume either outcome |
| `QUOTA_EXHAUSTED` / `WATCH_FAILED` | 5 / 9 | `gh` failed 5 polls in a row, or was failing when the timeout fell: a rate limit, or anything else | Watch it again once `gh` works |
| `CLOSED` | 7 | Closed without merging | Tell the user if it was not you |
| `READY` | 8 | Never armed, and every required check passed or skipped for 120 s: nothing will merge it | A person must merge it. A hub never does: tell the operator |

"No required checks reported yet" counts as pending, never as a pass or RED. A push to the PR
branch while the watch is still waiting needs no new watch: each poll reads the current
head's checks. A draft with green checks reads `READY` (it cannot auto-merge). Tunables are
in the script's header.

## Pitfalls

- **A just-pushed sha can be unknown to GitHub's API for a few seconds.** It answers
  `No commit found for SHA` (HTTP 422). The watch retries that with backoff for
  `CI_WATCH_INDEX_S` (60 s) before calling it `WATCH_FAILED`; one past that window is real.
- **A short sha matches no runs.** `gh run list --commit` needs all 40 characters. The
  script always reads the full sha from the API; pass a short one only through `--sha`,
  which expands it.
- **Zero runs is never green, and neither is all-skipped.** At least one run must
  succeed. A watcher that reports success on an empty or all-skipped list passes every push
  in a repo whose workflows don't run on push.
- **A commit can carry older runs** from a PR or another branch. The hook counts only runs
  created since the push. `--sha` by hand counts every run on the commit.
- **Runs register late**, e.g. a `workflow_run` chain that starts only when its parent
  ENDS. The script requires the run set (ids and statuses) to stay unchanged for the settle
  period after everything has completed.
- **A newer push can cancel an older one's pending run** when the workflow's
  `concurrency` group is keyed on the ref (deliberate for a rolling release that must not
  publish twice at once). The watch reports that as `SUPERSEDED` only when every non-pass is
  `cancelled` AND the branch has moved past the sha (one compare call at the end). Still the
  tip, a failed job, or a failed lookup stays `RED`. GitLab's `canceled` always stays `RED`.
- **The GitHub quota is shared.** Watchers on one machine share one runs list per repo
  branch (a cache + lock under the report dir's `cache/`), read the quota headers of every
  call, stretch the poll below 200 remaining, and make no call at 0. Watchers on OTHER
  machines, and every other `gh` use on the account, still draw on the same 5,000/h.
- **The hook reads only the first refspec.** `git push origin feat main` watches nothing.
  Push one branch per command.
- **`asyncRewake` is measured to 25 min** (a 2026-11-07 spike woke an idle session after
  1500 s). The worst case here is about 52 min under the 60-min hook timeout. No cap is
  documented, but that range is unmeasured.
- **`gh run view --log-failed` drops step attribution.** It labels lines `UNKNOWN STEP`.
  That is why the excerpt comes from the raw job log (`gh api …/jobs/<id>/logs`).
