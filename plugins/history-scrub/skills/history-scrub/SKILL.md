---
name: history-scrub
description: >
  This skill should be used when a literal that must not be public — a client or employer
  name, a real identity, an internal hostname, a leaked value — has landed in a PUBLIC git
  repo's history and has to come out of it. Triggers on "scrub this from git history",
  "rewrite history to remove X", "this name must not be in the public repo", "purge the
  client name from main", "force-push a cleaned history", "remove sensitive data from the
  repo". Census first, fix the tip forward, back up, rewrite the minimal range, prove the
  tree is unchanged, push with a pinned lease — then clean the places a rewrite cannot reach.
---

# history-scrub

Removing a literal from a public repo's history is three jobs, and a rewrite does only the
middle one: **stop the bleeding** (tip + PR text), **rewrite** (commits), **chase the
copies** a rewrite cannot touch (PR refs, cached views, forks, other clones).

## 0. Is it a SECRET? Rotate first.

A token, key or password is compromised the moment it was pushed — scrapers index public
pushes within minutes. Rotate it at the issuer **before** anything below; the rewrite is
hygiene, not remediation: copies the rewrite cannot reach (§ 6) stay readable. A name or
hostname cannot be rotated — that is when the rewrite is the remediation, and what it cannot
reach is **accepted residue**, measured and recorded (§ 6), never chased further.

## 1. Census — find every copy before touching anything

```bash
git fetch origin '+refs/heads/*:refs/remotes/origin/*' '+refs/pull/*:refs/remotes/origin/pull/*'
# Messages AND diff content, every ref, one stream; the regex runs in GNU grep, not git:
git log --all -p --text --format='@@COMMIT %H %ad%n%B' --date=short \
  | grep -E -i '^@@COMMIT |<term-regex>' \
  | awk '/^@@COMMIT /{c=$2" "$3; next} {print c" | "$0}'          # one line per hit
git grep -i -c -E '<term-regex>' origin/<default> -- .            # live tree
```

- **Never let git run the regex.** git's own `--grep` and `-G` match **nothing**, with no
  error, for a `\b` pattern on macOS: measured on git 2.56.1, `-G 'filter-repo'` found 1
  commit and `-G '\bfilter-repo\b'` found 0; `-E --grep '\bscrub\b'` found 0 of 5. Pipe
  `git log -p` / `git show` into GNU `grep -E` (or Python `re`) instead, and test the
  pattern on one known hit before trusting a zero.
- **Messages AND content, on EVERY ref.** A leak gate that scans commit messages is not a
  census. Measured: the gate flagged 4 messages, while 10 older commits held the literal in
  diff content, months back, plus `refs/pull/*` and side branches. Fetch `refs/pull/*` as
  above, and include every branch and tag (`--all`).
- **Census the SHAs the files cite.** Docs, changelogs and ADRs quote commit SHAs; every
  commit the rewrite touches gets a new one, so each citation of it goes dead. List them
  now with `python3 -I scripts/remap-shas.py find $(git ls-files '*.md')` (not `git grep -E '\b…'`,
  which matches nothing on macOS, as above), then keep each
  that is an ancestor of `origin/<default>` but not of `<last-clean-sha>`
  (`git merge-base --is-ancestor`): those are in the range. § 3 remaps them.
- **Hits that `git show` does not print** are files git classes as binary, or very long
  single-line files (minified HTML). Without `--text`, `git log -p` prints a binary file as
  `Binary files differ` and the grep above misses it; do not conclude "false positive"
  because the diff looks clean.
- Also search the forge's text, which no rewrite touches: PR/MR titles, bodies, comments,
  review comments (`gh pr view <n> --json title,body,comments`), release notes, issues.
- **Decide the range.** Older hits outside the change you are cleaning may have been
  deliberate (a résumé page naming an employer). Ask before widening a rewrite into years of
  history; a wider range rewrites more SHAs and breaks more references.

## 2. Stop the bleeding on the tip

1. **Open PRs touching the term:** convert to draft (`gh pr ready <n> --undo`) so auto-merge
   cannot land mid-edit; fix them, or merge/close them. GitHub's guidance is to merge or close
   open PRs before rewriting — every rewritten SHA strands a PR built on it.
2. **Fix forward** on the default branch through the normal lane, so the tip tree is clean.
   Rename identifiers generically (`claude:work:oauth`, not `claude:<client>:oauth`), and
   migrate any runtime state keyed by the old name.
3. **Rewrite PR/issue text** with `gh pr edit <n> --body-file <clean.md>`. The forge keeps the
   **edit history**, visible to anyone — note it for § 6.

Done right, the tip tree after the rewrite equals the tip tree before it — which is the
check in § 4.

## 3. Back up, then rewrite the minimal range

1. **Backup to a PRIVATE repo, by SHA, before rewriting:**
   `git push git@github.com:<owner>/<repo>-prerewrite-backup.git <old-tip-sha>:refs/heads/prerewrite-<YYYY-MM-DD>`
   and confirm with `git ls-remote` that the branch points at `<old-tip-sha>`.
2. **Rewrite.** Preferred (GitHub's recommendation): `git filter-repo --replace-text
   <expressions.txt>` in a **fresh clone** (filter-repo refuses a non-fresh one). Where a
   fresh clone is unavailable (a sandboxed agent session limited to its own worktree), the
   fallback rewrites only a branch over the minimal range:

   ```bash
   git switch -c scrub origin/<default>
   FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --tree-filter \
     'test -f <path> && perl -pi -e "s/<old>/<new>/g" <path>; true' \
     -- <last-clean-sha>..scrub
   git update-ref -d refs/original/refs/heads/scrub    # drop filter-branch's backup ref
   ```

   Replace with the SAME generic value the fix-forward used, so history and tip agree.

3. **Rewrite line by line, not with `--replace-text`.** `--replace-text` runs over the whole
   blob: where the literal wraps a line break (`<word>\n<word>`), a whitespace-tolerant
   pattern swallows the newline and **joins two lines**. And a replacement can recombine
   with the text beside it into a **new match**. Use a callback that keeps every newline:

   ```bash
   git filter-repo --blob-callback '
     import re
     pat = re.compile(rb"<term-regex>", re.I)
     blob.data = b"\n".join(pat.sub(b"<new>", ln) for ln in blob.data.split(b"\n"))
   ' --message-callback '
     import re
     return b"\n".join(re.sub(rb"<term-regex>", b"<new>", ln, flags=re.I)
                        for ln in message.split(b"\n"))
   '
   ```

   A literal split across two lines needs its own two-line rule, written so the line count
   is unchanged. Then **re-grep** (§ 4): a hit the replacement created is caught only there.
4. **Remap the SHAs the files cite**, in the same rewrite or as one fix-forward right after.
   filter-repo writes `.git/filter-repo/commit-map` (a header line, then `old new` full
   SHAs per commit). Run `python3 -I scripts/remap-shas.py apply --map .git/filter-repo/commit-map
   $(git ls-files '*.md')`: it replaces each cited SHA from § 1 with its new SHA **at the
   same length** it was cited (a 12-char cite stays 12), and leaves an ambiguous short cite
   alone, reported. **Never touch a SHA inside a filename or path** (`fixtures/3f2a9c1.json`,
   `logs/ab12cd3-run.txt`, a link target): that is a name the code or a link reads, and
   the file is not renamed. Measured (2026-12-28): a remap that guarded only hex
   boundaries would rewrite all 5 path shapes in the script's `--self-test`. Measured: 23 cited SHAs in 17 docs went dead after one scrub, and a check that
   resolves cited SHAs turned `main` red twice until they were remapped.

## 4. Prove it — three checks, all must pass

```bash
git log --all -p --format='%H%n%B' | grep -E -i -c '<term-regex>'      # expect: 0 (GNU grep, § 1)
git rev-parse <old-tip-sha>^{tree} scrub^{tree}                         # expect: the SAME hash twice
git rev-parse 'scrub~<N>'                                               # expect: <last-clean-sha>
python3 -I scripts/remap-shas.py find $(git ls-files '*.md') | awk '{print $NF}' | sort -u \
  | while read -r s; do git cat-file -e "$s^{commit}" 2>/dev/null || echo "DEAD $s"; done
                                                                        # expect: no DEAD line
```

- An identical tip tree proves the rewrite changed history and nothing the code does. If the
  trees differ, stop: the fix-forward and the rewrite disagree.
- **Exception: the SHA remap (§ 3.4).** When the remap went into the rewrite itself, the
  trees differ by exactly those cites: `git diff <old-tip-sha> scrub` must show only
  SHA-for-SHA line changes. Any other line in that diff fails the proof.
- The dead-SHA loop also flags hex words that were never SHAs (a colour, a hash in a test
  fixture); judge each `DEAD` line, but compare its count with the one before the rewrite.

## 5. Push with a PINNED lease

```bash
git push --force-with-lease=<default>:<old-tip-sha> origin scrub:<default>
```

Pin the lease to the backed-up SHA, not a bare `--force-with-lease`: a bare lease compares
against whatever `origin/<default>` your last fetch saw, so a background fetch can silently
re-arm it over a peer's push. A protected branch needs an admin bypass; the push output lists
the rules it bypassed. Bare `--force` is never needed.

## 6. Chase what the rewrite cannot reach

| Copy | What happens | Action |
|---|---|---|
| Other checkouts / worktrees | `pull --ff-only` now FAILS (diverged) | `git fetch && git reset --keep origin/<default>` — `--keep` refuses to clobber local changes |
| Open PR branches | still on old SHAs | rebase onto the new default (not merge) |
| GitHub `refs/pull/*` | **read-only**, keep the old commits reachable | accepted residue: record it (count below) |
| PR "Files changed", cached SHA views, PR body edit history | still served | accepted residue: record it |
| GitLab `refs/merge-requests/*` | push-delete REJECTED ("deny deleting a hidden ref"), even after the MR is deleted | keep the project private, or rebuild it clean before it goes public |
| Local sandbox or agent clones, and any host-side push mirrors | still hold the old commits, and can push them back on their next push or PR. Their own `origin/*` refs predate the rewrite, so comparing against them shows nothing wrong | re-clone or delete each one after the rewrite. Classify each against a fresh fetch of the remote, never against the clone's own refs; ask before deleting one that holds unpushed work |
| Forks, others' clones | untouchable | accept, or ask owners |
| Downstream lock files (`flake.lock`, submodules, pinned `rev`s in other repos) | pin old SHAs that no branch reaches any more; a fresh fetch fails once GitHub prunes them | bump each pin to the new SHA **in the same task** |
| Landed-branch checks (`git-tidy`, `git branch --merged`, `merge-base --is-ancestor`) | a branch landed before the rewrite now points at OLD SHAs no new commit descends from, so it reads as unmerged | prove it landed through the commit-map (its tip's old SHA maps to a commit on the new default) or by `git patch-id`, then remove it; never by ancestry |
| Range-scanning CI gates (leak gates, commit linters on `before..after`) | the force-push's `before` is not an ancestor, so they re-scan old history and report hits that are an artifact | expect it on the first run; confirm each against the § 4 proof, not by re-scrubbing |

**Checklist before closing the task** (a scrub is not done at the push):
- [ ] Every other checkout reset (`reset --keep`).
- [ ] Downstream pins bumped and their CI green.
- [ ] Dead-SHA loop (§ 4) clean on the pushed default branch.
- [ ] **Residue accepted and recorded.** Operator rule, 2026-12-28:
      never suggest a support ticket as part of a scrub; always accept residue.
      Measure it first — accepting is not the same as not looking:

      ```bash
      git ls-remote origin 'refs/pull/*' | wc -l                       # refs/pull count
      # old hit commits (from the § 1 census, run with refs/pull fetched) that NO branch or
      # tag reaches any more, i.e. reachable only through refs/pull:
      git rev-list --glob='refs/remotes/origin/pull/*' \
        --not --exclude='refs/remotes/origin/pull/*' --remotes=origin --tags | sort >only-pull.txt
      sort -u hit-commits.txt | comm -12 - only-pull.txt | wc -l
      gh api repos/<owner>/<repo> --jq .forks_count                     # forks
      ```

      Append one entry to the operator's `ACCEPTED-RESIDUE.md`, kept OUTSIDE the repo (with
      the scrub's bundle and commit-map): date, repo, new default-branch SHA, refs/pull count,
      old hit commits reachable only via refs/pull (and the total), forks, and the decision.

## Pitfalls

- **Binary-classified matches** look like a clean `git show` — see § 1.
- **A zero from git's own `-G`/`--grep`** proves nothing for a `\b` pattern — see § 1.
- **Joined lines and recombined matches** from `--replace-text` — see § 3.3.
- **Rewriting before the PR merges** brings the literal's removal diff back on top: merge the
  fix-forward PR first, rewrite after.
- **Runtime state keyed by the old name** (Keychain items, env bindings, config keys) outlives
  the code change — migrate it, verify the new name works end to end, then delete the old one.
- **Do not narrate the literal** in the commit messages, PR bodies or memory that record the
  scrub — describe it ("the client name"), never spell it.

## References

- GitHub Docs, *Removing sensitive data from a repository* — git-filter-repo,
  `refs/pull/` read-only, cached views and PR references outlive a rewrite (here: accepted
  residue), collaborators must rebase: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository
- git-filter-repo `--replace-text`: https://github.com/newren/git-filter-repo
- `git push --force-with-lease=<ref>:<expect>`: https://git-scm.com/docs/git-push
