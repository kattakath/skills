#!/usr/bin/env python3
"""Did a Markdown -> Google Doc import render? The ONE post-create check for a native Doc.

    drive_download_file_content {fileId, exportMimeType: text/html}  -> save the reply as export.json
    python3 -I scripts/doc_check.py export.json [--source report.doc.md]

Reads the Doc's HTML EXPORT, never drive_read_file_content: that tool's Markdown view escapes
markup (\\*\\*, \\#) and mis-decodes emoji, so it reports defects the Doc does not have
(measured 2026-11-29 by agentic-jobseek: 0 literal ** and 46 bold spans in the export).

FAIL when the rendered text holds:
  - literal Markdown that should have rendered: **bold**, a leading "# ", a "|---|" table rule;
  - mojibake: UTF-8 read as Latin-1 (e.g. "ð\\x9f", "â€", "Ã©");
  - escaped markup: "\\*", "\\#";
  - with --source: a <word> of the Markdown that the import dropped;
  - input that is not a decoded HTML export (fails closed, never passes on nothing):
    still-base64 content, no <html>/<body>, or no rendered text to check.
Text in a monospace font (a code block) is skipped: a "# comment" there is correct.
Input: the connector's saved JSON ({content: base64, title}) or a raw .html file.
Adopted from agentic-jobseek's scripts/doc-render-check.py (2026-12-22); house-style is its home.
"""
import base64, html, json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # siblings import under `python3 -I` too
from doc_md import angle_tokens  # noqa: E402

MOJIBAKE = re.compile("ð\x9f|ð[\x80-\xbf]|â€|Ã[\x80-\xbf©¨¢¤]")
LITERAL = {
    "literal **bold**": re.compile(r"\*\*[^*\n]+\*\*"),
    "literal heading #": re.compile(r"(^|\n)\s*#{1,6} "),
    "literal table rule": re.compile(r"\|\s*:?-{3,}"),
    "escaped markup": re.compile(r"\\[*#_]"),
}


B64 = re.compile(r"[A-Za-z0-9+/=\s]+")


def not_html(raw, text):
    """Why raw is not a decoded HTML export, or None. Every text check above finds nothing in
    base64 or in a body with no tags, so such input must fail here instead of passing
    (2026-12-29: a still-base64 export PASSed with 0 bold spans)."""
    if raw.strip() and "<" not in raw and B64.fullmatch(raw.strip()):
        return "export is still base64: decode it (or pass the connector's JSON) - fails closed"
    if not re.search(r"<(html|body)\b", raw, re.I):
        return "not an HTML export (no <html> or <body>) - fails closed"
    if not text.strip():
        return "no rendered text to check - fails closed"
    return None


def text_of(path):
    """(title, rendered text without code, raw HTML)."""
    raw = open(path, encoding="utf-8").read()
    title = path
    if raw.lstrip().startswith("{"):
        d = json.loads(raw)
        title = d.get("title", path)
        raw = base64.b64decode(d["content"]).decode("utf-8")
    body = re.sub(r"<(style|script)\b.*?</\1>", "", raw, flags=re.S | re.I)
    body = re.sub(r"<span[^>]*font-family:[^\">]*(Mono|Courier|Consolas)[^>]*>.*?</span>", "", body, flags=re.S | re.I)
    body = re.sub(r"<br\s*/?>|</(p|li|h\d|tr|td)>", "\n", body, flags=re.I)
    return title, html.unescape(re.sub(r"<[^>]+>", "", body)), raw


def check(path, source=None):
    """(title, [failure], bold span count)."""
    title, text, raw = text_of(path)
    bad = not_html(raw, text)
    if bad:
        return title, [bad], 0
    fails = [name for name, rx in LITERAL.items() if rx.search(text)]
    if MOJIBAKE.search(text):
        fails.append("mojibake")
    if source:
        lost = sorted({t for t in angle_tokens(open(source, encoding="utf-8").read()) if t not in text})
        if lost:
            fails.append("dropped <...> text: " + ", ".join(f"<{t}>" for t in lost[:8]))
    return title, fails, len(re.findall(r"font-weight:\s*(700|bold)", raw))


def main(argv):
    src = None
    if argv[:1] == ["--source"]:
        if len(argv) < 2:
            argv = []
        else:
            src, argv = argv[1], argv[2:]
    if not argv:
        sys.exit("usage: doc_check.py [--source SRC.doc.md] EXPORT.json|EXPORT.html ...")
    bad = 0
    for p in argv:
        try:
            title, fails, bold = check(p, src)
        except (OSError, ValueError, KeyError, UnicodeDecodeError) as e:
            title, fails, bold = p, [f"unreadable export ({e.__class__.__name__}): fails closed"], 0
        bad += bool(fails)
        print(f"{'FAIL' if fails else 'PASS'}  {title}  ({bold} bold spans){'  ' + ', '.join(fails) if fails else ''}")
    print(f"doc_check: {len(argv) - bad}/{len(argv)} PASS")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
