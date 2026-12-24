#!/usr/bin/env python3
"""Build the post-import styling for a native Google Doc: the `requests` for ONE
docs_update_doc (documents.batchUpdate) call, from that Doc's docs_read_doc JSON; and read the
result back.

    docs_read_doc {documentId}                       -> doc.json
    python3 -I scripts/doc_style.py doc.json > batch.json
    docs_update_doc {documentId, requests, writeControl: {requiredRevisionId}}   (batch.json)
    docs_read_doc {documentId}                       -> after.json
    python3 -I scripts/doc_style.py --check after.json      (exit 1 lists every difference)

The target is style.json's "gdoc" section: the profile of the M3 benchmark Doc, measured by
scripts/doc_profile.py (2026-12-23). Every paragraph gets a ROLE and the role's
paragraph style and run style; tables get the cell style. One batch, in this order:
  0. updateDocumentStyle documentFormat.documentMode: gdoc.page.mode (PAGES), or
     --page-mode PAGELESS (pass the same flag to --check);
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
Bold inside prose is the author's: the font write clears it (live, 2026-12-23), so every run
the read marks bold is sent bold again after the defaults. A font family is never sent
without its weight: a bare family erases bold.

Roles: heading_1..3 (namedStyleType); code (a paragraph inside Docs' U+E907 code-block
markers, or one whose runs are all monospace); table_header / table_body (paragraphs in a
table's first row / the rest); bullet; body. A paragraph with no text but its newline is
left alone. HEADING_4..6, TITLE and SUBTITLE are not in the benchmark and are left alone.

The output carries the read's revisionId for writeControl.requiredRevisionId. The script
makes no MCP call itself: the agent does both calls (kattakath-workspace is the only route).
"""
import collections, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # siblings import under `python3 -I` too
from common import STYLE  # noqa: E402

MONO_FONTS = {"Roboto Mono", "JetBrains Mono", "Courier New", "Consolas", "Source Code Pro"}
G = STYLE["gdoc"]
PAGE_MODES = ("PAGES", "PAGELESS")


def page_mode(ds):
    """A documentStyle's documentFormat.documentMode; a read that leaves it out is PAGES."""
    return ((ds or {}).get("documentFormat") or {}).get("documentMode") or "PAGES"


# ---- values: style.json names a role colour or font by its top-level key ----------------------
def hexof(v):
    """A profile colour: a style.json key (primary, tint, border, ...) or a hex, or None."""
    return None if v is None else STYLE.get(v, v)


def family(v):
    return STYLE.get(v, v)  # "font" / "mono" -> the family name


def rgb(h):
    """0-1 floats to 3 places (the 8-bit value survives: 0.0005 * 255 < 0.5); a 0
    channel is left out (the API reads a missing channel as 0)."""
    out = {}
    for k, i in (("red", 0), ("green", 2), ("blue", 4)):
        v = round(int(h[i:i + 2], 16) / 255, 3)
        if v:
            out[k] = v
    return out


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


# A table-cell field at its documented API default is left out of documents.get, so a read
# never shows it (measured 2026-12-23: 122 cells styled TOP read back with no
# contentAlignment). Both sides normalise through this map: missing == the default.
API_DEFAULTS = {"contentAlignment": "TOP", "dashStyle": "SOLID"}


def api_value(field, v):
    return API_DEFAULTS[field] if v in (None, "", f"{field.upper()}_UNSPECIFIED", "CONTENT_ALIGNMENT_UNSPECIFIED",
                                        "DASH_STYLE_UNSPECIFIED") else v


def named_styles(tab):
    return {s["namedStyleType"]: s for s in ((tab.get("documentTab") or {}).get("namedStyles") or {}).get("styles", [])}


def _ps_value(ps, f):
    if f not in ps:
        return None
    # Docs stores some values as binary floats: lineSpacing 118 reads back 117.99999 (measured
    # 2026-12-23), so a read is rounded to 2 places before any comparison
    return round(ps[f] if f == "lineSpacing" else (ps[f].get("magnitude") or 0), 2)


def _ts_value(ts, f):
    if f == "font":
        wf = ts.get("weightedFontFamily")
        return (wf.get("fontFamily"), wf.get("weight", 400)) if wf and wf.get("fontFamily") else None
    if f == "size":
        m = (ts.get("fontSize") or {}).get("magnitude")
        return None if m is None else round(m, 2)  # a float read, as lineSpacing (10.5 read exact)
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
                if lead_marker and in_code:
                    # the closing marker: Docs puts it at the start of the NEXT paragraph, which
                    # may carry text (a heading, prose); that text is past the block (2.12.2)
                    in_code = False
                    if not text.strip():
                        continue
                elif lead_marker:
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


SIDES = ("borderTop", "borderBottom", "borderLeft", "borderRight")
VERTICAL = ("borderLeft", "borderRight")


def side_width(side):
    """gdoc.table.vertical_rules false -> the left and right sides are width 0: horizontal rules
    only. Docs' Android dark theme draws EVERY border colour as about C1C3C2 (11.9:1 on its black
    page, 444746..DADCE0 alike) and 0.5 pt as 2 px like 0.75 pt, so only fewer lines lighten it
    (measured on the emulator, 2026-12-23)."""
    if side in VERTICAL and not G["table"].get("vertical_rules", True):
        return 0
    return G["table"]["border"]["width"]


def border(side):
    b = G["table"]["border"]
    return {"color": color_json(hexof(b["color"])), "width": pt(side_width(side)), "dashStyle": b["dash"]}


def _para_key(rule):
    return tuple(rule[f] for f in PARA_FIELDS)


def _text_key(rule):
    return (rule["font"], rule["weight"], rule["size"], rule["color"], rule.get("bold"))


def units(doc):
    """Per tab, (tab_id, units, body end): the body's top-level elements in order, as merge units:
    ("para", role, para_start, text_start, end) for a styled body paragraph,
    ("table", el) for a table, ("gap",) for an empty paragraph (a range may run across it),
    ("restore", start, end) for HEADING_4+, TITLE, SUBTITLE (it ends a range),
    ("barrier",) for anything else a range must not cover (a closing code marker, a section break)."""
    styled = {el["startIndex"]: (role, runs) for _t, c, el, role, runs, _n in paragraphs(doc) if c == ("body",)}
    out = []
    for tab in tabs(doc):
        tab_id = (tab.get("tabProperties") or {}).get("tabId")
        seq, last = [], 0
        for el in ((tab.get("documentTab") or {}).get("body") or {}).get("content", []):
            last = max(last, el.get("endIndex", 0))
            p = el.get("paragraph")
            texts = [(r.get("textRun") or {}).get("content", "") for r in (p or {}).get("elements", [])]
            if "table" in el:
                seq.append(("table", el))
            elif p is not None and el["startIndex"] in styled:
                role, runs = styled[el["startIndex"]]
                seq.append(("para", role, el["startIndex"], runs[0][0], el["endIndex"]))
            elif p is not None and not any(is_marker(t) for t in texts) and not "".join(texts).strip():
                seq.append(("gap",))
            elif p is not None and (p.get("paragraphStyle") or {}).get("namedStyleType", "NORMAL_TEXT") != "NORMAL_TEXT" \
                    and not any(is_marker(t) for t in texts):
                seq.append(("restore", el["startIndex"], el["endIndex"]))
            else:
                seq.append(("barrier",))
        out.append((tab_id, seq, last))
    return out


def _merged(seq, key):
    """Coalesce consecutive units with the same key (gaps between them allowed) into
    [(key, start, end)]. key(unit) -> (key, start, end), or None for a unit it skips."""
    out, cur = [], None
    for u in seq:
        if u[0] == "gap":
            continue
        k = key(u) if u[0] not in ("barrier", "restore") else None
        if k is None:
            cur = None
            continue
        if cur and cur[0] == k[0]:
            cur[2] = k[2]
        else:
            cur = [k[0], k[1], k[2]]
            out.append(cur)
    return [tuple(x) for x in out]


def _diff_para(tid, s, e, rule, base):
    f = [x for x in PARA_FIELDS if rule[x] != base[x]]
    ps = {x: rule[x] if x == "lineSpacing" else pt(rule[x]) for x in f}
    return {"updateParagraphStyle": {"range": _rng(tid, s, e), "paragraphStyle": ps, "fields": ",".join(f)}}


def _diff_text(tid, s, e, rule, base):
    ts, f = {}, []
    if (rule["font"], rule["weight"]) != (base["font"], base["weight"]):  # never a family without its weight
        ts["weightedFontFamily"] = {"fontFamily": family(rule["font"]), "weight": rule["weight"]}
        f.append("weightedFontFamily")
    if rule["size"] != base["size"]:
        ts["fontSize"] = pt(rule["size"]); f.append("fontSize")
    if hexof(rule["color"]) != hexof(base["color"]):
        ts["foregroundColor"] = color_json(hexof(rule["color"])); f.append("foregroundColor")
    if "bold" in rule:
        ts["bold"] = rule["bold"]; f.append("bold")
    return {"updateTextStyle": {"range": _rng(tid, s, e), "textStyle": ts, "fields": ",".join(f)}}


def requests_for(doc, mode=None):
    """The batch, coalesced (2.10.1), in this order (later wins):
    1. per tab, a default paragraph style and a default text style over the whole body: each
       the one most units want (a table counts as one unit);
    2. overrides carrying only the fields that differ from the default, where a unit wants
       other values; consecutive units wanting the same values share one range; a
       HEADING_4+/TITLE/SUBTITLE gets its fields cleared back to its named style (the
       profile has no rule for it);
    3. header-row bold, code inside a cell, links, inline code;
    4. per table, the cell style and the fill.
    A model copies the batch into the tool call, so its size is the cost: on a 230-paragraph
    Doc, one request per range was 329 requests / 101 KB."""
    # 0. the page mode (gdoc.page.mode, or --page-mode): PAGES or PAGELESS, one document-wide
    # request (no tabId; measured 2026-12-23: the write is accepted and reads back, margins kept)
    reqs = [{"updateDocumentStyle": {"documentStyle": {"documentFormat": {"documentMode": mode or G["page"]["mode"]}},
                                     "fields": "documentFormat.documentMode"}}]
    overrides = []
    single = len(tabs(doc)) == 1  # one tab: tabId may be omitted (the API targets the first tab)
    tb_body = role_of("table_body")
    for tab_id, seq, last in units(doc):
        tid = None if single else tab_id
        rules = [(tb_body if u[0] == "table" else role_of(u[1])) for u in seq if u[0] in ("para", "table")]
        if not rules or last <= 2:
            continue
        defaults = {}
        # The text default never comes from a role with a bold rule: the default request
        # carries no bold (prose bold is the author's), so a bold role always needs its override.
        for kf, cands in ((_para_key, rules), (_text_key, [r for r in rules if "bold" not in r] or [role_of("body")])):
            counts = collections.Counter(kf(r) for r in cands)
            defaults[kf] = next(r for r in cands if kf(r) == counts.most_common(1)[0][0])
        dp, dt = defaults[_para_key], defaults[_text_key]
        reqs.append(para_request(tid, 1, last, dp))
        reqs.append(text_request(tid, 1, last, dt))
        by = {}

        def keyed(u, kf, text):
            if u[0] == "restore":
                return None
            rule = tb_body if u[0] == "table" else role_of(u[1])
            k = kf(rule)
            if k == kf(defaults[kf]):
                return None
            by[k] = rule
            if u[0] == "table":
                return (k, u[1]["startIndex"], u[1]["endIndex"])
            return (k, u[3] if text else u[2], u[4])

        for k, s, e in _merged(seq, lambda u: keyed(u, _para_key, False)):
            reqs.append(_diff_para(tid, s, e, by[k], dp))
        for k, s, e in _merged(seq, lambda u: keyed(u, _text_key, True)):
            reqs.append(_diff_text(tid, s, e, by[k], dt))
        for u in seq:
            if u[0] == "restore":  # fields named, no values: they fall back to the named style
                reqs.append({"updateParagraphStyle": {"range": _rng(tid, u[1], u[2]), "paragraphStyle": {}, "fields": ",".join(PARA_FIELDS)}})
                reqs.append({"updateTextStyle": {"range": _rng(tid, u[1], u[2]), "textStyle": {},
                                                 "fields": "weightedFontFamily,fontSize,foregroundColor"}})  # never bold: the author's
    for tab_id, el, kind in tables(doc):
        tid = None if single else tab_id
        row0 = el["table"]["tableRows"][0]["tableCells"]
        if kind == "grid" and G["table_header"].get("bold") is not None:
            overrides.append({"updateTextStyle": {"range": _rng(tid, row0[0]["startIndex"], row0[-1]["endIndex"]),
                                                  "textStyle": {"bold": G["table_header"]["bold"]}, "fields": "bold"}})
    for tab_id, container, el, role, runs, _named in paragraphs(doc):
        tid = None if single else tab_id
        if container != ("body",) and role not in ("table_header", "table_body"):
            rule = role_of(role)  # code inside a cell: its own rule over the table's
            overrides.append(para_request(tid, runs[0][0], el["endIndex"], rule))
            overrides.append(text_request(tid, runs[0][0], el["endIndex"], rule))
        if role == "code":
            continue
        for rs, re_, content, ts in runs:
            tab_id = tid
            if ts.get("bold") is True and content.strip() and "bold" not in role_of(role):
                # the author's bold, re-sent: the body-wide weightedFontFamily write clears bold
                # even with a weight (live, 2026-12-23: "bold emphasis" read bold:true before the
                # batch and no bold after, and the PDF drew it in GoogleSansText-Regular)
                overrides.append({"updateTextStyle": {"range": _rng(tab_id, rs, re_), "textStyle": {"bold": True}, "fields": "bold"}})
            if ts.get("link"):
                overrides.append({"updateTextStyle": {"range": _rng(tab_id, rs, re_), "textStyle": {
                    "foregroundColor": color_json(hexof(G["link"]["color"])), "underline": G["link"]["underline"]},
                    "fields": "foregroundColor,underline"}})
            elif fam_of(ts) in MONO_FONTS and content.strip():
                mono: dict = {"weightedFontFamily": {"fontFamily": family(G["code"]["font"]), "weight": G["code"]["weight"]}}
                # the font write clears bold, so a code span that must stay bold (a header cell's
                # bold rule, the author's **`x`**) carries it in the same request (2.12.3)
                if role_of(role).get("bold") is True or ts.get("bold") is True:
                    mono["bold"] = True
                overrides.append({"updateTextStyle": {"range": _rng(tab_id, rs, re_), "textStyle": mono,
                                                      "fields": ",".join(mono)}})
    reqs += overrides
    tb = G["table"]
    for tab_id, el, kind in tables(doc):
        tab_id = None if single else tab_id
        loc = {"index": el["startIndex"], **({"tabId": tab_id} if tab_id else {})}
        pad = dict(zip(("paddingTop", "paddingBottom", "paddingLeft", "paddingRight"), tb["padding"]))
        cs = {**{k: border(k) for k in SIDES},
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
def check_styled(doc, mode=None):
    """Read-back on a docs_read_doc taken AFTER the update: every paragraph, run, table cell, the
    page margins and the page mode against the profile. Returns (counts, problems)."""
    problems, counts = [], {}

    def want(where, field, got, exp):
        if got != exp:
            problems.append(f"{where} {field} is {got}, profile says {exp}")

    first = (tabs(doc)[0].get("documentTab") or {}).get("documentStyle") or {}
    want("page", "documentMode", page_mode(first), mode or G["page"]["mode"])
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
                for k in SIDES:
                    b = cs.get(k) or {}
                    if not side_width(k):  # an unruled side: only its width counts (0 reads as missing)
                        want(w, k + " width", mag(b.get("width")), None)
                        continue
                    want(w, k, (hex_read(b.get("color")), mag(b.get("width")), api_value("dashStyle", b.get("dashStyle")) if b else None),
                         (hexof(tb["border"]["color"]), tb["border"]["width"], tb["border"]["dash"]))
                want(w, "padding", tuple(mag(cs.get(k)) for k in ("paddingTop", "paddingBottom", "paddingLeft", "paddingRight")), tuple(tb["padding"]))
                want(w, "contentAlignment", api_value("contentAlignment", cs.get("contentAlignment")), api_value("contentAlignment", tb["align"]))
                tinted = (ci == 0 and ri > 0) if kind == "details" else ri == 0
                fill = (G["details"]["fill"] if kind == "details" else G["table_header"]["fill"]) if tinted else None
                want(w, "fill", hex_read(cs.get("backgroundColor")), hexof(fill))
    return counts, problems


# One docs_update_doc call carries at most this many bytes of requests: the size the 2.12
# showcase's 39 KB batch was sent in (3 calls, 2026-12-23). The connector's real ceiling is
# unmeasured. Styling requests never shift an index, so ordered chunks cut from ONE read
# equal one batch; a re-read after a partial restyle cannot be classified again (the body-wide
# font write merges away the code markers and the mono font: 0 code paragraphs, measured).
CHUNK_BYTES = 14 * 1024


def _compact(o):
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


def chunks(reqs, limit=CHUNK_BYTES):
    """The batch cut, in order, into lists whose compact JSON is at most `limit` bytes (a lone
    request larger than that still goes, alone)."""
    out, cur, size = [], [], 2
    for q in reqs:
        n = len(_compact(q).encode()) + 1
        if cur and size + n > limit:
            out.append(cur)
            cur, size = [], 2
        cur.append(q)
        size += n
    if cur or not out:
        out.append(cur)
    return out


def main():
    args = sys.argv[1:]
    usage = ("usage: doc_style.py [--page-mode PAGES|PAGELESS] <docs_read_doc JSON | ->   (every chunk)\n"
             "       doc_style.py [--page-mode M] --chunk K [--revision REV] <the same read>   (one docs_update_doc argument)\n"
             "       doc_style.py --check [--page-mode PAGES|PAGELESS] <docs_read_doc JSON read AFTER the update | ->")
    mode = None
    if "--page-mode" in args:  # overrides gdoc.page.mode; pass the same value to --check
        i = args.index("--page-mode")
        if i + 1 >= len(args) or args[i + 1] not in PAGE_MODES:
            sys.exit(usage)
        mode = args[i + 1]
        del args[i:i + 2]
    if args and args[0] == "--check":
        if len(args) != 2:
            sys.exit(usage)
        raw = json.load(sys.stdin if args[1] == "-" else open(args[1], encoding="utf-8"))
        counts, problems = check_styled(raw.get("content", raw), mode)
        for p in problems:
            sys.stderr.write(f"- {p}\n")
        n = sum(counts.values())
        verdict = "FAIL" if problems else ("PASS" if n else "NOTHING CHECKED")
        detail = ", ".join(f"{v} {k}" for k, v in sorted(counts.items())) or "nothing"
        sys.stderr.write(f"doc_style --check: {verdict}: {detail}; {len(problems)} problem(s)\n")
        sys.exit(1 if problems else 0)
    chunk = revision = None
    for flag in ("--chunk", "--revision"):
        if flag in args:
            i = args.index(flag)
            if i + 1 >= len(args):
                sys.exit(usage)
            val = args[i + 1]
            del args[i:i + 2]
            if flag == "--chunk":
                if not val.isdigit():
                    sys.exit(usage)
                chunk = int(val)
            else:
                revision = val
    if revision and chunk is None:
        sys.exit("doc_style: --revision goes with --chunk K")
    if len(args) == 3 and args[1] == "--heading-colors":
        sys.stderr.write("doc_style: --heading-colors is ignored since 2.10.0: headings always take the benchmark profile "
                         "(H1/H2 primary blue; operator ruling 2026-12-23)\n")
        args = args[:1]
    if len(args) != 1:
        sys.exit(usage)
    raw = json.load(sys.stdin if args[0] == "-" else open(args[0], encoding="utf-8"))
    doc = raw.get("content", raw)  # the connector wraps documents.get in {"content": ...}
    reqs = requests_for(doc, mode)
    parts = chunks(reqs)
    if chunk is not None:
        if not 1 <= chunk <= len(parts):
            sys.exit(f"doc_style: --chunk {chunk}: this batch has {len(parts)} chunk(s)")
        if chunk > 1 and not revision:
            sys.exit(f"doc_style: --chunk {chunk} needs --revision: the requiredRevisionId chunk {chunk - 1}'s reply returned")
        sys.stdout.write(_compact({"documentId": doc.get("documentId"), "requests": parts[chunk - 1],
                                   "writeControl": {"requiredRevisionId": revision or doc.get("revisionId")}}) + "\n")
        sys.stderr.write(f"doc_style: chunk {chunk}/{len(parts)}, {len(parts[chunk - 1])} request(s)\n")
        return
    body = _compact({"documentId": doc.get("documentId"), "revisionId": doc.get("revisionId"), "chunks": parts})
    sys.stdout.write(body + "\n")
    roles = {}
    for _t, _c, _e, role, _r, _n in paragraphs(doc):
        roles[role] = roles.get(role, 0) + 1
    detail = ", ".join(f"{v} {k}" for k, v in sorted(roles.items())) or "no paragraphs"
    sys.stderr.write(f"doc_style: {detail}, {len(tables(doc))} table(s) -> {len(reqs)} request(s), {len(body.encode()) / 1024:.1f} KB, "
                     f"{len(parts)} chunk(s): send each with --chunk K (K > 1 adds --revision <the last reply's requiredRevisionId>)\n")


if __name__ == "__main__":
    main()
