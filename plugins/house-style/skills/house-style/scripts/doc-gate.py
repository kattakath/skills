#!/usr/bin/env python3
"""doc-gate: a PreToolUse hook on `drive_create_file` that DENIES a native Google Doc whose
Markdown is not ready: it runs doc_md.py's check on `textContent` (first line `# Title`,
prepared by doc_md.py, markdownlint-cli2 under doc.markdownlint-cli2.jsonc, measured diagram
glyphs only) when contentMimeType is text/markdown. It also DENIES textContent that would become
a Doc by another door (text/plain, text/html or no type, conversion on), so every Doc made from
text passes the check. Bytes and Office types are left to kattakath-workspace's native-doc-guard,
which owns the never-a-.docx rule.

Why a DENY and never an ask: an ask is approved silently under bypassPermissions (precedent:
kattakath-workspace's native-doc-guard.js). Contract (nix-dev-toolkit's cli-contract): one
stdout JSON or nothing, always exit 0; hooks.json sets onFailure: block, so a crash or a
timeout blocks the call too. Unreadable input fails closed.
"""
import json, os, sys
from typing import NoReturn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

HOW = ("Prepare it: write the Markdown, run `python3 -I scripts/doc_md.py --prepare in.md` (house-style skill, "
       "section 2a), fix what it lists, and send in.doc.md's text as textContent with contentMimeType text/markdown.")
# Content types whose textContent Drive converts to a Google Doc (CSV/TSV convert to a Sheet).
DOC_DOORS = {"", "text/plain", "text/html", "application/vnd.google-apps.document", "application/rtf", "text/rtf"}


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
    text = top(args, "textcontent")
    keep = top(args, "disableconversiontogoogletype")
    converted = not (keep is True or str(keep).lower() == "true")
    if ctype != "text/markdown":
        # Text Drive turns into a Google DOC by another door: plain text or HTML (or no type at
        # all) with conversion on. Its Markdown would render literally (a "#", "**"), so the
        # only door to a Doc is prepared text/markdown. CSV/TSV become a Sheet: not a Doc.
        if converted and isinstance(text, str) and text.strip() and ctype in DOC_DOORS:
            deny(f"textContent sent as {ctype or '(no content type)'} becomes a Google Doc without the Markdown "
                 "import, so it skips the house style and the gate. Send it as text/markdown. " + HOW)
        return  # not a Doc from text: nothing to check here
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
