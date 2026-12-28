# history-scrub

A procedure skill for taking a literal that must not be public out of a public git repo's
history — and for the parts a rewrite cannot reach.

## What it carries

- **Order that avoids re-leaking:** census → fix the tip forward and merge it → back up by
  SHA to a private repo → rewrite the minimal range → prove → push. Rewriting before the
  fix-forward merges brings the literal back in the merge's diff.
- **A proof, not a hope:** zero matches in every rewritten commit and message, and the new
  tip **tree** hash equal to the old one — the rewrite changed history and nothing the code
  does.
- **`scripts/remap-shas.py`** (stdlib): finds the SHAs the docs cite and remaps them from
  filter-repo's commit-map at the cited length, **never inside a filename or path**
  (`fixtures/3f2a9c1.json`). Its `--self-test` runs in CI.
- **A SHA-pinned lease** (`--force-with-lease=<branch>:<sha>`), because a bare lease follows
  whatever your last fetch saw.
- **What survives a rewrite**, per GitHub's own docs: read-only `refs/pull/*`, cached SHA
  views, PR "Files changed" and body edit history, forks and clones: **accepted residue**,
  measured and recorded, never a support ticket (operator rule, 2026-12-28). On
  GitLab, `refs/merge-requests/*` reject push-deletes even after the MR is deleted.
- **Four measured census and rewrite traps:** git's own `-G`/`--grep` silently match nothing
  for a `\b` pattern; a message-only scan misses old diff content and `refs/pull/*`; a
  rewrite kills every commit SHA the docs cite unless it remaps them through filter-repo's
  `commit-map`; `--replace-text` can join lines, so the rewrite uses a line-preserving
  callback and a re-grep.
- **An after-push checklist:** downstream lock-file pins, the residue record (refs/pull
  count, old hit commits reachable only via refs/pull, forks) in an `ACCEPTED-RESIDUE.md`
  outside the repo, and the expected re-scan noise from range-scanning gates.
- **A sandbox fallback:** `git filter-branch --tree-filter` over a branch, for agent sessions
  that cannot make the fresh clone git-filter-repo requires.

## Requires

`git`; `git-filter-repo` for the preferred path; `gh` for PR text.
