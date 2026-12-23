#!/usr/bin/env python3
"""Build the post-import styling for a native Google Doc: the `requests` for ONE
docs_update_doc (documents.batchUpdate) call, from that Doc's docs_read_doc JSON.

    docs_read_doc {documentId}            -> save the JSON as doc.json
    python3 scripts/doc_style.py doc.json > requests.json
    docs_update_doc {documentId, requests: <requests.json>, writeControl: {requiredRevisionId}}

Why: Docs' Markdown import draws a code block in Roboto Mono, which has NO box-drawing glyphs.
On screen the browser substitutes a fallback whose ─ is wider than a letter, so a box's right
│ lands inside it (measured in Chrome, 2026-12-22); the PDF export hides it (there the
fallback is Courier New at the same advance). Every code-block paragraph therefore gets:
  - weightedFontFamily JetBrains Mono, weight 400 (it HAS the glyphs, one advance for all).
    The weight is always sent: a font family set without a weight erases bold;
  - lineSpacing 100 (the 1.15 default leaves gaps between a box's lines).
Measured on screen: JetBrains Mono alone aligns the columns, lineSpacing 100 alone does not,
both together draw solid boxes.

A code-block paragraph is one whose text runs are in a monospace family the import uses
(Roboto Mono) or this step sets (JetBrains Mono), so a second run is a no-op restyle.
Consecutive code paragraphs are styled as one range. The output also carries the read's
revisionId, for writeControl.requiredRevisionId (no write over an edit made since the read).
The script makes no MCP call itself: the agent does both calls, as the connector is the
only Google route (kattakath-workspace).

Heading colours (optional), in the SAME batch:

    python3 scripts/doc_style.py doc.json --heading-colors map.json > requests.json

map.json maps heading text to a category key of style.json's "categories" palette:
    {"Agent: What Runs": "green", "Box: Where It Runs": "red"}
A key matches a HEADING_1..6 paragraph whose text equals it, or equals its Title Case (so the
source Markdown's spelling works too). Each matched heading gets ONE updateTextStyle with
foregroundColor only: no font field, so bold and weight are untouched. A heading not in the
map is left alone. An unknown category key, or a map entry that matches no heading (a typo
would otherwise give an uncoloured Doc and exit 0), exits 1 with nothing on stdout.
"""
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # siblings import under `python3 -I` too
from common import STYLE, title_case  # noqa: E402

CODE_FONTS = {"Roboto Mono", "JetBrains Mono"}
FONT = {"fontFamily": "JetBrains Mono", "weight": 400}


def _tabs(doc):
    return doc.get("tabs") or [{"documentTab": {"body": doc.get("body", {})}, "tabProperties": {}}]


def code_ranges(doc):
    """[(tabId, start, end)] of runs of consecutive code-block paragraphs, per tab."""
    out = []
    for tab in _tabs(doc):
        tab_id = (tab.get("tabProperties") or {}).get("tabId")
        cur = None
        for el in ((tab.get("documentTab") or {}).get("body") or {}).get("content", []):
            p = el.get("paragraph")
            fonts = {((r.get("textRun") or {}).get("textStyle") or {}).get("weightedFontFamily", {}).get("fontFamily")
                     for r in (p or {}).get("elements", []) if (r.get("textRun") or {}).get("content")}
            if p and fonts and fonts <= CODE_FONTS:
                if cur and cur[2] == el["startIndex"]:
                    cur[2] = el["endIndex"]
                else:
                    cur = [tab_id, el["startIndex"], el["endIndex"]]
                    out.append(cur)
            else:
                cur = None
    return [tuple(c) for c in out]


def requests_for(doc):
    reqs = []
    for tab_id, start, end in code_ranges(doc):
        rng = {"startIndex": start, "endIndex": end, **({"tabId": tab_id} if tab_id else {})}
        reqs.append({"updateTextStyle": {"range": rng, "textStyle": {"weightedFontFamily": FONT}, "fields": "weightedFontFamily"}})
        reqs.append({"updateParagraphStyle": {"range": rng, "paragraphStyle": {"lineSpacing": 100}, "fields": "lineSpacing"}})
    return reqs


def headings(doc):
    """[(tabId, start, end, text)] of every HEADING_n paragraph; end excludes the newline."""
    out = []
    for tab in _tabs(doc):
        tab_id = (tab.get("tabProperties") or {}).get("tabId")
        for el in ((tab.get("documentTab") or {}).get("body") or {}).get("content", []):
            p = el.get("paragraph")
            if p and (p.get("paragraphStyle") or {}).get("namedStyleType", "").startswith("HEADING_"):
                text = "".join((r.get("textRun") or {}).get("content", "") for r in p.get("elements", [])).rstrip("\n")
                if text.strip():
                    out.append((tab_id, el["startIndex"], el["endIndex"] - 1, text.strip()))
    return out


def rgb(hexstr):
    """'146C2E' -> the Docs API's rgbColor, 0-1 floats."""
    return {"red": int(hexstr[0:2], 16) / 255, "green": int(hexstr[2:4], 16) / 255, "blue": int(hexstr[4:6], 16) / 255}


def heading_color_requests(doc, mapping, palette=None):
    """One updateTextStyle (foregroundColor only) per mapped heading. Raises ValueError listing
    every unknown category key and every map entry that matched no heading."""
    palette = STYLE["categories"] if palette is None else palette
    if not isinstance(mapping, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in mapping.items()):
        raise ValueError('the map must be a JSON object of "heading text": "category key"')
    errors = [f"unknown category key {v!r} for heading {k!r}; style.json's categories are: {', '.join(palette)}"
              for k, v in mapping.items() if v not in palette]
    if errors:
        raise ValueError("\n".join(errors))
    want = {}
    for k, v in mapping.items():
        for t in (k.strip(), title_case(k.strip())):
            want.setdefault(t, (k, v))
    reqs, used = [], set()
    for tab_id, start, end, text in headings(doc):
        hit = want.get(text)
        if not hit:
            continue
        used.add(hit[0])
        rng = {"startIndex": start, "endIndex": end, **({"tabId": tab_id} if tab_id else {})}
        reqs.append({"updateTextStyle": {"range": rng, "textStyle": {"foregroundColor": {"color": {"rgbColor": rgb(palette[hit[1]])}}},
                                         "fields": "foregroundColor"}})
    missed = [f"map entry {k!r} matches no heading in the Doc (matched exactly, or after Title Case)" for k in mapping if k not in used]
    if missed:
        raise ValueError("\n".join(missed))
    return reqs


def main():
    args = sys.argv[1:]
    cmap = None
    if len(args) == 3 and args[1] == "--heading-colors":
        cmap = args[2]
    elif len(args) != 1:
        sys.exit("usage: doc_style.py <docs_read_doc JSON file | -> [--heading-colors map.json]")
    raw = json.load(sys.stdin if args[0] == "-" else open(args[0], encoding="utf-8"))
    doc = raw.get("content", raw)  # the connector wraps documents.get in {"content": ...}
    reqs = requests_for(doc)
    blocks = len(reqs) // 2
    colored = []
    if cmap:
        try:
            colored = heading_color_requests(doc, json.load(open(cmap, encoding="utf-8")))
        except (OSError, ValueError) as e:
            sys.exit(f"doc_style: --heading-colors {cmap}:\n{e}")
        reqs += colored
    json.dump({"documentId": doc.get("documentId"), "requests": reqs,
               "writeControl": {"requiredRevisionId": doc.get("revisionId")}}, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    tail = f", {len(colored)} heading(s) coloured" if cmap else ""
    sys.stderr.write(f"doc_style: {blocks} code block(s){tail} -> {len(reqs)} request(s)\n")


if __name__ == "__main__":
    main()
