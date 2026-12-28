#!/usr/bin/env python3
"""history-scrub never suggests a support ticket as a scrub remedy; residue is accepted and recorded.

Operator rule, 2026-12-28: "Never suggest Github Support ticket as part of scrubbing. Instead,
always accept residue." This fails when the plugin's text names a support request, ticket or
GitHub Support as something to do. A line that states the rule itself (it says "never") is
allowed. It also asserts the replacement is present: § 6's "accepted residue" rows and the
"Residue accepted and recorded" checklist item.

    residue-rule.py              check the plugin (exit 0 clean, 1 a finding)
    residue-rule.py --self-test  mutation proof on fixture text
"""
import re
import sys
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent
REMEDY = re.compile(r"support\s+(?:request|ticket|case)|github\s+support|contact\s+support|"
                    r"support\s+(?:assists|can\s+remove|removes)|need\s+support", re.I)
REQUIRED = {"skills/history-scrub/SKILL.md": ["accepted residue: record it", "Residue accepted and recorded"]}


def findings(files):
    out = []
    for rel, text in files.items():
        for n, line in enumerate(text.split("\n"), 1):
            if REMEDY.search(line) and not re.search(r"\bnever\b", line, re.I):
                out.append(f"{rel}:{n}: suggests a support remedy: {line.strip()[:100]}")
        for must in REQUIRED.get(rel, []):
            if must not in text:
                out.append(f"{rel}: missing '{must}'")
    return out


def plugin_files():
    return {str(p.relative_to(PLUGIN)): p.read_text(encoding="utf-8")
            for p in sorted(PLUGIN.rglob("*.md"))}


def self_test():
    good = "| x | y | accepted residue: record it |\n- [ ] **Residue accepted and recorded**\nnever a support ticket"
    cases = [
        ("clean text", {"skills/history-scrub/SKILL.md": good}, 0),
        ("a Support row", {"skills/history-scrub/SKILL.md": good + "\n| refs/pull | read-only | GitHub Support |"}, 1),
        ("a ticket checklist item", {"skills/history-scrub/SKILL.md": good + "\n- [ ] Support request filed"}, 1),
        ("'cached views need Support'", {"README.md": "cached views and PR references need Support"}, 1),
        ("the rule itself is allowed", {"README.md": "never a support ticket (operator rule)"}, 0),
        ("replacement row removed", {"skills/history-scrub/SKILL.md": "- [ ] **Residue accepted and recorded**"}, 1),
    ]
    bad = 0
    for label, files, want in cases:
        got = len(findings(files))
        ok = (got > 0) == bool(want)
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {label}: {got} finding(s)")
    print(f"residue-rule self-test: {len(cases) - bad}/{len(cases)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        sys.exit(self_test())
    f = findings(plugin_files())
    for x in f:
        print(x)
    print(f"residue-rule: {len(f)} finding(s)")
    sys.exit(1 if f else 0)
