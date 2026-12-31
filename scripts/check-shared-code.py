#!/usr/bin/env python3
"""Fail when a file that two plugins share by COPY has drifted. Stdlib only.

A plugin installs as its own subtree, so it cannot import a sibling plugin's file: shared
code ships as byte-identical copies. Each copy set is listed here once, and this check pins
it equal; validate runs it in the `shared-code parity` step. (build-index.py's DERIVED map
covers shell files that can carry a `#` GENERATED header; these are files that cannot: a
Python module whose docstring must stay first, and JS, where `#` is not a comment.)

    check-shared-code.py              check (exit 0 equal, 1 drift)
    check-shared-code.py --self-test  mutation proof on fixture text
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

COPIES = [
    ("plugins/apify-harness/hooks/shellseg.py", "plugins/scrape-harness/hooks/shellseg.py"),
    ("plugins/opera-bookmarks/scripts/settings-doc.js", "plugins/opera-pinboards/scripts/settings-doc.js"),
    ("plugins/opera-bookmarks/scripts/shell-split.js", "plugins/opera-pinboards/scripts/shell-split.js"),
    ("plugins/opera-bookmarks/lib/config.js", "plugins/opera-pinboards/lib/config.js"),
    ("plugins/opera-bookmarks/scripts/settings-doc.js", "plugins/torrent-ops/scripts/settings-doc.js"),
    ("plugins/opera-bookmarks/scripts/shell-split.js", "plugins/torrent-ops/scripts/shell-split.js"),
    ("plugins/opera-bookmarks/lib/config.js", "plugins/torrent-ops/lib/config.js"),
    ("plugins/rag/scripts/launch.sh", "plugins/wordpress/scripts/launch.sh"),
]


def problems(read):
    out = []
    for a, b in COPIES:
        try:
            ta, tb = read(a), read(b)
        except (OSError, KeyError) as e:
            out.append(f"{a} / {b}: unreadable ({e})")
            continue
        if ta != tb:
            out.append(f"{a} and {b} differ (shared by copy: edit both)")
    return out


def self_test():
    base = {p: "same" for pair in COPIES for p in pair}
    cases = [("equal copies", dict(base), 0)]
    for _, b in COPIES:
        m = dict(base); m[b] = "drifted"; cases.append((f"{Path(b).name} drifted", m, 1))
    m = dict(base); del m[COPIES[0][1]]; cases.append(("a copy missing", m, 1))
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
    print(f"check-shared-code: {len(COPIES)} copy set(s), {len(p)} problem(s)")
    sys.exit(1 if p else 0)
