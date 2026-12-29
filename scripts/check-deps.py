#!/usr/bin/env python3
"""Fail when a plugin's declared dependency is not met by the SAME commit.

A plugin's `dependencies` (in plugins/<name>/.claude-plugin/plugin.json) names another
plugin, optionally with a semver range: `"x"` or `{"name": "x", "version": "^2.1.0"}`.
Claude Code checks the range only when a client loads the plugin, and an unmet range
leaves the dependent DISABLED there (code.claude.com/docs/en/plugins/dependencies).
Promotion here fast-forwards `stable` to a green `main` commit as a whole tree, so a
commit that satisfies every range in-tree can never ship a dependent ahead of its
dependency on either channel. This is that check:

Range parsing is a small stdlib subset of npm semver (exact, `*`, ^, ~, and >= > <= < comparators), not
node-semver's satisfies(): every gate in scripts/ runs as `python3 -I` with no install step,
and node-semver would add an npm dependency to a stdlib-only gate. Rejected for that cost;
the self-test pins the subset. Weakest assumption: no plugin uses a range form outside it.

- the dependency is a plugin in this marketplace (a `name@other-marketplace` is skipped);
- its plugin.json `version` satisfies the range (`^`, `~`, `>=`, `>`, `<=`, `<`, `=`,
  exact, `*`; space-separated comparators AND together).

`claude plugin validate` does not resolve dependencies (its documented checks are paths,
userConfig and MCP entries), which is why this exists.

Usage: check-deps.py [--self-test]
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER = re.compile(r"^(\d+)\.(\d+)\.(\d+)")


def ver(s):
    m = SEMVER.match(s.strip().lstrip("v="))
    if not m:
        raise ValueError(f"not a semver: {s!r}")
    return tuple(int(x) for x in m.groups())


def satisfies(version, rng):
    """True when `version` (MAJOR.MINOR.PATCH) satisfies the npm-style range `rng`."""
    v = ver(version)
    rng = (rng or "*").strip()
    if rng in ("*", "", "x"):
        return True
    for part in rng.split():
        if part.startswith("^"):
            lo = ver(part[1:])
            if lo[0] > 0:
                hi = (lo[0] + 1, 0, 0)
            elif lo[1] > 0:
                hi = (0, lo[1] + 1, 0)
            else:
                hi = (0, 0, lo[2] + 1)
            ok = lo <= v < hi
        elif part.startswith("~"):
            lo = ver(part[1:])
            ok = lo <= v < (lo[0], lo[1] + 1, 0)
        elif part.startswith(">="):
            ok = v >= ver(part[2:])
        elif part.startswith("<="):
            ok = v <= ver(part[2:])
        elif part.startswith(">"):
            ok = v > ver(part[1:])
        elif part.startswith("<"):
            ok = v < ver(part[1:])
        else:
            ok = v == ver(part)
        if not ok:
            return False
    return True


def problems(plugins):
    """plugins: {name: manifest dict}. Returns the list of unmet dependencies."""
    out = []
    for name, man in sorted(plugins.items()):
        for dep in man.get("dependencies") or []:
            dname, rng = (dep, None) if isinstance(dep, str) else (dep.get("name", ""), dep.get("version"))
            if "@" in dname:
                continue  # another marketplace: not resolvable from this tree
            if dname not in plugins:
                out.append(f"{name}: depends on {dname!r}, which is not a plugin in this marketplace")
                continue
            have = plugins[dname].get("version")
            if rng and not have:
                out.append(f"{name}: needs {dname} {rng}, but {dname} sets no version")
            elif rng and not satisfies(have, rng):
                out.append(f"{name}: needs {dname} {rng}, but this commit has {dname} {have}")
    return out


def self_test():
    cases = [
        ("2.1.0", "^2.1.0", True), ("2.0.3", "^2.1.0", False), ("3.0.0", "^2.1.0", False),
        ("0.2.5", "^0.2.1", True), ("0.3.0", "^0.2.1", False), ("2.1.9", "~2.1.0", True),
        ("2.2.0", "~2.1.0", False), ("1.0.0", ">=1.0.0 <2.0.0", True), ("2.0.0", ">=1.0.0 <2.0.0", False),
        ("1.2.3", "1.2.3", True), ("1.2.4", "1.2.3", False), ("9.9.9", "*", True),
    ]
    bad = [c for c in cases if satisfies(c[0], c[1]) != c[2]]
    fixture = {
        "a": {"version": "1.0.0", "dependencies": [{"name": "b", "version": "^2.1.0"}]},
        "b": {"version": "2.0.3"},
        "c": {"version": "1.0.0", "dependencies": ["b", "gone", "x@elsewhere"]},
    }
    got = problems(fixture)
    want = ["a: needs b ^2.1.0, but this commit has b 2.0.3", "c: depends on 'gone', which is not a plugin in this marketplace"]
    if bad or got != want:
        print(f"check-deps self-test FAILED: ranges {bad}; problems {got}")
        return 1
    print(f"check-deps self-test: {len(cases) + 1} cases pass")
    return 0


def main():
    if "--self-test" in sys.argv[1:]:
        return self_test()
    plugins = {}
    for f in sorted(ROOT.glob("plugins/*/.claude-plugin/plugin.json")):
        man = json.loads(f.read_text())
        plugins[man.get("name") or f.parent.parent.name] = man
    out = problems(plugins)
    for p in out:
        print(f"check-deps: {p}")
    if out:
        return 1
    n = sum(len(m.get("dependencies") or []) for m in plugins.values())
    print(f"check-deps: {n} declared dependencies met in this commit")
    return 0


if __name__ == "__main__":
    sys.exit(main())
