# brain-signals

An answer-shape kit: verdict first, then layered detail, easy to scan, with real ASCII diagrams.

| Component | What it does |
|---|---|
| Output style `brain-signals:Brain Signals` | The shape itself. Select it with `/config`, or with `"outputStyle": "brain-signals:Brain Signals"` in settings. |
| `/explain`, `/compare`, `/map`, `/zoom`, `/why`, `/tldr`, `/diagram` | The same shape, one command per kind of question. |
| `skills/diagram/diagram-spec.json` + `scripts/diagram.js` | **The fleet's one diagram spec** (mermaid-ascii flags, the 17 measured glyphs, max columns per surface: terminal 80, Google Doc 78, PDF 97) and the command that renders with it and fails on width, a glyph outside the set, or a **corrupted label**. house-style's Doc gate reads its limits from this file at run time. |
| `cartographer` agent | A read-only architecture explainer that draws ASCII diagrams. |
| `/note` + 8 `note-*` agents | Turns a source into one stepped explainer page (a private claude.ai artifact) that a reader can remember: a fixed shell (`skills/note/assets/note-shell.html`) with a new skin per note, tracked in a style ledger. Each role owns a gate in `skills/note/scripts/note-gate.js` (spec, ledger, hooks, peg, cut, dom, render, quiz). Evidence and rejected designs: `skills/note/references/evidence.md`. |
| `/task` | Goal-locked execution: an approved contract, a frozen todo list, and a parking lot for anything off-plan. |
| Stop hook `stop-limbo` | Catches a turn that ends in limbo: **blocks** a decision left open in prose until it becomes AskUserQuestion options; **logs** silent waits. |
| `decision-reminder` (UserPromptSubmit, SessionStart `compact`) | One line per turn, read from the rule's home in `~/.claude/CLAUDE.md`, that decisions are click-to-select. |
| Stop hook `diagram-gate` | **Blocks** a reply whose diagram does not fit the terminal: wider than the spec's 80 columns, or a glyph outside the set. A diagram is a run of lines with box or arrow glyphs that holds a corner (`┌┐└┘` and kin), so a `─│` table and prose arrows never count. It cannot see a corrupted label (that needs the source: use `diagram.js`). Never blocks twice in a row (`stop_hook_active`); fails open. Kill switch `BRAIN_SIGNALS_DIAGRAM_GATE=0`. |
| `ask-shape` (PreToolUse `AskUserQuestion`) | Warns when a question has fewer than 2 options or no `(Recommended)` option first. |

`/diagram` and `cartographer` render with the [`mermaid-ascii`](https://github.com/AlexanderGrooff/mermaid-ascii) CLI, which you need on `PATH`. It is not bundled: a plugin `bin/` directory would stop claude.ai and Cowork installing this plugin. If it is missing, a SessionStart hook says so once (with install options) and tells Claude to hand-draw diagrams instead.

**Node.js on `PATH`.** Every hook (`stop-limbo`, `decision-reminder`, `ask-shape`, the mermaid-ascii hint) runs with `node`, and the Claude Code CLI is a native binary that does not ship one. Without it they cannot start; the output style, commands and agent still work. The superhook plugin, if installed, says so at session start. The hook scripts import nothing at run time. CI type-checks them (`tsc --checkJs`, `tsconfig.hooks.json` at the repo root) against the hook input and output types in Anthropic's `@anthropic-ai/claude-agent-sdk`; those types exist only in JSDoc comments.

The style's rules are accessibility rules backed by published standards and measured effect sizes, not taste: [answer-shape evidence](https://github.com/kattakath/nix-config/blob/main/docs/answer-shape-evidence.md).

### /note: what is measured and what is not

- **Gates run in CI** on a synthetic fixture (a DNS lookup): `node --test plugins/brain-signals/tests/note-gate.test.js`.
- **Proved end to end on one real note** (2026-12-23): spec to private artifact, all 4 probes (375 and 1240 px, light and dark), a cold read by a fresh subagent, the ledger row and 3 revisit Tasks. What the fixture never showed, and the run fixed:

  | Found | Where | Fix |
  |---|---|---|
  | Evidence table 40 px wider than a 375 px screen (long API names) | shell | `overflow-wrap:anywhere` on cells |
  | Phone labels about 8 px | shell + probe | map scrolls at 720 px; `render` fails labels under 12 px |
  | A lit part scrolled out of the map's view | shell + probe | `show()` scrolls to the lit parts; `render` counts any left out |
  | No `claude:search` meta, which the artifact server asks of every page | shell | a sixth slot, filled from the spec |
  | 12 undefined terms; 2 claims beyond their source | content | Planner rules: define on first use, claim no more than the source |
  | The peg read as fact | shell | tagged illustrative |
  | A lit part below the page fold (a tall map at 1240x900; second pilot note) | shell + probe | `show()` scrolls the page the least that shows the lit parts; `render` fails a lit part past the fold, and a lit span taller than the screen |
  | A judgement call in the open list passed as a finding (second pilot note) | `spec` gate | every open item has a kind: inferred, judgement, unknown or todo, shown as a tag; the Cold Reader checks the open list too |
  | A jump between steps left a lit part below the fold at 375 px (8 of 64 jumps; third pilot note) | shell + probe | `show()` swaps the caption before it measures, since the caption's height moves the map; the probe tries every jump; the caption's top and the lit parts show together when they fit |
  | A second source on an evidence row never reached the page (fourth pilot note) | shell + `dom` gate | rows take `also: [{source, url}]`, all linked; `dom probe.json note-spec.json` fails a spec url the page does not link |
  | The map started below the fold on load at 375 (a real note: a tall header above it) | probe + `render` | the probe measures the map at load; render fails it off the first screen |
  | A cold-read failure went to the wrong role | `quiz` gate | each failure carries an `owner`; the gate prints it on every line |
  | Advisory terms had no home | shell | an optional `terms` glossary, collapsed |
  | The undefined-term count never converged (12, 4, 7 on 3 fresh reads) | `quiz` gate | a claim beyond its source fails; a term fails only if a quiz answer needs it (operator's choice) |

- **The fixture's first live run** caught a shell bug no unit test could: a key event targeted at `window` has no `closest()`, so the key handler threw on every key.
- **Agents installed mid-session do not dispatch** until `/reload-plugins` (or a restart) loads them: the run played the 8 roles in the main session, with a fresh subagent as the cold reader. After a reload all 8 `brain-signals:note-*` agents were listed.
- **Per-reader data never enters the repo:** the tone dial, the ledger sheet id and the Tasks list id live in `$XDG_CONFIG_HOME/brain-signals/config.json`; the ledger itself is a Google Sheet.
- **Untested:** whether a distinct look per note improves recall (the skill's weakest assumption, with the trial that would settle it).

### Two traps the files guard against

- **Diagram width.** Measure with `LC_ALL=C.UTF-8 wc -mL` (the last number is the width). Measured 2026-11-07 on a 10-column diagram: BSD (macOS) `wc -L` reports **30**, because it counts bytes. GNU `wc -L` reports **9** without a UTF-8 locale.
- **Label corruption.** mermaid-ascii can draw a back edge THROUGH a box: on `A-->B, A-->C,
  B-->D, C-->D, D-->A` the label "output" came out as "outpu├" (measured 2026-12-22), while
  every border closed and the width passed. `diagram.js` requires every label intact.
- **Plugin agent names.** `/map` forks into `cartographer`, which this plugin registers as `brain-signals:cartographer`. With a bare `agent: cartographer`, the 1.1.2 skill ran on `general-purpose` instead, and nothing reported an error.

`tests/shape-cases.sh` pins both traps. It also pins the frontmatter keys Claude Code honours, which matters because it ignores an unknown key silently.

## `decision-reminder` and `ask-shape`

| Hook | Event | Output | Off switch |
|---|---|---|---|
| `decision-reminder.js` | UserPromptSubmit; SessionStart `compact` | `additionalContext`: `decision-reminder: <line>` | `BRAIN_SIGNALS_DECISION_REMINDER=0` |
| `ask-shape.js` | PreToolUse, matcher `AskUserQuestion` | `additionalContext` advice, no permission decision | `BRAIN_SIGNALS_ASK_SHAPE=0` (or `=deny` to refuse an out-of-shape question) |

- **Why a reminder as well as the block:** `CLAUDE.md` is not enforced configuration, and Claude Code's built-in AskUserQuestion prompt tells the model to "reserve" the tool. The reminder puts the operator's override in front of the model before it writes. UserPromptSubmit also fires on peer, cron and relayed turns; `compact` re-injects it after a compaction.
- **Its text is not in this plugin.** It is the first non-empty line after a `<!-- decision-reminder -->` marker in `~/.claude/CLAUDE.md`, the rule's one home. No marker, no file, or any error: no output (fail open). About 60 tokens a turn; capped at 600 characters.
- **ask-shape warns first.** Switch it to `deny` once the warn count shows the rule holds.

## The `stop-limbo` Stop hook

It fixes one problem: a reply ends and you cannot tell if Claude is waiting on something or waiting on you.

| Case | Fires when |
|---|---|
| `open-decision` | The reply hands a decision back as prose, and no `AskUserQuestion` call came after it. In the last 700 characters: a line ending in `?` (headings and `>` quotes excepted), a prose offer ("want me to", "let me know", "I can also", "if you want", "happy to"), "your call" / "up to you" / "please confirm", an options list, or a Follow-ups / Still open list. A lone FYI `Next:` line is allowed. Widened from 1.x's `open-question` (last paragraph only) on 2026-12-21. |
| `silent-wait` | Background work is still running and the reply never says it is waiting ("waiting", "watch", "background", "I'll report", "resume", "notified", "still working", "in progress", `⏳`…). |

**Not counted as in flight:** teammates, a `paused` task (nothing is moving), and a deliberate daemon whose description carries `[daemon]` (an SSM tunnel, a log tail). Launch a session-long background loop with `[daemon]` in its description, or every reply that does not mention it warns.

### What it reads

- **`last_assistant_message`** and **`background_tasks`** from the Stop hook input ([hooks reference](https://code.claude.com/docs/en/hooks), "Stop input"). Verified on Claude Code 2.1.300.
- **The transcript's last 1 MiB**, only to see whether `AskUserQuestion` followed the text. It is also the fallback on a CLI that does not send those two fields.
- In the fallback, a background launch counts as running until a `<task-notification>` reports it terminal or `TaskStop` stops it. A launch older than the 1 MiB window is not seen.

### What each case does

| Case | Output | Effect |
|---|---|---|
| `open-decision` | `{"decision": "block", "reason": "…"}` | The turn continues. The model reads the reason and re-asks with `AskUserQuestion` options, or ends on a statement. |
| `silent-wait` | none: one log line | Nothing on screen since 1.6.0. It sent 717 warnings in five weeks for almost no value; the log keeps it countable. |

- **Why only `open-decision` blocks:** the prose rule ("never end on an open question") had already failed, and a `systemMessage` reaches only the user. `silent-wait` fired far too often (717 times by 2026-12-21) to cost a turn each, or even a line on screen.
- **It never blocks twice in a row.** A turn a Stop hook already continued arrives with `stop_hook_active: true`, and the hook then stays silent.
- **Kill switch:** `BRAIN_SIGNALS_STOP_LIMBO_BLOCK=0` turns `open-decision` into a warning.
- **It fails open.** Bad input, or a transcript it cannot read, means no output and exit 0. An unreadable transcript hides the `AskUserQuestion` check, so it never blocks on a guess.

### Reading the log

Each case appends one JSON line to `stop-limbo.jsonl`, with `ts`, `case` and `session_id`. A `silent-wait` line also lists the `tasks` it counted (type, status, the first 80 characters of the description), so a false positive can be traced to its cause. No reply text is logged. The file is in `$CLAUDE_PLUGIN_DATA`, falling back to `$XDG_STATE_HOME/brain-signals/` and then `~/.local/state/brain-signals/`.

```bash
f="${CLAUDE_PLUGIN_DATA:-${XDG_STATE_HOME:-$HOME/.local/state}/brain-signals}/stop-limbo.jsonl"
jq -r .case "$f" | sort | uniq -c    # warnings per case
```

### Measuring it: `scripts/hook-cost.js`

The one instrument behind every before/after claim about these hooks. It reads the `N` largest recent transcripts (plus their subagents) and reports two things:

| Mode | What it counts |
|---|---|
| **observed** (always) | Hook `attachment` records: firings, characters sent to the model, characters shown only to the user, blocks, and `durationMs` p50/p90 per event. Per tool call: how many hook processes started, and the slowest one. |
| **replay** (`--replay-decisions`, `--replay-hook FILE`) | The corpus's recorded inputs run through the code **at this checkout**: every turn's final reply through both detectors in `limbo-detect.js`, or every Bash call through a PostToolUse hook in a scratch `TMPDIR`. Run it on the old and the new ref to see the change. |

```bash
st=~/.local/state/brain-signals/hook-cost
node scripts/hook-cost.js --top 20 --days 30 --save-corpus "$st/corpus.json" --replay-decisions   # baseline
node scripts/hook-cost.js --corpus "$st/corpus.json" --replay-decisions --samples 20             # after, same corpus
```

`--save-corpus` freezes the file list and a cutoff time, so a transcript that keeps growing cannot move the baseline. Reports hold counts only; reply text prints only with `--samples`, to stdout, for hand-checking. `limbo-detect.js` is the detectors' one home: the Stop hook and the instrument both require it.

### Block mode: the check behind it

**The 2026-12-21 widening, replayed on a frozen corpus** (20 largest transcripts of 30 days, 2,537 turns, `hook-cost.js --replay-decisions`):

| Detector | Turns it would block | Rate |
|---|---|---|
| 1.x `open-question` (last paragraph) | 61 | 2.4% |
| First `open-decision` draft | 156 | 6.2% |
| 1.6.0 `open-decision` after the hand-check | 104 | 4.1% |

The draft's extra hits were hand-checked. Dropped as false positives: "Still open" lists (7 of 8 were status), `GO / NO-GO` (3 of 3 were "waiting for the reviewer's"), mid-clause "your call", "before I can land" / "I could read", and "please confirm with Touch ID". Each one is pinned by a quiet case in `tests/stop-limbo-cases.sh`.

Before `open-question` became a block (2026-12-04), its 8 logged hits were checked against their transcripts. 4 transcripts were gone. Of the other 4, all ended by asking for a typed reply: two plain offers ("say the word if…", "want any part in more depth?"), one request to approve a prompt, and one question relayed for the user to answer. The last two are the shapes a block now costs a turn on. Keep counting with the log above.

Measured 2026-11-07 by replaying 465 completed turns from 40 real sessions: `open-question` fired on 47 (10%). Most matched "say the word" (18) or "want me to" (20), the prose offers it targets.

**Known false-positive shapes:**
- A rhetorical `?` in a closing line.
- An offer phrase quoted in the last paragraph, such as a `>` blockquote.
- A long-lived background task, such as a `Monitor`, that every reply would otherwise have to mention. `background_tasks` also lists ambient watchers ([anthropics/claude-code#98816](https://github.com/anthropics/claude-code/issues/98816)).

**Fixed in 1.1.3, each pinned by a case:** a `?` inside inline code (`` `foo?` ``) no longer fires. A typographic `I’ll report` or "notification" now counts as a wait line. A question followed by a trailing `---` rule is no longer missed.

**Known misses:**
- A wait word used for another reason ("watch out", "a background note", "resume" as in a CV) silences `silent-wait`.
- Agent Teams teammates never count as background work: they live for the whole session.
- A reply that a blocking Stop hook forced (`stop_hook_active` is true) is never checked, even though it is the one you read.
