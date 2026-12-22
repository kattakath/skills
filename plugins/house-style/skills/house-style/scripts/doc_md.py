#!/usr/bin/env python3
"""Prepare Markdown for a native Google Doc: Title Case on headings, table header rows and
short bold lead-in lines (the same rules pdf.py applies). The output is sent as `textContent`
with `contentMimeType: text/markdown` to Kattakath Workspace's drive_create_file, which imports
it as a native Google Doc. Nothing here builds or uploads a .docx, ever.

    python3 scripts/doc_md.py report.md > report.doc.md
    python3 scripts/doc_md.py --check report.doc.md     # what the gate runs; exit 1 + reasons

--check passes only Markdown that is ready to import, so the same text always passes or fails
the same way:
  - the first line is the `# Title` line;
  - it is already prepared (doc_md(x) == x);
  - markdownlint-cli2 finds nothing under doc.markdownlint-cli2.jsonc (diagram width, headings,
    fences). Without markdownlint-cli2 the check FAILS CLOSED and names the missing tool;
  - every fenced block uses only printable ASCII plus the diagram spec's glyphs, and no
    +---+ ASCII-art corners.
"""
import argparse, json, os, pathlib, re, shutil, subprocess, sys, tempfile

from common import SKILL, diagram_spec, title_case_markdown

LINT_CONFIG = SKILL / "doc.markdownlint-cli2.jsonc"
JSONC_COMMENT = re.compile(r'(?m)^\s*//.*$|\s//[^"\n]*$')
ASCII_ART = re.compile(r"\+[-=]{2,}|[-=]{2,}\+")


def prepare(text):
    """The prepared Markdown: Title Case where pdf.py applies it, bold lead-ins as headings."""
    return "\n".join(title_case_markdown(text.split("\n"), bold_lines_as_headings=True))


def markdownlint():
    """markdownlint-cli2: $HOUSE_STYLE_MARKDOWNLINT, else PATH, else the usual Nix profile
    bins (a session's PATH can predate the install)."""
    env = os.environ.get("HOUSE_STYLE_MARKDOWNLINT")
    if env:
        return env if os.access(env, os.X_OK) else None
    found = shutil.which("markdownlint-cli2")
    if found:
        return found
    user = os.environ.get("USER") or ""
    for d in (f"/etc/profiles/per-user/{user}/bin", os.path.expanduser("~/.nix-profile/bin"), "/run/current-system/sw/bin"):
        p = os.path.join(d, "markdownlint-cli2")
        if user and os.access(p, os.X_OK):
            return p
    return None


def fences(lines):
    """(line number, text) of every line inside a ``` fence."""
    inside = False
    for n, l in enumerate(lines, 1):
        if l.lstrip().startswith("```"):
            inside = not inside
            continue
        if inside:
            yield n, l


def check(text):
    """The reasons this Markdown may not become a Doc; empty when it may."""
    reasons = []
    lines = text.split("\n")
    if not lines[0].startswith("# "):
        reasons.append("line 1: the first line must be the '# Title' line")
    else:
        prepared = prepare(text)
        if prepared != text:
            p = prepared.split("\n")
            first = next((i for i, (a, b) in enumerate(zip(lines, p), 1) if a != b), min(len(lines), len(p)))
            reasons.append(f"line {first}: not prepared; run doc_md.py on it first (Title Case, bold lead-ins as headings) and send its output")
    try:
        spec = diagram_spec()
    except RuntimeError as e:
        return reasons + [f"{e}: the check fails closed"]
    glyphs, max_cols = spec["glyphs"], spec["surfaces"]["doc"]["max_cols"]
    bad = {}
    for n, l in fences(lines):
        for ch in l:
            if not (" " <= ch <= "~") and ch not in glyphs:
                bad.setdefault(ch, n)
        if ASCII_ART.search(l):
            reasons.append(f"line {n}: +---+ ASCII-art corners in a fence; draw boxes with {glyphs}")
    for ch, n in bad.items():
        reasons.append(f"line {n}: {ch!r} (U+{ord(ch):04X}) in a fence is not a measured diagram glyph; use only ASCII and {glyphs}")
    tool = markdownlint()
    if not tool:
        reasons.append("markdownlint-cli2 is not installed (not on PATH or in a Nix profile): the check fails closed")
    else:
        config = json.loads(JSONC_COMMENT.sub("", LINT_CONFIG.read_text(encoding="utf-8")))
        config["config"]["MD013"]["code_block_line_length"] = max_cols  # the spec's doc width
        with tempfile.TemporaryDirectory() as d:  # no repo config can join in
            cfg = pathlib.Path(d) / LINT_CONFIG.name
            cfg.write_text(json.dumps(config), encoding="utf-8")
            r = subprocess.run([tool, "--config", str(cfg), "-"], input=text, capture_output=True, text=True, cwd=d, timeout=30)
        found = [f"line {m[1]}: {m[2]}" for m in (re.match(r"^stdin:(\S+) (?:error |warning )?(.*)$", l) for l in (r.stdout + r.stderr).splitlines()) if m]
        if r.returncode == 1 and found:
            reasons.extend(found)
        elif r.returncode != 0:
            reasons.append(f"markdownlint-cli2 failed (exit {r.returncode}): the check fails closed")
    return reasons


def main():
    ap = argparse.ArgumentParser(description="Prepare Markdown for a native Google Doc")
    ap.add_argument("src", help="Markdown in ('-' with --check: stdin)")
    ap.add_argument("--check", action="store_true", help="exit 1 with the reasons unless SRC is ready to import as a Doc")
    a = ap.parse_args()
    try:
        text = sys.stdin.read() if a.check and a.src == "-" else open(a.src, encoding="utf-8").read()
    except (OSError, UnicodeDecodeError) as e:
        sys.exit(f"{a.src}: unreadable ({e.__class__.__name__}): the check fails closed")
    if a.check:
        reasons = check(text)
        if reasons:
            sys.stderr.write("".join(f"- {r}\n" for r in reasons))
            sys.exit(1)
        return
    if not text.startswith("# "):
        sys.exit(f"{a.src}: the first line must be the '# Title' line")
    sys.stdout.write(prepare(text))


if __name__ == "__main__":
    main()
