# Merge queue — current state, its traps, and the record

**Current state (read 2026-12-09): the merge queue is ON.** Both `kattakath/nix-config` and
`kattakath/skills` have a `merge_queue` rule in their `main` ruleset (squash, ALLGREEN,
`check_response_timeout_minutes: 15`). nix-config's `docs/auto-merge-and-merge-queue.md`
§3: *"The merge queue is BACK since 2026-11-02"*. It was adopted 2026-08-22, removed
2026-09-22 and re-adopted on the shared landing system (`kattakath/.github`: the `gate`
action, reusable `auto-merge`, the ruleset JSON).

Plain auto-merge (SKILL.md) is still the right default for a repo without that system. The
sections below say when a queue pays, what it costs now, and the traps.

## Why it came back: the cost argument was refuted

The 2026-09 removal rested on "a queue cannot reduce a pipeline to one CI run". That holds
only while the PR run and the queue run are the same gate. With the shared aggregator, heavy
jobs skip on an own-branch PR while the queue is on, and `gate` asserts each ended as the
event expects, so the suite runs once, in the queue. Measured (nix-config §3): skills #174's
PR run skipped `validate`, and its `merge_group` run ran it in 84 s; skills #175 failed in the
queue and was ejected unmerged. A queue also tests the projected merge, so strict up-to-date
cannot stall two open PRs.

## Traps (all still true)

1. **Organization-only.** `POST /repos/{owner}/{repo}/rulesets` with a `merge_queue` rule on
   a repo owned by a *user* account returns `422 Validation Failed, Invalid rule
   'merge_queue'`, with no hint that ownership is the cause. A Free org is enough for public
   repos.
2. **Every workflow producing a required context needs `merge_group:`.** A queue entry's ref
   emits neither `pull_request` nor `push`. A required check without the trigger never
   reports, and the entry times out after the ruleset's `check_response_timeout_minutes`
   (15 on both fleet rulesets).
3. **The queue merges as the GitHub Merge Queue app, not as you.** It re-evaluates every
   ruleset rule as itself and is not in `bypass_actors`; an admin bypass does not transfer.
   A rule it cannot satisfy removes the entry in ~15 s ("branch protection failure that
   could not automatically be resolved") with no queue ref, no runs and no rule-suite entry.
   The queue page looks empty while the PR still shows "queued". The "bypass rules" merge
   checkbox does not help.
4. **The timeout is wall-clock from enqueue, and runner wait counts.** On nix-config #1146
   (2026-12-09) jobs sat queued ~7 min before starting, inside the 15-min budget.
5. **Queue runs do not warm the binary cache.** nix-config's linux leg withholds the Cachix
   token in `merge_group`, so a cold source build re-runs on every retry. On #1146 a ~17-min
   linux leg (a source-build override for otelcol on Go 1.26) timed out the 15-min queue
   twice; removing the override brought the leg to ~4 min. Keep queue-path jobs on cached
   inputs.
6. **Advisory on the PR is not advisory in the queue.** A check that only runs advisory on
   the PR (the darwin leg) can be required in the queue (the linux suite, behind `gate`). On
   #1146 `claude-code-pin-exit` failed on darwin only on the PR, then got the PR rejected
   from the queue with `failed_checks`. Treat a red advisory check as a queue failure in
   waiting.

#1146 itself, from its timeline: six `added_to_merge_queue` events on 2026-12-09, the first
five ending in removal, merged at 22:11:35Z. Lessons 4–6 come from the nix-config session's
report on it.

## History (2026-08-22 → 2026-09-22): adopted, then removed

Kept as the record of the first attempt; superseded by the state above.

- **The cost then:** PR run and queue run were the same gate, so a queue doubled CI.
  Measured on one PR: 10m27s on the PR, 21 s to enqueue, 7m29s in the queue, 18m56s from
  open to merged.
- **The accidental grace period:** the queue's extra run delayed every merge by minutes after
  going green, and a branch still being pushed to relied on it. With the queue removed,
  auto-merge fired as soon as checks went green and a PR squashed two phases, leaving five
  later commits behind. Mitigation, still good: open work in flight as a draft. Arming
  survives the draft state and releases on `ready_for_review`.
- **When a queue pays without the shared gate:** several people landing PRs concurrently with
  strict up-to-date on. Cross-PR semantic conflicts are real only at queue depth > 1.

Source: kattakath/nix-config `docs/auto-merge-and-merge-queue.md` §3; rulesets read with
`gh api repos/<repo>/rulesets/<id>` on 2026-12-09.
