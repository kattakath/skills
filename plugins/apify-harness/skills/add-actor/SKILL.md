---
name: add-actor
description: "Add an Apify Store Actor to a nix-apify consumer as a TOML profile, never as code: `<cli> profile add <owner/name>`, complete the draft's [map] against the record contract, have the profile-author agent review it, `<cli> profile validate <slug>`, then an offline `<cli> plan` to see the projected cost. Use when the operator says \"add this Actor\", \"use <owner/name>\", \"onboard a new scraper\", \"wire up another source\", \"new profile\", or pastes an apify.com/store Actor URL, in a project with a harness.toml."
---

# Add an Actor as a profile

A new Actor is a TOML profile plus its lock under `actors/`. It is never code, and it never needs a
paid run to set up. `<cli>` is `harness.toml [consumer] cli`. Run it as `<cli>` on PATH, or as
`nix run .#<cli> -- …` when the flake has that app.

## Steps

1. **Pick the Actor.** Recon through the Apify MCP is fine (`search-actors`, `fetch-actor-details`).
   Starting it through MCP is blocked: `call-actor` and its siblings bypass the caps. The core
   accepts **pay-per-event Actors only**. A rental or usage-priced Actor exits 4.
2. **Draft and lock:** `<cli> profile add <owner/name>`. This reads the live Actor with GET calls
   only. The token must already be in the CLI's environment: only `nix run .#refresh` injects it
   itself, so the operator supplies it. Never pass it as a `$<token_env>` expansion, which the hook
   blocks. It writes `actors/<slug>.toml` (the draft) and
   `actors/<slug>.lock.json` (the latest build, PPE prices, input schema and output fields). It
   refuses when either file exists. It prints `slug:`, `profile:` and `lock:`.
3. **Complete the draft.** Edit `actors/<slug>.toml` yourself:
   - `record`: replace the placeholder `<slug>.v1` with a contract that exists in `records/`.
   - `[cost] cap_usd_per_run`: set it deliberately (the draft says 0.50). Remove the `events` this
     profile does not use.
   - `[input.aliases]`: every harness knob maps to a real input property. `limit` is required. A
     line `"limit" = "limit"  # TODO` means no property matched, so find the real one in the lock's
     `input_schema`.
   - `[map]`: one `record_field = "spec"` per contract field. Read sources from the lock's
     `output_fields`. The spec grammar and the ONLY transforms are below. Put source paths that
     must never reach a record in `[map.drop] fields = [...]`.
4. **Review:** hand the slug to the **profile-author** agent (read-only). Its final message is one
   `profile_review.v1` object. A hook validates it; on an older core it lets it through unchecked
   with a one-line notice. To be sure either way, pipe the object through
   `<cli> validate profile_review.v1 -` yourself.
   - `verdict: needs-operator`: fix what `risks`, `knobs_unsupported` and `unmapped_output_fields`
     name, then review again. Ask the operator when the fix is a choice (a cap, an unused field).
   - `verdict: ready`: go on.
5. **Validate offline:** `<cli> profile validate <slug>`. It checks that the profile and lock load
   and agree, that the aliases are declared knobs, and that the record contract exists and covers
   the map. Exit 0 is the gate. Exit 2 (or 4/5) names the first problem.
6. **Price it offline:** `<cli> plan <slug> --in limit=N` (add `--in query=…` and the other knobs as
   needed). It spends nothing. It prints `projected: $…`, `cap: $…` and the `plan_hash`. The
   projection is the worst case: `limit` × every per-item event, plus the start fee. Exit 3 means
   the projection is over the per-run cap, the cap is below the Actor's minimum charge, or there is
   no limit to project from. Lower N, or raise the cap with the operator. The monthly cap is
   checked at run time, not here.
7. **Regenerate the agent docs:** `<cli> claude-md` (AGENTS.md is generated from CLAUDE.md and the
   profile list).

The first paid run is the **refresh** skill's job. Never start it from here unasked.

## Spec grammar (the core's transform set, nothing else)

| Spec | Meaning |
|---|---|
| `path` / `path\|t1\|t2` | dotted source path (list segments are indexes), then transforms in order |
| `coalesce(a,b)` / `coalesce(a,b)\|t` | first non-null of the paths |
| `const(x)` / `const(x)\|t` | literal: `true`/`false`, a number, else a string |

Value transforms: `int float bool iso8601 relative_ago minutes_to_s list lower first`.
`coalesce` and `const` are spec heads, never pipe steps. A null short-circuits the chain. A row
whose transform fails is rejected as `transform:<field>`, not published.

Example (the synthetic widgets consumer):

```toml
[map]
id          = "id"
duration_s  = "durationSec|int"
uploaded_at = "publishedAt|iso8601"
hd          = "isHd|bool"
tags        = "tags|list"
```

## Don'ts

- Never `apify call`, `curl` the Apify API, or use an MCP tool that starts a run. The hooks block
  all three.
- Never put a build TAG (`latest`, `beta`) in `build`. It is the locked build NUMBER.
- Never paste dataset rows into the chat or the profile. Field names come from the lock.
