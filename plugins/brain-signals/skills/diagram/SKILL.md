---
name: diagram
description: Render a mermaid diagram as real ASCII boxes and check it fits where it goes (terminal, Google Doc or PDF). Use when the user wants a rendered diagram of an architecture, flow, or state, or before putting a diagram in a Doc or PDF.
allowed-tools: Bash(printf:*), Bash(mermaid-ascii:*), Bash(node:*)
---
Author a mermaid diagram for: $ARGUMENTS.
Use graph/flowchart only. Keep it small; split if large.

## Render and check with ONE command

The spec is `diagram-spec.json` next to this file, the fleet's one source for the flags, the
glyph set and each surface's width. `scripts/diagram.js` enforces it:

    printf 'graph TD\n  A["Start"] --> B["Process"] --> C["End"]\n' | node scripts/diagram.js --surface terminal

| Surface | Max columns | Evidence (in the spec) |
|---|---|---|
| `terminal` | 80 | the output style's budget |
| `doc` | 78 | a Google Doc code block fits 82 (measured 2026-12-22), minus a 4-column margin |
| `pdf` | 97 | house-style's Typst page: 468 pt / 4.8 pt per JetBrains Mono column (measured) |

- **Exit 0**: stdout is the diagram, trailing spaces trimmed. Show it as is.
- **Exit 1**: stderr lists every failure, then the rendering. Fix the SOURCE and rerun:
  - `width`: shorten labels, use `TD`, or split the diagram;
  - `glyph`: a character outside printable ASCII + the 17 measured glyphs;
  - `label ... not intact`: a line crosses a box. mermaid-ascii has a back-edge bug that
    breaks a label ("output" drawn as "outpu├", measured on `A-->B, A-->C, B-->D, C-->D,
    D-->A`). Reorder the edges, drop the back edge, or split. Borders and width can all pass
    while a label is corrupt, so this is the check a glance misses;
  - `source`: a dotted/thick edge, a 4+ node `LR`, or a line it cannot parse.
- **Exit 2**: usage, or mermaid-ascii missing or failing; nothing was checked.

## The gates behind it

- **Terminal:** this plugin's Stop hook (`scripts/diagram-gate.js`) blocks a reply whose
  diagram is over 80 columns or uses a glyph outside the set, fence or no fence. A diagram
  there is a run of glyph lines with a corner, so a `─│` table never counts. It CANNOT see a
  corrupted label: the reply no longer carries the source. Only this command checks that,
  so render every diagram through it.
- **Google Doc and PDF:** house-style refuses a Doc (its `drive_create_file` gate) or a PDF
  (`pdf.py`) whose fences break the `doc` or `pdf` row of the spec.

## What the command fixes for you

- Flags `-p 0 -x 1 -y 2`, i.e. `mermaid-ascii -p 0 -x 1 -y 2`: `-p 0` no border padding,
  `-x 1` minimal horizontal gap, `-y 2` the MINIMUM that still leaves an arrow stem (`-y 1`
  collapses `│▼` to a bare `▼`). The unflagged default wastes ~2x the lines and ~3x the width.
- **NEVER `-a`/`--ascii`**: it downgrades the box glyphs (`┌───┐ │ ▼`) to `+---+ | v`.
- `graph TD` is the DEFAULT. `LR` only for 2-3 nodes; a 4+ node `LR` chain is too wide.
- Plain `-->` only. Dotted/thick edges (`-.->`, `==>`) do NOT render: mermaid-ascii turns the
  whole line into a literal node label.

Without node, measure by hand, hard budget <=80 cols ("looks fine" is not a check):

    ... | mermaid-ascii -p 0 -x 1 -y 2 | LC_ALL=C.UTF-8 wc -mL    # LAST number = columns

Keep `LC_ALL=C.UTF-8` and `-m`: without a UTF-8 locale GNU `wc -L` undercounts box glyphs,
and BSD (macOS) `wc -L` counts **bytes** unless `-m` is given — a 10-column diagram reports
30. The hand check sees width only, not a corrupted label.

## Content

- Every node and edge must be something you VERIFIED. A plausible but unverified diagram is
  worse than no diagram.
- Show ONLY the rendered output in your reply — never the raw mermaid source.
- Label checks are by text: a one-letter label proves little, so give nodes real labels.
