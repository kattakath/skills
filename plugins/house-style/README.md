# house-style

Builds a Google Doc or a PDF in one house style from Markdown. A Google Doc is created
**natively** through the Kattakath Workspace connector: Drive imports the Markdown, and **no
.docx is ever built or uploaded**. A PDF is a tagged PDF/UA-1 file set by a Typst theme that
reads the one style file.

## Why this exists

The style was first applied by hand, request by request, and the same faults kept coming back.
The findings that decided the design:

- **A font change through the Docs API silently erases bold** (2026-11-14), because bold is a
  weight and a font family set without one resets every run to 400.
- **The Docs API cannot insert a page-number or page-count field** (2026-11-14).
- **The Doc and the PDF had two themes** because each was styled separately. One `style.json`
  now feeds the PDF, and the Title Case rules in `common.py` feed both.
- **No .docx, ever** (operator ruling, 2026-11-28). 1.0.x built a Word file for Drive to
  convert. It is gone: a Doc is made natively from Markdown through Kattakath Workspace.

## What it ships

All under `skills/house-style/`:

| Path | Purpose |
|---|---|
| `SKILL.md` | When to use it, the steps for each output, what is fixed, the limits |
| `typst/local/house-style/1.0.0/` | A Typst package. `style.json` is **the style**: fonts, colours, the Material 3 type scale (`scale`) and spacing (`space`), in spec px so any renderer can read them; `base.typ` turns it into Typst tokens at 1px = 0.75pt; `document.typ` is the long-form layout |
| `fonts/` | Google Sans and JetBrains Mono static files, each with its `OFL.txt` |
| `scripts/common.py` | Loads the style and the identity config; Title Case |
| `scripts/doc_md.py` | Markdown → Title-Cased Markdown, sent as `textContent` (`text/markdown`) to `drive_create_file`; `--check` says whether a text is ready to import |
| `scripts/doc-gate.py` + `hooks/hooks.json` (plugin root) | A `PreToolUse` hook on `drive_create_file`: **denies** a `text/markdown` Doc that `doc_md.py --check` refuses, with the reasons; fails closed |
| `doc.markdownlint-cli2.jsonc` | The Doc's Markdown rules for `markdownlint-cli2`: diagram width, heading levels, fences |
| `scripts/pdf.py` | `Markdown -> PDF/UA-1` through pandoc and Typst; refuses first when a fence breaks the spec's `pdf` row (97 columns, the glyph set) |
| `scripts/font_probe.py` | Reads a PDF and reports which font drew each diagram character, and at what width |

The package is importable by any Typst document (`--package-path` at the `typst` folder), so a
layout kept elsewhere, such as a résumé theme, takes its fonts and tokens from here instead of
keeping a copy.

## Measured, not assumed

- **The native Doc route** (2026-11-28): `drive_create_file` with `textContent` +
  `contentMimeType: text/markdown` returned a `application/vnd.google-apps.document` owned by
  the Workspace account. Headings, both tables, a box-drawing diagram in a fenced block and a
  list came back intact in the Doc's own Markdown export.
- **A Doc's code block** (2026-12-22; a test Doc of column rulers and every glyph, exported as
  PDF and read with pdfminer):

  | Measure | Value |
  |---|---|
  | Font as imported | Roboto Mono, which has **no box glyphs**: on screen the fallback `─` is wider than a letter, so boxes break |
  | Font after `doc_style.py` | **JetBrains Mono 400**, 9 pt (its measured advance: brain-signals' `diagram-spec.json`), `lineSpacing` 100 |
  | Columns before a wrap | **82** fit, 84 wrap (styled and unstyled alike) → the doc width **78** (4-column margin), kept in brain-signals' `diagram-spec.json` |
  | `─│┌┐└┘├┤┬┴┼▼▲►◄→←` | all drawn by JetBrains Mono itself: aligned, solid boxes |
  | A "None" label above every code block | Docs' language chip. Neither Markdown nor the API can remove it, so it stays (operator, 2026-12-24); the tags tried and the API finding are in SKILL.md |

  A Doc that shipped with broken diagrams had been drawn to the terminal's 80 columns with
  no check at all, which is why the gate exists.
- **One route, one check** (2026-12-22): this plugin is the single home of the Doc
  procedure. `doc_md.py --prepare` → `drive_create_file` → `doc_style.py` → `doc_check.py`
  on the HTML export, and `doc_replace.py` revises by create → verify → relink → retire.
  The check and the revise script came from agentic-jobseek (`doc-render-check.py`,
  `doc-replace.py`), where an old Doc had twice been trashed before its replacement existed
  and the Markdown read had reported defects the Doc did not have.
- **The Doc profile** (2.10.0, 2026-12-23): `docs_read_doc` and `docs_update_doc` both work
  on a Doc the connector made. `doc_style.py` builds ONE batch that restyles the whole
  imported Doc to style.json's `gdoc` section (headings, body, bullets, code, tables, links),
  guarded by the read's `requiredRevisionId`, and `doc_style.py --check after.json` reads it
  back and fails on any difference. `gdoc` is measured from the operator's benchmark Doc by
  `doc_profile.py` (per-role mode of the effective values); the benchmark never enters the
  repo, and a synthetic fixture with its styles keeps style.json in step. Page numbers stay
  a gap (the API cannot insert the field).
- **The batch comes in chunks** (3.0.0, 2026-12-23): the 2.12 showcase's batch was 39 KB,
  sent by hand in three calls, and a re-read halfway through classified 0 code paragraphs.
  `doc_style.py` now cuts the batch itself (at most `CHUNK_BYTES` a call, all from the one pre-style read)
  and `--chunk K --revision <last reply's>` prints each call ready to send; chunk K > 1
  without a revision is refused. The stdout shape changed (`chunks`, not `requests`), hence
  the major version.
- **A regression fixture from a real Doc** (2.12.4): `tests/fixtures/showcase/` holds the
  showcase source, its imported `docs_read_doc` JSON and the expected batch, so every bug
  found on it is tested offline against Docs' own JSON.
- **Material 3 profile** (2.11.0, 2026-12-23, operator-approved): Google Sans Text for
  prose and tables (it is in the Docs font list and embeds in the PDF export), body 10.5 pt
  (M3 Body M) at lineSpacing 118 (a measured 15.0 pt pitch: Docs' "single" is ≈1.21 em),
  every non-blue run in the `text` role (1F1F1F), links in `primary`, code JetBrains Mono 400
  at 9 pt (the setting the 78-column doc width was calibrated at). `gdoc.page.mode` sets
  Docs' Pageless format, **the default since 3.2.0** (`--page-mode PAGES` for a paged Doc; `--check` fails a Doc in the other mode); a pageless Doc's PDF
  export is still paginated. Doc tables use the `container` fill (D9DEE5) and horizontal
  rules only, because the Docs app's dark theme flattens a light-blue `tint` fill to near
  black and draws every border colour as the same light grey (measured on an emulator).
- **Two traps it encodes:** Docs opens every code block's first paragraph with a fontless
  `U+E907` marker run (2.8.1 counted it and skipped every first line), and closes it with
  another (SKILL.md, "The closing marker leads the NEXT paragraph"), and an unset field
  falls back to the import's named styles, which differ from the benchmark's (grey H3, 20 pt
  above H1), so every value is sent explicitly. `doc_check.py` reads text, not styles.
- **Retired:** the 2.8 `--heading-colors` map and its `categories` palette (operator ruling
  2026-12-23: headings always take the benchmark blue). Since 4.0.0 passing the flag is a
  usage error; it had been an ignored no-op since 2.10.0.
- **The PDF** embeds three Google Sans cuts and two JetBrains Mono cuts as CID TrueType and
  nothing else; every diagram character comes from one font at one width; no table that fits
  on a page is split and no title sits alone at a page end (34-page document, Typst 0.15.2).
- **The résumé that imports the package** renders the same 5 pages with identical text as it
  did from its own copy of the tokens.

## Why not an existing tool

- **typix** (a Nix flake for Typst) builds one fixed project inside a flake. This needs a
  command that turns any Markdown file into a PDF at run time, also where Nix is absent.
- **The Google Sans in nixpkgs' `google-fonts`** is the variable font. The PDF theme uses
  static cuts, including the 17pt optical size, so the fonts are vendored with their licences.
  That 17pt cut is the design upstream names **Google Sans Text** (opsz 17), so the PDF's
  prose already matches a Doc's `text_font`; no extra cut is needed (measured 2026-12-23).
- **Drive's own Markdown import** is the Doc route: it beat 1.0.x's pandoc → .docx →
  conversion because the operator ruled out .docx files, and it needs no local dependency.

## Install

```
/plugin install house-style --marketplace kattakath/skills
```

## Requirements

- **Doc:** the `brain-signals` plugin (a declared dependency: its `diagram-spec.json` holds
  the diagram limits the gate reads live; no spec, no Doc), Python 3, `markdownlint-cli2` (the gate fails closed without it; CI pins the
  version nixpkgs ships) and the `kattakath-workspace` plugin's connector. Its hook refuses the
  other Google connectors' writes: one upload through the claude.ai Google Drive connector
  landed in a different account (2026-11-28).
- **PDF:** `pandoc`; `typst` (command or Python package); `pdfminer.six` for the probe.
