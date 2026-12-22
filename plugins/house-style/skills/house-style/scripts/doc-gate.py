#!/usr/bin/env python3
"""doc-gate: a PreToolUse hook on `drive_create_file` that DENIES a native Google Doc whose
Markdown is not ready: it runs doc_md.py's check on `textContent` (first line `# Title`,
prepared by doc_md.py, markdownlint-cli2 under doc.markdownlint-cli2.jsonc, measured diagram
glyphs only). It acts only when contentMimeType is text/markdown; every other call is left to
kattakath-workspace's native-doc-guard, which owns the route (never a .docx).

Why a DENY and never an ask: an ask is approved silently under bypassPermissions (precedent:
kattakath-workspace's native-doc-guard.js). Contract (nix-dev-toolkit's cli-contract): one
stdout JSON or nothing, always exit 0; hooks.json sets onFailure: block, so a crash or a
timeout blocks the call too. Unreadable input fails closed.
"""
import json, os, sys
from typing import NoReturn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

HOW = ("Prepare it: write the Markdown, run `python3 scripts/doc_md.py in.md > in.doc.md` (house-style skill), "
       "fix what `doc_md.py --check in.doc.md` lists, and send that file's text as textContent.")


def deny(reason) -> NoReturn:
    json.dump({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                      "permissionDecisionReason": f"house-style doc-gate: {reason}"}}, sys.stdout)
    sys.exit(0)


def top(args, name):
    """A top-level key, case- and underscore-insensitive (as native-doc-guard reads them)."""
    for k, v in args.items():
        if k.lower().replace("_", "") == name:
            return v
    return None


def main():
    try:
        event = json.load(sys.stdin)
        args = event.get("tool_input")
        if isinstance(args, str):
            args = json.loads(args)
        if not isinstance(args, dict):
            raise ValueError("tool_input is not an object")
    except Exception as e:  # noqa: BLE001 - any unreadable input is refused
        deny(f"unreadable hook input ({e.__class__.__name__}): refused (fail closed)")
    ctype = str(top(args, "contentmimetype") or top(args, "mimetype") or "").split(";")[0].strip().lower()
    if ctype != "text/markdown":
        return  # not a Markdown import: nothing to check here
    text = top(args, "textcontent")
    if not isinstance(text, str) or not text.strip():
        deny("text/markdown without a readable textContent: refused (fail closed). " + HOW)
    try:
        from doc_md import check
        reasons = check(text)
    except Exception as e:  # noqa: BLE001 - a broken check must not let the Doc through
        deny(f"the check could not run ({e.__class__.__name__}: {e}): refused (fail closed)")
    if reasons:
        shown = reasons[:12] + ([f"... and {len(reasons) - 12} more"] if len(reasons) > 12 else [])
        deny("this Markdown is not ready for a Google Doc:\n" + "\n".join(f"- {r}" for r in shown) + "\n" + HOW)


if __name__ == "__main__":
    main()
