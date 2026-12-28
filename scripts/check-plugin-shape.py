#!/usr/bin/env python3
"""Plugin shape rules that `claude plugin validate` does not know. Stdlib only.

    check-plugin-shape.py [--root DIR]      exit 0 clean, 1 a rule failed, 2 usage/parse error

Rules (each failure prints `<rule>: <path>: <why>`):

agent-description-150b
    Every agent of an OWNED plugin (plugin.json author.name == marketplace owner.name; a
    vendored plugin keeps its upstream text) has a frontmatter `description` of at most
    150 UTF-8 bytes, measured on the PARSED value (a folded `>-` block is joined with
    spaces, as YAML does). Why: every agent description is loaded into each session's
    agent list; fleet audit d6-10 measured brain-signals' 9 at 4,059 B, while dispatch is by
    name. The `When to invoke` body is where examples belong.

requires-fleet
    A plugin whose runtime needs a CLI that only the operator's fleet installs carries the
    plugin.json keyword `requires-fleet`, and a plugin without such a need does not (both
    directions, so the keyword stays a fact rather than a label). Evidence, mechanical:
      - an `.mcp.json` server whose `command` is a bare executable name that is not a
        generic launcher (npx, uvx, node, python3, docker, ...) and not a path under
        ${CLAUDE_PLUGIN_ROOT}: it must already be on PATH; or
      - a `scripts/path-check.sh` (the SessionStart hook that reports a missing fleet CLI).
    Why: fleet audit d3a-03 / d7-12. build-index renders the keyword into INDEX.md and the
    README table, so a reader sees it before installing.

hook-matcher-names
    A tool-event hook matcher (PreToolUse, PostToolUse, PostToolUseFailure,
    PermissionRequest, PermissionDenied) in EXACT form - only letters, digits, `_`, `-`,
    spaces, `,` and `|`, which Claude Code compares as a list of exact tool names
    (https://code.claude.com/docs/en/hooks § Matcher patterns) - names only built-in tools
    or full `mcp__<server>__<tool>` names. A bare MCP tool name (`app_type`) matches no tool,
    so the hook never runs while tests that call its script directly stay green. Why:
    mac-app-send shipped `Bash|app_type|request_access`, its guard dead on both MCP tools
    (fleet audit iteration 1, lane d3a). A regex matcher must compile.
"""
import json
import re
import sys
from pathlib import Path

LIMIT = 150
LAUNCHERS = {"npx", "uvx", "uv", "node", "python3", "python", "docker", "bunx", "bun",
             "deno", "pipx", "sh", "bash"}
KEYWORD = "requires-fleet"
TOOL_EVENTS = {"PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "PermissionDenied"}
# Claude Code's built-in tool names. A new built-in fails this check until it is added
# here - loud on purpose, since the alternative is a silent never-firing hook.
BUILTIN_TOOLS = {"Agent", "AskUserQuestion", "Bash", "BashOutput", "Edit", "EnterPlanMode",
                 "EnterWorktree", "ExitPlanMode", "ExitWorktree", "Glob", "Grep", "KillShell",
                 "LSP", "Monitor", "MultiEdit", "NotebookEdit", "Read", "SendMessage", "Skill",
                 "SlashCommand", "Task", "TaskCreate", "TaskGet", "TaskList", "TaskStop",
                 "TaskUpdate", "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "Write"}
EXACT = re.compile(r"^[A-Za-z0-9_\- ,|]+$")
MCP_NAME = re.compile(r"^mcp__[A-Za-z0-9_-]+?__[A-Za-z0-9_-]+$")


def matcher_problems(hooks_json):
    """(event, matcher, why) for each tool-event matcher that can never match as written."""
    out = []
    for event, entries in (hooks_json.get("hooks") or {}).items():
        if event not in TOOL_EVENTS:
            continue
        for e in entries:
            m = e.get("matcher")
            if m in (None, "", "*"):
                continue
            if EXACT.match(m):
                for name in (s.strip() for s in re.split(r"[|,]", m)):
                    if name and name not in BUILTIN_TOOLS and not MCP_NAME.match(name):
                        out.append((event, m, f"'{name}' is neither a built-in tool nor mcp__<server>__<tool>;"
                                               " an exact-name matcher never fires on it"))
            else:
                try:
                    re.compile(m)
                except re.error as err:
                    out.append((event, m, f"regex does not compile: {err}"))
    return out


def frontmatter_description(text):
    """The `description` value of a Markdown file's YAML frontmatter, or None.

    Handles plain, single/double-quoted, and block scalars (`>` `>-` `|` `|-`), which are
    the forms this repo uses; anything else raises ValueError so the gate fails loudly."""
    lines = text.split("\n")
    if not lines or lines[0].strip() != "---":
        return None
    try:
        end = lines.index("---", 1)
    except ValueError:
        raise ValueError("frontmatter has no closing ---")
    fm = lines[1:end]
    for i, ln in enumerate(fm):
        m = re.match(r"^description:\s*(.*)$", ln)
        if not m:
            continue
        v = m.group(1).rstrip()
        if v[:1] in (">", "|"):
            body = []
            for nxt in fm[i + 1:]:
                if nxt.strip() == "":
                    body.append("")
                    continue
                if not nxt.startswith((" ", "\t")):
                    break
                body.append(nxt.strip())
            while body and body[-1] == "":
                body.pop()
            if v[0] == "|":
                return "\n".join(body)
            # folded: single newlines become spaces, blank lines become newlines
            out, para = [], []
            for b in body:
                if b == "":
                    out.append(" ".join(para)); para = []
                else:
                    para.append(b)
            out.append(" ".join(para))
            return "\n".join(out)
        if v[:1] == '"':
            return json.loads(v)
        if v[:1] == "'":
            return v[1:-1].replace("''", "'")
        return v
    return None


def fleet_evidence(pdir):
    ev = []
    mcp = pdir / ".mcp.json"
    if mcp.exists():
        data = json.loads(mcp.read_text())
        for name, srv in (data.get("mcpServers", data)).items():
            cmd = srv.get("command") if isinstance(srv, dict) else None
            if not cmd or "/" in cmd or cmd.startswith("${"):
                continue
            if cmd not in LAUNCHERS:
                ev.append(f".mcp.json server '{name}' runs bare PATH binary '{cmd}'")
    if (pdir / "scripts" / "path-check.sh").exists():
        ev.append("scripts/path-check.sh (reports a missing fleet CLI)")
    return ev


def main(argv):
    root = Path(argv[argv.index("--root") + 1]) if "--root" in argv else Path(__file__).resolve().parent.parent
    owner = json.loads((root / ".claude-plugin" / "marketplace.json").read_text())["owner"]["name"]
    fails = []
    for pj in sorted(root.glob("plugins/*/.claude-plugin/plugin.json")):
        pdir = pj.parent.parent
        meta = json.loads(pj.read_text())
        owned = (meta.get("author") or {}).get("name") == owner
        if owned:
            for agent in sorted((pdir / "agents").glob("*.md")):
                d = frontmatter_description(agent.read_text(encoding="utf-8"))
                rel = agent.relative_to(root)
                if d is None:
                    fails.append(f"agent-description-150b: {rel}: no description")
                elif len(d.encode()) > LIMIT:
                    fails.append(f"agent-description-150b: {rel}: {len(d.encode())} B > {LIMIT} B")
        hj = pdir / "hooks" / "hooks.json"
        if hj.exists():
            for event, m, why in matcher_problems(json.loads(hj.read_text())):
                fails.append(f"hook-matcher-names: {hj.relative_to(root)}: {event} \"{m}\": {why}")
        ev = fleet_evidence(pdir)
        has = KEYWORD in (meta.get("keywords") or [])
        rel = pj.relative_to(root)
        if ev and not has:
            fails.append(f"requires-fleet: {rel}: needs keyword '{KEYWORD}' ({'; '.join(ev)})")
        if has and not ev:
            fails.append(f"requires-fleet: {rel}: carries '{KEYWORD}' with no fleet-CLI evidence")
    for f in fails:
        print(f)
    print(f"check-plugin-shape: {len(fails)} failure(s)", file=sys.stderr)
    return 1 if fails else 0


def self_test():
    """Mutation proofs: each rule must fail on its bad shape and pass on the good one."""
    import contextlib, io, tempfile
    def tree(agent_desc, keywords, path_check=False, mcp_cmd=None, author="Owner"):
        d = Path(tempfile.mkdtemp())
        (d / ".claude-plugin").mkdir()
        (d / ".claude-plugin" / "marketplace.json").write_text(json.dumps({"owner": {"name": "Owner"}}))
        p = d / "plugins" / "x"
        (p / ".claude-plugin").mkdir(parents=True)
        (p / ".claude-plugin" / "plugin.json").write_text(json.dumps({"name": "x", "author": {"name": author}, "keywords": keywords}))
        (p / "agents").mkdir()
        (p / "agents" / "a.md").write_text(f"---\nname: a\ndescription: {agent_desc}\n---\nbody\n")
        if path_check:
            (p / "scripts").mkdir(); (p / "scripts" / "path-check.sh").write_text("#!/bin/sh\n")
        if mcp_cmd:
            (p / ".mcp.json").write_text(json.dumps({"mcpServers": {"s": {"command": mcp_cmd}}}))
        return d
    def run(d):
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()):
            rc = main(["--root", str(d)])
        return rc, out.getvalue()
    long_folded = ">-\n  " + "\n  ".join(["word " * 8] * 5)   # ~200 B once folded
    cases = [
        ("clean", tree("short", ["k"]), 0, ""),
        ("long plain description", tree("x" * 151, ["k"]), 1, "agent-description-150b"),
        ("long folded description", tree(long_folded, ["k"]), 1, "agent-description-150b"),
        ("vendored plugin exempt", tree("x" * 400, ["k"], author="Upstream"), 0, ""),
        ("path-check without keyword", tree("s", ["k"], path_check=True), 1, "needs keyword"),
        ("bare MCP binary without keyword", tree("s", ["k"], mcp_cmd="some-mcp"), 1, "needs keyword"),
        ("npx launcher is generic", tree("s", ["k"], mcp_cmd="npx"), 0, ""),
        ("keyword without evidence", tree("s", ["requires-fleet"]), 1, "no fleet-CLI evidence"),
        ("keyword with evidence", tree("s", ["requires-fleet"], path_check=True), 0, ""),
    ]
    def with_hooks(matcher, event="PreToolUse"):
        d = tree("s", ["k"])
        (d / "plugins" / "x" / "hooks").mkdir()
        (d / "plugins" / "x" / "hooks" / "hooks.json").write_text(
            json.dumps({"hooks": {event: [{"matcher": matcher, "hooks": []}]}}))
        return d
    cases += [
        ("bare MCP tool name in an exact matcher", with_hooks("Bash|app_type|request_access"), 1, "hook-matcher-names"),
        ("full mcp__server__tool exact name", with_hooks("Bash|mcp__computer-use__app_type"), 0, ""),
        ("built-in exact list", with_hooks("Write|Edit|MultiEdit|NotebookEdit"), 0, ""),
        ("regex matcher passes", with_hooks("^(Bash|mcp__.+(app_type|request_access))$"), 0, ""),
        ("non-tool event is not checked", with_hooks("startup|resume", "SessionStart"), 0, ""),
        ("PostToolUse checked too", with_hooks("Write|write_file", "PostToolUse"), 1, "hook-matcher-names"),
    ]
    bad = 0
    for name, d, want_rc, want_text in cases:
        rc, out = run(d)
        ok = rc == want_rc and want_text in out
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {name}: rc={rc}")
    print(f"check-plugin-shape self-test: {len(cases) - bad}/{len(cases)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    try:
        sys.exit(self_test() if "--self-test" in sys.argv else main(sys.argv[1:]))
    except (ValueError, KeyError, json.JSONDecodeError) as e:
        print(f"check-plugin-shape: parse error: {e}", file=sys.stderr)
        sys.exit(2)
