#!/usr/bin/env python3
"""house-style's Doc gate, end to end: hook JSON in, the hook's stdout and exit out, plus
doc_md.py --check and the one drift check (style.json vs the markdownlint config).

    python3 plugins/house-style/tests/gate_test.py

Needs markdownlint-cli2 on PATH (or $HOUSE_STYLE_MARKDOWNLINT); CI installs the pinned one.
"""
import json, os, pathlib, re, shutil, subprocess, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
SKILL = HERE.parent / "skills" / "house-style"
GATE = SKILL / "scripts" / "doc-gate.py"
DOC_MD = SKILL / "scripts" / "doc_md.py"
FIX = HERE / "fixtures"
sys.path.insert(0, str(SKILL / "scripts"))
from common import STYLE, diagram_spec  # noqa: E402
from doc_md import JSONC_COMMENT, prepare  # noqa: E402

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
for ct in ("text/plain", "text/html", ""):
    rc, denied, reason, r = gate(doc("# Title\n\nanything at all", ct))
    check(rc == 0 and denied and "becomes a Google Doc without the Markdown import" in reason, f"text as {ct or '(no type)'}, converted: denied (another door to a Doc)")
rc, denied, _, r = gate({**doc("plain notes", "text/plain"), "disableConversionToGoogleType": True})
check(rc == 0 and not denied and r.stdout == "", "text/plain kept as a file (conversion off): left alone")
rc, denied, _, r = gate(doc("a,b\n1,2\n", "text/csv"))
check(rc == 0 and not denied and r.stdout == "", "text/csv (becomes a Sheet): left alone")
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

# one source: the limits are read live from brain-signals' diagram-spec.json, never copied
spec = diagram_spec()
check(spec["surfaces"]["doc"]["max_cols"] == 78 and len(spec["glyphs"]) == 17, "the spec found is brain-signals' (doc 78, 17 glyphs)")
cfg = json.loads(JSONC_COMMENT.sub("", (SKILL / "doc.markdownlint-cli2.jsonc").read_text(encoding="utf-8")))
check("code_block_line_length" not in cfg["config"]["MD013"], "the lint config keeps no copy of the width")
check(cfg["config"]["MD013"].get("strict") is True, "MD013 strict: a run of ─ with no space past the limit is still flagged")
check("doc" not in STYLE, "style.json keeps no copy of the doc row")
narrow = HERE / "fixtures" / ".narrow-spec.json"
narrow.write_text(json.dumps({**spec, "surfaces": {**spec["surfaces"], "doc": {"max_cols": 77}}}), encoding="utf-8")
try:
    rc, denied, reason, _ = gate(doc(md("pass.md")), env={"HOUSE_STYLE_DIAGRAM_SPEC": str(narrow)})
    check(denied and "Expected: 77; Actual: 78" in reason, "the gate reads the spec live: a 77-column spec denies the 78-column fixture")
finally:
    narrow.unlink()
# the install layout: cache/<marketplace>/<plugin>/<version>, no repo sibling, found through
# Claude Code's installed_plugins.json (as on a real machine)
with tempfile.TemporaryDirectory() as t:
    cache = pathlib.Path(t) / "plugins" / "cache" / "kattakath"
    hs, bs = cache / "house-style" / "9.9.9", cache / "brain-signals" / "9.9.9"
    shutil.copytree(HERE.parent, hs, ignore=shutil.ignore_patterns("tests", "fonts"))
    shutil.copytree(HERE.parent.parent / "brain-signals" / "skills" / "diagram", bs / "skills" / "diagram")
    (pathlib.Path(t) / "plugins" / "installed_plugins.json").write_text(json.dumps(
        {"version": 2, "plugins": {"brain-signals@kattakath": [{"scope": "user", "installPath": str(bs), "version": "9.9.9"}]}}), encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k != "HOUSE_STYLE_DIAGRAM_SPEC"}
    payload = json.dumps({"tool_input": doc(md("deny-wide.md"))})
    r = subprocess.run([sys.executable, str(hs / "skills" / "house-style" / "scripts" / "doc-gate.py")], input=payload,
                       capture_output=True, text=True, env={**env, "CLAUDE_CONFIG_DIR": t}, timeout=60)
    check("Expected: 78; Actual: 79" in r.stdout, "installed layout: the spec is found through installed_plugins.json")
    r = subprocess.run([sys.executable, str(hs / "skills" / "house-style" / "scripts" / "doc-gate.py")], input=payload,
                       capture_output=True, text=True, env={**env, "CLAUDE_CONFIG_DIR": str(pathlib.Path(t) / "none")}, timeout=60)
    check("diagram-spec.json not found" in r.stdout, "installed layout without brain-signals: denied (fail closed)")

rc, denied, reason, _ = gate(doc(md("pass.md")), env={"HOUSE_STYLE_DIAGRAM_SPEC": "/nonexistent/diagram-spec.json"})
check(rc == 0 and denied and "diagram-spec.json not found" in reason, "no spec (brain-signals missing): denied (fail closed)")

# Under `python3 -I` (no script dir on sys.path, as agentic-jobseek runs it) every script
# still imports its siblings; and doc_md's output passes its own --check (MD040: a bare
# fence gets `text`).
bare = "# Example Note\n\nA flow.\n\n```\n┌──┐\n└──┘\n```\n\n```bash\necho ok\n```\n"
with tempfile.TemporaryDirectory() as t:
    src = pathlib.Path(t) / "in.md"
    src.write_text(bare, encoding="utf-8")
    r = subprocess.run([sys.executable, "-I", str(DOC_MD), str(src)], capture_output=True, text=True, timeout=60)
    check(r.returncode == 0 and "```text\n┌──┐" in r.stdout and "```bash" in r.stdout and r.stdout.count("```text") == 1,
          "doc_md.py runs under -I; a bare opening fence becomes ```text, closing and tagged fences stay")
    prepared = r.stdout
    for script in ("pdf.py", "font_probe.py"):
        h = subprocess.run([sys.executable, "-I", str(SKILL / "scripts" / script), "--help"], capture_output=True, text=True, timeout=60)
        check("No module named 'common'" not in h.stderr, f"{script} imports its siblings under -I")
rc, denied, reason, _ = gate(doc(prepared))
check(not denied, "doc_md output with a once-bare fence passes the gate (MD040 fixed by preparing)")
rc, denied, reason, _ = gate(doc(bare))
check(denied and "not prepared" in reason and "MD040" in reason, "a bare fence unprepared: denied, MD040 named")

# PDF gate: pdf.py checks every fence against the spec's pdf surface (97) BEFORE building,
# so the refusals need neither pandoc nor typst.
from common import fence_problems  # noqa: E402
PDF = SKILL / "scripts" / "pdf.py"
fence = lambda body: f"# Example Note\n\nText.\n\n```text\n{body}\n```\n"  # noqa: E731
ok97 = "┌" + "─" * 95 + "┐"
check(fence_problems(fence(ok97 + "   "), "pdf") == [], "pdf: a 97-column fence passes (trailing spaces not counted)")
wide_table = "| a | b |\n|---|---|\n| " + "x" * 150 + " | ✅ |\n"
check(fence_problems(f"# Example Note\n\n{wide_table}", "pdf") == [], "pdf: a wide pipe table outside a fence is not a diagram")


def pdf(md_text, env=None):
    with tempfile.TemporaryDirectory() as t:
        src = pathlib.Path(t) / "in.md"
        src.write_text(md_text, encoding="utf-8")
        r = subprocess.run([sys.executable, str(PDF), str(src), str(pathlib.Path(t) / "out.pdf")], capture_output=True,
                           text=True, env={**os.environ, **(env or {})}, timeout=60)
        return r, (pathlib.Path(t) / "out.pdf").exists()


r, built = pdf(fence("┌" + "─" * 96 + "┐"))
check(r.returncode == 1 and not built and "98 columns in a fence; the pdf limit is 97" in r.stderr, "pdf: 98 columns refused, nothing built")
r, built = pdf(fence("╔══╗"))
check(r.returncode == 1 and not built and "U+2554" in r.stderr, "pdf: a glyph outside the set refused")
r, built = pdf(fence("+----+"))
check(r.returncode == 1 and "ASCII-art" in r.stderr, "pdf: +---+ art refused")
r, built = pdf(fence(ok97), env={"HOUSE_STYLE_DIAGRAM_SPEC": "/nonexistent/diagram-spec.json"})
check(r.returncode == 1 and not built and "diagram-spec.json not found" in r.stderr, "pdf: no spec, refused (nothing built)")

hooks = json.loads((HERE.parent / "hooks" / "hooks.json").read_text(encoding="utf-8"))
h = hooks["hooks"]["PreToolUse"][0]
check(h["matcher"] == "^mcp__.+__drive_create_file$" and h["hooks"][0]["onFailure"] == "block" and h["hooks"][0]["args"][0].endswith("/doc-gate.py"), "hooks.json: drive_create_file, onFailure block, runs doc-gate.py")

# ---- doc_style.py: the post-import code-block styling batch -----------------------------
STYLE_PY = SKILL / "scripts" / "doc_style.py"
r = subprocess.run([sys.executable, "-I", str(STYLE_PY), str(FIX / "read-doc.json")], capture_output=True, text=True)
out = json.loads(r.stdout) if r.returncode == 0 else {}
reqs = out.get("requests", [])
ranges = [(q["updateTextStyle"]["range"]["startIndex"], q["updateTextStyle"]["range"]["endIndex"]) for q in reqs if "updateTextStyle" in q]
check(r.returncode == 0 and "2 code block(s) -> 4 request(s)" in r.stderr, "doc_style: runs under -I, 2 blocks -> 4 requests")
check(ranges == [(17, 43), (68, 81)], "doc_style: consecutive code paragraphs merge from the first code run; a mixed inline-code paragraph is left alone")
check(all(q["updateTextStyle"]["textStyle"]["weightedFontFamily"] == {"fontFamily": "JetBrains Mono", "weight": 400}
          and q["updateTextStyle"]["fields"] == "weightedFontFamily" for q in reqs if "updateTextStyle" in q),
      "doc_style: the family always carries weight 400 (a bare family erases bold)")
check(all(q["updateParagraphStyle"]["paragraphStyle"] == {"lineSpacing": 100} for q in reqs if "updateParagraphStyle" in q),
      "doc_style: lineSpacing 100 on every block")
check(out.get("documentId") == "DOC-ID-EXAMPLE" and out.get("writeControl") == {"requiredRevisionId": "REV-EXAMPLE"},
      "doc_style: documentId and requiredRevisionId come from the read")
bare = json.dumps(json.loads((FIX / "read-doc.json").read_text(encoding="utf-8"))["content"])
r2 = subprocess.run([sys.executable, "-I", str(STYLE_PY), "-"], input=bare, capture_output=True, text=True)
check(r2.returncode == 0 and json.loads(r2.stdout)["requests"] == reqs, "doc_style: a bare documents.get (no connector wrapper) reads the same, from stdin")

# ---- doc_style.py --heading-colors: categorical heading colours, same batch ---------------
def luminance(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    c = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


cats = STYLE["categories"]
check(len(cats) >= 5, "style.json: at least 5 named categories")
for name, h in cats.items():  # WCAG 2.x relative luminance; white has L = 1
    ratio = 1.05 / (luminance(h) + 0.05)
    check(ratio >= 4.5, f"style.json categories.{name} #{h}: {ratio:.2f}:1 on white, WCAG AA needs 4.5")
check(len(set(cats.values()) | {STYLE["primary"]}) == len(cats) + 1, "style.json: categories are distinct and none copies primary")

HFIX = FIX / "read-doc-headings.json"
tmp = pathlib.Path(tempfile.mkdtemp())


def colours(mapping):
    p = tmp / "map.json"
    p.write_text(json.dumps(mapping), encoding="utf-8")
    return subprocess.run([sys.executable, "-I", str(STYLE_PY), str(HFIX), "--heading-colors", str(p)], capture_output=True, text=True)


base = subprocess.run([sys.executable, "-I", str(STYLE_PY), str(HFIX)], capture_output=True, text=True)
r = colours({"Agent: What Runs": "green", "box: where it runs": "red"})  # the 2nd is the source spelling, Title-Cased
out = json.loads(r.stdout) if r.returncode == 0 else {}
hreqs = [q for q in out.get("requests", []) if "foregroundColor" in q.get("updateTextStyle", {}).get("textStyle", {})]
check(r.returncode == 0 and "1 code block(s), 2 heading(s) coloured -> 4 request(s)" in r.stderr, "heading-colors: 1 code block + 2 headings -> 4 requests")
check(out.get("requests", [])[:2] == json.loads(base.stdout)["requests"], "heading-colors: the code-block requests come first, unchanged, in the same batch")
check([q["updateTextStyle"]["range"] for q in hreqs] == [{"startIndex": 13, "endIndex": 29, "tabId": "t.0"}, {"startIndex": 40, "endIndex": 58, "tabId": "t.0"}],
      "heading-colors: one range per mapped heading (multi-run heading included), newline excluded, tabId kept")
check(all(q["updateTextStyle"]["fields"] == "foregroundColor" and list(q["updateTextStyle"]["textStyle"]) == ["foregroundColor"] for q in hreqs),
      "heading-colors: foregroundColor only, no font field (a bare family erases bold)")
g = hreqs[0]["updateTextStyle"]["textStyle"]["foregroundColor"]["color"]["rgbColor"] if hreqs else {}
check(g == {"red": 0x14 / 255, "green": 0x6C / 255, "blue": 0x2E / 255}, "heading-colors: the colour is style.json's hex as 0-1 rgbColor")
check(out.get("writeControl") == {"requiredRevisionId": "REV-HEADINGS"}, "heading-colors: requiredRevisionId unchanged")
r = colours({"Agent: What Runs": "chartreuse"})
check(r.returncode == 1 and r.stdout == "" and "unknown category key 'chartreuse'" in r.stderr and "green" in r.stderr, "heading-colors: an unknown key fails, names the palette, writes nothing")
r = colours({"Agent: What Runs": "green", "Agent: What Run": "green"})
check(r.returncode == 1 and r.stdout == "" and "'Agent: What Run' matches no heading" in r.stderr, "heading-colors: a map entry matching no heading fails (no silent uncoloured Doc)")
r = colours({"Box: body": "red"})
check(r.returncode == 1 and "matches no heading" in r.stderr, "heading-colors: body text that looks like a heading is not a heading")
r = colours(["green"])
check(r.returncode == 1 and r.stdout == "", "heading-colors: a map that is not an object fails")
check(base.returncode == 0 and "heading" not in base.stderr, "doc_style without --heading-colors: unchanged output and message")

# ---- doc_style.py: Docs' U+E907 code-block markers, and the --check read-back ---------------
# read-doc-markers.json has the SHAPE of a real read (2026-12-23), placeholder text: a block's
# first paragraph opens with a fontless U+E907 run, and a marker paragraph closes it. 2.8.1
# counted that run, skipped every first line, and nothing noticed (doc_check skips code fonts).
import copy  # noqa: E402
MFIX = FIX / "read-doc-markers.json"
mdoc = json.loads(MFIX.read_text(encoding="utf-8"))["content"]
paras = mdoc["tabs"][0]["documentTab"]["body"]["content"]
check(all(sum(len(e["textRun"]["content"]) for e in p["paragraph"]["elements"]) == p["endIndex"] - p["startIndex"] for p in paras),
      "markers fixture: every paragraph's text length equals its index span")
r = subprocess.run([sys.executable, "-I", str(STYLE_PY), str(MFIX)], capture_output=True, text=True)
mreqs = json.loads(r.stdout)["requests"] if r.returncode == 0 else []
fonts = [q["updateTextStyle"]["range"] for q in mreqs if "updateTextStyle" in q]
check([(g["startIndex"], g["endIndex"]) for g in fonts] == [(27, 54), (69, 128)],
      "markers: each block's range starts at its first code run (after the marker) and covers the first line")


def apply(doc, reqs):
    """A model of documents.batchUpdate for these two request types: a font on every run inside
    the range, lineSpacing on every paragraph the range overlaps."""
    doc = copy.deepcopy(doc)
    for p in doc["tabs"][0]["documentTab"]["body"]["content"]:
        for q in reqs:
            if "updateTextStyle" in q and "weightedFontFamily" in q["updateTextStyle"]["textStyle"]:
                g = q["updateTextStyle"]["range"]
                for e in p["paragraph"]["elements"]:
                    if g["startIndex"] <= e["startIndex"] and e["endIndex"] <= g["endIndex"]:
                        e["textRun"]["textStyle"]["weightedFontFamily"] = q["updateTextStyle"]["textStyle"]["weightedFontFamily"]
            if "updateParagraphStyle" in q:
                g = q["updateParagraphStyle"]["range"]
                if g["startIndex"] < p["endIndex"] and p["startIndex"] < g["endIndex"]:
                    p["paragraph"]["paragraphStyle"]["lineSpacing"] = 100
    return doc


def readback(doc):
    return subprocess.run([sys.executable, "-I", str(STYLE_PY), "--check", "-"], input=json.dumps({"content": doc}), capture_output=True, text=True)


r = readback(apply(mdoc, mreqs))
check(r.returncode == 0 and "PASS: 2 code block(s), 0 problem(s)" in r.stderr, "--check: the batch applied in full passes, both blocks counted")
r = readback(mdoc)
check(r.returncode == 1 and "FAIL: 2 code block(s)" in r.stderr and "[27,36) code run is Roboto Mono 400" in r.stderr,
      "--check: an unstyled Doc fails and names the run")
# The 2026-12-23 failure: block 1 styled from its 2nd line, block 2 not at all (font request ignored)
partial = apply(mdoc, [{"updateTextStyle": {"range": {"startIndex": 36, "endIndex": 54}, "textStyle": {"weightedFontFamily": {"fontFamily": "JetBrains Mono", "weight": 400}}}},
                       {"updateParagraphStyle": {"range": {"startIndex": 36, "endIndex": 54}}},
                       {"updateParagraphStyle": {"range": {"startIndex": 84, "endIndex": 128}}}])
r = readback(partial)
check(r.returncode == 1 and "[27,36) code run is Roboto Mono" in r.stderr and "[69,84) code run is Roboto Mono" in r.stderr
      and "[36,45)" not in r.stderr and "[26,36) code paragraph lineSpacing is default" in r.stderr,
      "--check: the partial styling of 2026-12-23 fails on exactly the missed runs and paragraphs")
r = readback({"documentId": "x", "body": {"content": [{"startIndex": 1, "endIndex": 6, "paragraph": {"elements": [
    {"startIndex": 1, "endIndex": 6, "textRun": {"content": "text\n", "textStyle": {}}}], "paragraphStyle": {}}}]}})
check(r.returncode == 0 and "NOTHING CHECKED: 0 code block(s)" in r.stderr, "--check: a Doc with no code blocks says nothing was checked, not PASS")
shutil.rmtree(tmp)

# ---- doc_md: angle-bracket lint, --prepare, --meta ---------------------------------------
from doc_md import angle_tokens, check as md_check  # noqa: E402
check(angle_tokens("Tailor <company> now") == ["company"], "doc_md: a <word> outside code is caught")
check(angle_tokens("see <https://example.invalid> or <a@example.invalid>, `<x>`\n```text\n<y>\n```\n") == [],
      "doc_md: autolinks, code spans and fences pass")
check(any("<company> is dropped" in r for r in md_check("# Title\n\nTailor <company> now.\n")), "doc_md --check: refuses a <word> the import drops")
# A line starting "#Word" (a hashtag) is text, not a heading; prepare crashed on it (2026-12-22).
check(prepare("# a title\n\n#BuildTools and more\n\n## next part\n") == "# A Title\n\n#BuildTools and more\n\n## Next Part\n",
      "doc_md: a '#Word' line is left alone, not read as a heading")
for line in ("#", "#123", "##Word", "#BuildTools #DevEx"):
    check(prepare(f"# t\n\n{line}\n") == f"# T\n\n{line}\n", f"doc_md: {line!r} (no space after the hashes) is plain text")
SCRIPTS = SKILL / "scripts"
with tempfile.TemporaryDirectory() as d:
    src = pathlib.Path(d) / "report.md"
    src.write_text("# platform migration plan\n\nBody text.\n", encoding="utf-8")
    r = subprocess.run([sys.executable, "-I", str(SCRIPTS / "doc_md.py"), "--prepare", str(src)], capture_output=True, text=True, timeout=120)
    out = pathlib.Path(d) / "report.doc.md"
    check(r.returncode == 0 and out.is_file() and out.read_text(encoding="utf-8").startswith("# Platform Migration Plan")
          and "send " + str(out) + " verbatim" in r.stdout, "doc_md --prepare: writes .doc.md, checks it, names the file to send")
    cfg = pathlib.Path(d) / "config.json"
    cfg.write_text(json.dumps({"identity": {"owner": "a@example.invalid"}, "docs_parent": "FOLDER-ID-EXAMPLE"}), encoding="utf-8")
    r = subprocess.run([sys.executable, "-I", str(SCRIPTS / "doc_md.py"), "--meta", "--config", str(cfg), str(out)], capture_output=True, text=True)
    check(r.returncode == 0 and json.loads(r.stdout) == {"title": "Platform Migration Plan", "parent": "FOLDER-ID-EXAMPLE"},
          "doc_md --meta: the title is the # Title text; the parent comes from docs_parent")
    cfg.write_text(json.dumps({"identity": {}}), encoding="utf-8")
    r = subprocess.run([sys.executable, "-I", str(SCRIPTS / "doc_md.py"), "--meta", "--config", str(cfg), str(out)], capture_output=True, text=True)
    check(r.returncode == 0 and json.loads(r.stdout)["parent"] is None, "doc_md --meta: no docs_parent, parent null (My Drive root)")

# ---- doc_check: the post-create render check on the HTML export ----------------------------
import base64  # noqa: E402
GOOD = '<html><body><h1>Title</h1><p><span style="font-weight:700">Bold</span> text</p><p><span style="font-family:&quot;JetBrains Mono&quot;">## a comment</span></p></body></html>'
def export(body, title="Example Doc"):
    return json.dumps({"title": title, "content": base64.b64encode(body.encode("utf-8")).decode()})
def doc_check(files, source=None):
    with tempfile.TemporaryDirectory() as d:
        paths = []
        for i, (name, body) in enumerate(files):
            p = pathlib.Path(d) / name
            p.write_text(body, encoding="utf-8")
            paths.append(str(p))
        args = (["--source", str(pathlib.Path(d) / source[0])] if source else []) + paths
        if source:
            (pathlib.Path(d) / source[0]).write_text(source[1], encoding="utf-8")
        return subprocess.run([sys.executable, "-I", str(SCRIPTS / "doc_check.py"), *args], capture_output=True, text=True)
r = doc_check([("e.json", export(GOOD))])
check(r.returncode == 0 and "PASS  Example Doc  (1 bold spans)" in r.stdout, "doc_check: a clean export passes; a # in a code font is not a heading")
r = doc_check([("e.html", "<p>**not bold**</p>")])
check(r.returncode == 1 and "literal **bold**" in r.stdout, "doc_check: literal ** fails (raw .html input)")
r = doc_check([("e.json", export("<p>CafÃ©</p>"))])
check(r.returncode == 1 and "mojibake" in r.stdout, "doc_check: mojibake fails")
r = doc_check([("e.json", export("<p>Tailor  now</p>"))], source=("s.md", "# T\n\nTailor <company> now\n"))
check(r.returncode == 1 and "dropped <...> text: <company>" in r.stdout, "doc_check --source: a dropped <word> fails")
r = doc_check([("e.json", "{not json")])
check(r.returncode == 1 and "fails closed" in r.stdout, "doc_check: an unreadable export fails closed")

# ---- doc_replace: create -> verify -> relink -> retire --------------------------------------
OLD, NEW = "OLD" + "o" * 25, "NEW" + "n" * 25
def replace(pointer_text, body, write=True):
    with tempfile.TemporaryDirectory() as d:
        ptr = pathlib.Path(d) / "pointers.md"
        ptr.write_text(pointer_text, encoding="utf-8")
        exp = pathlib.Path(d) / "e.json"
        exp.write_text(export(body), encoding="utf-8")
        r = subprocess.run([sys.executable, "-I", str(SCRIPTS / "doc_replace.py"), str(ptr), "report", OLD, NEW, str(exp)] + (["--write"] if write else []),
                           capture_output=True, text=True)
        return r, ptr.read_text(encoding="utf-8")
r, after = replace(f"# Pointers\n\n- report: {OLD}\n", "<p>**raw**</p>")
check(r.returncode == 1 and "RETIRE" not in r.stdout and OLD in after, "doc_replace: a failing export refuses; the old Doc stays linked, no RETIRE")
r, after = replace(f"- report: {OLD}\n- Report: {OLD}\n", GOOD)
check(r.returncode == 1 and "2 \"- report: \" lines" in r.stdout, "doc_replace: two pointer lines refuse")
r, after = replace(f"- report: {OLD}\n", GOOD, write=False)
check(r.returncode == 0 and "would relink" in r.stdout and OLD in after and "RETIRE" not in r.stdout, "doc_replace: dry run changes nothing")
r, after = replace(f"# Pointers\n\n- report: {OLD}\n\n## Log\n\n- earlier\n\n## Next\n", GOOD)
check(r.returncode == 0 and r.stdout.strip().endswith(f"RETIRE {OLD}") and f"- report: {NEW}" in after
      and after.index("replaced by " + NEW) < after.index("## Next"), "doc_replace --write: relinks, logs under ## Log, then prints RETIRE")

print(f"{n - fail}/{n} house-style gate cases pass")
sys.exit(1 if fail else 0)
