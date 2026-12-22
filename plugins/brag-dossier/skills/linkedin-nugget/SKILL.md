---
name: linkedin-nugget
description: This skill should be used to turn a brag-dossier FACTS sheet (and its dossier) into a short LinkedIn post draft, a "nugget" — "write a LinkedIn post from this dossier", "make a LinkedIn nugget", "draft a LinkedIn post about this discovery", "turn the FACTS into a post", "LinkedIn version of the brag doc". Produces a 700-1,000 character post with a ≤140-character hook, three arrow lines, the trap, the rule, the limit and one honest miss, every line traced to a FACTS entry and checked by script, delivered as a native Google Doc for the operator to post by hand. There is no posting tool. Not for essays, carousels, polls or link-only posts.
---

# LinkedIn nugget — one fact-checked idea, posted by a human

A brag-dossier is the long form. A nugget is **one idea** from it, short enough to read on a
phone, with every line traced to the FACTS sheet. The skill drafts it, a script checks the
format, a fact-checker checks the claims, and the draft lands in a native Google Doc. **The
operator posts it by hand. This skill has no posting tool, and never gets one.**

```
┌────────┐   ┌──────────┐   ┌────────┐   ┌──────────┐   ┌─────────┐   ┌──────────┐
│ FACTS  │-->│ 2-3 hooks│-->│ draft  │-->│ script + │-->│  Doc    │-->│ operator │
│ sheet  │   │ op picks │   │ to tmpl│   │ verifier │   │ (house) │   │ posts it │
└────────┘   └──────────┘   └────────┘   └──────────┘   └─────────┘   └──────────┘
```

The format, the evidence for every rule, and the rejected formats are in
`references/format-evidence.md`. The hook and approval patterns are adapted from
sergebulaev/linkedin-skills (MIT) at a pinned commit: `references/upstream.md`.

## 1. Input — a FACTS sheet, never memory

- **The only source is a brag-dossier FACTS sheet** (`../brag-dossier/assets/FACTS.template.md`):
  tagged `[measured]` / `[source]` / `[inferred]`, with lettered sections (A–F) and numbered
  entries (B3, F2). A dossier, if one exists, supplies framing, never new facts.
- **No FACTS sheet yet?** Run brag-dossier § 2 first. A hand-written list of facts is a lead:
  re-verify each item against the commit, PR or file it cites, then write it into FACTS.
- **FACTS is personal data.** It lives where the operator keeps documents (a native Google Doc),
  never in a repo.

## 2. Hooks — 2-3 ideas, the operator picks

1. Pick 2-3 **different ideas** from FACTS (a different fact, rule or number each, not three
   wordings of one). Write one hook per idea and name its anchor.
2. Hook rules: **≤ 140 characters** (the mobile fold), a statement or a number, **never a
   question**, never "Here's what/how".
3. Check them: write one per line to a file, then
   `python3 -I scripts/nugget_check.py --hooks hooks.txt`. A FAIL means a hook is too long, is a
   question, or two hooks are one idea twice.
4. Ask the operator to pick with AskUserQuestion: one option per hook, with its anchor.

## 3. Draft — fill the template

Copy `assets/nugget.template.md`. The Post Text has a fixed shape:

| Part | Rule |
|---|---|
| Hook | The picked hook |
| Setup | One line. A second short line before it is fine |
| `→` × 3 | Exactly three consecutive arrow lines: the post's one triple, each a concrete FACTS item |
| The trap | Starts "The trap:", the tempting wrong move |
| The rule | One sentence containing the word "rule" |
| The limit | Starts "The limit:", what the rule does not cover |
| Honest miss | Contains "honest miss", a real failure from FACTS, kept abstract |
| Credit (optional) | The last line: "Built on (project) by (author) (licence): (link)". The only place a link may go |

Writing rules:

- **700–1,000 characters** for the whole Post Text, counting newlines, the credit line and the
  hashtags.
- **Hashtags (0–3) go on the "Hashtags:" line under Before Posting**, never in Post Text. A line
  starting "#Word" reads as a heading on the Doc route. The operator appends them when posting.
- **At most 2 technical terms**, each said in plain words, declared under Before Posting. Every
  other technical word is rephrased (the script warns on likely ones).
- **No error codes, paths, emails, org names or owner names** in the post. They go in the Fact
  Trace or in Left Out on Purpose. The credit line names only the upstream author and project.
- **No invented content.** A line that needs an opinion or detail FACTS doesn't hold is cut, or
  the operator supplies it. `[inferred]` stays hedged. A quote is word for word from FACTS.
- **One contrast, no reveal bridges** ("The result?", "Plot twist:").
- **A state that can change** ("the fix is in progress") gets a Before Posting line saying when
  to re-check it.

## 4. Check — the script, then a fact-checker

1. `python3 -I scripts/nugget_check.py nugget.md --facts FACTS.md`. Fix until there are **0 FAIL**
   lines. Rephrase each WARN in plain words, or keep it and list it on the "Jargon kept on
   purpose" line under Before Posting, so the operator sees every one.
2. **Adversarial trace check** (one subagent, adapted from brag-dossier's verify stage): "Assume
   this post contains errors. For every Post Text line, read the FACTS entry its Fact Trace row
   names and the record that entry cites (`gh` for commits and PRs, the file for code). Fix or
   cut any line the record does not support, including overstated `[inferred]` items. Return
   the corrections and the removals."
3. Re-run the script after the fixes.

## 5. Image — at most one, sanitized

Only a diagram from the dossier, redrawn with **no repo, path, owner or org names**. Describe
it under Before Posting. The operator attaches it by hand.

## 6. The Doc — the approval card

Create a **native Google Doc** by house-style's Doc route: `house-style` SKILL.md § 2a, the one
home of that route (prepare → create → style → check). Title: `LinkedIn Nugget: <topic>`.
That section carries the operator's settled Google rule. A hand-off to a subagent that touches
Google quotes it from there in full.

Send the operator the Doc link. **Nothing is posted.** Approval means the operator posts it
themselves.

## Pitfalls

- **Rebuilding FACTS from an old nugget's Fact Trace is circular.** Go back to the records.
- **Facts go stale between drafting and posting.** A fix lands; a count changes. Date the draft,
  and list the lines that depend on a changing state under Before Posting.
- **The jargon word list is generic.** It warns and never fails; only the declared count can fail.
