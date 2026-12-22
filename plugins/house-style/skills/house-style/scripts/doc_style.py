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
"""
import json, sys

CODE_FONTS = {"Roboto Mono", "JetBrains Mono"}
FONT = {"fontFamily": "JetBrains Mono", "weight": 400}


def code_ranges(doc):
    """[(tabId, start, end)] of runs of consecutive code-block paragraphs, per tab."""
    out = []
    tabs = doc.get("tabs") or [{"documentTab": {"body": doc.get("body", {})}, "tabProperties": {}}]
    for tab in tabs:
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


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: doc_style.py <docs_read_doc JSON file | ->")
    raw = json.load(sys.stdin if sys.argv[1] == "-" else open(sys.argv[1], encoding="utf-8"))
    doc = raw.get("content", raw)  # the connector wraps documents.get in {"content": ...}
    reqs = requests_for(doc)
    json.dump({"documentId": doc.get("documentId"), "requests": reqs,
               "writeControl": {"requiredRevisionId": doc.get("revisionId")}}, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.stderr.write(f"doc_style: {len(reqs) // 2} code block(s) -> {len(reqs)} request(s)\n")


if __name__ == "__main__":
    main()
