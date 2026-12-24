#!/usr/bin/env python3
"""Prepare Markdown for a native Google Doc: Title Case on headings, table header rows and
short bold lead-in lines (the same rules pdf.py applies). The output is sent as `textContent`
with `contentMimeType: text/markdown` to Kattakath Workspace's drive_create_file, which imports
it as a native Google Doc. Nothing here builds or uploads a .docx, ever.

    python3 scripts/doc_md.py report.md > report.doc.md
    python3 scripts/doc_md.py --check report.doc.md     # what the gate runs; exit 1 + reasons
    python3 scripts/doc_md.py --prepare report.md ...   # both: writes report.doc.md, then checks it
    python3 scripts/doc_md.py --meta report.doc.md      # {"title", "parent"} for drive_create_file

--check passes only Markdown that is ready to import, so the same text always passes or fails
the same way:
  - the first line is the `# Title` line;
  - it is already prepared (doc_md(x) == x);
  - markdownlint-cli2 finds nothing under doc.markdownlint-cli2.jsonc (diagram width, headings,
    fences). Without markdownlint-cli2 the check FAILS CLOSED and names the missing tool;
  - every fenced block uses only printable ASCII plus the diagram spec's glyphs, and no
    +---+ ASCII-art corners;
  - no <word> outside code: Drive's Markdown import reads it as HTML and DROPS it ("Tailor
    <company>" became "Tailor ", measured 2026-11-29 by agentic-jobseek). Autolinks
    (<https://...>, <a@b>) render as links and pass.

The Doc's title is the `# Title` text, nothing added (operator, 2026-12-22). Its folder is the
caller's, else the config's `docs_parent`, else My Drive root (--meta prints both); kattakath-workspace
denies a create with no folder when its `drive_inbox` setting is set.
"""
import argparse, json, os, pathlib, re, shutil, subprocess, sys, tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # siblings import under `python3 -I` too
from common import SKILL, diagram_spec, fence_problems, load_config, CONFIG, title_case_markdown  # noqa: E402

LINT_CONFIG = SKILL / "doc.markdownlint-cli2.jsonc"
JSONC_COMMENT = re.compile(r'(?m)^\s*//.*$|\s//[^"\n]*$')


ANGLE = re.compile(r"<(/?[A-Za-z][^<>\n]*)>")


def angle_tokens(md):
    """Unescaped <...> outside code: text the import would strip. Autolinks pass."""
    md = re.sub(r"```.*?```|~~~.*?~~~", "", md, flags=re.S)
    md = re.sub(r"`[^`\n]*`", "", md)
    return [t for t in ANGLE.findall(md) if not re.match(r"(https?|mailto):|[^\s@]+@[^\s@]+$", t)]


def title_of(text):
    """The Doc's title: the `# Title` line's text."""
    first = text.split("\n", 1)[0]
    return first[2:].strip() if first.startswith("# ") else None


def prepared_path(src):
    """report.md -> report.doc.md; a file already named *.doc.md is checked in place."""
    if src.endswith(".doc.md"):
        return src
    return (src[:-3] if src.endswith(".md") else src) + ".doc.md"


def tag_fences(lines):
    """A bare opening ``` fence becomes ```text (markdownlint's MD040 wants a language, and a
    diagram is text); closing fences and tagged ones are left alone."""
    out, inside = [], False
    for l in lines:
        s = l.lstrip()
        if s.startswith("```"):
            if not inside and s.rstrip() == "```":
                l = l[: len(l) - len(s)] + "```text"
            inside = not inside
        out.append(l)
    return out


def prepare(text):
    """The prepared Markdown: Title Case where pdf.py applies it, bold lead-ins as headings,
    and a language on every fence."""
    return "\n".join(tag_fences(title_case_markdown(text.split("\n"), bold_lines_as_headings=True)))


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
    reasons += [f"<{t}> is dropped by Drive's import; write [placeholder] or put it in a code span"
                for t in sorted(set(angle_tokens(text)))]
    try:
        max_cols = diagram_spec()["surfaces"]["doc"]["max_cols"]
        reasons += fence_problems(text, "doc", width=False)  # markdownlint's MD013 reports the width
    except RuntimeError as e:
        return reasons + [f"{e}: the check fails closed"]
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


def prepare_files(paths):
    """--prepare: for each SRC write SRC.doc.md (prepare), then check it; PASS names the file
    whose text goes, byte for byte, into textContent."""
    bad = 0
    for src in paths:
        out = prepared_path(src)
        try:
            text = open(src, encoding="utf-8").read()
        except (OSError, UnicodeDecodeError) as e:
            reasons = [f"unreadable ({e.__class__.__name__})"]
        else:
            if not text.startswith("# "):
                reasons = ["line 1: the first line must be the '# Title' line"]
            else:
                if out != src:
                    text = prepare(text)
                    open(out, "w", encoding="utf-8").write(text)
                reasons = check(text)
        bad += bool(reasons)
        print(f"FAIL  {src}" if reasons else f"PASS  {src} -> send {out} verbatim as textContent")
        for r in reasons:
            print(f"      - {r}")
    print(f"doc_md --prepare: {len(paths) - bad}/{len(paths)} PASS")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser(description="Prepare Markdown for a native Google Doc")
    ap.add_argument("src", nargs="+", help="Markdown in ('-' with --check: stdin); several with --prepare")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="exit 1 with the reasons unless SRC is ready to import as a Doc")
    mode.add_argument("--prepare", action="store_true", help="write SRC.doc.md for each SRC, then --check it")
    mode.add_argument("--meta", action="store_true", help='print {"title", "parent"} for drive_create_file')
    ap.add_argument("--config", help="identity config (default: $HOUSE_STYLE_CONFIG or ~/.config/house-style/config.json)")
    a = ap.parse_args()
    if a.prepare:
        sys.exit(prepare_files(a.src))
    if len(a.src) != 1:
        ap.error("one SRC, except with --prepare")
    a.src = a.src[0]
    try:
        text = sys.stdin.read() if a.check and a.src == "-" else open(a.src, encoding="utf-8").read()
    except (OSError, UnicodeDecodeError) as e:
        sys.exit(f"{a.src}: unreadable ({e.__class__.__name__}): the check fails closed")
    if a.meta:
        load_config(a.config)
        title = title_of(text)
        if not title:
            sys.exit(f"{a.src}: the first line must be the '# Title' line")
        print(json.dumps({"title": title, "parent": CONFIG.get("docs_parent")}, ensure_ascii=False))
        return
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
