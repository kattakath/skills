#!/usr/bin/env python3
"""Find and remap the commit SHAs a repo's text files cite, after a history rewrite. Stdlib only.

    remap-shas.py find FILE...                    print `file:line: sha` for every cited hex word
    remap-shas.py apply --map COMMIT-MAP FILE...  rewrite each cite whose commit is in the map
    remap-shas.py --self-test                     the boundary rules, proved on fixtures

COMMIT-MAP is git-filter-repo's `.git/filter-repo/commit-map`: a header line, then `old new`
full SHAs. A cite is replaced by its new SHA AT THE SAME LENGTH (a 12-char cite stays 12);
a short cite that matches two old commits is left alone and reported as ambiguous.

WHAT COUNTS AS A CITE (why this is a script, not a `git grep -E '\b...'`):
  - git's own regex engine on macOS matches nothing for `\b` (history-scrub § 1), so a
    `git grep -E '\b[0-9a-f]{7,40}\b'` census returns 0 with no error;
  - a hex run INSIDE A FILENAME OR PATH is not a cite. A remap that rewrites
    `fixtures/3f2a9c1-before.json` or `see logs/ab12cd3.txt` breaks a link or a path the
    code reads, and the file itself is never renamed. Fleet L10 finding
    phasec-remap-rewrites-filenames: the Phase C remap guarded only hex boundaries.
  So a hex word of 7-40 chars is a cite only when:
    before it:  start of line, or a char that is not [A-Za-z0-9_./-]  (`..` of a range is ok)
    after it:   end of line, or a char that is not [A-Za-z0-9_/-]; a `.` only when the
                char after it is not a letter or digit (a sentence end, not `.json`).
Never renames a file. Exit: 0 done, 1 an ambiguous cite was left, 2 usage.
"""
import re
import sys

HEX = re.compile(r"[0-9a-f]{7,40}")
WORD = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_")


def cites(line):
    """(start, end) of each hex word in `line` that is a SHA cite, not part of a name or path."""
    out = []
    for m in HEX.finditer(line):
        s, e = m.start(), m.end()
        b = line[s - 1] if s else ""
        if b and (b in WORD or b in "/-"):
            continue
        if b == "." and line[max(0, s - 2):s] != "..":
            continue
        a = line[e] if e < len(line) else ""
        if a and (a in WORD or a in "/-"):
            continue
        if a == "." and e + 1 < len(line) and (line[e + 1] in WORD) and line[e:e + 2] != "..":
            continue
        out.append((s, e))
    return out


def load_map(path):
    pairs = []
    with open(path) as f:
        for ln in f:
            parts = ln.split()
            if len(parts) == 2 and all(re.fullmatch(r"[0-9a-f]{40}", p) for p in parts):
                pairs.append((parts[0], parts[1]))
    return pairs


def remap_text(text, pairs):
    """Return (new_text, replaced, ambiguous) for one file's text."""
    replaced, ambiguous = 0, []
    lines = text.split("\n")
    for i, line in enumerate(lines):
        spans = cites(line)
        if not spans:
            continue
        buf, last = [], 0
        for s, e in spans:
            short = line[s:e]
            hits = {new for old, new in pairs if old.startswith(short)}
            buf.append(line[last:s])
            if len(hits) == 1:
                buf.append(hits.pop()[:len(short)]); replaced += 1
            else:
                if len(hits) > 1:
                    ambiguous.append((i + 1, short))
                buf.append(short)
            last = e
        buf.append(line[last:])
        lines[i] = "".join(buf)
    return "\n".join(lines), replaced, ambiguous


def self_test():
    old, new = "a" * 7 + "1" * 33, "b" * 7 + "2" * 33
    pairs = [(old, new)]
    s7 = old[:7]
    cases = [
        (f"fixed in {s7}.", f"fixed in {new[:7]}."),                      # sentence end
        (f"`{old[:12]}` landed", f"`{new[:12]}` landed"),                 # same length
        (f"({s7}, see above)", f"({new[:7]}, see above)"),
        (f"range {s7}..{s7}", f"range {new[:7]}..{new[:7]}"),
        (f"fixtures/{s7}-before.json", f"fixtures/{s7}-before.json"),     # path: untouched
        (f"see logs/{s7}.txt", f"see logs/{s7}.txt"),
        (f"open {s7}.json now", f"open {s7}.json now"),                   # filename
        (f"[run]({s7}.md)", f"[run]({s7}.md)"),
        (f"tag v1-{s7}", f"tag v1-{s7}"),                                 # joined by -
        (f"id_{s7} x", f"id_{s7} x"),
        (f"color #{s7}0 x", f"color #{s7}0 x"),                           # not in map / longer
    ]
    bad = 0
    for src, want in cases:
        got = remap_text(src, pairs)[0]
        ok = got == want
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {src!r} -> {got!r}")
    amb = remap_text(f"x {s7} y", [(old, new), (s7 + "f" * 33, "c" * 40)])
    ok = amb[2] == [(1, s7)] and amb[0] == f"x {s7} y"
    bad += not ok
    print(f"{'ok  ' if ok else 'FAIL'} ambiguous short cite left alone and reported")
    n = len(cases) + 1
    print(f"remap-shas self-test: {n - bad}/{n} passed")
    return 1 if bad else 0


def main(argv):
    if argv[:1] == ["--self-test"]:
        return self_test()
    if argv[:1] == ["find"] and len(argv) > 1:
        for f in argv[1:]:
            for i, line in enumerate(open(f, encoding="utf-8", errors="replace").read().split("\n"), 1):
                for s, e in cites(line):
                    print(f"{f}:{i}: {line[s:e]}")
        return 0
    if argv[:2] == ["apply", "--map"] and len(argv) > 3:
        pairs = load_map(argv[2])
        total, rc = 0, 0
        for f in argv[3:]:
            text = open(f, encoding="utf-8").read()
            new, n, amb = remap_text(text, pairs)
            if n:
                open(f, "w", encoding="utf-8").write(new)
                print(f"{f}: {n} cite(s) remapped")
            for ln, short in amb:
                print(f"{f}:{ln}: AMBIGUOUS {short} (matches 2+ rewritten commits; cite it longer)")
                rc = 1
            total += n
        print(f"remap-shas: {total} cite(s) remapped", file=sys.stderr)
        return rc
    print("usage: remap-shas.py find FILE... | apply --map COMMIT-MAP FILE... | --self-test", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
