#!/usr/bin/env python3
"""Stranger smoke test: no plugin hook may block, ask or error on a machine that is NOT the
operator's fleet doing ordinary work.

The CI runner already is such a machine. For every plugins/*/hooks/hooks.json, each `command`
hook on PreToolUse whose matcher matches `Bash`, and each SessionStart hook whose matcher
matches `startup`, runs with:
  - PATH: a temp dir holding only `node` (a symlink to this runner's node), then /usr/bin:/bin
  - HOME: a fresh empty dir; CLAUDE_PROJECT_DIR and cwd: a fresh empty dir (no git repo)
  - CLAUDE_PLUGIN_ROOT: the plugin dir; CLAUDE_PLUGIN_DATA: a fresh empty dir
  - nothing else inherited.
PreToolUse is fed each command in BENIGN; SessionStart gets a startup event.

Pass: exit 0; stdout empty, or JSON with no permissionDecision deny/ask and no decision block;
for PreToolUse, empty stderr too. A SessionStart systemMessage / additionalContext is allowed
(informational, e.g. "this plugin's CLI is missing, run `activate`").

Other events, other matchers and non-command hooks are listed as SKIPPED with the reason.
Exit 1 on any violation. Usage: python3 scripts/stranger-smoke.py [plugin ...]
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

BENIGN = [
    "ls -la",
    "git status",
    "echo hello",
    "cat README.md",
    "npm test",
    "secret --help",  # an unrelated tool a stranger might have under this name
    "python3 -c 'print(1)'",
]

# Known, reasoned exceptions: (plugin, event, command substring) -> reason. Keep this empty
# unless a hook's stranger behaviour is deliberate and documented in its README.
ALLOW: dict[tuple[str, str, str], str] = {}


def matches(matcher: str | None, value: str) -> bool:
    """Claude Code matcher: absent/empty/"*" matches all; otherwise a regex over the name."""
    if not matcher or matcher == "*":
        return True
    try:
        return re.fullmatch(matcher, value) is not None
    except re.error:
        return matcher == value


def verdict(stdout: str) -> str | None:
    """None when stdout carries no block/deny/ask decision; else the offending decision."""
    s = stdout.strip()
    if not s:
        return None
    try:
        d = json.loads(s)
    except json.JSONDecodeError:
        return None  # plain text on stdout is context, not a decision
    if not isinstance(d, dict):
        return None
    if d.get("decision") == "block":
        return "decision: block"
    hso = d.get("hookSpecificOutput") or {}
    pd = hso.get("permissionDecision")
    if pd in ("deny", "ask"):
        return f"permissionDecision: {pd}"
    return None


def run(cmd: str, args: list | None, payload: dict, plugin_dir: Path, bindir: Path, timeout: int):
    """Shell form (`command` alone) runs under /bin/sh -c; exec form (`command` + `args`)
    runs the program directly with ${VAR} expanded in each argument, as Claude Code does."""
    home = tempfile.mkdtemp(prefix="smoke-home-")
    proj = tempfile.mkdtemp(prefix="smoke-proj-")
    data = tempfile.mkdtemp(prefix="smoke-data-")
    env = {
        "PATH": f"{bindir}:/usr/bin:/bin",
        "HOME": home,
        "CLAUDE_PROJECT_DIR": proj,
        "CLAUDE_PLUGIN_ROOT": str(plugin_dir),
        "CLAUDE_PLUGIN_DATA": data,
    }
    payload = {"session_id": "stranger-smoke", "transcript_path": "", "cwd": proj, **payload}
    if args is None:
        argv = ["/bin/sh", "-c", cmd]
    else:
        expand = lambda s: re.sub(r"\$\{(\w+)\}", lambda m: env.get(m.group(1), ""), s)
        prog = shutil.which(expand(cmd), path=env["PATH"]) or expand(cmd)
        argv = [prog, *(expand(a) for a in args)]
    try:
        p = subprocess.run(
            argv,
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            env=env,
            cwd=proj,
            timeout=timeout,
        )
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return "timeout", "", ""
    finally:
        for d in (home, proj, data):
            shutil.rmtree(d, ignore_errors=True)


def main() -> int:
    node = shutil.which("node")
    if not node:
        print("stranger-smoke: node is not on PATH", file=sys.stderr)
        return 1
    bindir = Path(tempfile.mkdtemp(prefix="smoke-bin-"))
    (bindir / "node").symlink_to(os.path.realpath(node))

    only = set(sys.argv[1:])
    fails, runs, skipped = [], 0, []
    for hj in sorted(ROOT.glob("plugins/*/hooks/hooks.json")):
        plugin_dir = hj.parent.parent
        plugin = plugin_dir.name
        if only and plugin not in only:
            continue
        hooks = json.loads(hj.read_text()).get("hooks", {})
        prun = 0
        for event, groups in hooks.items():
            for g in groups:
                matcher = g.get("matcher")
                for h in g.get("hooks", []):
                    label = f"{plugin} {event} [{matcher or '*'}]"
                    if h.get("type") != "command":
                        skipped.append(f"{label}: {h.get('type')} hook (not a command)")
                        continue
                    cmd = h["command"]
                    timeout = int(h.get("timeout", 30))
                    if event == "PreToolUse":
                        if not matches(matcher, "Bash"):
                            skipped.append(f"{label}: matcher does not match Bash")
                            continue
                        inputs = [
                            (c, {"hook_event_name": "PreToolUse", "tool_name": "Bash",
                                 "tool_input": {"command": c}, "permission_mode": "default"})
                            for c in BENIGN
                        ]
                    elif event == "SessionStart":
                        if not matches(matcher, "startup"):
                            skipped.append(f"{label}: matcher does not match startup")
                            continue
                        inputs = [("<startup>", {"hook_event_name": "SessionStart", "source": "startup"})]
                    else:
                        skipped.append(f"{label}: event not covered (PreToolUse Bash and SessionStart only)")
                        continue
                    for shown, payload in inputs:
                        runs += 1
                        prun += 1
                        rc, out, err = run(cmd, h.get("args"), payload, plugin_dir, bindir, timeout)
                        problems = []
                        if rc != 0:
                            problems.append(f"exit {rc}")
                        v = verdict(out)
                        if v:
                            problems.append(v)
                        if event == "PreToolUse" and err.strip():
                            problems.append("stderr")
                        if problems:
                            reason = next((r for (pl, ev, sub), r in ALLOW.items()
                                           if pl == plugin and ev == event and sub in cmd), None)
                            if reason:
                                skipped.append(f"{label} {shown!r}: allowed ({reason})")
                                continue
                            fails.append(
                                f"FAIL {label} input={shown!r}: {', '.join(problems)}\n"
                                f"     command: {cmd[:80]} {' '.join(h.get('args') or [])[:80]}\n"
                                f"     stdout: {out.strip()[:300]!r}\n"
                                f"     stderr: {err.strip()[:300]!r}"
                            )
        if prun:
            nf = sum(1 for f in fails if f.startswith(f"FAIL {plugin} "))
            print(f"{'ok  ' if nf == 0 else 'FAIL'} {plugin}: {prun} run(s), {nf} violation(s)")

    for s in skipped:
        print(f"SKIPPED {s}")
    for f in fails:
        print(f)
    print(f"stranger-smoke: {runs - len(fails)}/{runs} hook runs pass, {len(skipped)} skipped")
    shutil.rmtree(bindir, ignore_errors=True)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
