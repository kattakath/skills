"""Shared by doc_md.py, doc_style.py and pdf.py: the style, the identity, and Title Case.

The style is ONE file, the Typst package's style.json: the fonts (font, text_font, mono) and
six colour roles (container: Doc tables only), plus "gdoc", the Google Doc profile. The identity comes from a JSON config, so no person's name or account is written
in this plugin:

    {"identity": {"author": "Full Name", "owner": "account@example.com"}}

Config path: --config, else $HOUSE_STYLE_CONFIG, else $XDG_CONFIG_HOME/house-style/config.json
(~/.config when XDG_CONFIG_HOME is unset). A missing file means no identity is set.
"""
import json, os, pathlib, re, sys

SKILL = pathlib.Path(__file__).resolve().parent.parent
PACKAGES = SKILL / "typst"  # a Typst package path: local/house-style/<version>/
STYLE = json.load(open(next(PACKAGES.glob("local/house-style/*/style.json")), encoding="utf-8"))


def diagram_spec():
    """brain-signals' diagram-spec.json, THE home of the diagram limits (surface widths, glyph
    set); house-style keeps no copy. Read live, first found wins:
      1. $HOUSE_STYLE_DIAGRAM_SPEC (and only it, when set);
      2. the repo sibling plugins/brain-signals/... (a checkout, CI);
      3. brain-signals' installPath in Claude Code's installed_plugins.json (an install).
    Raises RuntimeError naming where it looked; callers fail closed."""
    rel = pathlib.Path("skills/diagram/diagram-spec.json")
    env = os.environ.get("HOUSE_STYLE_DIAGRAM_SPEC")
    if env:
        tried = [pathlib.Path(env)]
    else:
        tried = [SKILL.parents[2] / "brain-signals" / rel]
        reg = pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR") or pathlib.Path.home() / ".claude") / "plugins" / "installed_plugins.json"
        try:
            for key, entries in json.load(open(reg, encoding="utf-8")).get("plugins", {}).items():
                if key.split("@")[0] == "brain-signals":
                    tried += [pathlib.Path(e["installPath"]) / rel for e in entries if e.get("installPath")]
        except (OSError, ValueError, AttributeError):
            pass
    for p in tried:
        try:
            spec = json.load(open(p, encoding="utf-8"))
            if isinstance(spec["surfaces"]["doc"]["max_cols"], int) and spec["glyphs"]:
                return spec
        except (OSError, ValueError, KeyError, TypeError):
            continue
    raise RuntimeError("brain-signals' diagram-spec.json not found (is the brain-signals plugin installed?); looked in: "
                       + ", ".join(str(p) for p in tried))


ASCII_ART = re.compile(r"\+[-=]{2,}|[-=]{2,}\+")


def fences(lines):
    """(line number, text) of every line inside a ``` fence."""
    inside = False
    for n, l in enumerate(lines, 1):
        if l.lstrip().startswith("```"):
            inside = not inside
            continue
        if inside:
            yield n, l


def fence_problems(text, surface, width=True):
    """What in the Markdown's fences does not fit `surface` of the diagram spec: lines over
    its max_cols (code points, trailing spaces not counted, as brain-signals' diagram.js
    counts), characters outside printable ASCII + the glyph set, +---+ ASCII art.
    Raises RuntimeError when the spec cannot be found (callers refuse)."""
    spec = diagram_spec()
    glyphs, max_cols = spec["glyphs"], spec["surfaces"][surface]["max_cols"]
    reasons, bad = [], {}
    for n, l in fences(text.split("\n")):
        w = len(l.rstrip())
        if width and w > max_cols:
            reasons.append(f"line {n}: {w} columns in a fence; the {surface} limit is {max_cols} (it would wrap)")
        for ch in l:
            if not (" " <= ch <= "~") and ch not in glyphs:
                bad.setdefault(ch, n)
        if ASCII_ART.search(l):
            reasons.append(f"line {n}: +---+ ASCII-art corners in a fence; draw boxes with {glyphs}")
    for ch, n in bad.items():
        reasons.append(f"line {n}: {ch!r} (U+{ord(ch):04X}) in a fence is not a measured diagram glyph; use only ASCII and {glyphs}")
    return reasons


IDENTITY = {}  # "author" -> the file's author property; "owner" -> the account expected to own a Google Doc
CONFIG = {}  # "docs_parent" -> the Drive folder id for a new Doc when the caller names none


def load_config(path=None):
    """Read the identity (and the optional docs_parent) from a JSON config. An unknown key is
    an error, not a silent no-op."""
    if path and not os.path.isfile(path):
        sys.exit(f"no such config: {path}")
    path = path or os.environ.get("HOUSE_STYLE_CONFIG") or os.path.join(
        os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "house-style", "config.json")
    if not os.path.isfile(path):
        return None
    cfg = json.load(open(path, encoding="utf-8"))
    unknown = (set(cfg) - {"identity", "docs_parent"}) | (set(cfg.get("identity", {})) - {"author", "owner"})
    if unknown:
        sys.exit(f"{path}: unknown key(s): {', '.join(sorted(unknown))}")
    IDENTITY.update(cfg.get("identity", {}))
    if cfg.get("docs_parent"):
        CONFIG["docs_parent"] = cfg["docs_parent"]
    return path


SMALL = {"a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "by", "with", "from", "as", "at", "vs", "per", "if", "nor", "but"}


def _keep(core):
    """A word with its own casing, left alone (Gruber's rules, as the titlecase package keeps
    them): a capital after the first letter (iOS, JSON), a dot inside (example.com, v2.12), a
    digit, an underscore, or no leading letter. A code span is stashed before this runs."""
    return (not core or not core[0].isalpha() or any(c.isupper() for c in core[1:])
            or "." in core or "_" in core or any(c.isdigit() for c in core))


def _cap(part):
    return part[:1].upper() + part[1:]


def _tc_plain(s):
    words, out = s.split(" "), []
    for i, w in enumerate(words):
        core = w.strip("()[]:;,.\"'*")
        first = i == 0 or (i == 1 and re.match(r"^[\d.]+$|^Appendix$", words[0])) or (out and out[-1].endswith(":"))
        last = i == len(words) - 1
        if "\x01" in w or _keep(core) or core[0].isupper():
            out.append(w)  # a code span, a name with its own casing, or not a word
        elif core.lower() in SMALL and not first and not last:
            out.append(w)
        else:
            # Chicago 8.161: every major part of a hyphenated compound (Long-Term, Step-by-Step)
            parts = core.split("-")
            cased = "-".join(_cap(p) if k == 0 or p.lower() not in SMALL or k == len(parts) - 1 else p
                             for k, p in enumerate(parts))
            j = w.index(core); out.append(w[:j] + cased + w[j + len(core):])
    return " ".join(out)


def title_case(s):
    """Title Case, leaving link targets and code spans alone. A code span is the one marker of
    an identifier (`mermaid-ascii`, `gdoc`): no published rule tells a tool name from a word,
    and the titlecase package also gives Mermaid-Ascii and Gdoc (measured 2026-12-23)."""
    spans, links = [], []
    def code(m):
        spans.append(m[0]); return f"\x01{len(spans) - 1}\x01"
    def link(m):
        links.append(m.groups()); return f"\x00{len(links) - 1}\x00"
    s = re.sub(r"`[^`]*`", code, s)
    s = _tc_plain(re.sub(r"\[([^\]]+)\]\(([^)]+)\)", link, s))
    s = re.sub(r"\x00(\d+)\x00", lambda m: f"[{_tc_plain(links[int(m[1])][0])}]({links[int(m[1])][1]})", s)
    return re.sub(r"\x01(\d+)\x01", lambda m: spans[int(m[1])], s)


def title_case_markdown(lines, bold_lines_as_headings=False):
    """Title Case for headings and table header rows, in place. With bold_lines_as_headings, a
    short bold line standing alone becomes a heading one level below the current one, so it
    stays with the table or list it introduces."""
    in_code, level = False, 1
    for n, l in enumerate(lines):
        if l.startswith("```"): in_code = not in_code
        if in_code: continue
        m = re.match(r"^(#{1,6} )(.*)$", l)  # an ATX heading needs the space: "#Word" is text
        if m:
            lines[n] = m[1] + title_case(m[2]); level = len(m[1]) - 1
        elif l.startswith("|") and n + 1 < len(lines) and re.match(r"^\|[-:| ]+\|$", lines[n + 1]):
            lines[n] = "|" + "|".join(" " + title_case(c.strip()) + " " if c.strip() else c for c in l.strip().strip("|").split("|")) + "|"
        elif bold_lines_as_headings and re.match(r"^\*\*[^*]+\*\*$", l.strip()) and len(l) < 70:
            lines[n] = "#" * (level + 1) + " " + title_case(l.strip().strip("*"))
    return lines
