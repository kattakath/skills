# ci-watch

Push to the default branch and keep working. A `PostToolUse` **asyncRewake** hook waits on
every GitHub Actions run (or, for a gitlab.com remote, every GitLab pipeline) the pushed
commit triggered, and wakes the session on every outcome, green included. Each status, and what it needs, is
in one table: [`skills/ci-watch/SKILL.md` § When a wake-up arrives](skills/ci-watch/SKILL.md#when-a-wake-up-arrives).

**Green wakes too, on purpose** (since 1.2.0). A silent green looked exactly like a watch
that was lost, so no push could be told apart from an unwatched one. Every watched push now
writes a JSON report (`schema: ci-watch/report@1`). Every wake-up names its outcome, and all
but GREEN print the report's path. For a failure, the report holds the full sha, changed files, run/job/step ids and URLs, the numbered log
lines around `##[error]` cut to the failing step, and the rerun commands.

### The GitHub quota: one poll per repo branch, not per push (since 1.6.0)

**Why.** On 2026-12-04 many parallel sessions pushed at once. GitHub's REST quota (5,000/h per
account, shared by every `gh` call) ran out, and every later watch said `WATCH_FAILED` (HTTP
403), which looked like a broken watch. 83 watches ran in two hours, 48 of them on one repo.

**What changed.**
- **Watchers share one runs list per repo branch** (`actions/runs?branch=&created>=`, filtered
  by head_sha locally), through a cache file and a lock file in `<report dir>/cache/`. Whoever
  finds it older than the poll interval refreshes it; the rest read it. Each watcher registers
  its start time, so the list covers the earliest one. A list that does not fit in 3 pages is
  never trusted: that watcher asks for its own sha.
- **`gh run list` is gone from the poll.** It made 2 REST requests per poll (runs + workflows,
  measured with `GH_DEBUG=api`); `gh api -i …/actions/runs` makes 1, with the same workflow name
  in `name`, and returns the rate headers.
- **Every REST call reads `X-RateLimit-Remaining`/`-Reset`** into one shared state file. Below
  200 remaining the interval stretches toward the reset; at 0 no call is made, and the watcher
  sleeps to the reset plus jitter while that fits under the 45-min ceiling.
- **A quota refusal is `QUOTA_EXHAUSTED`** with the reset time and a resume command, never
  `WATCH_FAILED`.

**Calls per watch, before → after** (REST requests; `gh repo view` is 1 GraphQL call in both):

| Watch | Before | After, alone | After, 5 at once on one repo |
|---|---|---|---|
| typical green (p50 249 s of 326 local green reports: 13 polls) | 29 | 16 | 28 in all (was 145) |
| 45-min ceiling (≈132 polls at 20 s + call time) | ≈267 | ≈135 | ≈147 in all (was ≈1,335) |

The poll counts come from the stub suite at 1/100 time scale (`tests/fixtures/gh-stub.js`
counts every call). The 45-min row is computed: the scaled run polls 101 times because the
stub's start-up eats into a 0.2 s interval.

**What it does not fix.** Sessions on other machines don't share the cache, and every other
`gh` call on the account spends the same quota. By the local reports, ci-watch spent roughly
1,500 of the 5,000 in the worst hour that day; the rest came from other `gh` use.

**SUPERSEDED (since 1.6.0, GitHub only).** A workflow whose `concurrency` group is per ref
cancels an older push's pending run when a newer push lands; nix-config's installers build
does this on purpose. When every non-passing run and job is `cancelled` and the branch has
moved past the sha (one compare call at the end), the watch says `SUPERSEDED` in one line,
like GREEN. Still the tip, a failed job, or a failed lookup stays `RED`.

### `watched-*` markers: swept after 2 hours (since 1.8.0)

One marker per watched sha stops the hooks of one push, and a re-push of the same sha, from
waking the session twice. So it outlives its watch on purpose. Before 1.8.0 nothing removed
them: 906 had piled up on one machine by 2026-12-21. Now every watched push deletes markers
older than 2 hours, past the ~52-minute worst-case watch.

### `scripts/pr-watch.js`: an armed PR is not a wait that ends on its own (since 1.12.0)

Auto-merge and the merge queue look like a wait, but two outcomes never end it:
- **A red required check.** GitHub neither merges nor closes the PR. Measured: nix-config
  #1184's required check went red 20 s after opening, and a merged/closed-only watcher hid
  it until the operator looked (2027-01-02).
- **A merge-queue ejection.** The PR is left open, unarmed and silent, and its own checks can
  still read green because the failure is on the `merge_group` run. `failed_checks` removals:
  skills #175 and #204, nix-config #1131 and #1157.

`pr-watch.js --pr <n>`, run in the background, ends on the FIRST of MERGED, CLOSED, RED (a
`fail` or `cancel` bucket among the required checks, named with links), DEQUEUED (armed or
queued, then open with neither for two polls), CONFLICT (`DIRTY` two polls running), READY
(never armed, all required checks green: a person must merge it) or the timeout. A watcher
blind because `gh` is failing ends as WATCH_FAILED or QUOTA_EXHAUSTED, never as the
timeout's STILL_RUNNING. It reuses ci-watch.js's exit table and `gh`
override, and the statuses are one table in SKILL.md § Watching a PR.
- **Measured on gh 2.106.1:** `gh pr checks --required --json` exits 0 with a failing check
  in the list. A PR with no checks yet exits 1 with "no (required) checks reported", which the
  watcher reads as pending.
- **Tests:** 41 cases on the gh stub (`tests/pr-watch-cases.sh`). Mutants that drop the RED
  branch, the DEQUEUED branch, the two-poll disarm or the no-checks-yet case each fail it.

### `scripts/poll-guard.js`: no foreground CI polling (since 1.4.0)

A `PreToolUse` (Bash) hook that **denies** waiting on CI inside a turn, with the fix in the
reason. It catches a loop that sleeps around `gh pr checks`, `gh run` or the runs API, and a
blocking `gh run watch` or `gh pr checks --watch`. ci-watch already is the wait for a push to
the default branch; anything else gets ONE `run_in_background` watch.
- **Left alone:** a `run_in_background` call, a one-shot `gh` read, a script being written in
  a heredoc, and words inside quoted text.
- **Measured before it shipped** (2026-11-28, 55,639 Bash calls in 1,155 local transcripts,
  counts only): **63 hits (0.11%)**. A triage of all 63 (by branch and opening word, with
  the doubtful ones read in full) put about **60 as real foreground waits**, an estimated ≈95%
  precision, not a line-by-line count. The doubtful 3 are a markdown note and two multi-part
  commands whose loop, `sleep` and `gh` call may be unrelated.
- **The contract:** a deny is one stdout JSON; otherwise nothing; always exit 0; never
  `updatedInput`.
- **Started only for commands that mention `gh`** (1.8.0): `"if": "Bash(*gh*)"` in hooks.json,
  so no process starts for other Bash calls. Every deny needs a `gh` word, so the rule is a
  superset (pinned in the test). Claude Code still runs it on a command it cannot split (a
  heredoc, `$(…)`), live-checked on 2.1.336. Estimated on 37,524 Bash calls (2026-12-21):
  about **55% fewer** spawns, and none of the 36 commands it denied would have been skipped.
- **Tests:** 25 cases through the real hook entry (`tests/poll-guard-cases.js`). Mutants that
  ignore `run_in_background`, skip heredoc stripping or skip quote stripping each fail it.
- **The sibling habit** (in-place edits from Bash) is advice, not a deny. It lives in the
  `tool-habits` plugin, with its own measurement.

### `scripts/ci-land`: the landing procedure as one command (since 1.3.0)

The most repeated multi-step Bash across 467 sessions in 31 repos was this procedure, run by
hand. The census counted 520+ `git add` → `nix fmt` → `git add` calls, 430 `git commit` →
`git push`, 317 `git fetch` → `git rebase`, and 261 `git fetch` → `git worktree add`.
`ci-land` does steps 1–4 of it in one process, and the push is the last step:

| Step | What it does | Refuses with |
|---|---|---|
| tree | a dirty tree is never landed | exit 4 |
| sync | `git fetch origin`, `git rebase origin/<default>` | exit 1 |
| repo check | `<root>/.ci-land/check <changed files…>` if the repo ships one (a nix repo runs `nix fmt` and builds the changed output there). It must not change the tree | exit 1 |
| leak gates | `scripts/ci-gates --literals --range origin/<default>..HEAD` (below): gitleaks, then the client-literal patterns over the added lines and the messages. Counts only; a pattern is never printed. Its `--dry-run` also runs before the fetch, so a gate that can't run refuses before anything changes | exit 3 |
| push | `git push <remote> <sha>:<default>`, the sha the gates scanned, over SSH when `.github/workflows` changed. Never a force push | exit 1 |

**Why one command, and why here.**
- **The push stays inside the command.** A preflight that ends with "now run `git push`"
  was rejected: anything between the check and the push could skip or reorder the gates.
- **It lives in ci-watch, not a new plugin,** because this hook has to recognise it. Its
  `if:` matches `Bash(*ci-land*)` and `findPush` reads a `ci-land` run as a push of HEAD to
  the default branch, even from a feature branch. Both copies of that knowledge sit in one
  plugin.
- **Under `scripts/`, not `bin/`:** a plugin with `bin/` can't be installed on claude.ai or
  Cowork, per the plugins reference.

**The literal list fails closed.** Its path comes from `$CI_LAND_LITERALS`, else
`${XDG_CONFIG_HOME:-~/.config}/ci-land/literals`. That's usually a symlink the operator
creates to the real list, which never lives in a repo. If the file is missing, unreadable,
has no patterns or holds a pattern grep can't run, the command **refuses**. A machine with
truly no list says so with the line `# ci-land: no literal patterns`.

**Tests:** `tests/ci-land-cases.sh` (it prints its own pass count) runs against real git and a local bare remote,
so "nothing was pushed" is checked on the remote itself. Only gitleaks is stubbed. Mutants
that disable the gitleaks gate, the literal gate, the dirty check or the grep-error check
each fail the suite. The hook side has 6 cases in `tests/run.sh`.

### `scripts/ci-gates`: the leak gates as one callable command (since 1.7.0)

```
ci-gates [--literals|--no-literals] --range <git-revision-range>
ci-gates [--literals|--no-literals] --dry-run
```

- **One home for the gates.** `ci-land` calls it before every push. Anything else that must
  refuse a leak calls the same file, so it uses the same resolver and the same literal list
  instead of a copy of them.
- **What it runs:**
  - gitleaks, through `scripts/gitleaks-resolve.sh`: the copy on PATH, else the
    sha256-pinned release. canon-review shares this one resolver.
  - the literal list: `$CI_LAND_LITERALS`, else `${XDG_CONFIG_HOME:-~/.config}/ci-land/literals`.
    The list fails closed, exactly as described above.
- **`--range` takes anything `git log` accepts:** `a..b`, or `<sha> --not --remotes` for a
  branch the remote has never seen. Pass it as separate words or as one quoted string. The
  flags above may still follow it. gitleaks gets it whole as `--log-opts`, and the real
  gitleaks 8.30.1 read `HEAD --not HEAD~3` as 3 commits, measured.
- **Added lines come from `git log -p --remerge-diff`, not `git diff`.** Three reasons:
  - Every commit in the range gets pushed. A literal added in one commit and removed in the
    next is still public, even though the net diff is empty.
  - `git diff` cannot take a `--not --remotes` range.
  - Plain `git log -p` prints nothing for a merge, so a literal typed into a conflict
    resolution would pass. `--remerge-diff` shows those lines. It needs git 2.36 or later;
    an older git makes the gate refuse.

  `ci-land` refuses the added-then-removed case now; before 1.7.0 it read the net diff.
- **`--no-literals`** skips the literal gate and never reads the list.
- **`--dry-run`** resolves gitleaks and reads the list, then prints what would run. It scans
  nothing.
- **Exit codes:**
  - **0** clean, or an empty range
  - **2** usage error
  - **3** a gate found something, or could not run: gitleaks could not be resolved, the
    list is missing, git rejects the range, or a pattern is broken

**Tests:** `tests/ci-gates-cases.sh` (it prints its own pass count) runs against real git and real ranges. The
gitleaks stub is **range-aware**: it runs `git log -p` over the `--log-opts` it receives. So a
secret already on the remote passes a new-branch range, and one inside the range fails it.
The failing-resolver case hides gitleaks from PATH, empties the cache and stubs `curl` to
fail, so it never reaches the network. The suite also passes under macOS's bash 3.2. Nine
mutants each fail it:
- the gitleaks gate disabled
- the literal gate disabled
- the range check removed
- `git log -p` swapped for `git diff`
- `--remerge-diff` dropped
- a flag after `--range` read as part of the range
- a resolver failure ignored
- a missing list tolerated
- `--no-literals` still reading the list

### Why green wakes the session instead of only writing a file

**Rejected: write a `GREEN` report but stay quiet.** The report would sit on disk, and the
session would still see nothing until someone went looking for the file.

**The evidence (audit, 2026-11-28) measured the OLD design, not the rejected one.** The old
design wrote **no report at all** on green. Of 120 watched pushes, **111 left no report**.
Checked against GitHub afterwards:

| Of the 111 silent pushes | Count |
|---|---|
| green, so the silence was right | 98 |
| Dependabot `dynamic` runs created 17–26 min after the push | 3 |
| unverifiable, because GitHub returned 404 | 10 |

- In 13 of 111 cases, the silence proved nothing. The 3 late runs started after any watch
  of the push would have ended, and the other 10 couldn't be checked.
- The only way to tell the cases apart was a manual check after the fact, and 10 couldn't be
  checked at all.
- Waking on green costs one line per push, and it makes a lost watch visible: no line means
  no watch.

**Why that is a judgement call, not a proof.**
- The rejected "report but don't wake" option would **also** have told green apart from a
  lost watch: a green push leaves a file, and a lost one leaves none. The audit doesn't
  separate the two newer designs, because it never ran either.
- The choice rests on ergonomics. A wake-up is a **dead-man signal you see** without asking.
  A file is a signal **you must go and look for**. The audit can't say how often anyone
  would have looked, because the old design left no file to look for.

**What waking on green still misses: late runs.** The 3 Dependabot `dynamic` runs started
17–26 min after the push, after a watch of that push would already have ended. A wake-up on green says the
runs it saw passed. It says nothing about a run that starts later. Watch such a run by sha
by hand (`ci-watch.js --sha <sha>`).

It's deterministic: only `gh` or `glab`, with no model in the loop. Usage, the landing procedure and
the pitfalls are in [`skills/ci-watch/SKILL.md`](skills/ci-watch/SKILL.md).

**Needs:** `node` and an authenticated `gh` on `PATH` — or `glab` for a gitlab.com remote. The
repo's CI needs a `push` trigger for the default branch, or every push reports `NO_RUNS`.
Self-hosted GitLab is not detected: nothing says which other hosts are GitLab, so their
pushes stay quiet.

**Tests:** `bash tests/run.sh` (no network; `gh`, `glab` and `git` are one fixture stub).
