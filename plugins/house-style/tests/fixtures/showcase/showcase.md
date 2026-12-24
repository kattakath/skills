# House Style 2.12 Showcase

| | |
|---|---|
| **Prepared for** | Showcase Readers |
| **Date** | 2026-12-23 |
| **Status** | Showcase: every Google Doc rule of house-style 2.12.0, in one place |

## What This Doc Demonstrates

| Section | What it shows | `gdoc` rule it exercises |
|---|---|---|
| Title and details table | The H1 title and the label column | `heading_1` in `primary`; `details.fill` = `container` |
| Headings | H2 and H3, a wrapping heading | `heading_2` `primary` 16/500; `heading_3` `text` 12/500 |
| Body text | Emphasis, code, links | `body` Google Sans Text 10.5 at 1.18; links `primary`, underlined |
| Lists | Bullets, numbers, nesting | `bullet` 10.5 at 1.18, 3 pt below |
| Tables | Narrow, wide, aligned | `table_header` fill `container` D9DEE5; horizontal rules only |
| Code and diagrams | 78-column box drawing | `code` JetBrains Mono 9/400, line spacing 100 |
| Edge cases | Unicode, long words | Title Case (Gruber words, Chicago hyphens), the import's limits |

## Headings

### A Third-Level Heading Under a Second-Level One

Body text sits between headings. An H3 takes the `text` colour, not `primary`, so the eye reads it as part of the H2 above it.

### Another Third-Level Heading

A second H3 under the same H2, so the rhythm between sibling headings is visible.

### A Very Long Third-Level Heading That Keeps Going Well Past the Width of the Page So It Has to Wrap Onto a Second Line

The heading above wraps. Its line spacing is 115, tighter than body text at 118.

## Body Text

This paragraph runs long on purpose, so the body line spacing of 118 can be judged against real wrapping text. Google Sans Text is the optical-size cut of Google Sans made for running text at small sizes, and Material 3 sets Body M at 14 px on a 20 px line, a ratio of about 1.43; Docs' "single" line is already about 1.21 em, so 118 lands near that pitch on paper.

Emphasis comes in **bold**, in *italic* and in ***bold italic***. Code inside a sentence reads like `doc_style.py --check`. A link reads like [the house-style plugin](https://github.com/kattakath/skills/tree/main/plugins/house-style), and **[a bold link](https://github.com/kattakath/skills)** keeps its weight. A bare autolink stays a link: <https://www.example.com/a/bare/autolink>.

A second paragraph follows, so the 8 pt gap below each body paragraph shows. It mixes *italic with `code` inside it* and **bold with a [link](https://example.com) inside it**.

## Lists

### Bullets, Nested

- A first-level bullet that is long enough to wrap onto a second line, so the hanging indent of the wrapped text can be checked against the bullet glyph.
- A bullet with a [link inside it](https://example.com) and `inline code`.
  - A second-level bullet.
    - A third-level bullet, the deepest this Doc goes.
  - Back to the second level.
- Back to the first level.

### Numbered, With Bullets Inside

1. Prepare the Markdown with `doc_md.py --prepare`.
2. Create the Doc with `drive_create_file`, which imports it natively.
   - The import is native: never a .docx.
   - The title comes from the first line.
3. Style it with one `doc_style.py` batch.
   1. A nested numbered step.
   2. Another nested numbered step, long enough to wrap so the numbered hanging indent shows on the second line as well.
4. Check it with `doc_style.py --check`.

### Checklist

- [ ] An open task
- [x] A done task
- [ ] An open task with **bold** and a [link](https://example.com)

## Tables

### A Narrow Two-Column Table

| Role | Hex |
|---|---|
| Primary | `0B57D0` |
| Container | `D9DEE5` |
| Border | `C4C7C5` |
| Text | `1F1F1F` |

### A Wide Seven-Column Table

| Rule | Role | Font | Size | Weight | Line | Note |
|---|---|---|---:|---:|---:|---|
| Title | `primary` | Google Sans | 26 | 400 | 115 | The one H1; the Doc's title is its text, nothing added |
| Section | `primary` | Google Sans | 16 | 500 | 115 | H2: 18 pt above, 6 pt below |
| Subsection | `text` | Google Sans | 12 | 500 | 115 | H3: 14 pt above, 4 pt below |
| Body | `text` | Google Sans Text | 10.5 | 400 | 118 | Prose, bullets and numbered lists |
| Table | `text` | Google Sans Text | 9 | 400 | 115 | Header row bold on the `container` fill |
| Code | `text` | JetBrains Mono | 9 | 400 | 100 | 78 columns fit the page at 9 pt |
| Empty | | | | | | A row with empty cells |

### Cells With Formatting

| Kind | Example |
|---|---|
| Bold | **bold in a cell** |
| Code | `code in a cell` |
| Link | [a link in a cell](https://example.com) |
| Bold link | **[a bold link in a cell](https://example.com)** |

## Code and Diagrams

### A Diagram at the Full 78 Columns

```text
┌──────────────────────────────────────────┐ ┌───────────────────────────────┐
│style.json: the one source of every value.├►│doc_style.py builds a Doc batch│
└─────────────────────┬────────────────────┘ └───────────────────────────────┘
                      │
                      │
                      │                      ┌───────────────────────────────┐
                      └─────────────────────►│ the typst theme builds the PDF│
                                             └───────────────────────────────┘
```

### A Flow From `mermaid-ascii`

```text
┌────────────────────────────────────────────────┐
│          Markdown source (report.md)           │
└────────────────────────┬───────────────────────┘
                         │
                         ▼
┌────────────────────────────────────────────────┐
│  doc_md.py --prepare: Title Case, lint, gate   │
└────────────────────────┬───────────────────────┘
                         │
                         ▼
┌────────────────────────────────────────────────┐
│  drive_create_file: native Google Doc import   │
└────────────────────────┬───────────────────────┘
                         │
                         ▼
┌────────────────────────────────────────────────┐
│     docs_read_doc: the imported structure      │
└────────────────────────┬───────────────────────┘
                         │
                         ▼
┌────────────────────────────────────────────────┐
│   doc_style.py: one batchUpdate, M3 profile    │
└────────────────────────┬───────────────────────┘
                         │
                         ▼
┌────────────────────────────────────────────────┐
│doc_style.py --check: PASS or a list of problems│
└────────────────────────────────────────────────┘
```

### The 78-Column Ruler

```text
         1         2         3         4         5         6         7
123456789012345678901234567890123456789012345678901234567890123456789012345678
```

### Bash

```bash
python3 -I scripts/doc_md.py --prepare report.md
python3 -I scripts/doc_style.py read.json > batch.json
python3 -I scripts/doc_style.py --check read.json
```

### JSON

```json
{"table": {"border": {"color": "border", "width": 0.75},
           "vertical_rules": false},
 "details": {"fill": "container"}}
```

### Python

```python
def side_width(side):
    if side in VERTICAL and not G["table"].get("vertical_rules", True):
        return 0
    return G["table"]["border"]["width"]
```

## Quotes, Rules and Notes

> A blockquote: Docs' Markdown import decides how it looks, and house-style styles it as body text.

A horizontal rule follows.

---

A sentence with a footnote.[^1]

[^1]: The footnote text, if the import supports footnotes.

## Edge Cases

### title case on `mermaid-ascii`, iOS, JSON, example.com, v2.12 and a long-term step-by-step plan

The heading above was written in lower case and prepared by `doc_md.py`. The code span, the mixed-case and ALL-CAPS words, the dotted and numbered words keep their case; the hyphenated compounds take Chicago's capitals.

### Characters and Long Words


- Accents and symbols: café, über, señor, naïve, Ærø.
- Emoji: 🎨 📄 ✅
- Arrows: → ← ↑ ↓ ⇒
- A placeholder in brackets: [placeholder]
- The longest unbroken word: Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft
- The longest unbroken URL: <https://www.example.com/a/very/long/path/that/never/breaks/because/it/has/no/spaces/anywhere/in/it/at/all?query=string&and=more>

End of the showcase.
