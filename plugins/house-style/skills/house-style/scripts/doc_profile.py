#!/usr/bin/env python3
"""Measure a Google Doc's house style: the profile doc_style.py applies and checks, from a
docs_read_doc JSON of a benchmark Doc.

    python3 -I scripts/doc_profile.py benchmark.json        # prints the "gdoc" section
    python3 -I scripts/doc_profile.py benchmark.json --diff # exit 1 if style.json differs

The benchmark is the source: style.json's "gdoc" section is this script's output, pasted. The
benchmark itself never enters the repo (it may be a client's Doc); a synthetic fixture with
the same styles keeps the two in step in CI (tests/gate_test.py).

Every value is the MODE within its role (doc_style.paragraphs() assigns roles), so a few
one-off paragraphs do not move the rule. A colour or font equal to a top-level style.json key
is written as that key (one source); anything else as hex. Prints styles only, never text.
"""
import collections, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # siblings import under `python3 -I` too
from common import STYLE  # noqa: E402
import doc_style as D  # noqa: E402

COLOR_KEYS = ("primary", "tint", "container", "border", "text", "meta")
FONT_KEYS = ("font", "text_font", "mono")  # brand (headings), plain (prose and tables), code


def name(hexv):
    for k in COLOR_KEYS:
        if hexv and STYLE.get(k, "").upper() == hexv.upper():
            return k
    return hexv


def font_name(f):
    for k in FONT_KEYS:
        if f == STYLE.get(k):
            return k
    return f


def mode(values):
    c = collections.Counter(values)
    return c.most_common(1)[0][0] if c else None


def profile(doc):
    para, run = collections.defaultdict(lambda: collections.defaultdict(list)), collections.defaultdict(lambda: collections.defaultdict(list))
    for _tab, _container, el, role, runs, named in D.paragraphs(doc):
        ps = el["paragraph"].get("paragraphStyle") or {}
        ptype = ps.get("namedStyleType", "NORMAL_TEXT")
        for f in D.PARA_FIELDS:
            para[role][f].append(D.eff_para(named, ptype, ps, f))
        for _s, _e, content, ts in runs:
            if not content.strip():
                continue
            if ts.get("link"):
                run["link"]["color"].append(name(D.eff_text(named, ptype, ts, "color")))
                run["link"]["underline"].append(bool(ts.get("underline")))
                continue
            if D.fam_of(ts) in D.MONO_FONTS and role != "code":
                continue  # inline code: no rule in a benchmark that has none
            r = run[role]
            fam, weight = D.eff_text(named, ptype, ts, "font")
            r["font"].append(font_name(fam))
            r["weight"].append(weight)
            r["size"].append(D.eff_text(named, ptype, ts, "size"))
            r["color"].append(name(D.eff_text(named, ptype, ts, "color")))
            r["bold"].append(bool(D.eff_text(named, ptype, ts, "bold")))
    out = {}
    doc_tab = D.tabs(doc)[0].get("documentTab") or {}
    ds = doc_tab.get("documentStyle") or {}
    out["page"] = {"margin": mode([D.mag(ds.get("margin" + s)) for s in ("Top", "Bottom", "Left", "Right")]), "mode": D.page_mode(ds)}
    for role in ("body", "bullet", "heading_1", "heading_2", "heading_3", "table_header", "table_body", "code"):
        entry = {f: mode(v) for f, v in para[role].items()}
        rr = run.get(role) or run.get("body" if role == "bullet" else role) or {}
        for f in ("font", "weight", "size", "color"):
            if f in rr:
                entry[f] = mode(rr[f])
        # bold is a rule for headings (off), the header row and code (on): their mode. In prose
        # and table bodies bold is the author's emphasis, so it is left out
        if rr.get("bold") and role not in ("body", "bullet", "table_body"):
            entry["bold"] = mode(rr["bold"])
        out[role] = entry
    out["link"] = {"color": mode(run["link"]["color"]), "underline": mode(run["link"]["underline"])}
    cells, hdr_fill, details_fill = collections.defaultdict(list), [], []
    for tab_id, el, kind in D.tables(doc):
        rows = el["table"]["tableRows"]
        # a details table: doc_md's (empty first row, the kind doc_style tints) or the
        # benchmark's (no empty row, label column tinted all the way down)
        lead = 1 if kind == "details" else 0
        col0_tinted = kind == "details" or all(
            D.hex_read((r["tableCells"][0].get("tableCellStyle") or {}).get("backgroundColor")) for r in rows)
        for ri, row in enumerate(rows):
            if ri < lead:
                continue  # the empty row carries no style of its own

            for ci, cell in enumerate(row["tableCells"]):
                cs = cell.get("tableCellStyle") or {}
                b = cs.get("borderTop") or {}
                cells["border"].append((name(D.hex_read(b.get("color"))), D.mag(b.get("width")), D.api_value("dashStyle", b.get("dashStyle")) if b else None))
                cells["vertical"].append(bool(D.mag((cs.get("borderLeft") or {}).get("width"))))
                cells["padding"].append(tuple(D.mag(cs.get(k)) for k in ("paddingTop", "paddingBottom", "paddingLeft", "paddingRight")))
                cells["align"].append(D.api_value("contentAlignment", cs.get("contentAlignment")))
                fill = name(D.hex_read(cs.get("backgroundColor")))
                if col0_tinted and ci == 0:
                    details_fill.append(fill)
                elif ri == 0 and not col0_tinted:
                    hdr_fill.append(fill)
    bc, bw, bd = mode(cells["border"])
    out["table"] = {"border": {"color": bc, "width": bw, "dash": bd}, "vertical_rules": mode(cells["vertical"]), "padding": list(mode(cells["padding"])), "align": mode(cells["align"])}
    out["table_header"]["fill"] = mode(hdr_fill)
    out["details"] = {"fill": mode(details_fill)}
    return out


def main():
    args = sys.argv[1:]
    if not args or len(args) > 2 or (len(args) == 2 and args[1] != "--diff"):
        sys.exit("usage: doc_profile.py <docs_read_doc JSON> [--diff]")
    raw = json.load(open(args[0], encoding="utf-8"))
    prof = profile(raw.get("content", raw))
    if len(args) == 2:
        # page.mode is the operator's format choice (PAGELESS, 2026-12-24), not a style the
        # benchmark measures: the benchmark Doc is PAGES, so the drift check leaves it out
        prof = json.loads(json.dumps(prof))
        prof["page"]["mode"] = (STYLE.get("gdoc") or {}).get("page", {}).get("mode")
        same = prof == STYLE.get("gdoc")
        sys.stderr.write("doc_profile: style.json gdoc " + ("matches" if same else "DIFFERS from") + " the profile\n")
        if not same:
            json.dump(prof, sys.stdout, indent=2); sys.stdout.write("\n")
        sys.exit(0 if same else 1)
    json.dump(prof, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
