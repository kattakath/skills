---
name: runbook-refresh
description: Update a scrape-harness project's data the one declared way — `nix run .#refresh` (the consumer's refresh app), else `<cli> refresh` — instead of assembling crawl-lists / fetch-ads runs by hand. Use when the operator says "sync", "sync the listings", "update the data", "refresh", "pull new listings", "get new ads" or "pull new ads", or asks for the latest data from the site, and the project's pipeline declares [crawl.refresh].
---

# Refresh: one command, one approval

`<cli> refresh` runs the whole declared chain (`[crawl.refresh].steps`, in pipeline.toml or the site
file) under ONE bounded Touch ID approval, with every safety on. Never rebuild it from standalone
`crawl-lists` / `fetch-ads` runs: the guard asks with "prefer `<cli> refresh`" when you try.

## Which command

1. **The app, when the flake has it**: `nix flake show --json 2>/dev/null | grep -q '"refresh"'`, or
   `apps.refresh` in `flake.nix`. It is `nix run .#refresh [-- <refresh options>]`, and it does the
   preflight, the secrets (by Keychain item NAME, through `secret exec`) and the run for you.
2. **Else the CLI**: `<cli> refresh`, with the sequence in [Without the app](#without-the-app).

Always look first: `<cli> refresh --dry-run` (or `nix run .#<cli> -- refresh --dry-run`) prints the steps
and the bounds. Nothing is sent.

## With the app

1. **Warn the operator** that running it asks for their OK (the guard), and may end with a plan to sign.
2. `nix run .#refresh`. The exit code is the CLI's:
   - **0**: done. Report the end summary (each step's list{} / ads{}).
   - **10**: no live approval. It printed a `plan_hash`. Follow **runbook-approve** steps 2–4 for
     `<cli> approve <plan_hash>` (Touch ID; the operator's finger is the approval), then run the app again.
   - **2**: a secret is missing (preflight names it, never its value), or a needed name has no Keychain
     item: tell the operator which; they set `secretItems` in the flake or `$<NAME>_ITEM`.
   - **3** at a paid step: it printed the count. Ask the operator to confirm THAT number, then
     `nix run .#refresh -- --<step>-count N`. Never pick N yourself.
   - anything else: **runbook-stop**.
3. A failed run resumes: the same command continues the same run id inside the same approval.

## Without the app

```sh
<cli> refresh --dry-run                     # steps + bounds; nothing sent
secret exec NAME=<item> ... -- <cli> preflight refresh   # each needed secret by NAME: PRESENT or MISSING
secret exec NAME=<item> ... -- <cli> refresh             # no approval: prints the plan_hash, exit 10
<cli> approve <plan_hash>                   # the operator's Touch ID (runbook-approve)
secret exec NAME=<item> ... -- <cli> refresh --approve-network               # runs
secret exec NAME=<item> ... -- <cli> refresh --approve-network --<step>-count N   # only at a paid stop
```

The `secret exec` names are the `secrets_env` of the refresh steps (`<cli> preflight refresh` lists them).
A project with none drops the `secret exec ... --` prefix.

## Not this skill

- A run already failed or stopped ("the refresh failed", "why did it stop"): **runbook-stop**.
- Continue a stopped run from its queue: **runbook-resume** (`crawl resume`).
- A deliberate sample of ads (`fetch-ads --sample`, ADR-0010), or re-parse with no new views
  (**runbook-reparse**): those are not a refresh.
