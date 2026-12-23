#!/usr/bin/env python3
"""Build the post-import styling for a native Google Doc: the `requests` for ONE
docs_update_doc (documents.batchUpdate) call, from that Doc's docs_read_doc JSON; and read the
result back.

    docs_read_doc {documentId}                       -> doc.json
    python3 -I scripts/doc_style.py doc.json > batch.json
    docs_update_doc {documentId, requests, writeControl: {requiredRevisionId}}   (batch.json)
    docs_read_doc {documentId}                       -> after.json
    python3 -I scripts/doc_style.py --check after.json      (exit 1 lists every difference)

The target is style.json's "gdoc" section: the profile of the operator's benchmark Doc,
measured by scripts/doc_profile.py (2026-12-23). Every paragraph gets a ROLE and the role's
paragraph style and run style; tables get the cell style. One batch, in this order:
  1. per run of same-role paragraphs: updateParagraphStyle (lineSpacing, spaceAbove,
     spaceBelow) and updateTextStyle (font family WITH its weight, size, colour, and bold
     where the role fixes it). A field the profile leaves unset is sent in `fields` with no
     value, which CLEARS it (the import's green code colour, a coloured heading);
  2. overrides inside those ranges: a link run gets the link colour and underline; an inline
     code run (mono font inside a prose paragraph; the benchmark has none) gets the mono
     family at the role's size;
  3. per table: updateTableCellStyle for every cell (borders, padding, alignment, no fill),
     then the fill on the header row, or on the first column of a details table (a table
     whose first row is empty: doc_md's details block).
Bold inside prose is never touched (bold is its own field). A font family is never sent
without its weight: a bare family erases bold.

Roles: heading_1..3 (namedStyleType); code (a paragraph inside Docs' U+E907 code-block
markers, or one whose runs are all monospace); table_header / table_body (paragraphs in a
table's first row / the rest); bullet; body. A paragraph with no text but its newline is
left alone. HEADING_4..6, TITLE and SUBTITLE are not in the benchmark and are left alone.

The output carries the read's revisionId for writeControl.requiredRevisionId. The script
makes no MCP call itself: the agent does both calls (kattakath-workspace is the only route).
"""
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # siblings import under `python3 -I` too
from common import STYLE  # noqa: E402

MONO_FONTS = {"Roboto Mono", "JetBrains Mono", "Courier New", "Consolas", "Source Code Pro"}
G = STYLE["gdoc"]


# ---- values: style.json names a role colour or font by its top-level key ----------------------
def hexof(v):
    """A profile colour: a style.json key (primary, tint, border, ...) or a hex, or None."""
    return None if v is None else STYLE.get(v, v)


def family(v):
    return STYLE.get(v, v)  # "font" / "mono" -> the family name


def rgb(h):
    return {"red": int(h[0:2], 16) / 255, "green": int(h[2:4], 16) / 255, "blue": int(h[4:6], 16) / 255}


def color_json(h):
    return {"color": {"rgbColor": rgb(h)}}


def hex_read(c):
    """A read colour ({"color": {"rgbColor": {...}}}) as hex; {} or missing -> None."""
    r = ((c or {}).get("color") or {}).get("rgbColor")
    if r is None:
        return None
    return "%02X%02X%02X" % tuple(round(r.get(k, 0) * 255) for k in ("red", "green", "blue"))


def pt(v):
    return {"magnitude": v, "unit": "PT"}


def mag(d):
    """A read dimension's magnitude; missing or 0 -> None (they render the same)."""
    m = (d or {}).get("magnitude")
    return m or None


# ---- effective values: a field a paragraph or run leaves unset comes from its named style, then
# NORMAL_TEXT's, then Docs' default. The two Docs differ there (measured 2026-12-23: the import's
# HEADING_3 is grey 434343 and its HEADING_1 has 20 pt above; the benchmark's are black and 12),
# so the profile and --check compare EFFECTIVE values and the batch sends every value.
DEFAULTS = {"lineSpacing": 100, "spaceAbove": 0, "spaceBelow": 0, "font": ("Arial", 400), "size": 11, "color": "000000", "bold": False}


def named_styles(tab):
    return {s["namedStyleType"]: s for s in ((tab.get("documentTab") or {}).get("namedStyles") or {}).get("styles", [])}


def _ps_value(ps, f):
    if f not in ps:
        return None
    return ps[f] if f == "lineSpacing" else (ps[f].get("magnitude") or 0)


def _ts_value(ts, f):
    if f == "font":
        wf = ts.get("weightedFontFamily")
        return (wf.get("fontFamily"), wf.get("weight", 400)) if wf and wf.get("fontFamily") else None
    if f == "size":
        return (ts.get("fontSize") or {}).get("magnitude")
    if f == "color":
        return hex_read(ts.get("foregroundColor"))
    return ts.get(f)


def eff_para(named, ptype, ps, f):
    for src in (ps, (named.get(ptype) or {}).get("paragraphStyle") or {}, (named.get("NORMAL_TEXT") or {}).get("paragraphStyle") or {}):
        v = _ps_value(src, f)
        if v is not None:
            return v
    return DEFAULTS[f]


def eff_text(named, ptype, ts, f):
    for src in (ts, (named.get(ptype) or {}).get("textStyle") or {}, (named.get("NORMAL_TEXT") or {}).get("textStyle") or {}):
        v = _ts_value(src, f)
        if v is not None:
            return v
    return DEFAULTS[f]


# ---- the document's structure ---------------------------------------------------------------
def is_marker(content):
    """Docs' code-block delimiter: Private Use Area characters only (U+E907 measured)."""
    return bool(content) and all("" <= ch <= "" for ch in content)


def tabs(doc):
    return doc.get("tabs") or [{"documentTab": {"body": doc.get("body", {}), "documentStyle": doc.get("documentStyle", {})}, "tabProperties": {}}]


def runs_of(p):
    """[(start, end, content, textStyle)] of the paragraph's text runs, marker runs left out."""
    out = []
    for r in p.get("elements", []):
        tr = r.get("textRun")
        if tr and tr.get("content") and not is_marker(tr["content"]):
            out.append((r["startIndex"], r["endIndex"], tr["content"], tr.get("textStyle") or {}))
    return out


def fam_of(ts):
    return (ts.get("weightedFontFamily") or {}).get("fontFamily")


def paragraphs(doc):
    """Every paragraph with its role, in document order:
    [(tab_id, container, el, role, runs, named)]. container keys which paragraphs may share a
    range (the body, or one table cell); named is the tab's named styles."""
    out = []
    for tab in tabs(doc):
        tab_id = (tab.get("tabProperties") or {}).get("tabId")
        named = named_styles(tab)

        def walk(content, container, cell_role=None):
            in_code = False
            for el in content:
                p = el.get("paragraph")
                if "table" in el:
                    in_code = False
                    t = el["table"]
                    for ri, row in enumerate(t.get("tableRows", [])):
                        for ci, cell in enumerate(row.get("tableCells", [])):
                            walk(cell.get("content", []), (el["startIndex"], ri, ci), "table_header" if ri == 0 else "table_body")
                    continue
                if not p:
                    in_code = False
                    continue
                elems = [r for r in p.get("elements", []) if (r.get("textRun") or {}).get("content")]
                lead_marker = bool(elems) and is_marker(elems[0]["textRun"]["content"])
                runs = runs_of(p)
                text = "".join(r[2] for r in runs)
                if lead_marker and in_code and not text.strip():
                    in_code = False  # closing marker paragraph
                    continue
                if lead_marker and not in_code:
                    in_code = True
                if not text.strip():
                    continue
                ptype = (p.get("paragraphStyle") or {}).get("namedStyleType", "NORMAL_TEXT")
                visible = [r for r in runs if r[2].strip()]
                all_mono = bool(visible) and all(fam_of(r[3]) in MONO_FONTS for r in visible)
                if ptype in ("HEADING_1", "HEADING_2", "HEADING_3") and not cell_role:
                    role = "heading_" + ptype[-1]
                elif ptype != "NORMAL_TEXT":
                    continue  # HEADING_4+, TITLE, SUBTITLE: not in the benchmark
                elif in_code or all_mono:
                    role = "code"
                elif cell_role:
                    role = cell_role
                elif p.get("bullet"):
                    role = "bullet"
                else:
                    role = "body"
                out.append((tab_id, container, el, role, runs, named))
        walk(((tab.get("documentTab") or {}).get("body") or {}).get("content", []), ("body",))
    return out


def tables(doc):
    """[(tab_id, table element, kind)] kind 'details' when the first row is empty, else 'grid'."""
    out = []
    for tab in tabs(doc):
        tab_id = (tab.get("tabProperties") or {}).get("tabId")
        for el in ((tab.get("documentTab") or {}).get("body") or {}).get("content", []):
            if "table" in el:
                rows = el["table"].get("tableRows", [])
                first = "".join(r[2] for c in (rows[0]["tableCells"] if rows else []) for p in c.get("content", [])
                                for r in runs_of(p.get("paragraph") or {})).strip()
                out.append((tab_id, el, "details" if rows and not first and len(rows) > 1 else "grid"))
    return out


def role_of(role):
    """The profile entry for a role; table roles take their run and paragraph rules from G."""
    return G[role]


# ---- build ----------------------------------------------------------------------------------
def _rng(tab_id, s, e):
    return {"startIndex": s, "endIndex": e, **({"tabId": tab_id} if tab_id else {})}


PARA_FIELDS = ("lineSpacing", "spaceAbove", "spaceBelow")


def para_request(tab_id, s, e, rule):
    """Every field explicit (0 included): an unset one would fall back to the named style."""
    ps = {f: rule[f] if f == "lineSpacing" else pt(rule[f]) for f in PARA_FIELDS}
    return {"updateParagraphStyle": {"range": _rng(tab_id, s, e), "paragraphStyle": ps, "fields": ",".join(PARA_FIELDS)}}


def text_request(tab_id, s, e, rule):
    ts = {"weightedFontFamily": {"fontFamily": family(rule["font"]), "weight": rule["weight"]}, "fontSize": pt(rule["size"]),
          "foregroundColor": color_json(hexof(rule["color"]))}
    fields = ["weightedFontFamily", "fontSize", "foregroundColor"]
    if "bold" in rule:
        ts["bold"] = rule["bold"]
        fields.append("bold")
    return {"updateTextStyle": {"range": _rng(tab_id, s, e), "textStyle": ts, "fields": ",".join(fields)}}


def border():
    b = G["table"]["border"]
    return {"color": color_json(hexof(b["color"])), "width": pt(b["width"]), "dashStyle": b["dash"]}


def requests_for(doc):
    reqs, overrides = [], []
    groups = []  # consecutive same-role paragraphs of one container -> one range
    for tab_id, container, el, role, runs, _named in paragraphs(doc):
        s, e = runs[0][0], el["endIndex"]
        g = groups[-1] if groups else None
        if g and g["tab"] == tab_id and g["container"] == container and g["role"] == role and g["end"] == el["startIndex"]:
            g["end"] = e
        else:
            groups.append({"tab": tab_id, "container": container, "role": role, "start": s, "pstart": el["startIndex"], "end": e})
        g = groups[-1]
        rule = role_of(role)
        if role == "code":
            continue
        for rs, re_, content, ts in runs:
            if ts.get("link"):
                overrides.append({"updateTextStyle": {"range": _rng(tab_id, rs, re_), "textStyle": {
                    "foregroundColor": color_json(hexof(G["link"]["color"])), "underline": G["link"]["underline"]},
                    "fields": "foregroundColor,underline"}})
            elif fam_of(ts) in MONO_FONTS and content.strip():
                overrides.append({"updateTextStyle": {"range": _rng(tab_id, rs, re_), "textStyle": {
                    "weightedFontFamily": {"fontFamily": family(G["code"]["font"]), "weight": G["code"]["weight"]}},
                    "fields": "weightedFontFamily"}})
    for g in groups:
        rule = role_of(g["role"])
        reqs.append(para_request(g["tab"], g["start"], g["end"], rule))
        reqs.append(text_request(g["tab"], g["start"], g["end"], rule))
    reqs += overrides
    tb = G["table"]
    for tab_id, el, kind in tables(doc):
        loc = {"index": el["startIndex"], **({"tabId": tab_id} if tab_id else {})}
        pad = dict(zip(("paddingTop", "paddingBottom", "paddingLeft", "paddingRight"), tb["padding"]))
        cs = {**{k: border() for k in ("borderTop", "borderBottom", "borderLeft", "borderRight")},
              **{k: pt(v) for k, v in pad.items()}, "contentAlignment": tb["align"]}
        reqs.append({"updateTableCellStyle": {"tableStartLocation": loc, "tableCellStyle": cs,
                                              "fields": ",".join(list(cs) + ["backgroundColor"])}})
        rows = el["table"]["tableRows"]
        cols = len(rows[0]["tableCells"])
        if kind == "details":
            span = {"rowIndex": 1, "columnIndex": 0, "rowSpan": len(rows) - 1, "columnSpan": 1}
            fill = G["details"]["fill"]
        else:
            span = {"rowIndex": 0, "columnIndex": 0, "rowSpan": 1, "columnSpan": cols}
            fill = G["table_header"]["fill"]
        if hexof(fill):
            reqs.append({"updateTableCellStyle": {"tableRange": {"tableCellLocation": {"tableStartLocation": loc, "rowIndex": span["rowIndex"],
                                                                                       "columnIndex": span["columnIndex"]},
                                                                 "rowSpan": span["rowSpan"], "columnSpan": span["columnSpan"]},
                                                  "tableCellStyle": {"backgroundColor": color_json(hexof(fill))}, "fields": "backgroundColor"}})
    return reqs


# ---- check ----------------------------------------------------------------------------------
def check_styled(doc):
    """Read-back on a docs_read_doc taken AFTER the update: every paragraph, run, table cell and
    the page margins against the profile. Returns (counts, problems)."""
    problems, counts = [], {}

    def want(where, field, got, exp):
        if got != exp:
            problems.append(f"{where} {field} is {got}, profile says {exp}")

    for tab in tabs(doc):
        ds = (tab.get("documentTab") or {}).get("documentStyle") or {}
        for side in ("Top", "Bottom", "Left", "Right"):
            want("page", "margin" + side, mag(ds.get("margin" + side)), G["page"]["margin"])
    for tab_id, container, el, role, runs, named in paragraphs(doc):
        counts[role] = counts.get(role, 0) + 1
        rule = role_of(role)
        ps = el["paragraph"].get("paragraphStyle") or {}
        ptype = ps.get("namedStyleType", "NORMAL_TEXT")
        where = f"[{el['startIndex']},{el['endIndex']}) {role}"
        for f in PARA_FIELDS:
            want(where, f, eff_para(named, ptype, ps, f), rule[f])
        for rs, re_, content, ts in runs:
            if not content.strip():
                continue
            w = f"[{rs},{re_}) {role} run"
            mono = fam_of(ts) in MONO_FONTS and role != "code"
            exp_font = (family(G["code"]["font"]), G["code"]["weight"]) if mono else (family(rule["font"]), rule["weight"])
            want(w, "font", eff_text(named, ptype, ts, "font"), exp_font)
            want(w, "size", eff_text(named, ptype, ts, "size"), rule["size"])
            if ts.get("link"):
                want(w, "link colour", eff_text(named, ptype, ts, "color"), hexof(G["link"]["color"]))
                want(w, "link underline", bool(ts.get("underline")), G["link"]["underline"])
            else:
                want(w, "colour", eff_text(named, ptype, ts, "color"), hexof(rule["color"]))
            if "bold" in rule:
                want(w, "bold", bool(eff_text(named, ptype, ts, "bold")), rule["bold"])
    tb = G["table"]
    for tab_id, el, kind in tables(doc):
        counts["table"] = counts.get("table", 0) + 1
        for ri, row in enumerate(el["table"]["tableRows"]):
            for ci, cell in enumerate(row["tableCells"]):
                cs = cell.get("tableCellStyle") or {}
                w = f"table@{el['startIndex']} cell({ri},{ci})"
                for k in ("borderTop", "borderBottom", "borderLeft", "borderRight"):
                    b = cs.get(k) or {}
                    want(w, k, (hex_read(b.get("color")), mag(b.get("width")), b.get("dashStyle")),
                         (hexof(tb["border"]["color"]), tb["border"]["width"], tb["border"]["dash"]))
                want(w, "padding", tuple(mag(cs.get(k)) for k in ("paddingTop", "paddingBottom", "paddingLeft", "paddingRight")), tuple(tb["padding"]))
                want(w, "contentAlignment", cs.get("contentAlignment"), tb["align"])
                tinted = (ci == 0 and ri > 0) if kind == "details" else ri == 0
                fill = (G["details"]["fill"] if kind == "details" else G["table_header"]["fill"]) if tinted else None
                want(w, "fill", hex_read(cs.get("backgroundColor")), hexof(fill))
    return counts, problems


def main():
    args = sys.argv[1:]
    usage = ("usage: doc_style.py <docs_read_doc JSON | ->\n"
             "       doc_style.py --check <docs_read_doc JSON read AFTER the update | ->")
    if args and args[0] == "--check":
        if len(args) != 2:
            sys.exit(usage)
        raw = json.load(sys.stdin if args[1] == "-" else open(args[1], encoding="utf-8"))
        counts, problems = check_styled(raw.get("content", raw))
        for p in problems:
            sys.stderr.write(f"- {p}\n")
        n = sum(counts.values())
        verdict = "FAIL" if problems else ("PASS" if n else "NOTHING CHECKED")
        detail = ", ".join(f"{v} {k}" for k, v in sorted(counts.items())) or "nothing"
        sys.stderr.write(f"doc_style --check: {verdict}: {detail}; {len(problems)} problem(s)\n")
        sys.exit(1 if problems else 0)
    if len(args) == 3 and args[1] == "--heading-colors":
        sys.stderr.write("doc_style: --heading-colors is ignored since 2.10.0: headings always take the benchmark profile "
                         "(H1/H2 primary blue; operator ruling 2026-12-23)\n")
        args = args[:1]
    if len(args) != 1:
        sys.exit(usage)
    raw = json.load(sys.stdin if args[0] == "-" else open(args[0], encoding="utf-8"))
    doc = raw.get("content", raw)  # the connector wraps documents.get in {"content": ...}
    reqs = requests_for(doc)
    json.dump({"documentId": doc.get("documentId"), "requests": reqs,
               "writeControl": {"requiredRevisionId": doc.get("revisionId")}}, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    roles = {}
    for _t, _c, _e, role, _r, _n in paragraphs(doc):
        roles[role] = roles.get(role, 0) + 1
    detail = ", ".join(f"{v} {k}" for k, v in sorted(roles.items())) or "no paragraphs"
    sys.stderr.write(f"doc_style: {detail}, {len(tables(doc))} table(s) -> {len(reqs)} request(s)\n")


if __name__ == "__main__":
    main()
