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
from common import fence_problems, title_case  # noqa: E402
# Title Case (2.12.1, operator 2026-12-23): Gruber's rules (the titlecase package's) for what a
# word is, Chicago 8.161 for hyphens, and a code span as the ONE marker of an identifier: no
# published rule tells `gdoc` from a word, and a keep-list would be a second copy.
for src, want, label in [
        ("A Flow From `mermaid-ascii`", "A Flow From `mermaid-ascii`", "a code span is never recased"),
        ("Using `foo bar baz` here", "Using `foo bar baz` Here", "a multi-word code span is left whole"),
        ("the `gdoc` profile", "The `gdoc` Profile", "a code-span term keeps its case"),
        ("shipping on iOS and macOS", "Shipping on iOS and macOS", "mixed-case words keep their case"),
        ("the JSON api", "The JSON Api", "ALL-CAPS words keep their case"),
        ("read example.com today", "Read example.com Today", "a dotted word (domain, file) is left alone"),
        ("notes on v2.12 and x86_64", "Notes on v2.12 and x86_64", "a word with a digit is left alone"),
        ("a long-term plan", "A Long-Term Plan", "Chicago: every major part of a hyphenated compound"),
        ("a step-by-step guide", "A Step-by-Step Guide", "Chicago: small words inside a compound stay lower"),
        ("what to look for", "What to Look For", "the last word is capitalized even when small")]:
    check(title_case(src) == want, f"title_case: {label} ({src!r} -> {title_case(src)!r})")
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

# Inside a kattakath/skills checkout the gate checks with THAT tree's doc_md, not the installed
# copy (3.1.0: the installed gate refused Markdown the repo's newer doc_md had prepared).
def fake_repo(root, doc_md_src, name="kattakath"):
    (root / ".claude-plugin").mkdir(parents=True)
    (root / ".claude-plugin" / "marketplace.json").write_text(json.dumps({"name": name}), encoding="utf-8")
    s = root / "plugins" / "house-style" / "skills" / "house-style" / "scripts"
    s.mkdir(parents=True)
    (s / "doc_md.py").write_text(doc_md_src, encoding="utf-8")
    (root / "sub" / "dir").mkdir(parents=True)
    return str(root / "sub" / "dir")


def gate_in(cwd):
    return gate(None, raw=json.dumps({"tool_name": "mcp__x__drive_create_file", "cwd": cwd, "tool_input": doc(md("pass.md"))}))


REFUSE_ALL = "def check(text):\n    return ['REPO-COPY-RAN']\n"
with tempfile.TemporaryDirectory() as t:
    cwd = fake_repo(pathlib.Path(t) / "skills", REFUSE_ALL)
    rc, denied, reason, _ = gate_in(cwd)
    check(denied and "REPO-COPY-RAN" in reason, f"doc-gate: inside a kattakath/skills checkout, the checkout's doc_md checks ({reason[:80]!r})")
    cwd = fake_repo(pathlib.Path(t) / "broken", "raise ImportError('half-edited')\n")
    rc, denied, reason, _ = gate_in(cwd)
    check(denied and "fail closed" in reason and "half-edited" in reason, "doc-gate: the checkout's doc_md failing to load is a deny, never a fallback")
    cwd = fake_repo(pathlib.Path(t) / "other", REFUSE_ALL, name="someone-else")
    rc, denied, reason, _ = gate_in(cwd)
    check(not denied, "doc-gate: another marketplace's tree is ignored (the installed copy checks)")
rc, denied, reason, _ = gate_in("/")
check(not denied, "doc-gate: outside any checkout the installed copy checks, as before")

# ---- doc_style.py: the gdoc profile (style.json), one batch, and the --check read-back --------
# Fixtures (tests/fixtures/build_gdoc.py, placeholder text): read-doc-benchmark.json carries the
# benchmark Doc's measured styles as literals; read-doc-import.json is the import's shape (U+E907
# code markers, borderless tables, a details table with an empty first row, inline code).
import copy  # noqa: E402
STYLE_PY = SKILL / "scripts" / "doc_style.py"
PROFILE_PY = SKILL / "scripts" / "doc_profile.py"
BENCH, IMPORT, MARKERS = FIX / "read-doc-benchmark.json", FIX / "read-doc-import.json", FIX / "read-doc-markers.json"


def style_run(*a, inp=None):
    return subprocess.run([sys.executable, "-I", str(STYLE_PY), *a], input=inp, capture_output=True, text=True)


r = subprocess.run([sys.executable, "-I", str(PROFILE_PY), str(BENCH), "--diff"], capture_output=True, text=True)
check(r.returncode == 0 and "matches" in r.stderr, "doc_profile: the benchmark fixture's measured styles == style.json gdoc (no drift)")
G = STYLE["gdoc"]
G_MONO = STYLE["mono"]
check(G["heading_1"]["color"] == "primary" and G["heading_2"]["color"] == "primary"
      and all(G[r]["color"] == "text" for r in ("heading_3", "body", "bullet", "table_header", "table_body", "code")) and G["link"]["color"] == "primary",
      "gdoc: colours are roles by key (one source): H1/H2 and links primary, every other run the text role (M3 on-surface)")
check(all(G[r]["font"] == "text_font" for r in ("body", "bullet", "table_header", "table_body"))
      and all(G[r]["font"] == "font" for r in ("heading_1", "heading_2", "heading_3")) and STYLE["text_font"] == "Google Sans Text",
      "gdoc: M3 brand vs plain: headings take font (Google Sans), prose and tables text_font (Google Sans Text)")
check(G["page"]["mode"] == "PAGELESS", "gdoc: page.mode defaults to PAGELESS (operator, 2026-12-24; PAGES is the option)")
check(G["table_header"]["fill"] == G["details"]["fill"] == "container" and STYLE["tint"] == "E8F0FE" and G["table"]["vertical_rules"] is False,
      "gdoc: tables take the container role (dark-theme-safe) and horizontal rules; the shared tint role stays for the PDF (operator, 2026-12-23)")
check(not any(isinstance(v, str) and v.upper() in {STYLE[k].upper() for k in ("primary", "tint", "container", "border")}
              for role in G.values() for v in (role.values() if isinstance(role, dict) else [])),
      "gdoc: no hex copies a top-level colour; roles name the key")
check("categories" not in STYLE, "style.json: the 2.8 categories palette is retired")

def flat(stdout):
    """Every request of doc_style's output, in order, across its chunks."""
    return [q for c in json.loads(stdout)["chunks"] for q in c]


r = style_run(str(IMPORT))
out = json.loads(r.stdout) if r.returncode == 0 else {}
reqs = flat(r.stdout) if r.returncode == 0 else []
r1 = style_run("--chunk", "1", str(IMPORT))
one = json.loads(r1.stdout) if r1.returncode == 0 else {}
check(r.returncode == 0 and "-> " in r.stderr and out.get("revisionId") == "REV-DOC-IMPORT" and len(out["chunks"]) == 1
      and one.get("writeControl") == {"requiredRevisionId": "REV-DOC-IMPORT"} and one.get("requests") == reqs,
      "doc_style: runs under -I; a small batch is one chunk; --chunk 1 is the call, requiredRevisionId from the read")
ts_reqs = [q["updateTextStyle"] for q in reqs if "updateTextStyle" in q]
check(all("*" not in q["fields"] for k in ("updateTextStyle", "updateParagraphStyle", "updateTableCellStyle") for q in [x[k] for x in reqs if k in x]),
      "doc_style: no request uses fields '*'")
check(all("weight" in q["textStyle"]["weightedFontFamily"] for q in ts_reqs if "weightedFontFamily" in q["textStyle"]),
      "doc_style: every font family carries its weight (a bare family erases bold)")
check(not any("bold" in q["fields"].split(",") for q in ts_reqs if q["textStyle"].get("fontSize", {}).get("magnitude") == G["body"]["size"]),
      "doc_style: prose bold is never touched (bold is the author's)")


def apply(doc, reqs):
    """A model of documents.batchUpdate for the request types doc_style emits. A field named in
    `fields` but absent from the style is CLEARED, as the API documents."""
    doc = copy.deepcopy(doc)
    body = doc["tabs"][0]["documentTab"]["body"]["content"]

    def paras():
        for el in body:
            if "paragraph" in el:
                yield el
            for row in (el.get("table") or {}).get("tableRows", []):
                for cell in row["tableCells"]:
                    yield from (p for p in cell["content"] if "paragraph" in p)

    def setf(target, style, fields):
        for f in fields.split(","):
            if f in style:
                target[f] = copy.deepcopy(style[f])
            else:
                target.pop(f, None)

    for q in reqs:
        if "updateDocumentStyle" in q:
            u = q["updateDocumentStyle"]
            ds = doc["tabs"][0]["documentTab"].setdefault("documentStyle", {})
            if u["fields"] == "documentFormat.documentMode":
                ds.setdefault("documentFormat", {})["documentMode"] = u["documentStyle"]["documentFormat"]["documentMode"]
        elif "updateParagraphStyle" in q:
            u = q["updateParagraphStyle"]; g = u["range"]
            for p in paras():
                if g["startIndex"] < p["endIndex"] and p["startIndex"] < g["endIndex"]:
                    setf(p["paragraph"]["paragraphStyle"], u["paragraphStyle"], u["fields"])
        elif "updateTextStyle" in q:
            u = q["updateTextStyle"]; g = u["range"]
            for p in paras():
                for e in p["paragraph"]["elements"]:
                    if "textRun" in e and g["startIndex"] <= e["startIndex"] and e["endIndex"] <= g["endIndex"]:
                        ts = e["textRun"].setdefault("textStyle", {})
                        if "weightedFontFamily" in u["fields"].split(",") and "bold" not in u["textStyle"]:
                            ts.pop("bold", None)  # live 2026-12-23: a font write clears bold, weight or not
                        setf(ts, u["textStyle"], u["fields"])
        elif "updateTableCellStyle" in q:
            u = q["updateTableCellStyle"]
            loc = u.get("tableStartLocation") or u["tableRange"]["tableCellLocation"]["tableStartLocation"]
            t = next(el["table"] for el in body if el.get("startIndex") == loc["index"] and "table" in el)
            tr = u.get("tableRange")
            for ri, row in enumerate(t["tableRows"]):
                for ci, cell in enumerate(row["tableCells"]):
                    if tr:
                        r0, c0 = tr["tableCellLocation"]["rowIndex"], tr["tableCellLocation"]["columnIndex"]
                        if not (r0 <= ri < r0 + tr["rowSpan"] and c0 <= ci < c0 + tr["columnSpan"]):
                            continue
                    setf(cell.setdefault("tableCellStyle", {}), u["tableCellStyle"], u["fields"])
    return doc


imp = json.loads(IMPORT.read_text(encoding="utf-8"))["content"]
styled = apply(imp, reqs)
r = style_run("--check", "-", inp=json.dumps({"content": styled}))
check(r.returncode == 0 and "PASS" in r.stderr and "0 problem(s)" in r.stderr, "--check: the import with the batch applied passes the whole profile")
# A code span that must stay bold: one in a header cell (`gdoc` on the 2.12 showcase) and an
# author's **`x`**. The inline-code font write came after the bold write and cleared it (2.12.3).
MONO_RUN = {"weightedFontFamily": {"fontFamily": "Roboto Mono", "weight": 400}, "bold": True}
monob = copy.deepcopy(imp)
mbody = monob["tabs"][0]["documentTab"]["body"]["content"]
hdr_p = next(el for el in mbody if "table" in el)["table"]["tableRows"][0]["tableCells"][0]["content"][0]["paragraph"]
hdr_p["elements"] = [{"startIndex": 129, "endIndex": 131, "textRun": {"content": "Na", "textStyle": dict(MONO_RUN)}},  # `Na`me: code + text
                     {"startIndex": 131, "endIndex": 134, "textRun": {"content": "me\n", "textStyle": {"bold": True}}}]
for el in mbody:
    for e in (el.get("paragraph") or {}).get("elements", []):
        if e["startIndex"] == 30 and e["textRun"]["textStyle"].get("bold"):
            e["textRun"]["textStyle"] = dict(MONO_RUN)  # the author's **`bold`**
r = style_run("-", inp=json.dumps({"content": monob}))
mb = apply(monob, flat(r.stdout)) if r.returncode == 0 else monob
mruns = {e["startIndex"]: e["textRun"]["textStyle"] for el in mb["tabs"][0]["documentTab"]["body"]["content"]
         for p in ([el] if "paragraph" in el else [c for row in (el.get("table") or {}).get("tableRows", []) for cell in row["tableCells"] for c in cell["content"]])
         for e in p["paragraph"]["elements"] if "textRun" in e}
r = style_run("--check", "-", inp=json.dumps({"content": mb}))
check(r.returncode == 0 and "0 problem(s)" in r.stderr and mruns[129].get("bold") is True and mruns[30].get("bold") is True
      and mruns[129]["weightedFontFamily"]["fontFamily"] == mruns[30]["weightedFontFamily"]["fontFamily"] == "JetBrains Mono",
      f"doc_style: a bold code span (in a header cell, an author's **`x`**) is mono AND keeps its bold ({r.stderr.strip()[-120:]})")
def strip_defaults(o):
    """What documents.get returns: a field at its API default left out (live, 2026-12-23)."""
    if isinstance(o, dict):
        return {k: strip_defaults(v) for k, v in o.items() if not (k == "contentAlignment" and v == "TOP") and not (k == "dashStyle" and v == "SOLID")}
    return [strip_defaults(v) for v in o] if isinstance(o, list) else o
r = style_run("--check", "-", inp=json.dumps({"content": strip_defaults(styled)}))
check(r.returncode == 0 and "0 problem(s)" in r.stderr, "--check: a read that leaves out contentAlignment TOP and dashStyle SOLID still passes")
floaty = copy.deepcopy(styled)  # Docs reads lineSpacing 118 back as 117.99999 (live, 2026-12-23)
for el in floaty["tabs"][0]["documentTab"]["body"]["content"]:
    ps = (el.get("paragraph") or {}).get("paragraphStyle") or {}
    if ps.get("lineSpacing") == G["body"]["lineSpacing"]:
        ps["lineSpacing"] = G["body"]["lineSpacing"] - 0.00001
r = style_run("--check", "-", inp=json.dumps({"content": floaty}))
check(r.returncode == 0 and "0 problem(s)" in r.stderr, "--check: a float read (117.99999 for 118) is the profile value")
r = style_run("--check", str(IMPORT))
check(r.returncode == 1 and "FAIL" in r.stderr, "--check: the raw import fails")
for want, label in [(r"heading_3 run colour is 6750A4, profile says 1F1F1F", "a 2.8 heading colour is a difference"),
                    (r"heading_1 spaceAbove is 20, profile says 0", "a value inherited from the import's named style is a difference"),
                    (r"body run font is \('Arial', 400\)", "the import's inherited Arial is a difference"),
                    (r"code run font is \('Roboto Mono', 400\)", "Roboto Mono code is a difference"),
                    (r"link colour is 1155CC, profile says 0B57D0", "the import's link colour is a difference"),
                    (r"cell\(0,0\) borderTop is \(None, None, None\)", "a borderless cell is a difference"),
                    (r"cell\(0,0\) fill is None, profile says D9DEE5", "an untinted header row is a difference")]:
    check(re.search(want, r.stderr) is not None, f"--check: {label}")
bp = [p for p in styled["tabs"][0]["documentTab"]["body"]["content"] if "paragraph" in p]
h3 = next(p for p in bp if p["paragraph"]["paragraphStyle"].get("namedStyleType") == "HEADING_3")
INK = {"red": round(0x1F / 255, 3), "green": round(0x1F / 255, 3), "blue": round(0x1F / 255, 3)}
check(h3["paragraph"]["elements"][0]["textRun"]["textStyle"]["foregroundColor"]["color"]["rgbColor"] == INK
      and h3["paragraph"]["paragraphStyle"]["spaceAbove"] == {"magnitude": 14, "unit": "PT"},
      "doc_style: values are sent explicitly (a 1F1F1F H3, not a clear that falls back to the import's grey named style)")
prose = bp[1]["paragraph"]["elements"]
check(prose[1]["textRun"]["textStyle"].get("bold") is True, "doc_style: inline bold survives the prose restyle")
pts = prose[5]["textRun"]["textStyle"]
check(pts["weightedFontFamily"]["fontFamily"] == "JetBrains Mono" and pts["fontSize"]["magnitude"] == G["body"]["size"]
      and pts["foregroundColor"]["color"]["rgbColor"] == INK,
      "doc_style: inline code becomes the mono family at the prose size, its green replaced by the text colour")
check(prose[3]["textRun"]["textStyle"].get("underline") is True and prose[3]["textRun"]["textStyle"]["foregroundColor"]["color"]["rgbColor"]["blue"] == round(0xD0 / 255, 3),
      "doc_style: a link gets the link colour and underline after the prose clear")
tbls = [el for el in styled["tabs"][0]["documentTab"]["body"]["content"] if "table" in el]
det = tbls[1]["table"]["tableRows"]
check("backgroundColor" not in det[0]["tableCells"][0]["tableCellStyle"] and "backgroundColor" in det[1]["tableCells"][0]["tableCellStyle"]
      and "backgroundColor" not in det[1]["tableCells"][1]["tableCellStyle"], "doc_style: a details table (empty first row) tints its label column, not its header")
c00 = tbls[0]["table"]["tableRows"][0]["tableCells"][0]["tableCellStyle"]
check(c00["borderTop"]["width"]["magnitude"] == G["table"]["border"]["width"] and not c00["borderLeft"]["width"].get("magnitude")
      and not c00["borderRight"]["width"].get("magnitude"), "doc_style: horizontal rules only: top/bottom at the border width, left/right width 0")
ruled = copy.deepcopy(styled)
for el in ruled["tabs"][0]["documentTab"]["body"]["content"]:
    for row in el.get("table", {}).get("tableRows", []):
        for cell in row["tableCells"]:
            cell["tableCellStyle"]["borderLeft"]["width"] = {"magnitude": 0.75, "unit": "PT"}
r = style_run("--check", "-", inp=json.dumps(ruled))
check(r.returncode == 1 and "borderLeft width is 0.75, profile says None" in r.stderr, "--check: a vertical rule left on a cell is a difference")
with tempfile.TemporaryDirectory() as t:
    (pathlib.Path(t) / "styled.json").write_text(json.dumps(styled))
    r = subprocess.run([sys.executable, "-I", str(PROFILE_PY), str(pathlib.Path(t) / "styled.json")], capture_output=True, text=True)
    sp = json.loads(r.stdout) if r.returncode == 0 else {}
check(sp.get("details") == G["details"] and sp.get("table_header", {}).get("fill") == G["table_header"]["fill"],
      f"doc_profile: a styled import's details table (empty first row) reads back details.fill {G['details']['fill']} (2.11.3; got {sp.get('details')})")
mark = [p for p in bp if "" in p["paragraph"]["elements"][0]["textRun"]["content"]]
check(mark and mark[0]["paragraph"]["elements"][0]["textRun"]["textStyle"].get("weightedFontFamily", {}).get("fontFamily") != G_MONO,
      "doc_style: the U+E907 marker run is outside every code range (only the body-wide default reaches it)")
# size: a model copies the batch into the tool call (2.10.0 sent 42 requests here, 329 / 101 KB on a real Doc)
r = style_run(str(IMPORT))
size = len(r.stdout.encode())
# 2.11.1: +1 page mode, +1 per author-bold span (re-sent after the font write clears it)
check(len(reqs) <= 26 and size <= 7 * 1024, f"doc_style: the batch is coalesced (<= 26 requests, <= 7 KB; got {len(reqs)}, {size} B)")
check("\n" not in r.stdout.strip() and ": " not in r.stdout, "doc_style: the batch is printed compact (no indent, no spaces after separators)")
check(reqs[0] == {"updateDocumentStyle": {"documentStyle": {"documentFormat": {"documentMode": "PAGELESS"}}, "fields": "documentFormat.documentMode"}},
      "doc_style: the page mode comes first, from gdoc.page.mode")
first = [q.get("updateParagraphStyle", q.get("updateTextStyle", {})).get("range", {}) for q in reqs[1:3]]
check([g.get("startIndex") for g in first] == [1, 1], "doc_style: the two body-wide defaults follow it; every override follows them")
r = style_run("--page-mode", "PAGES", str(IMPORT))
pl = flat(r.stdout) if r.returncode == 0 else []
check(pl and pl[0]["updateDocumentStyle"]["documentStyle"]["documentFormat"]["documentMode"] == "PAGES" and pl[1:] == reqs[1:],
      "--page-mode PAGES: changes only the page-mode request")
r = style_run("--check", "-", inp=json.dumps({"content": styled}))
r2 = style_run("--check", "--page-mode", "PAGES", "-", inp=json.dumps({"content": styled}))
r3 = style_run("--check", "-", inp=json.dumps({"content": apply(json.load(open(IMPORT)).get("content", json.load(open(IMPORT))), pl)}))
check(r.returncode == 0 and r2.returncode == 1 and "documentMode is PAGELESS, profile says PAGES" in r2.stderr
      and r3.returncode == 1 and "documentMode is PAGES, profile says PAGELESS" in r3.stderr,
      "--check: the page mode is enforced (a PAGES Doc fails the PAGELESS default, and the reverse)")
check(style_run("--page-mode", "WIDE", str(IMPORT)).returncode != 0, "--page-mode: an unknown mode is refused")
r = style_run(str(IMPORT), "--heading-colors", str(FIX / "pass.md"))
check(r.returncode != 0 and "usage:" in r.stderr and not r.stdout, "--heading-colors: a usage error since 4.0.0 (retired; operator: always benchmark blue)")

# markers fixture: each code block's first line (after the fontless U+E907 run) is styled
r = style_run(str(MARKERS))
mreqs = flat(r.stdout) if r.returncode == 0 else []
code_fonts = [q["updateTextStyle"]["range"] for q in mreqs if "updateTextStyle" in q and q["updateTextStyle"]["textStyle"].get("weightedFontFamily", {}).get("fontFamily") == "JetBrains Mono"
              and q["updateTextStyle"]["textStyle"].get("fontSize", {}).get("magnitude") == G["code"]["size"]]
check([(g["startIndex"], g["endIndex"]) for g in code_fonts] == [(27, 54), (69, 128)], "markers: each code range starts after the marker and covers the first line")
dflt = next(q["updateTextStyle"] for q in mreqs if "updateTextStyle" in q)
check(dflt["range"]["startIndex"] == 1 and dflt["textStyle"]["weightedFontFamily"]["fontFamily"] == STYLE["text_font"] and "bold" not in dflt["fields"],
      "markers: in a code-heavy Doc the text default is still prose (text_font, no bold field)")
# Docs puts a code block's CLOSING U+E907 marker at the start of the NEXT paragraph; when that
# paragraph has text (a heading, measured on the 2.12 showcase), the block still ends there.
# 2.12.1 kept in_code on, so the prose after the heading was styled (and --check'd) as code.
import doc_style as DS  # noqa: E402
def _p(s, e, text, style="NORMAL_TEXT", marker=False):
    els = ([{"startIndex": s, "endIndex": s + 1, "textRun": {"content": "", "textStyle": {}}}] if marker else [])
    t0 = s + (1 if marker else 0)
    els.append({"startIndex": t0, "endIndex": e, "textRun": {"content": text, "textStyle": {}}})
    return {"startIndex": s, "endIndex": e, "paragraph": {"elements": els, "paragraphStyle": {"namedStyleType": style}}}
closing = {"body": {"content": [_p(1, 8, "a = 1\n", marker=True), _p(8, 14, "b = 2\n"),
                                 _p(14, 24, "Heading\n", "HEADING_2", marker=True), _p(24, 36, "Prose after\n"),
                                 _p(36, 43, "c = 3\n", marker=True), _p(43, 44, "\n", marker=False),
                                 _p(44, 60, "Prose again.\n", marker=True)]}}
roles = [(p[2]["startIndex"], p[3]) for p in DS.paragraphs(closing)]
check(roles == [(1, "code"), (8, "code"), (14, "heading_2"), (24, "body"), (36, "code"), (44, "body")],
      f"doc_style: a closing marker that leads a text paragraph ends the code block ({roles})")
r = style_run("--check", "-", inp=json.dumps({"documentId": "x", "body": {"content": []},
                                              "documentStyle": {"documentFormat": {"documentMode": "PAGELESS"}, **{k: {"magnitude": 72, "unit": "PT"} for k in ("marginTop", "marginBottom", "marginLeft", "marginRight")}}}))
check(r.returncode == 0 and "NOTHING CHECKED" in r.stderr, "--check: a Doc with nothing to check says so, not PASS")

# ---- the showcase: a real Doc, offline --------------------------------------------------
# fixtures/showcase: showcase.md (the source, its proof heading in lower case), read.json (the
# docs_read_doc of its native import, before styling; the name swapped for a same-length
# placeholder, ids replaced) and batch.json (doc_style's expected output). Every bug the 2.12
# showcase found has a check here against Docs' own JSON.
SHOW = FIX / "showcase"
REGEN = f"python3 -I {STYLE_PY.relative_to(HERE.parent)} {(SHOW / 'read.json').relative_to(HERE.parent)} > {(SHOW / 'batch.json').relative_to(HERE.parent)}"
sread = json.loads((SHOW / "read.json").read_text(encoding="utf-8"))
sbody = sread["tabs"][0]["documentTab"]["body"]["content"]


def ptext(p):
    return "".join(e["textRun"]["content"] for e in p["paragraph"]["elements"] if "textRun" in e).replace("", "").strip()


# Title Case (2.12.1): prepare(source) gives exactly the headings Docs imported
md_heads = [re.sub(r"`([^`]*)`", r"\1", ln.lstrip("#").strip()) for ln in prepare((SHOW / "showcase.md").read_text(encoding="utf-8")).splitlines()
            if re.match(r"#{1,6} ", ln)]
doc_heads = [ptext(el) for el in sbody if el.get("paragraph", {}).get("paragraphStyle", {}).get("namedStyleType", "").startswith("HEADING_")]
check(md_heads == doc_heads, f"showcase: prepare() gives the imported headings ({[a for a, b in zip(md_heads, doc_heads) if a != b][:2]})")
check("Title Case on mermaid-ascii, iOS, JSON, example.com, v2.12 and a Long-Term Step-by-Step Plan" in md_heads,
      "showcase: Title Case keeps a code span, iOS, JSON, example.com and v2.12; Chicago capitals the compounds (2.12.1)")
# the U+E907 closing marker on a heading (2.12.2): every heading is a heading, prose after a block is prose
sroles = __import__("collections").Counter(p[3] for p in DS.paragraphs(sread))
check(dict(sroles) == {"body": 11, "bullet": 23, "code": 59, "heading_1": 1, "heading_2": 8, "heading_3": 17, "table_body": 76, "table_header": 14},
      f"showcase: the paragraph roles are as measured on the real Doc ({dict(sroles)})")
check(not any(p[3] == "code" and p[2]["paragraph"]["paragraphStyle"].get("namedStyleType", "").startswith("HEADING_") for p in DS.paragraphs(sread)),
      "showcase: no heading is classed as code, the closing marker's included (2.12.2)")
# the whole batch, byte for byte
r = style_run(str(SHOW / "read.json"))
check(r.returncode == 0 and r.stdout == (SHOW / "batch.json").read_text(encoding="utf-8"),
      f"showcase: doc_style's batch matches batch.json (after an intended change: {REGEN})")
sbatch = flat(r.stdout) if r.returncode == 0 else []
# chunks (3.0.0): the agent sends what doc_style prints, one chunk per call, each chained on the
# last reply's revision; it never cuts or re-reads the batch itself
sparts = json.loads(r.stdout)["chunks"] if r.returncode == 0 else []
check(len(sparts) >= 3 and all(len(json.dumps(c, ensure_ascii=False, separators=(",", ":")).encode()) <= DS.CHUNK_BYTES for c in sparts),
      f"showcase: the 39 KB batch comes as chunks of at most {DS.CHUNK_BYTES} bytes ({[len(c) for c in sparts]} requests)")
calls = [json.loads(style_run("--chunk", str(k), *(["--revision", f"REV-REPLY-{k - 1}"] if k > 1 else []), str(SHOW / "read.json")).stdout)
         for k in range(1, len(sparts) + 1)]
check([c["requests"] for c in calls] == sparts and [c["writeControl"]["requiredRevisionId"] for c in calls]
      == ["REV-SHOWCASE"] + [f"REV-REPLY-{k}" for k in range(1, len(sparts))] and all(c["documentId"] == "SHOWCASE-DOC-ID" for c in calls),
      "doc_style --chunk K: each call carries chunk K, chunk 1 the read's revision, chunk K the --revision given")
r = style_run("--chunk", "2", str(SHOW / "read.json"))
check(r.returncode != 0 and "needs --revision" in r.stderr and r.stdout == "",
      "doc_style --chunk 2 without --revision is refused (a chunk is never sent unchained)")
r = style_run("--chunk", str(len(sparts) + 1), "--revision", "X", str(SHOW / "read.json"))
check(r.returncode != 0 and r.stdout == "", "doc_style --chunk past the last chunk is refused")
sstyled = apply(sread, sbatch)
r = style_run("--check", "-", inp=json.dumps(sstyled))
check(r.returncode == 0 and "0 problem(s)" in r.stderr, f"showcase: the batch applied passes --check ({r.stderr.strip()[-200:]})")
sruns = {e["startIndex"]: e["textRun"]["textStyle"] for el in sstyled["tabs"][0]["documentTab"]["body"]["content"]
         for p in ([el] if "paragraph" in el else [c for row in (el.get("table") or {}).get("tableRows", []) for cell in row["tableCells"] for c in cell["content"]])
         for e in p["paragraph"]["elements"] if "textRun" in e}
check(sruns[218].get("bold") is True and sruns[218]["weightedFontFamily"]["fontFamily"] == "JetBrains Mono",
      "showcase: the `gdoc` code span in a header cell is mono AND bold (2.12.3)")
# |---:| alignment: Docs' import keeps it (END on the wide table's Size, Weight and Line
# columns, read 2026-12-23) and doc_style must never touch it (the 2.12 report's finding 6,
# that the import drops it, was measured false on both showcase Docs)
wide = next(el for el in sstyled["tabs"][0]["documentTab"]["body"]["content"] if el.get("startIndex") == 3141)["table"]["tableRows"]
aligns = {tuple(c["content"][0]["paragraph"]["paragraphStyle"].get("alignment") for c in row["tableCells"]) for row in wide}
check(aligns == {("START",) * 3 + ("END",) * 3 + ("START",)} and not any("alignment" in q.get("updateParagraphStyle", {}).get("fields", "") for q in sbatch),
      f"showcase: |---:| columns stay right-aligned through the import and the restyle ({aligns})")
# the "None" chip stays (operator, 2026-12-24): the API cannot blank it, and the only way
# out (delete the block, re-insert its lines) drops the native block and shifts indexes;
# so doc_style sends style requests only, which is also what lets chunks share one read
kinds = {next(iter(q)) for q in sbatch}
check(kinds and all(k.startswith("update") for k in kinds),
      f"showcase: the batch only styles, never deletes or inserts ({sorted(kinds)})")
det = next(el for el in sstyled["tabs"][0]["documentTab"]["body"]["content"] if "table" in el)["table"]["tableRows"]
check("backgroundColor" not in det[0]["tableCells"][0]["tableCellStyle"]
      and all(DS.hex_read(row["tableCells"][0]["tableCellStyle"].get("backgroundColor")) == STYLE[G["details"]["fill"]] for row in det[1:])
      and all("backgroundColor" not in row["tableCells"][1]["tableCellStyle"] for row in det[1:]),
      "showcase: the details table fills its label column with container, not its header row (2.11.3)")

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
r = doc_check([("e.html", "<html><body><p>**not bold**</p></body></html>")])
check(r.returncode == 1 and "literal **bold**" in r.stdout, "doc_check: literal ** fails (raw .html input)")
r = doc_check([("e.json", export("<html><body><p>CafÃ©</p></body></html>"))])
check(r.returncode == 1 and "mojibake" in r.stdout, "doc_check: mojibake fails")
r = doc_check([("e.json", export("<html><body><p>Tailor  now</p></body></html>"))], source=("s.md", "# T\n\nTailor <company> now\n"))
check(r.returncode == 1 and "dropped <...> text: <company>" in r.stdout, "doc_check --source: a dropped <word> fails")
r = doc_check([("e.json", "{not json")])
check(r.returncode == 1 and "fails closed" in r.stdout, "doc_check: an unreadable export fails closed")
# 2026-12-29 fail-open: a still-base64 export had no literals to match and PASSed (0 bold spans).
B64BODY = base64.b64encode(b"<html><body><p>**bold** left raw</p></body></html>").decode() + "\n"
r = doc_check([("b64.html", B64BODY)])
check(r.returncode == 1 and "still base64" in r.stdout, "doc_check: a still-base64 .html export fails closed")
r = doc_check([("e.json", json.dumps({"title": "T", "content": base64.b64encode(B64BODY.encode()).decode()}))])
check(r.returncode == 1 and "still base64" in r.stdout, "doc_check: a double-encoded JSON export fails closed")
r = doc_check([("e.html", "<p>**not bold**</p>")])
check(r.returncode == 1 and "no <html> or <body>" in r.stdout, "doc_check: a fragment with no <html>/<body> fails closed")
r = doc_check([("e.json", export("<html><body></body></html>"))])
check(r.returncode == 1 and "no rendered text" in r.stdout, "doc_check: an export with no text fails closed")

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
