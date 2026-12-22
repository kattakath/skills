#!/usr/bin/env python3
"""Revise a native Google Doc: create -> verify -> relink -> retire, enforced in code.

    doc_replace.py <pointer-file> <key> <old-doc-id> <new-doc-id> <new-export> [--write]

A Doc cannot be re-imported in place, so a revision is a NEW Doc. Twice in one session an old
Doc was trashed before its replacement existed (agentic-jobseek, 2026-11-29), so the order
lives here, not in a prompt. The agent first CREATES the new Doc (the 2a route: prepare, gate,
drive_create_file, style) and saves its HTML export (drive_download_file_content, text/html).
This script then:

  1. verifies the export with doc_check.py (the same check every new Doc passes);
  2. checks <pointer-file> (the caller's Markdown file that records which Doc is current) has
     exactly one "- <key>: " line, and that it names old-doc-id;
  3. with --write, points that line at new-doc-id and appends a dated line under "## Log";
  4. only then prints "RETIRE <old-doc-id>". Nothing earlier may trash, move or unlink the old Doc.

Exit 0 = relinked (or, without --write, would relink); 1 = refused, the old Doc stays live.
Prints ids and counts only, never Doc content.
Adopted from agentic-jobseek's scripts/doc-replace.py (2026-12-22): <pointer-file> replaces its
fixed <role-folder>/status.md.
"""
import datetime, os, re, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DOC_ID = re.compile(r"^[A-Za-z0-9_-]{25,}$")


def refuse(msg):
    print(f"doc_replace: REFUSED: {msg}. The old Doc stays live; do not retire it.")
    return 1


def main(argv):
    write = "--write" in argv
    args = [a for a in argv if a != "--write"]
    if len(args) != 5:
        print((__doc__ or "").strip().splitlines()[2].strip())
        return 2
    pointer, key, old, new, export = args
    for name, v in (("old", old), ("new", new)):
        if not DOC_ID.match(v):
            return refuse(f"{name}-doc-id {v!r} is not a Drive file id")
    if old == new:
        return refuse("old and new ids are the same")

    check = subprocess.run([sys.executable, "-I", str(HERE / "doc_check.py"), export], capture_output=True, text=True)
    if check.returncode:
        print(check.stdout.strip())
        return refuse("the new Doc's export failed doc_check")

    status = Path(pointer)
    if not status.is_file():
        return refuse(f"{status} not found")
    text = status.read_text(encoding="utf-8")
    rows = text.splitlines(keepends=True)
    hits = [i for i, ln in enumerate(rows) if ln.lower().startswith(f"- {key.lower()}: ")]
    if len(hits) != 1:
        return refuse(f'{status.name} has {len(hits)} "- {key}: " lines, needs exactly 1')
    line = rows[hits[0]]
    if old not in line:
        return refuse(f'the "- {key}: " line does not name {old}')
    if new in text:
        return refuse(f"{status.name} already names {new}")

    if not write:
        print(f"doc_replace: would relink {key} {old} -> {new} (dry run; add --write)")
        return 0
    rows[hits[0]] = line.replace(old, new)
    entry = f"- {datetime.date.today().isoformat()}: {key} replaced by {new} (verified); {old} to retire.\n"
    log = next((i for i, r in enumerate(rows) if r.strip() == "## Log"), None)
    if log is None:
        if rows and not rows[-1].endswith("\n"):
            rows[-1] += "\n"
        rows += ["\n## Log\n\n", entry]
    else:  # newest last: before the next section, or at the end
        end = next((i for i in range(log + 1, len(rows)) if rows[i].startswith("## ")), len(rows))
        while end > log + 1 and not rows[end - 1].strip():
            end -= 1
        if not rows[end - 1].endswith("\n"):
            rows[end - 1] += "\n"
        rows.insert(end, entry)
    tmp = status.with_suffix(status.suffix + ".tmp")
    tmp.write_text("".join(rows), encoding="utf-8")
    os.replace(tmp, status)
    print(f"doc_replace: relinked {key} {old} -> {new}")
    print(f"RETIRE {old}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
