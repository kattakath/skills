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

The style is data. `typst/local/house-style/1.0.0/style.json` holds the two fonts, five
colour roles and the heading-category palette; `scripts/pdf.py` applies them to a PDF, and `scripts/doc_md.py` prepares the Markdown a
Google Doc is imported from. Do not restate the style in a prompt and do not build a PDF another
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
  bypass). It passes only Markdown that:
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
  is JetBrains Mono at 9 pt (5.4 pt advance) and fits **82 columns**; 84 wrap. All 17 glyphs
  come from JetBrains Mono itself, so the borders line up. The unstyled import (Roboto Mono)
  also fit 82, so the width holds even if the styling step is missed. 78 keeps a 4-column
  margin. Repeat the calibration if Google changes the code-block font or size, then change
  the spec.
- **Every code block shows a "None" label above it** in the Doc, whatever the fence's
  language (none, `text`, `plaintext`, `console` and `mermaid` were tried): it is Docs'
  code-block language chip and the Markdown cannot remove it.

- **Create it with the `kattakath-workspace` plugin's `drive_create_file`, and only that
  connector:** `title`, `textContent` (the prepared Markdown, byte for byte) and
  `contentMimeType` `text/markdown`. Leave `disableConversionToGoogleType` unset.
  - **Title:** by default the `# Title` text, nothing added: no date, no suffix (operator,
    2026-12-22). `--meta` prints it. **A caller's own title rule wins**: no gate compares the
    title with line 1. Example: agentic-jobseek's cover letters are titled "Cover Letter —
    \<Company\> \<Role\>" while line 1 is a `# <Name>` letterhead (operator ruling in that repo).
  - **Folder (`parentId`):** the caller's folder if it names one; else the identity config's
    optional `docs_parent` (`--meta` prints it, or `null`); with neither, leave it out and the
    Doc lands in My Drive's root. No folder id belongs in a repo.
  - **Measured 2026-11-28:** Drive returns `mimeType: application/vnd.google-apps.document`,
    owned by the Workspace account. Headings, tables (including the details block), the
    fenced diagram and bullets round-trip: the Doc's own Markdown export
    (`drive_download_file_content`, `exportMimeType: text/markdown`) matches the source.
  - **No other Google connector writes the Doc.** The claude.ai Google Drive connector can be
    signed in to a different account, and kattakath-workspace's hook refuses its writes.
- **Check the owner** in the reply: it must be the account in the identity config's `owner`.
- **Style the code blocks, every time, right after the create.** The import draws them in
  Roboto Mono, which has no box glyphs. On screen the browser's fallback `─` is wider than a
  letter, so every box breaks. One `docs_update_doc` call fixes it:
  1. `docs_read_doc` with the new Doc's id. Save the JSON reply as `doc.json` (the script
     unwraps the connector's `content`).
  2. `python3 -I scripts/doc_style.py doc.json > batch.json`. For every run of code-block
     paragraphs it sets `weightedFontFamily` **JetBrains Mono, weight 400** and `lineSpacing`
     **100**. Measured on screen: the font alone aligns the columns, both together draw solid
     boxes. It prints the counts and the request total to stderr; `-> 0 request(s)` means there is nothing to send.
  3. `docs_update_doc` with `batch.json`'s `requests` and `writeControl`. The
     `requiredRevisionId` from the read refuses the write if anyone edited the Doc since the read.
     kattakath-workspace's write-guard asks for this call (C17): approve it.
  4. **Read it back, every time:** `docs_read_doc` again, save as `after.json`, then
     `python3 -I scripts/doc_style.py --check after.json`. It finds each code block by Docs'
     own markers (a fontless `U+E907` run opens a block's first paragraph, a marker paragraph
     closes it) and fails (exit 1, one `- [start,end)` line per miss) unless every code run is
     JetBrains Mono 400 and every code paragraph `lineSpacing` 100. `NOTHING CHECKED` means
     0 blocks were found. On a FAIL, run steps 1–4 again: a second run is a harmless restyle.
     `doc_check.py` (below) cannot see this: it skips text in a code font.
  - The script makes no Google call itself, and a second run is a harmless restyle.
  - **Why step 4 exists (2026-12-23):** 2.8.1 counted the marker run, so it skipped every
    block's first line. Worse, on one Doc `docs_update_doc` applied a block's `lineSpacing`
    but **ignored its font request**, with no error. The request sent matched the batch
    byte for byte. **Cause unknown, not reproduced.** Only the read-back shows it.
- **Colour the headings by category, when the caller asks: same script, same batch.** Write
  a sidecar map from heading text to a category key, then add `--heading-colors` to step 2:

  ```bash
  python3 -I scripts/doc_style.py doc.json --heading-colors map.json > batch.json
  ```

  ```json
  {"Agent: What Runs": "green", "Box: Where It Runs": "red"}
  ```

  - **The keys are style.json's `categories`:** `green`, `red`, `purple`, `orange`, `teal`,
    `magenta` (hex values in `style.json` only). Each is 6.28 to 6.54:1 as text on white,
    above WCAG AA's 4.5; `tests/gate_test.py` computes and asserts it for every entry.
  - **Matching:** a `HEADING_1`–`HEADING_6` paragraph whose text equals the map key, or the
    key's Title Case (so the source Markdown's spelling works). A heading not in the map is
    untouched.
  - **Each match gets ONE `updateTextStyle`, `fields: "foregroundColor"`, no font field**,
    so the bold-erasing trap below cannot fire. The requests follow the code-block ones, under
    the same `requiredRevisionId`.
  - **It fails loudly** (exit 1, nothing on stdout): an unknown category key, or a map entry
    that matches no heading. A typo would otherwise ship an uncoloured Doc with exit 0.
  - **Rejected: a text tag in the heading** (`## Agent {.green}`, the operator's other
    option). Drive's import would show the tag as text, the gate and Title Case would need a
    second syntax, and the colour would live in the content rather than in `style.json`.
  - **Doc only.** The PDF's headings pass through pandoc and the Typst package's per-level
    show rules, so matching by text there is not a few lines. A PDF keeps its primary-blue
    titles.
- **Check the render: ONE check, on the HTML export.** `drive_download_file_content` with
  `exportMimeType` `text/html`; save the reply as `export.json`, then:

  ```bash
  python3 -I scripts/doc_check.py --source report.doc.md export.json
  ```

  It fails on literal Markdown (`**`, a leading `#`, a `|---|` rule), mojibake, escaped
  markup, and any `<word>` of the source the import dropped. Text in a code font is skipped.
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

- **The house fonts and colours outside code blocks.** The styling step changes code
  blocks and, with `--heading-colors`, only the colour of the mapped headings; heading fonts
  and the body keep Google's import styles. Any other restyle goes into `doc_style.py`, never
  a hand-built batch, and never a fallback to a .docx.
- **Page numbers.** The Docs API has no request that inserts a page-number field.
- **The "None" chip** above every code block (above). Markdown cannot remove it.
- **Two Docs API traps** for any batch: a font family set without a weight **erases bold**
  (`doc_style.py` always sends weight 400), and a blank line inserted before a list
  **inherits the bullet**.
- **When the look matters, make the PDF** (2b) and say so.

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
| Fonts | Google Sans; JetBrains Mono for diagrams and code | `style.json` (PDF) |
| Colours | five roles: `primary`, `tint`, `border`, `text`, `meta` (the hex values are in `style.json` only) | `style.json` (PDF) |
| Heading categories | six named colours under `categories`, each WCAG AA on white | `style.json` (Doc, `doc_style.py --heading-colors`) |
| Titles | Title Case for headings, table headers and detail labels; names with their own casing are left alone | `scripts/common.py` (Doc and PDF) |
| Tables | Full grid in the border colour, tinted bold title row, full width, rows never split | the Typst package |
| Diagrams | Monospace bold, no background, centred as a block, kept on one page | the Typst package |
| Page numbers | "Page N of M" beside the footer text | the Typst package |
| Type and spacing | Material 3 scale at 0.75pt per px, 1in side margins, a primary strip on the top edge | `base.typ`, `document.typ` |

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
