# Upstream — what this skill adapts from sergebulaev/linkedin-skills

| | |
|---|---|
| Upstream | https://github.com/sergebulaev/linkedin-skills (MIT, 6,738 stars on 2026-12-22) |
| Pinned commit | `5fee38cb1736ff6e28d6cb2360fd04239622517f` (2026-12-04, v1.1.32; tip of `main` when vetted on 2026-12-22) |
| Licence | MIT, Copyright (c) 2026 Sergey Bulaev. Upstream's notice ships byte-identical as [`UPSTREAM-LICENSE`](UPSTREAM-LICENSE) |
| How | **Adapted, not vendored.** No upstream file is copied. The patterns below are rewritten for a FACTS-sheet input, and two functions are ported into `scripts/nugget_check.py` |

Files read at the pin: `skills/linkedin-post-writer/SKILL.md`,
`skills/linkedin-post-writer/references/{source-grounding,reach-caveats-2026}.md`,
`references/{hook-formulas,operating-rules,memory}.md`, `lib/grounding.py`.

## Adapted

| Upstream pattern | Where | How it changed here |
|---|---|---|
| Offer 2–3 hooks, **each on a different idea**, and the author picks (`source-grounding.md` §1) | SKILL.md step 2 | Ideas come from FACTS entries. Each hook names its anchor |
| `hooks_distinct` (content-word Jaccard < 0.5) and `unverified_quotes` (`lib/grounding.py`) | `nugget_check.py` | Ported to the standard library; the quote check runs against FACTS |
| Hook micro-rules: never a question first, prefer number-first, no "Here's what/how" (`hook-formulas.md`) | SKILL.md step 2; `--hooks` check | A question or "Here's what/how" hook is a FAIL |
| Density rule: one contrast, one triple, no reveal bridges | SKILL.md step 3 | The three arrow lines are the post's one triple |
| `[MY TAKE]`: never invent the author's opinion (`source-grounding.md` §2) | SKILL.md step 3 | A line with no FACTS entry is cut, or the operator supplies it |
| The approval card, then wait for a yes (`operating-rules.md`) | SKILL.md step 6 | The card is the Google Doc. **Approval publishes nothing**: the operator posts by hand |

## Where the approved spec overrides upstream

| Rule | This skill (spec, 2026-12-22) | Upstream at the pin |
|---|---|---|
| Hook | ≤ 140 characters | "Hook in first 210 chars" |
| Length | 700–1,000 characters | 900–1,300 default, up to 1,900 |
| Link | in the body, crediting the upstream author | "No external links in body (move to first comment)" |
| Hashtags | 0–3 | 0–2 |
| Ending | one honest miss | a closing question plus a P.S. |
| Publishing | never; no posting tool | `lib.publish(...)` after a "yes" in chat |

The evidence for each choice is in `format-evidence.md`. On links, MagicPost's 865,980-post
study (the source upstream also uses) finds about −2% for a URL in a text post and no
measurable difference from first-comment placement.

## Dropped

- **Publishing, scheduling, unpublishing** (Publora). There is no posting path, by design.
- **Author memory** (voice profile, story bank, gold posts, rubric). It stores personal detail.
  This skill's only source is the FACTS sheet.
- **Illustration generation.** The one image is a sanitized diagram from the dossier.
- **Founder angles and the 20-formula catalogue.** The nugget has one fixed shape.

## Re-vetting

To move the pin: read the files above at the new commit, re-check the licence, update the SHA
here, and bump brag-dossier's version.
