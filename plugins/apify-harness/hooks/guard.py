"""Deterministic Claude Code hook gates of the apify-harness PLUGIN, for any project that consumes the
Apify harness core (it declares a harness.toml at its root). Stdlib only; every name a rule uses comes
from that harness.toml. The plugin only gates; the core CLI enforces the caps. One file, one entry per event:

  guard.py bash      PreToolUse(Bash)                         no direct Apify API, no `apify call`, no token
                                                              expansion; ask before the paid / money verbs
  guard.py write     PreToolUse(Write|Edit|MultiEdit|NotebookEdit)  no hand-written data/state, no .jsonl in the repo
  guard.py mcp       PreToolUse(mcp__.*|.*__.*)               block Apify MCP tools that start paid runs or pull rows
  guard.py subagent  SubagentStop(apify-harness:profile-author)  the answer must validate as profile_review.v1

No harness.toml at the project root: every gate exits 0 silently (nothing to guard). With one, every
policy gate FAILS CLOSED: an unreadable harness, unreadable input or an internal error blocks (exit 2) with
a reason, because a hook that throws and exits non-2 lets the call through. The subagent gate never traps
the agent: after its one retry (stop_hook_active) it lets it stop.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

try:
    import tomllib
except ImportError:  # Python < 3.11: block only where a harness exists (main)
    tomllib = None

NAME = r"[A-Z][A-Z0-9_]*"
CLI = r"[a-z][a-z0-9-]*"
CONSUMER_KEYS = ("cli", "env_prefix", "data_env", "state_env")  # required by harness.v1
DEFAULT_TOKEN_ENV = "APIFY_TOKEN"
CONTRACT = "profile_review.v1"
# Apify MCP tools that start paid work outside the caps, or pull dataset rows into context (ruling 5, plus the
# lead's fix-round-1 ruling: `apify--web-fetch` / `apify--web-search` run paid Actors too).
MCP_BLOCKED = frozenset(
    {"call-actor", "call-actor-mcp-tool", "send-server-actor-request", "get-dataset-items",
     "apify--web-fetch", "apify--web-search"}
)  # fmt: skip


class HarnessError(Exception):
    """harness.toml exists but cannot be trusted: policy gates block on it."""


def block(reason: str) -> None:
    print(reason, file=sys.stderr)
    raise SystemExit(2)


def ask(reason: str) -> None:
    out = {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "ask",
            "permissionDecisionReason": reason,
        }
    }
    print(json.dumps(out))
    raise SystemExit(0)


def allow_with(message: str) -> None:
    """Exit 0 with one line for the operator (never traps the agent)."""
    print(json.dumps({"systemMessage": " ".join(message.split())}))
    raise SystemExit(0)


def project_dir() -> Path:
    """The consumer project (Claude Code sets CLAUDE_PROJECT_DIR for plugin hooks too); never the plugin."""
    return Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()).resolve()


def harness_file() -> Path | None:
    """The harness to obey, or None (no harness: pass through). APIFY_HARNESS_FILE, when set, is used even
    if it names a missing file (that then blocks: a typo must never silently disable the gates)."""
    if override := os.environ.get("APIFY_HARNESS_FILE"):
        return Path(override).expanduser()
    p = project_dir() / "harness.toml"
    return p if p.exists() else None


def consumer(p: Path) -> dict:
    """[consumer] of harness.toml, with exactly the keys the guard reads checked against harness.v1's patterns
    (token_env filled with its default). Anything unreadable, missing or malformed raises HarnessError."""
    if tomllib is None:
        raise HarnessError("python3 is older than 3.11 (no tomllib), so harness.toml cannot be read")
    try:
        doc = tomllib.loads(p.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as e:
        raise HarnessError(f"cannot read {p} ({type(e).__name__}: {e})") from None
    c = doc.get("consumer")
    if not isinstance(c, dict):
        raise HarnessError(f"{p}: `[consumer]` is missing")
    c = {**c}
    c.setdefault("token_env", DEFAULT_TOKEN_ENV)
    for k in (*CONSUMER_KEYS, "token_env"):
        v = c.get(k)
        if not isinstance(v, str) or not re.fullmatch(CLI if k == "cli" else NAME, v):
            raise HarnessError(f"{p}: consumer.{k} is missing or malformed")
    return c


def harness_or_block() -> dict | None:
    """The consumer table for a policy gate: None without a harness, block on a broken one."""
    p = harness_file()
    if p is None:
        return None
    try:
        return consumer(p)
    except HarnessError as e:
        block(f"blocked: apify-harness cannot trust this project's harness.toml: {e}; failing closed")
    return None  # unreachable


# ── Bash ─────────────────────────────────────────────────────────────────────────────────────

# Segment breaks for the direct-HTTP rule: list and pipe operators and newlines only. A lone `&` counts only
# before whitespace (so `-d 'a=1&b=2'` stays one segment), and `$(`, `(` and backticks never break: a
# command substitution inside the curl call must not cut the client off from the host.
SEGMENT_BREAK = re.compile(r"\|\|?|&&|&(?=\s|$)|;|\n")
# A client in command position (start, whitespace, a path, `(` or a backtick) and followed by whitespace, so
# the scheme in `echo https://api.apify.com` is not the httpie client `https`.
# A quote counts too, so `bash -c "curl …"` is seen.
HTTP_CLIENT = re.compile(r"(?:^|[\s/(`'\"])(?:curl|wget|https?|xh)(?=\s|$)")
APIFY_API = re.compile(r"api\.apify\.com", re.I)
# The command position of a program name: start, a separator, a path, an opening paren / backtick, or a
# quote (`sh -c 'apify call …'`, `nix-shell --run "widgets run …"`).
AT = r"(?:^|(?<=[\s;&|(`/'\"]))"


# A single- or double-quoted span (a double-quoted one may hold \" escapes); an unclosed quote runs to the end.
QUOTED = re.compile(r"'[^']*(?:'|\Z)|\"(?:\\.|[^\"\\])*(?:\"|\Z)", re.S)


def mask_quotes(cmd: str) -> str:
    """`cmd` with every quoted span's characters replaced by `_`, same length, so positions are kept. Used
    ONLY to find segment breaks (a `;`, `|`, `&` or newline inside quotes is not a separator); every rule
    still matches the real text, so `curl "https://api.apify.com/…"` is seen."""
    return QUOTED.sub(lambda m: "_" * len(m.group(0)), cmd)


def segment(cmd: str, at: int) -> str:
    """The segment of `cmd` holding position `at`: breaks are found on the quote-masked text, the slice is
    taken from the real one. Text-only otherwise: what a script, alias, function, variable or xargs runs is
    invisible here."""
    masked = mask_quotes(cmd)
    start = max((b.end() for b in SEGMENT_BREAK.finditer(masked, 0, at)), default=0)
    nxt = SEGMENT_BREAK.search(masked, at)
    return cmd[start : nxt.start() if nxt else len(cmd)]


def money_verb(cmd: str, cli: str) -> re.Match | None:
    """`<cli>` / `nix-apify` / `python3 -m nix_apify.cli` / `nix run <flake>#<cli> --`, an optional
    `--harness FILE`, then `run`, `refresh` or `ledger resolve`."""
    q = re.escape(cli)
    # Any interpreter name: python, python3, python3.12.
    direct = rf"{AT}(?:{q}|nix-apify|python[\d.]*\s+-m\s+nix_apify\.cli)"
    # `--` is optional: `nix run` forwards the positional arguments after the installable to the program. The
    # installable may be quoted (`".#widgets"`), so a closing quote may follow the name.
    app = rf"\bnix\s+run\b[^;&|\n]*?#(?:(?:apps|packages)\.[\w-]+\.)?{q}(?![\w-])[\"']?(?:[^;&|\n]*?\s--)?"
    # The --harness value may be quoted, spaces and all.
    harness = r"""(?:\s+--harness(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+))?"""
    return re.search(rf"(?:{direct}|{app}){harness}\s+(run|refresh|ledger\s+resolve)(?![\w-])", cmd)


def refresh_app(cmd: str, cli: str) -> re.Match | None:
    """`nix run <flake>#refresh` (also `#apps.<sys>.refresh`, `#packages.<sys>.refresh`; not `#refresh-x`),
    or the consumer's binary `<cli>-refresh` (also as a flake attribute)."""
    app = r"\bnix\s+run\b[^;&|\n]*?#(?:(?:apps|packages)\.[\w-]+\.)?refresh(?![\w-])"
    binary = rf"(?:^|(?<=[\s;&|(`/#'\"])){re.escape(cli)}-refresh(?![\w-])"
    return re.search(rf"{app}|{binary}", cmd)


def bash(event: dict) -> None:
    c = harness_or_block()
    if c is None:
        raise SystemExit(0)
    # A backslash-newline is one shell line: fold it first, so a continuation cannot split a rule's match.
    cmd = re.sub(r"\\\r?\n", " ", event["tool_input"]["command"])
    cli, token = c["cli"], c["token_env"]
    # Blocks first (ruling 7): a line holding a blocked and an asked command blocks.
    for m in APIFY_API.finditer(cmd):
        if HTTP_CLIENT.search(segment(cmd, m.start())):
            block(
                "blocked: direct HTTP to the Apify API (api.apify.com). Every paid call goes through "
                f"`{cli}`, which plans it, caps its spend and records it in the ledger."
            )
    if re.search(rf"{AT}apify\s+(?:actors?\s+)?call(?![\w-])", cmd):
        block(
            "blocked: `apify call` runs an Actor directly, outside the budget caps and the ledger. "
            f"Plan it with `{cli} plan`, then `{cli} run` (which asks the operator)."
        )
    if re.search(rf"\$\{{?{token}(?![A-Za-z0-9_])", cmd) or re.search(
        rf"\bprintenv\b[^;&|\n]*?(?<![\w$]){token}(?![A-Za-z0-9_])", cmd
    ):
        block(
            f"blocked: the command expands ${token}. Only `{cli}` reads it, from its environment; never "
            "echo, log or pass it on a command line."
        )
    if m := money_verb(cmd, cli):
        verb = " ".join(m.group(1).split())
        what = (
            "settles money in the ledger (`ledger resolve`)"
            if verb == "ledger resolve"
            else f"starts a PAID Apify run (`{verb}`) within this project's budget caps"
        )
        ask(f"This {what}. Approve only if the operator asked for exactly this.")
    if refresh_app(cmd, cli):
        ask(
            f"This runs the refresh app, which calls `{cli} refresh` itself: a PAID Apify run within this "
            "project's budget caps. Approve only if the operator asked for THIS refresh."
        )
    if re.search(rf"{AT}apify\s+push(?![\w-])", cmd):
        ask(
            "`apify push` uploads and builds an Actor on the operator's Apify account (it can cost money and "
            "changes what runs). Approve only if the operator asked for it."
        )
    raise SystemExit(0)


# ── Write / Edit ─────────────────────────────────────────────────────────────────────────────


def _inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def write(event: dict) -> None:
    c = harness_or_block()
    if c is None:
        raise SystemExit(0)
    ti = event["tool_input"]
    raw = ti.get("file_path") or ti.get("notebook_path")
    if not raw:
        block("blocked: no file path in the tool input; failing closed")
    path = Path(raw).expanduser()
    repo = project_dir()
    path = (path if path.is_absolute() else repo / path).resolve()
    cli = c["cli"]
    for key, what in (("data_env", "data root"), ("state_env", "state root")):
        env = c[key]
        root = os.environ.get(env)  # unset: this check is skipped (ruling 4)
        if root and _inside(path, Path(root).expanduser().resolve()):
            block(
                f"blocked: {path} is under the {what} (${env}). Only `{cli}` writes there: append-only, "
                "schema-validated, never by hand."
            )
    if _inside(path, repo) and path.name.lower().endswith(".jsonl"):
        block(
            f"blocked: {path.relative_to(repo)} is a .jsonl data file inside the repo. No data in this repo: "
            f"`{cli}` writes data under ${c['data_env']}."
        )
    raise SystemExit(0)


# ── MCP ──────────────────────────────────────────────────────────────────────────────────────


def mcp(event: dict) -> None:
    """Decide by name first (ruling 5): only an Apify server's tools are this gate's business, so a broken
    harness never blocks an unrelated MCP tool."""
    name = str(event.get("tool_name") or "").removeprefix("mcp__")
    if "__" not in name:
        raise SystemExit(0)
    server, tool = name.rsplit("__", 1)
    if "apify" not in server.lower():
        raise SystemExit(0)
    c = harness_or_block()
    if c is None:
        raise SystemExit(0)
    if tool in MCP_BLOCKED:
        block(
            f"blocked: the Apify MCP tool `{tool}` "
            + (
                "pulls dataset rows into the conversation. "
                if tool == "get-dataset-items"
                else "starts paid work outside the budget caps and the ledger. "
            )
            + f"Use `{c['cli']}` (plan, then run / fetch) instead; recon tools (search, details, docs) stay open."
        )
    raise SystemExit(0)


# ── SubagentStop ─────────────────────────────────────────────────────────────────────────────

# Version skew (allow with a notice, never block), for both older cores, measured at nix-apify 5f8bdba:
#   exit 1 + `error: unknown contract: profile_review.v1`  a core with `validate` but not this contract
#   exit 2 + `<prog>: error: argument command: invalid choice: 'validate'`  the pre-validate core (argparse)
# Each is matched as the core's own whole line AND with its exit code: a violation line (exit 2, `/path: …`)
# that quotes the agent's text can never read as skew.
SKEW = (
    (1, re.compile(rf"^error: unknown contract: {re.escape(CONTRACT)}$", re.M)),
    (2, re.compile(r"^\S+: error: argument command: invalid choice: 'validate'", re.M)),
)
# ONE surrounding ```json … ``` (or ``` … ```) fence: the core rejects a fenced object.
FENCE = re.compile(r"\A\s*```(?:json)?[ \t]*\n(.*?)\n?```\s*\Z", re.S)


def _cli(c: dict) -> list[str]:
    for name in (c["cli"], "nix-apify"):
        if shutil.which(name):
            return [name]
    return []


def contract_check(event: dict) -> tuple[str, str]:
    """("ok" | "invalid" | "skew", why): the agent's final message against `<cli> validate profile_review.v1 -`."""
    msg = event.get("last_assistant_message")
    if not isinstance(msg, str) or not msg.strip():
        return "invalid", f"Your final message must be exactly one JSON object valid against {CONTRACT}."
    p = harness_file()
    if p is None:  # handled by the caller; kept so this function never runs without a harness
        return "ok", ""
    c = consumer(p)
    cli = _cli(c)
    if not cli:  # invalid, not skew: the one retry still applies, so it cannot trap the agent
        return "invalid", (
            f"blocked: cannot validate the answer against {CONTRACT}: `{c['cli']}` (or `nix-apify`) is not "
            "on PATH."
        )
    if fenced := FENCE.match(msg):
        msg = fenced.group(1)
    r = subprocess.run([*cli, "validate", CONTRACT, "-"], input=msg, capture_output=True, text=True, timeout=120)
    if r.returncode == 0:
        return "ok", ""
    if any(r.returncode == code and s.search(r.stderr) for code, s in SKEW):
        return "skew", (
            f"apify-harness: this project's core cannot check {CONTRACT} yet (no `validate` verb or contract), "
            "so the profile-author's answer was NOT validated; update the core."
        )
    return "invalid", (
        f"Your output is not a valid {CONTRACT}. Reply again with ONLY the corrected JSON object.\n"
        + (r.stderr or r.stdout)[-1500:]
    )


def subagent(event: dict) -> None:
    """SubagentStop(apify-harness:profile-author): block (exit 2, stderr = the next instruction) until the
    answer validates, once; after the retry (stop_hook_active) let it stop with a note. Skew: allow, say so."""
    if harness_file() is None:
        raise SystemExit(0)
    try:
        verdict, why = contract_check(event)
    except Exception as e:  # noqa: BLE001 - a broken harness, a timeout, an unrunnable CLI: invalid,
        # so it gets its one retry and is never trapped
        verdict, why = "invalid", f"could not validate the answer against {CONTRACT} ({type(e).__name__}: {e})."
    if verdict == "skew":
        allow_with(why)
    if verdict == "invalid":
        if event.get("stop_hook_active"):
            print(f"profile-author output still not a valid {CONTRACT}; do not act on it as a review.", file=sys.stderr)
            raise SystemExit(0)
        block(why)
    raise SystemExit(0)


def main() -> None:
    gates = {"bash": bash, "write": write, "mcp": mcp, "subagent": subagent}
    gate_name = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        gate = gates[gate_name]
        raw = sys.stdin.read()
        try:
            event = json.loads(raw)
        except ValueError:
            if gate_name == "subagent":  # never trap: we cannot see stop_hook_active, so let it stop
                print("apify-harness: unreadable SubagentStop event; not validated", file=sys.stderr)
                raise SystemExit(0) from None
            raise
        if not isinstance(event, dict):
            raise ValueError("the event is not a JSON object")
        gate(event)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        if gate_name == "subagent":
            print(f"apify-harness hook error ({type(e).__name__}: {e}); not validated", file=sys.stderr)
            raise SystemExit(0) from None
        try:
            unguarded = harness_file() is None  # nothing to guard: an error must not break other projects
        except Exception:  # noqa: BLE001 - cannot even tell whether a harness exists (e.g. cwd deleted):
            unguarded = False  # fail closed; this handler must never exit with anything but 0 or 2
        if unguarded:
            raise SystemExit(0) from None
        block(f"apify-harness hook error ({type(e).__name__}: {e}); failing closed")


if __name__ == "__main__":
    main()
