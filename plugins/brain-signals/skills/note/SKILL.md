---
name: note
description: Turn a source (a Markdown note, a session report, a PR) into one memorable, stepped explainer page, published as a private claude.ai artifact, by running a team of 8 roles that each own a gate a script runs. Use when the user says "/note", "make a memorable note of this", "turn this into a visual explainer", "a page to revisit", "remember this for an interview", or asks for a stepped diagram page like an earlier one they liked. Not for a terminal answer (/explain, /map) or a Google Doc or PDF (house-style).
argument-hint: "[source: file path, PR, or 'this session']"
---

# /note: one fixed shell, a new skin per note, a gate per role

**Verdict:** every note keeps the same shell (`assets/note-shell.html`) and gets its own skin.
A causal story carries the content, optional self-testing makes it stick, and a script gate
checks every role's output. Nothing ships on a role's own say-so.

- **The shell is fixed:** a takeaway-sentence H1, a "Whole picture" step 0, numbered steps
  that light some SVG groups and dim the rest to .15 while no coordinate moves, a live "now"
  panel, an evidence table with every cell linked, Inter 16px/1.55, 44px targets, light and
  dark modes, reduced motion, ← → and 0-9 keys.
- **The skin rotates:** palette, heading face, diagram form, motif, story frame. A ledger
  stops repeats, and every accent colour stands for one concept.
- **Why the split** (sources in `references/evidence.md`): signalling helps even expert
  readers, whole-map-first protects them, and distinctiveness needs a stable base. That a
  distinct look per NOTE improves recall is **a judgement call, untested**; see the weakest
  assumption below.

## The gate script

Every gate is `node scripts/note-gate.js <gate> <files>`: exit 0 is PASS, exit 1 prints one
`- ` line per problem. **Dispatch each role by its namespaced name** (`brain-signals:note-planner`
and so on): a bare name resolves to no agent and silently runs general-purpose. The agents write it as `<skill>/scripts/...`: **give each agent this
skill's absolute directory as `<skill>`, and one run directory for all the JSON files.** CI runs every gate on a synthetic fixture
(`tests/note-gate.test.js`).

| # | Role (agent) | Writes | Gate |
|---|---|---|---|
| 1 | Story & Form Planner (`brain-signals:note-planner`) | `note-spec.json` | `spec`: 0 or 5-9 steps, ≤ 4 chunks each, a because/so link naming the next step, lit groups in the cast, a sentence H1, breaks on every metaphor, a url on every evidence row, a `kind` on every open item (inferred, judgement, unknown, todo) |
| 2 | Style-Ledger Art Director (`brain-signals:note-art-director`) | `skin.json`, then a ledger row | `ledger`: 3 of 5 axes differ from each of the last 6 notes, no orphan colour, a label/dash/glyph per colour, contrast ≥ 4.5:1 in both modes; with the page, the drift check |
| 3 | Retrieval Coach (`brain-signals:note-retrieval-coach`) | `hooks.json`, 3 Tasks | `hooks`: a skippable predict prompt, 3-5 cards tied to a step's lit groups with answers in the note, 3 revisits |
| 4 | Builder (`brain-signals:note-builder`) | the page, published | `dom` on the probe: every spec source url linked, step 0 dims nothing, each step lights ≥ 1, boxes never move, keys reach every step, reduced motion, no autoplay, 0 console errors |
| 5 | Rendered-Defect Critic (`brain-signals:note-critic`) | a defect list, never edits | `render` on the probe at 375 and 1240 px, light and dark: contrast, line-height ≥ 1.5, no italic/underlined/serif body, no dyslexia font, no text over images, no overflow, no label collisions, SVG labels ≥ 12 px as rendered, the map on the first screen at load (60% of it, or of the screen, at 1240; its top in the upper three quarters at 375), every lit part in view (map scroll and page fold) on every step and every jump between steps, lit/dim ≥ 4 |
| 6 | Cold Reader & Claim Checker (`brain-signals:note-cold-reader`) | the sealed quiz, then `cold-read.json` | `quiz`: ≥ 7/8 answered from the page alone, every evidence cell linked, 0 claims beyond their source, 0 undefined terms a quiz answer needs, no banned rationale, illustrative steps tagged |
| 7 | Memory Peg (`brain-signals:note-memory-peg`) | `peg.json` | `peg`: ≥ 4 mapped parts tied to cast groups, ≥ 1 break, a plain spoken version |
| 8 | Interview Cut (`brain-signals:note-interview-cut`) | `cut.json` | `cut`: a one-sentence verdict, exactly 3 points, a proof-story slot each, drills mapped to steps, plain |

Roles 7 and 8 are **operator additions**: the design research behind roles 1-6 has no
evidence row for them (`references/evidence.md` § Operator additions).

## Flow

0. **Intake:** `/note <source>`. The Cold Reader writes the sealed quiz and claim list from
   the SOURCE, in parallel with step 1. No other role sees the quiz.
1. **Planner** writes `note-spec.json`. Gate `spec`.
2. In parallel, each needing the spec:
   - a. **Art Director** reads the ledger, picks the skin. Gate `ledger`.
   - b. **Retrieval Coach** drafts the predict prompt and cards. Gate `hooks`.
   - c. **Memory Peg** pegs the hardest concept. Gate `peg`. Its peg becomes the note's
     HARD CONCEPT metaphor map, every accent tied to a cast concept, so it is no ornament.
   - d. **Interview Cut** writes the lid. Gate `cut`.
3. **Builder:** `note-gate.js fill note-spec.json skin.json map.svg hooks.json peg.json cut.json > page.html`,
   publishes it as a private artifact, runs `assets/note-probe.js`. Gate `dom probe.json note-spec.json`
   (every spec source url linked).
4. In parallel: the **Critic** (gate `render`), the **Cold Reader** (gate `quiz`), and the
   **Planner** re-reading the causal chain on the page.
5. **Fix loop:** a failure goes only to the role that owns it. A quiz failure names it: route by the `[owner: …]` on its line, never by guess. At most 2 rounds, then the
   failures go to the reader as click-to-select options. A passing page ships unchanged.
6. **Art Director:** `ledger skin.json ledger.json page.html note-spec.json row.json` (drift and the
   row it will append), then appends the row (`note-art-director.md` § the ledger).
7. **Retrieval Coach** creates the revisits at about 1 day, 1 week and 1 month as Google
   Tasks through the Kattakath Workspace connector, each linking the artifact.
8. **The reader** (a human step, not a role) votes keep or retire on the look. The vote
   goes to the ledger and outranks any style rule. No model scores taste.

## Formats: the question type picks one

| Question | Format |
|---|---|
| how (a process) | click-through causal stepper, whole picture first, 5-9 steps |
| where (boundaries, data flow) | zone map you walk; blocked routes in the danger accent with a ✗ glyph |
| when (history, rollout) | timeline with eras as bands and a "you are here" marker |
| compare | two cases side by side, the same steps lit, the rule in bold under them |
| who / what | cast gallery: a card per component with swatch, role and one-line job |
| how much | small multiples, each cell linked and marked measured or illustrative |
| hard concept | metaphor map: mapping table, "where it breaks", a second metaphor that breaks elsewhere |
| status | evidence ledger: measured, fixed, in progress, open, every cell linked |
| simple | one static annotated map, 0 steps |

Any format may carry the collapsed add-ons: predict first, recall cards, interview cut.

## Per-person data lives outside the repo

One file, `$XDG_CONFIG_HOME/brain-signals/config.json` (default `~/.config/...`), holds what
differs per reader; the repo holds none of it:

```json
{"note": {"tone": "plain", "ledger_sheet": "<sheet id>", "tasks_list": "<task list id>"}}
```

- **`tone`**, the Memory Peg dial: `plain` | `playful` | `cheeky`. Cheeky means adult
  innuendo and wordplay, never graphic. `note-gate.js tone` prints the value in force; it
  falls back to `plain` when the file, the key or the value is missing or unknown. **The
  spoken peg and the interview cut are always plain**, and their gates fail otherwise.
- **The ledger** is a Google Sheet (columns: note, date, palette, heading, form, motif,
  frame, vote, recall, url, topic), read and appended through the Kattakath Workspace
  connector, and passed to the gate as JSON `{"rows": [...]}`. No ledger yet: the gate passes
  on an empty one. **It is also the one index of notes:** `url` is the artifact link that
  reopens a note, and `topic` a short tag to find it by (question type plus subject, e.g.
  `how: agent sandbox`). The `ledger` gate fails an appended row with no artifact url.
- **Revisits** go to the configured Google Tasks list.

## Weakest assumption

**A distinct look per NOTE improving recall of that note is untested.** The evidence covers
list items and modest context cues (d = .28); a standout page in a library is inference, and
no study used ADHD or dyslexic adults. To settle it: alternate rotated and uniform skins over
10 notes of matched topics, score the recall cards at 1 week and 1 month, and log the votes
next to them. If there is no gap, keep the shell, signalling, steps and cards, and relax the
anti-repeat rule.

## Never

- Claim "visual learner", dopamine or photographic memory as a reason (the `quiz` gate fails
  them): `references/evidence.md` § Myths.
- Let a model score taste; let the Critic restyle; let a story step run without its evidence.
- Put a personal fact, a ledger row, a real peg or a proof story in this repo.
