#!/usr/bin/env python3
"""house-style's Doc gate, end to end: hook JSON in, the hook's stdout and exit out, plus
doc_md.py --check and the one drift check (style.json vs the markdownlint config).

    python3 plugins/house-style/tests/gate_test.py

Needs markdownlint-cli2 on PATH (or $HOUSE_STYLE_MARKDOWNLINT); CI installs the pinned one.
"""
import json, os, pathlib, re, subprocess, sys

HERE = pathlib.Path(__file__).resolve().parent
SKILL = HERE.parent / "skills" / "house-style"
GATE = SKILL / "scripts" / "doc-gate.py"
DOC_MD = SKILL / "scripts" / "doc_md.py"
FIX = HERE / "fixtures"
sys.path.insert(0, str(SKILL / "scripts"))
from common import STYLE  # noqa: E402
from doc_md import prepare  # noqa: E402

n = fail = 0


def check(ok, name):
    global n, fail
    n += 1
    if not ok:
        fail += 1
        print(f"FAIL {name}")


def gate(tool_input, env=None, raw=None):
    data = raw if raw is not None else json.dumps({"tool_name": "mcp__x__drive_create_file", "tool_input": tool_input})
    r = subprocess.run([sys.executable, str(GATE)], input=data, capture_output=True, text=True, env={**os.environ, **(env or {})}, timeout=60)
    out = json.loads(r.stdout) if r.stdout.strip() else None
    reason = (out or {}).get("hookSpecificOutput", {}).get("permissionDecisionReason", "")
    denied = (out or {}).get("hookSpecificOutput", {}).get("permissionDecision") == "deny"
    return r.returncode, denied, reason, r


def md(name):
    return (FIX / name).read_text(encoding="utf-8")


def doc(text, ctype="text/markdown"):
    return {"title": "Example", "textContent": text, "contentMimeType": ctype}


# allow
rc, denied, reason, r = gate(doc(md("pass.md")))
check(rc == 0 and not denied and r.stdout == "" and r.stderr == "", "pass: a prepared doc within the limits is allowed, silently")
check(prepare(md("pass.md")) == md("pass.md"), "pass: the fixture is a fixed point of doc_md (prepared)")
rc, denied, _, r = gate(doc("anything at all", "text/plain"))
check(rc == 0 and not denied and r.stdout == "", "not text/markdown: left alone (native-doc-guard owns the route)")
rc, denied, _, r = gate({"title": "An empty Doc", "mimeType": "application/vnd.google-apps.document"})
check(rc == 0 and not denied, "no content (an empty native Doc): left alone")

# deny
for name, want in [
    ("deny-title.md", r"line 1: not prepared"),
    ("deny-wide.md", r"MD013/line-length.*Expected: 78; Actual: 79"),
    ("deny-glyph.md", r"U\+2550\).*not a measured diagram glyph"),
    ("deny-ascii.md", r"\+---\+ ASCII-art corners"),
]:
    rc, denied, reason, _ = gate(doc(md(name)))
    check(rc == 0 and denied and re.search(want, reason) and "doc_md.py" in reason, f"{name}: denied, exit 0, reason names the problem and the fix")
rc, denied, reason, _ = gate(doc("no title line\n"))
check(denied and "'# Title'" in reason, "no # Title line: denied")
rc, denied, reason, _ = gate(doc(md("pass.md"), "Text/Markdown; charset=utf-8"))
check(not denied, "content type matched case-insensitively, parameters ignored")
rc, denied, reason, _ = gate({"Title": "x", "text_content": md("deny-wide.md"), "content_mime_type": "text/markdown"})
check(denied, "keys read case- and underscore-insensitively")

# fail closed
rc, denied, reason, _ = gate(None, raw="not json")
check(rc == 0 and denied and "fail closed" in reason, "unreadable hook input: denied (fail closed)")
rc, denied, reason, _ = gate({"title": "x", "contentMimeType": "text/markdown", "textContent": 42})
check(rc == 0 and denied and "fail closed" in reason, "text/markdown with an unreadable textContent: denied (fail closed)")
rc, denied, reason, _ = gate(None, raw=json.dumps({"tool_input": "{not json"}))
check(denied, "tool_input as an unparseable string: denied")
rc, denied, reason, _ = gate(doc(md("pass.md")), env={"HOUSE_STYLE_MARKDOWNLINT": "/nonexistent/markdownlint-cli2"})
check(rc == 0 and denied and "markdownlint-cli2 is not installed" in reason, "markdownlint-cli2 missing: denied, names the tool (fail closed)")

# doc_md.py --check as a CLI
for name, code in [("pass.md", 0), ("deny-wide.md", 1), ("deny-title.md", 1)]:
    r = subprocess.run([sys.executable, str(DOC_MD), "--check", str(FIX / name)], capture_output=True, text=True, timeout=60)
    check(r.returncode == code and (code == 0) == (r.stderr == ""), f"doc_md.py --check {name}: exit {code}")
r = subprocess.run([sys.executable, str(DOC_MD), "--check", "-"], input=md("deny-ascii.md"), capture_output=True, text=True, timeout=60)
check(r.returncode == 1 and "ASCII-art" in r.stderr, "doc_md.py --check - reads stdin")
r = subprocess.run([sys.executable, str(DOC_MD), str(FIX / "deny-title.md")], capture_output=True, text=True, timeout=60)
check(r.returncode == 0 and r.stdout.startswith("# Example Architecture Note"), "doc_md.py without --check still prepares (Title Case)")

# drift: one number, two files (markdownlint cannot read style.json)
cfg = json.loads(re.sub(r"(?m)^\s*//.*$|\s//[^\"\n]*$", "", (SKILL / "doc.markdownlint-cli2.jsonc").read_text(encoding="utf-8")))
check(cfg["config"]["MD013"]["code_block_line_length"] == STYLE["doc"]["diagram_max_cols"], "doc.markdownlint-cli2.jsonc's code_block_line_length == style.json's doc.diagram_max_cols")
check(cfg["config"]["MD013"].get("strict") is True, "MD013 strict: a run of ─ with no space past the limit is still flagged")

hooks = json.loads((HERE.parent / "hooks" / "hooks.json").read_text(encoding="utf-8"))
h = hooks["hooks"]["PreToolUse"][0]
check(h["matcher"] == "^mcp__.+__drive_create_file$" and h["hooks"][0]["onFailure"] == "block" and h["hooks"][0]["args"][0].endswith("/doc-gate.py"), "hooks.json: drive_create_file, onFailure block, runs doc-gate.py")

print(f"{n - fail}/{n} house-style gate cases pass")
sys.exit(1 if fail else 0)
