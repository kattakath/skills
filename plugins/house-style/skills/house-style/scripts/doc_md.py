#!/usr/bin/env python3
"""Prepare Markdown for a native Google Doc: Title Case on headings, table header rows and
short bold lead-in lines (the same rules pdf.py applies). The output is sent as `textContent`
with `contentMimeType: text/markdown` to Kattakath Workspace's drive_create_file, which imports
it as a native Google Doc. Nothing here builds or uploads a .docx, ever.

    python3 scripts/doc_md.py report.md > report.doc.md
"""
import argparse, sys

from common import title_case_markdown


def main():
    ap = argparse.ArgumentParser(description="Prepare Markdown for a native Google Doc")
    ap.add_argument("src", help="Markdown in")
    a = ap.parse_args()
    lines = open(a.src, encoding="utf-8").read().split("\n")
    if not lines or not lines[0].startswith("# "):
        sys.exit(f"{a.src}: the first line must be the '# Title' line")
    sys.stdout.write("\n".join(title_case_markdown(lines, bold_lines_as_headings=True)))


if __name__ == "__main__":
    main()
