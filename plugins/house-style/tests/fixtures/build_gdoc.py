#!/usr/bin/env python3
"""Write the two synthetic docs_read_doc fixtures for the gdoc profile (placeholder text only):

  read-doc-benchmark.json  the M3 benchmark Doc's STYLES (house-style 2.11.0: the operator's
                           2026-12-23 benchmark moved to Material 3 roles and Body M, measured
                           live on a test Doc 2026-12-23), written below as literals (never read from style.json, so the drift
                           test compares two independent copies). No text, id or name of the
                           benchmark is here.
  read-doc-import.json     what Drive's Markdown import gives the same content (measured on a
                           live import, 2026-12-23): unstyled runs, Roboto Mono 9 green code in
                           U+E907 markers, borderless 5 pt tables, 1155CC links, a details
                           table with an empty first row, and an inline code span.

    python3 -I plugins/house-style/tests/fixtures/build_gdoc.py   # rewrites both files
"""
import json, pathlib

HERE = pathlib.Path(__file__).resolve().parent
MARK = ""


def c(h):
    return {"color": {"rgbColor": {"red": int(h[0:2], 16) / 255, "green": int(h[2:4], 16) / 255, "blue": int(h[4:6], 16) / 255}}}


def pt(v):
    return {"magnitude": v, "unit": "PT"}


class Doc:
    def __init__(self):
        self.i, self.content = 1, []

    def para(self, runs, ps=None, bullet=False, into=None):
        start, els = self.i, []
        for text, ts in runs:
            els.append({"startIndex": self.i, "endIndex": self.i + len(text), "textRun": {"content": text, "textStyle": dict(ts)}})
            self.i += len(text)
        p = {"elements": els, "paragraphStyle": {"namedStyleType": "NORMAL_TEXT", **(ps or {})}}
        if bullet:
            p["bullet"] = {"listId": "kix.list"}
        (self.content if into is None else into).append({"startIndex": start, "endIndex": self.i, "paragraph": p})

    def table(self, rows, cell_style, para_fn):
        start = self.i
        self.i += 1
        trs = []
        for ri, row in enumerate(rows):
            self.i += 1
            cells = []
            for ci, text in enumerate(row):
                cs = self.i
                self.i += 1
                content = []
                para_fn(self, content, ri, ci, text)
                cells.append({"startIndex": cs, "endIndex": self.i, "content": content, "tableCellStyle": cell_style(ri, ci)})
            trs.append({"tableCells": cells})
        self.content.append({"startIndex": start, "endIndex": self.i, "table": {"rows": len(rows), "columns": len(rows[0]), "tableRows": trs}})
        self.i += 0

    def read(self, doc_id, named=None):
        tab = {"documentStyle": {"documentFormat": {"documentMode": "PAGES"}, **{k: pt(72) for k in ("marginTop", "marginBottom", "marginLeft", "marginRight")}},
               "body": {"content": self.content}}
        if named:
            tab["namedStyles"] = {"styles": named}
        return {"content": {"documentId": doc_id, "revisionId": "REV-" + doc_id,
                            "tabs": [{"tabProperties": {"tabId": "t.0", "title": "Tab 1", "index": 0}, "documentTab": tab}]}}


# The import's named styles (measured on a live import, 2026-12-23): what an unset field falls
# back to. HEADING_3 is grey and HEADING_1 has 20 pt above, unlike the benchmark.
IMPORT_NAMED = [
    {"namedStyleType": "NORMAL_TEXT", "textStyle": {"bold": False, "fontSize": pt(11), "foregroundColor": {"color": {"rgbColor": {}}},
                                                     "weightedFontFamily": {"fontFamily": "Arial", "weight": 400}},
     "paragraphStyle": {"lineSpacing": 115}},
    {"namedStyleType": "HEADING_1", "textStyle": {"fontSize": pt(20)}, "paragraphStyle": {"spaceAbove": pt(20), "spaceBelow": pt(6)}},
    {"namedStyleType": "HEADING_2", "textStyle": {"bold": False, "fontSize": pt(16)}, "paragraphStyle": {"spaceAbove": pt(18), "spaceBelow": pt(6)}},
    {"namedStyleType": "HEADING_3", "textStyle": {"bold": False, "fontSize": pt(14), "foregroundColor": c("434343")},
     "paragraphStyle": {"spaceAbove": pt(16), "spaceBelow": pt(4)}},
]


GRID = [["Name", "Value"], ["alpha", "one"], ["beta", "two"]]
DETAILS = [["", ""], ["Prepared for", "Someone"], ["Date", "Today"]]
CODE = ["┌──────┐", "│ box  │", "└──────┘"]


def benchmark():
    d = Doc()
    ink = c("1F1F1F")  # the text role (M3 on-surface)
    gs = lambda w, s, **k: {"weightedFontFamily": {"fontFamily": "Google Sans", "weight": w}, "fontSize": pt(s), **k}
    gt = lambda w, s, **k: {"weightedFontFamily": {"fontFamily": "Google Sans Text", "weight": w}, "fontSize": pt(s), "foregroundColor": ink, **k}
    blue = c("0B57D0")
    d.para([("Example Title\n", gs(400, 26, foregroundColor=blue, bold=False))], {"namedStyleType": "HEADING_1", "lineSpacing": 115, "spaceBelow": pt(10)})
    body = {"lineSpacing": 118, "spaceBelow": pt(8)}
    d.para([("Body text with ", gt(400, 10.5)), ("bold", gt(400, 10.5, bold=True)), (" and a ", gt(400, 10.5)),
            ("link", gt(400, 10.5, foregroundColor=blue, underline=True, link={"url": "https://example.invalid"})), (".\n", gt(400, 10.5))], body)
    d.para([("Second Part\n", gs(500, 16, foregroundColor=blue, bold=False))], {"namedStyleType": "HEADING_2", "lineSpacing": 115, "spaceAbove": pt(18), "spaceBelow": pt(6)})
    d.para([("A point\n", gt(400, 10.5))], {"lineSpacing": 118, "spaceBelow": pt(3)}, bullet=True)
    d.para([("Another point\n", gt(400, 10.5))], {"lineSpacing": 118, "spaceBelow": pt(3)}, bullet=True)
    d.para([("A Detail\n", gs(500, 12, bold=False, foregroundColor=ink))], {"namedStyleType": "HEADING_3", "lineSpacing": 115, "spaceAbove": pt(14), "spaceBelow": pt(4)})
    for l in CODE:
        d.para([(l + "\n", {"weightedFontFamily": {"fontFamily": "JetBrains Mono", "weight": 400}, "fontSize": pt(9), "foregroundColor": ink, "bold": False})], {"lineSpacing": 100})
    b = {"color": c("C4C7C5"), "width": pt(0.75), "dashStyle": "SOLID"}
    # horizontal rules only (2.12.0): the left and right sides are width 0
    bv = {"color": c("C4C7C5"), "width": {"unit": "PT"}, "dashStyle": "SOLID"}
    cell = lambda fill: {"borderTop": b, "borderBottom": b, "borderLeft": bv, "borderRight": bv, "paddingTop": pt(3), "paddingBottom": pt(3),
                         "paddingLeft": pt(4.5), "paddingRight": pt(4.5), "contentAlignment": "TOP", **({"backgroundColor": c(fill)} if fill else {})}
    cp = {"lineSpacing": 115, "spaceBelow": pt(3)}
    d.table(GRID, lambda ri, ci: cell("D9DEE5" if ri == 0 else None),
            lambda dd, into, ri, ci, t: dd.para([(t + "\n", gt(400, 9, **({"bold": True} if ri == 0 else {})))], cp, into=into))
    d.para([("Closing words.\n", gt(400, 10.5))], body)
    # the benchmark's details table: no empty first row, the label column tinted
    d.table(DETAILS[1:], lambda ri, ci: cell("D9DEE5" if ci == 0 else None),
            lambda dd, into, ri, ci, t: dd.para([(t + "\n", gt(400, 9, **({"bold": True} if ci == 0 else {})))], cp, into=into))
    d.para([("End.\n", gt(400, 10.5))], body)
    return d.read("DOC-BENCH")


def imported():
    d = Doc()
    green = c("188038")
    roboto = {"weightedFontFamily": {"fontFamily": "Roboto Mono", "weight": 400}, "fontSize": pt(9), "foregroundColor": green}
    d.para([("Example Title\n", {})], {"namedStyleType": "HEADING_1"})
    d.para([("Body text with ", {}), ("bold", {"bold": True}), (" and a ", {}),
            ("link", {"foregroundColor": c("1155CC"), "underline": True, "link": {"url": "https://example.invalid"}}), (", ", {}),
            ("code", {"weightedFontFamily": {"fontFamily": "Roboto Mono", "weight": 400}, "foregroundColor": green}), (".\n", {})])
    d.para([("Second Part\n", {})], {"namedStyleType": "HEADING_2"})
    d.para([("A point\n", {})], bullet=True)
    d.para([("Another point\n", {})], bullet=True)
    d.para([("A Detail\n", {"foregroundColor": c("6750A4")})], {"namedStyleType": "HEADING_3"})  # a 2.8 heading colour, to be cleared
    d.para([(MARK, {"foregroundColor": green}), (CODE[0] + "\n", roboto)])
    for l in CODE[1:]:
        d.para([(l + "\n", roboto)])
    d.para([(MARK, {}), ("\n", {})])
    cell = lambda ri, ci: {k: pt(5) for k in ("paddingTop", "paddingBottom", "paddingLeft", "paddingRight")} | {"contentAlignment": "TOP"}
    d.table(GRID, cell, lambda dd, into, ri, ci, t: dd.para([(t + "\n", {"bold": True} if ri == 0 else {})], into=into))
    d.para([("Closing words.\n", {})])
    d.table(DETAILS, cell, lambda dd, into, ri, ci, t: dd.para([(t + "\n", {"bold": True} if ci == 0 and t else {})], into=into))
    d.para([("End.\n", {})])
    return d.read("DOC-IMPORT", IMPORT_NAMED)


if __name__ == "__main__":
    for name, doc in (("read-doc-benchmark.json", benchmark()), ("read-doc-import.json", imported())):
        (HERE / name).write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print("wrote", name)
