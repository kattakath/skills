#!/usr/bin/env python3
"""Fail when code that two plugins share by COPY has drifted. Stdlib only.

A plugin installs as its own subtree, so it cannot import a sibling plugin's file: shared
code ships as copies. Each copy set is listed here once, and this check pins it equal.
(build-index.py's DERIVED map covers shell copies that can carry a `#` header line; these
are the ones that cannot, or that share only some functions of a larger file.)

    check-shared-code.py              check (exit 0 equal, 1 drift)
    check-shared-code.py --self-test  mutation proof on fixture text
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Whole files, byte-identical.
FILES = [
    ("plugins/apify-harness/hooks/shellseg.py", "plugins/scrape-harness/hooks/shellseg.py"),
    ("plugins/opera-bookmarks/scripts/settings-doc.js", "plugins/opera-pinboards/scripts/settings-doc.js"),
]
# Top-level JS functions, byte-identical between the files that copy them.
FUNCTIONS = [
    (("plugins/opera-bookmarks/scripts/guard.js", "plugins/opera-pinboards/scripts/guard.js"),
     ("parse", "unwrap", "segments")),
]


def js_function(text, name):
    """The source of a column-0 `function name(` up to its column-0 closing `}`."""
    m = re.search(rf"^function {re.escape(name)}\(.*?^\}}$", text, re.S | re.M)
    return m.group(0) if m else None


def problems(read):
    out = []
    for a, b in FILES:
        if read(a) != read(b):
            out.append(f"{a} and {b} differ (shared by copy: edit both)")
    for (a, b), names in FUNCTIONS:
        ta, tb = read(a), read(b)
        for n in names:
            fa, fb = js_function(ta, n), js_function(tb, n)
            if fa is None or fb is None:
                out.append(f"function {n}() missing in {a if fa is None else b}")
            elif fa != fb:
                out.append(f"function {n}() differs between {a} and {b}")
    return out


def self_test():
    fn = "function parse(cmd) {\n  return 1;\n}\n\nfunction unwrap(w) {\n  return w;\n}\n\nfunction segments(c) {\n  return [c];\n}\n"
    base = {a: "x" for pair in FILES for a in pair}
    for (a, b), _ in FUNCTIONS:
        base[a] = base[b] = fn
    cases = [("equal copies", dict(base), 0)]
    m = dict(base); m[FILES[0][1]] = "y"; cases.append(("a whole file drifted", m, 1))
    (_, gb), _ = FUNCTIONS[0]
    m = dict(base); m[gb] = fn.replace("return [c];", "return c.split(';');"); cases.append(("segments() drifted", m, 1))
    m = dict(base); m[gb] = fn.replace("function unwrap", "function unwrapped"); cases.append(("unwrap() renamed away", m, 1))
    m = dict(base); m[gb] = "// other code\n" + fn; cases.append(("drift outside the shared functions is fine", m, 0))
    bad = 0
    for label, files, want in cases:
        got = len(problems(files.__getitem__))
        ok = (got > 0) == bool(want)
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {label}: {got} problem(s)")
    print(f"check-shared-code self-test: {len(cases) - bad}/{len(cases)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        sys.exit(self_test())
    p = problems(lambda rel: (ROOT / rel).read_text(encoding="utf-8"))
    for x in p:
        print(x)
    print(f"check-shared-code: {len(FILES)} file pair(s), {sum(len(n) for _, n in FUNCTIONS)} shared function(s), {len(p)} problem(s)")
    sys.exit(1 if p else 0)
