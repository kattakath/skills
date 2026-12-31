---
name: house-style
description: >-
  Create a Google Doc or a PDF in the operator's house style from Markdown, by RUNNING A SCRIPT,
  never by applying style rules by hand or printing HTML from a browser. A Google Doc is made
  NATIVELY through the Kattakath Workspace connector (Markdown imported by drive_create_file):
  NEVER a .docx, never a base64 upload. A PDF is a tagged PDF/UA-1 file from a Typst theme:
  Google Sans, JetBrains Mono for diagrams, Material blue titles, tinted table title rows, Title
  Case titles, page numbers. Use when the user says "create a Google Doc", "put this in Google
  Docs", "make a PDF of this", "export this as a PDF", "write this up as a Doc / PDF", "generate
  a report / plan / architecture / memo / proposal", or asks for a document "in my style" or
  "the house style". Also use before building or uploading any .docx for a Google Doc (don't)
  or styling a Doc with updateTextStyle batches. Not for résumés.
---

# House style: native Google Docs and PDF from one Markdown source

The style is data. `typst/local/house-style/1.0.0/style.json` holds the fonts (`font`,
`text_font`, `mono`), the colour roles (`style.json` lists them), the type `scale` and `space`
tokens in spec px, and `gdoc`, the Google Doc profile; `scripts/pdf.py` applies them to a PDF,
`scripts/doc_md.py` prepares the Markdown a Google Doc is imported from, and
`scripts/doc_style.py` styles the imported Doc to `gdoc`. Do not restate the style in a prompt and do not build a PDF another
way.

## 1. Write the content as Markdown

GitHub flavour, starting with one `# Title` line. Diagrams go in fenced code blocks, drawn with
box-drawing characters. A details block (prepared for, date, status) is a two-column table with
an empty header row, directly under the title:

```markdown
# Title of the Document

| | |
|---|---|
| **Prepared for** | … |
| **Date** | … |
```

## 2a. Google Doc: native, through Kattakath Workspace

**NEVER build a .docx and NEVER upload one** (operator ruling, 2026-11-28: "ALWAYS it should
directly use Google Docs connector provided by Kattakath Workspace. NEVER docx files"). The Doc
is created natively from the Markdown. **This section is the one home of the Doc route**;
other plugins and repos point here.

**The route, in order:** prepare → create → style → check. A revision adds relink → retire.

```bash
python3 -I scripts/doc_md.py --prepare report.md   # writes report.doc.md, then runs the gate's check
python3 -I scripts/doc_md.py --meta report.doc.md  # {"title", "parent"} for drive_create_file
```

`--prepare` is `doc_md.py report.md > report.doc.md` followed by `doc_md.py --check
report.doc.md` (the exact check the gate runs). Both forms stay, and `--check` exits 1 with
`- reason` lines.

- **Draw the diagram with brain-signals' `diagram` command**, for the surface it goes on:
  `node <brain-signals diagram skill>/scripts/diagram.js --surface doc` (or `pdf`). It
  renders with the fixed mermaid-ascii flags and fails on width, glyphs or a corrupted label.
- **A gate enforces this.** This plugin's `PreToolUse` hook (`scripts/doc-gate.py`) runs
  `doc_md.py --check` on every `drive_create_file` with `contentMimeType` `text/markdown` and
  **denies** the call with the reasons (a deny, not an ask: an ask passes silently under
  bypass). **Which copy checks (3.1.0):** when the session's `cwd` is inside a checkout whose
  `.claude-plugin/marketplace.json` is named `kattakath`, that tree's `doc_md.py` checks, so
  a change to house-style is gated by itself, not by the installed copy (which lags until the
  marketplace refreshes); if it fails to load, the call is denied, never passed to the
  installed copy. Anywhere else the installed copy checks, fail-closed as before. It passes
  only Markdown that:
  - starts with the `# Title` line and is already `doc_md.py`'s output;
  - passes `markdownlint-cli2` under `doc.markdownlint-cli2.jsonc` (ATX headings that step up
    one level, one `# Title`, fenced blocks with a language, **diagram lines at most the
    spec's doc width, 78 columns**);
  - uses in fences only printable ASCII and the spec's glyphs (`─│┌┐└┘├┤┬┴┼▼▲►◄→←`), and no
    `+---+` ASCII art;
  - has no `<word>` outside code: Drive's import reads it as HTML and **drops** it ("Tailor
    \<company\>" became "Tailor ", measured 2026-11-29). Write `[placeholder]` or a code span.
    Autolinks (`<https://…>`) pass.

  **The limits live in ONE place:** brain-signals' `skills/diagram/diagram-spec.json`
  (`surfaces.doc.max_cols`, `glyphs`). house-style keeps no copy: `common.diagram_spec()`
  reads it live from `$HOUSE_STYLE_DIAGRAM_SPEC`, the repo sibling, or brain-signals'
  `installPath` in `installed_plugins.json`. That is why house-style depends on
  brain-signals. The gate fails closed without the spec or without `markdownlint-cli2` (PATH,
  a Nix profile, or `$HOUSE_STYLE_MARKDOWNLINT`).
- **Where 78 comes from (calibration, 2026-12-22):** a test Doc of column rulers and every
  glyph, styled as below, exported as PDF (`drive_download_file_content`, `exportMimeType
  application/pdf`) and read with pdfminer (as `font_probe.py` does). The styled code block
  is JetBrains Mono at 9 pt (its advance: `diagram-spec.json` `glyphs_evidence`) and fits **82 columns**; 84 wrap. All 17 glyphs
  come from JetBrains Mono itself, so the borders line up. The unstyled import (Roboto Mono)
  also fit 82, so the width holds even if the styling step is missed. 78 keeps a 4-column
  margin. Repeat the calibration if Google changes the code-block font or size, then change
  the spec. Since 2.11.0 the styled code is the calibrated setting again (JetBrains Mono 400,
  9 pt; 2.10's 8 pt bold is gone). Re-measured 2026-12-23 on the PDF export: a 78-column
  line (79 glyphs with its trailing one) spans 426.6 pt, one advance a column, every glyph one
  width; on screen in Chrome (the Doc set pageless) the borders line up. **The Docs Android app reflows a code block to the
  phone's width**, so a 78-column diagram wraps there (measured on the `pixel` emulator);
  no Markdown or style setting prevents it.
- **Every code block shows a "None" label above it** in the Doc, whatever the fence's
  language (none, `text`, `plaintext`, `console` and `mermaid` were tried): it is Docs'
  code-block language chip and the Markdown cannot remove it. **The Docs API cannot either**
  (scratch Doc, 2026-12-24): `txt`, `plain` and `nohighlight` also read "None" (`bash` reads
  "Shell"); the read has no language field, only the `U+E907` marker runs; a
  `deleteContentRange` on a marker alone is refused ("Invalid deletion range"). Deleting the
  whole block and re-inserting its lines does drop the chip, but also the native grey block,
  and it shifts every later index. The operator chose to keep native blocks and the chip
  (2026-12-24). Docs' own PDF export prints the chip; the Typst PDF route never has one.

- **Create it with the `kattakath-workspace` plugin's `drive_create_file`, and only that
  connector:** `title`, `textContent` (the prepared Markdown, byte for byte) and
  `contentMimeType` `text/markdown`. Leave `disableConversionToGoogleType` unset.
  - **Title:** by default the `# Title` text, nothing added: no date, no suffix (operator,
    2026-12-22). `--meta` prints it. **A caller's own title rule wins**: no gate compares the
    title with line 1. Example: agentic-jobseek's cover letters are titled "Cover Letter —
    \<Company\> \<Role\>" while line 1 is a `# <Name>` letterhead (operator ruling in that repo).
  - **Folder (`parentId`):** the caller's folder if it names one; else the identity config's
    optional `docs_parent` (`--meta` prints it, or `null`); with neither, leave it out and the
    Doc lands in My Drive's root, unless kattakath-workspace's `drive_inbox` setting is set:
    then its guard denies a create with no folder and names the inbox id to pass instead.
    No folder id belongs in a repo.
  - **Measured 2026-11-28:** Drive returns `mimeType: application/vnd.google-apps.document`,
    owned by the Workspace account. Headings, tables (including the details block), the
    fenced diagram and bullets round-trip: the Doc's own Markdown export
    (`drive_download_file_content`, `exportMimeType: text/markdown`) matches the source.
  - **No other Google connector writes the Doc.** The claude.ai Google Drive connector can be
    signed in to a different account, and kattakath-workspace's hook refuses its writes.
- **Check the owner** in the reply: it must be the account in the identity config's `owner`.
- **Style the Doc to the benchmark profile, every time, right after the create.** The import
  leaves Arial 11, borderless tables and Roboto Mono code (which has no box glyphs: on screen
  the browser's fallback `─` is wider than a letter, so every box breaks). One
  batch, sent in the chunks the script cuts, restyles the whole Doc to style.json's `gdoc` section:
  1. `docs_read_doc` with the new Doc's id. Save the JSON reply as `doc.json` (the script
     unwraps the connector's `content`). **Keep it: every chunk and every retry is cut from
     this one read**, never from a later one.
  2. `python3 -I scripts/doc_style.py doc.json > batch.json`. It gives every paragraph a role
     (`heading_1`–`heading_3`, `body`, `bullet`, `code`, `table_header`, `table_body`) and
     sends that role's paragraph style and run style, then the table cell styles. stderr
     prints the role counts and `-> N request(s), K KB`.
     - **The batch is coalesced, because the model copies it into the tool call** (2.10.1).
       First a body-wide default paragraph style and text style (each the one most units
       want; the text default never carries bold, so prose bold survives). Then overrides
       carrying only the differing fields, one range per run of units that want the same
       values (a table is one unit). Then links, inline code, header bold, cell styles. Floor:
       1 for the page mode, about 2 per heading, 4 per table, 1 per link, inline-code or
       bold span. Measured on a
       230-paragraph Doc: 329 requests / 101 KB per-range, 79 / 22 KB coalesced.
     stderr ends `N chunk(s)`: the batch cut, in order, into calls of at most
     `CHUNK_BYTES` (doc_style.py; 3.0.0).
  3. **For K = 1 … N:** `python3 -I scripts/doc_style.py doc.json --chunk K` (K > 1 adds
     `--revision <requiredRevisionId from chunk K-1's reply>`), then `docs_update_doc` with
     exactly what it printed (`documentId`, `requests`, `writeControl`). Chunk 1 carries the
     read's revision, so it refuses the write if anyone edited the Doc since the read; each
     later chunk is chained on the last reply. `--chunk K` without `--revision` is refused.
     Do not cut, merge or rebuild chunks by hand. kattakath-workspace's write-guard asks for
     each call (C17): approve it.
  4. **Read it back, every time:** `docs_read_doc` again, save as `after.json`, then
     `python3 -I scripts/doc_style.py --check after.json`. It compares every paragraph, run,
     table cell, the page margins and the page mode with `gdoc` and fails (exit 1, one `- `
     line per difference). `PASS` names the role counts; `NOTHING CHECKED` means it found no
     paragraph. On a FAIL, fix the cause, then send steps 2–3 again **from the saved
     `doc.json`** (fresh `--chunk 1` with the revision the last reply returned as
     `--revision`): styling never shifts an index, so the first read stays valid. **Never
     re-read and restyle a partly styled Doc:** the body-wide font write merges away the code
     markers and the mono font, so that read classifies 0 code paragraphs (measured on the
     2.12 showcase, 2026-12-23).
     `doc_check.py` (below) cannot see any of this: it reads text, not styles. A read is
     rounded to 2 places first: Docs stores lineSpacing 118 as `117.99999` (live, 2026-12-23).
  - **The profile (`gdoc`) is measured.** `scripts/doc_profile.py bench.json` reads a
    benchmark Doc's `docs_read_doc` JSON and prints the section: per role, the most common
    EFFECTIVE value (the paragraph's own value, else its named style's, else NORMAL_TEXT's,
    else Docs' default). `--diff` exits 1 when style.json differs. The 2.10 benchmark was the
    operator's reference Doc from the retired .docx route; 2.11.0 moved it to Material 3
    (operator-approved changes, below) and re-measured it on a live test Doc (2026-12-23:
    `doc_profile.py` on that Doc equals `gdoc`; until 2.11.3 `details.fill` read `None`,
    because the profiler missed doc_md's empty first row — it now takes `kind` from
    `doc_style.tables`, the same test the styler uses). No benchmark enters the repo.
    `tests/fixtures/build_gdoc.py` writes a synthetic Doc carrying the measured styles, and
    the tests assert `doc_profile.py` on it equals style.json.
  - **What the profile says** (values in `style.json` only), on the M3 baseline type scale
    (material-web `tokens/versions/v0_192/_md-sys-typescale.scss`, px × 0.75 = pt):
    - **Fonts, M3 brand vs plain:** headings in `font` (Google Sans); body, bullets and
      tables in `text_font` (Google Sans Text: in the Docs font list, and the PDF export
      embeds `GoogleSansText-Regular`/`-Bold`, measured 2026-12-23); code in `mono`.
    - **Sizes:** H1 26/400 (≈ Display S), H2 16/500, H3 12/500 (Title M), body and bullets
      10.5 (Body M, 14 px), tables 9 (Body S), code 9/400.
    - **Rhythm:** body and bullets at lineSpacing **118**: Docs' "single" for Google Sans
      Text is ≈1.21 em, not 1 em, so 118 gives a 15.0 pt pitch at 10.5 pt, Body M's 20 px
      line (measured on the PDF export; 130 measured 16.5 pt, 1.57 em). Headings and tables
      115, code 100.
    - **Colours, roles only:** H1/H2 and links `primary` (underlined); every other run the
      `text` role (1F1F1F, M3 on-surface); `border` horizontal rules only (`gdoc.table.vertical_rules`
      false) under a `container` header row (2.12.0, below).
    - **Page:** 72 pt margins and `page.mode` `PAGELESS` (below).
  - **Pageless is the default (3.2.0):** `doc_style.py` sends `updateDocumentStyle` with fields
    `documentFormat.documentMode` first in every batch: `gdoc.page.mode` (`PAGELESS`,
    operator, 2026-12-24), or `--page-mode PAGES` on both the build and `--check` for a paged
    Doc. `--check` enforces it: a PAGES Doc fails the default (2.11.0 made Pageless an
    option; 3.2.0 makes it the default). `doc_profile.py --diff` leaves `page.mode` out,
    because the benchmark Doc is PAGES and the mode is a format choice, not a measured style. Measured on a scratch Doc: the write is accepted and reads back,
    the four 72 pt margins stay, Chrome shows a continuous page, and the **PDF export of a
    pageless Doc is paginated** onto the stored page size (Letter, 72 pt margins). Pageless
    drops headers, footers and page numbers, which the Doc does not get anyway.
  - **Dark theme is the viewer's, not the Doc's:** the Docs mobile app recolours it on its
    own. Measured on the `pixel` emulator (Docs app, dark theme, screencap pixels,
    2026-12-23), the colours survive: `primary` shows as #8BB5F9 (10.1:1 on black), `text`
    as #E0E0E0 (15.9:1). Two table traps, and the 2.12.0 answer (operator's pick from swatches):
    - **Fills are inverted and clamped:** none renders past about 1.32:1 against the black
      page, and blues collapse to navy. The old `tint` E8F0FE showed as #010917 (1.05:1). So
      Doc tables take `container` D9DEE5 (M3 surface-container blue-grey): #1A1F26 in dark
      (1.27:1), 1.35:1 on white; text on it 12.2:1 light, 12.6:1 dark; a link 4.7:1 light
      (AA, narrowly), 8.0:1 dark. The PDF keeps `tint`.
    - **Every border colour renders as about #C1C3C2** (444746 through DADCE0 alike), and 0.5 pt
      draws 2 px like 0.75 pt, so neither colour nor width lightens the grid. Only fewer lines
      do: `vertical_rules: false` writes the left and right sides at width 0.
  - **Every profiled value is sent explicitly, never cleared.** An unset field falls back to
    the named style, and the import's differ from the benchmark's: its HEADING_3 is grey and
    its HEADING_1 has 20 pt above (measured). A font family always carries its weight. The
    one clear: HEADING_4+/TITLE/SUBTITLE (no profile rule) get spacing, font, size and colour
    cleared back to their named style, never bold.
  - **`--check` reads a missing default as the default** (2.10.2). Docs leaves a cell field at
    its documented default out of the read: 122 cells styled `contentAlignment` TOP read back
    with none (live, 2026-12-23). `API_DEFAULTS` in `doc_style.py` (TOP, SOLID) normalises both
    the read and the profile, so "missing" and "default" compare equal.
  - **Prose keeps its emphasis.** A run the read marks bold in body text and table bodies
    gets `bold: true` re-sent after the defaults (2.11.1). **The body-wide font write clears
    bold even with a weight**: live 2026-12-23, "bold emphasis" read `bold: true` before the
    batch and nothing after, and the PDF drew it in `GoogleSansText-Regular`; 2.10's
    "never touched" lost every author bold. The test model now clears it the same way. A
    link gets the link colour and underline; an inline code span gets JetBrains Mono at the
    prose size (the benchmark has none, so this is a choice).
  - **A details table** (doc_md's: an empty first row) tints its label column, not the
    header row, as the benchmark's does. The empty first row stays.
  - **`--heading-colors` is gone:** a usage error since 4.0.0 (a no-op from 2.10.0): headings
    always take the benchmark blue (operator ruling 2026-12-23). The 2.8 `categories` palette is gone.
  - **Not modelled, on purpose:** the benchmark's one-off variants (`spaceAbove` 10 on 21 of
    its paragraphs, one non-bold header cell), fixed column widths, HEADING_4–6. `--check`
    on the benchmark itself therefore reports them.
  - The script makes no Google call itself.
  - **Why step 4 exists (2026-12-23):** 2.8.1 counted Docs' fontless `U+E907` code-block
    marker run, so it skipped every block's first line, and nothing noticed. On one Doc
    `docs_update_doc` also applied a block's `lineSpacing` but not its font, with no error;
    after the first-line fix the restyle took (2.9.0, `--check` PASS), cause not isolated.
  - **The closing marker leads the NEXT paragraph (2.12.2):** a block ends with a `U+E907`
    run at the start of whatever follows, often a heading with text. Up to 2.12.1 only an
    empty marker paragraph closed a block, so the prose after such a heading was styled, and
    `--check`ed, as JetBrains Mono. A table had hidden it by resetting the state (found on the
    2.12 showcase Doc).
  - **A bold code span carries its bold in the mono write (2.12.3):** any
    `weightedFontFamily` write clears bold, so the inline-code font sent after a header
    row's bold (or the author's `**`code`**`) left it regular. `--check` caught the header
    cell on the 2.12 showcase; the author's case it cannot see (prose has no bold rule).
- **Check the render: ONE check, on the HTML export.** `drive_download_file_content` with
  `exportMimeType` `text/html`; save the reply as `export.json`, then:

  ```bash
  python3 -I scripts/doc_check.py --source report.doc.md export.json
  ```

  It fails on literal Markdown (`**`, a leading `#`, a `|---|` rule), mojibake, escaped
  markup, and any `<word>` of the source the import dropped. Text in a code font is skipped.
  It **fails closed** on input that is not a decoded HTML export (still-base64 content, no
  `<html>`/`<body>`, no rendered text): those have nothing to match, so they once PASSed (4.0.1).
  **Never check with `drive_read_file_content`**: its Markdown view escapes markup and
  mis-decodes emoji, so it reports defects the Doc does not have. Then look at the first page.
- **Never leave a human-read `.md` file in Drive.** The Markdown is an import source; the Doc
  is the deliverable.

### Revising a Doc: create → verify → relink → retire

A Doc cannot be re-imported in place, so a revision is a **new** Doc. The old one is
retired **last**: twice in one session an old Doc was trashed before its replacement existed
(2026-11-29).

1. **Create** the new Doc by the whole route above (prepare, create, style), and save its
   HTML export.
2. **Verify and relink** with `scripts/doc_replace.py`. The caller keeps a Markdown pointer
   file with one `- <key>: <doc-id>` line per Doc it tracks:

   ```bash
   python3 -I scripts/doc_replace.py pointers.md report OLD_ID NEW_ID export.json          # dry run
   python3 -I scripts/doc_replace.py pointers.md report OLD_ID NEW_ID export.json --write
   ```

   It runs `doc_check.py` on the export, requires exactly one `- report:` line naming the
   old id, rewrites it to the new id and logs the swap under `## Log`. It prints
   `RETIRE <old-id>` **only after** all of that; any refusal leaves the old Doc live.
3. **Retire** the old Doc (`drive_trash_file`) only on that `RETIRE` line.

### What the Doc does NOT get

- **Page numbers.** The Docs API has no request that inserts a page-number field; the
  benchmark's "N / M" footer came from the retired .docx route. A stated gap.
- **The "None" chip** above every code block (above). Markdown cannot remove it.
- **The benchmark's fixed column widths and one-off spacing** (step 4's "not modelled").
- **Two Docs API traps** for any batch: a font family set without a weight **erases bold**
  (`doc_style.py` always sends the weight), and a blank line inserted before a list
  **inherits the bullet**. Any other restyle goes into `doc_style.py` and `gdoc`, never a
  hand-built batch, and never a fallback to a .docx.
- **When the page numbers matter, make the PDF** (2b) and say so.

## 2b. PDF

Needs `pandoc`, and `typst` (the command, or the Python package). Where `$HOUSE_STYLE_PYTHON` is
set, it names an interpreter that has them.

```bash
${HOUSE_STYLE_PYTHON:-python3} scripts/pdf.py report.md report.pdf
```

- **It refuses before building** (exit 1, the reasons, no PDF) when a fenced line is over the
  diagram spec's `pdf` width (**97 columns**: 468 pt of text width / 4.8 pt per JetBrains Mono
  column; measured 2026-12-22, 98 wraps), holds a glyph outside the set, or is `+---+` art.
  No spec (brain-signals missing), no PDF. Draw with `diagram.js --surface pdf`.

- `--footer "Text"` sets the left side of the page footer; it defaults to the title. Use it for
  a confidentiality line.
- **Check:** `pdffonts report.pdf` lists only `GoogleSans…` and `JetBrainsMono…`, all
  `CID TrueType`. `python3 scripts/font_probe.py report.pdf` must show **one** monospace font
  with **one** width on every diagram page. Then look at the first pages and every diagram page.
  For a PDF that software will parse, also run the `ats-safe-pdf` plugin's `/pdf-check`.

## The identity comes from a config file

**No name or account belongs in a script or a prompt.** The scripts read a JSON config from
`--config`, `$HOUSE_STYLE_CONFIG`, or `$XDG_CONFIG_HOME/house-style/config.json`, which the
operator's system configuration generates. `pdf.py` prints the config it used and the author it
set. Without a config no author is set.

```json
{"identity": {"author": "Full Name", "owner": "account@example.com"}, "docs_parent": "<optional Drive folder id>"}
```

## What is fixed, and where

| Decision | Value | Lives in |
|---|---|---|
| Fonts | Google Sans; Google Sans Text for a Doc's prose and tables; JetBrains Mono for diagrams and code | `style.json` (the PDF uses `font` and `mono`; its text sizes already set the vendored `Google Sans 17pt` cut, which IS Google Sans Text: upstream googlefonts/googlesans names the opsz-17 design "Google Sans Text", and its advances match the Doc export's `GoogleSansText-Regular` at a constant 4/3 unit scale over 49 glyphs, 2026-12-23; the default cut does not) |
| Colours | six roles: `primary`, `tint`, `container` (Doc tables only), `border`, `text`, `meta` (the hex values are in `style.json` only) | `style.json` (PDF) |
| Google Doc profile | per-role paragraph, run and table-cell styles measured from the benchmark Doc | `style.json` `gdoc` (Doc: `doc_style.py`, measured by `doc_profile.py`) |
| Titles | Title Case for headings, table headers and detail labels. Gruber's word rules (the `titlecase` package's): a word with a later capital (iOS, JSON), a dot (example.com, v2.12), a digit or an underscore keeps its case. Chicago 8.161 hyphens: Long-Term, Step-by-Step. **A code span is the only identifier marker**: write `` `mermaid-ascii` `` or `` `gdoc` `` in a heading, or it is recased. No published rule tells a tool name from a word: the package also gives Mermaid-Ascii and Gdoc (measured 2026-12-23). A keep-list was rejected as a second copy (operator, 2026-12-23) | `scripts/common.py` (Doc and PDF) |
| Tables | Full grid in the border colour, tinted bold title row, full width, rows never split | the Typst package |
| Diagrams | Monospace bold, no background, centred as a block, kept on one page | the Typst package |
| Page numbers | "Page N of M" beside the footer text | the Typst package |
| Type and spacing | Material 3 scale at 0.75pt per px, 1in side margins, a primary strip on the top edge | `style.json` `scale` and `space` (values), `base.typ` (the 0.75pt), `document.typ` (layout) |

## Limits

- **A Google Doc is a new document each time.** Drive cannot replace an existing Doc's content
  from Markdown, so the link changes. Say so, and revise by create → verify → relink →
  retire (2a). `docs_update_doc` (write-guard C17, which asks
  every time) edits a Doc in place: the styling step uses it.
- **PDF/UA-1 is strict.** Typst refuses a document that skips a heading level (`##` straight to
  `####`). Fix the Markdown. `--no-ua` writes a tagged PDF without the claim, as a last resort.
- **Changing the style means changing `style.json`** (or the package's `document.typ` for PDF
  layout) and bumping this plugin's version, never adding a rule to a prompt.
- **Other Typst layouts reuse the tokens**: `#import "@local/house-style:1.0.0": color, font,
  scale, space, tok, styled` with `--package-path typst --font-path fonts`. A résumé theme in
  another repository does exactly that.
