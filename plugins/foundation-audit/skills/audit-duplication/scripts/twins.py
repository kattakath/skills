#!/usr/bin/env python3
"""D4 cross-repo twins: the same-named executable or function in 2+ repos. Stdlib only.

    twins.py REPO_DIR REPO_DIR...          checkouts to compare (2 or more)
    twins.py --repos-file FILE [--root D]  one entry per line (`#` comments ok); an entry is a
                                           path, or a `<host>/<owner>/<repo>` resolved under
                                           --root (default: $TWINS_ROOT, else ~/Developer)
    twins.py --self-test

The repo list is an INPUT, never built in: a fleet's own list (for the operator,
nix-config's .claude/skills/fleet-doctor/fleet-repos.txt) is passed with --repos-file.

What is collected per repo (tracked files only when the dir is a git checkout):
  exec   an executable file, or any file under scripts/ or bin/   -> its basename sans ext
  nix    writeShellApplication / writeShellScriptBin name = "x"    -> x
  sh     `name() {` / `function name` at column 0                  -> name
  py     `def name(` at column 0                                   -> name
  js     `function name(` at column 0                              -> name
Names in NOISE (main, usage, die, ...) and names under 3 chars are skipped.

Output: one TSV row per twin name: name, repo count, `same` when every copy's normalised
body is byte-identical (a copy: one source should own it) or `differs` (a drift risk:
two ways to do one job), then repo:path:line for each. Judge each by PURPOSE (SKILL.md D4);
a shared name is a lead, not a finding. Exit 0 always (2 on usage).
"""
import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path

NOISE = {"main", "usage", "die", "log", "warn", "err", "error", "info", "help", "run",
         "setup", "cleanup", "check", "test", "tests", "init", "fail", "ok", "say", "msg",
         "index", "default", "build", "install", "update", "readme", "license", "flake"}
SH = re.compile(r"^(?:function\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*\(\)\s*\{|^function\s+([A-Za-z_][A-Za-z0-9_-]*)\b")
PY = re.compile(r"^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(")
JS = re.compile(r"^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(")
NIX = re.compile(r"(?:writeShellApplication|writeShellScriptBin)\b[^\n]*?(?:name\s*=\s*\"([^\"]+)\"|\"([^\"]+)\")")
NIXNAME = re.compile(r"name\s*=\s*\"([^\"]+)\"")
TEXT = {".sh", ".bash", ".py", ".js", ".mjs", ".cjs", ".ts", ".nix", ""}


def files(repo):
    try:
        out = subprocess.run(["git", "-C", str(repo), "ls-files", "-z"], capture_output=True, check=True).stdout
        return [repo / p for p in out.decode().split("\0") if p]
    except (subprocess.CalledProcessError, FileNotFoundError):
        return [p for p in repo.rglob("*") if p.is_file() and ".git" not in p.parts]


def body_hash(lines, i):
    """Hash a definition body: from line i to the next column-0 line, whitespace-normalised."""
    out = [lines[i].strip()]
    for ln in lines[i + 1:]:
        if ln and not ln[0].isspace() and ln.strip() not in ("}", "};", "''"):
            break
        out.append(" ".join(ln.split()))
    return hashlib.sha256("\n".join(out).encode()).hexdigest()[:12]


def collect(repo):
    found = []  # (name, kind, relpath, line, hash)
    for f in files(repo):
        rel = f.relative_to(repo)
        if f.suffix not in TEXT or f.is_symlink():
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        exe = os.access(f, os.X_OK) or rel.parts[0] in ("scripts", "bin")
        if exe and f.suffix in (".sh", ".bash", ".py", ".js", ""):
            found.append((f.stem, "exec", str(rel), 1, hashlib.sha256(" ".join(text.split()).encode()).hexdigest()[:12]))
        lines = text.split("\n")
        for i, ln in enumerate(lines):
            name = None
            if f.suffix == ".nix":
                if "writeShellApplication" in ln or "writeShellScriptBin" in ln:
                    m = NIX.search(ln) or NIXNAME.search(" ".join(lines[i:i + 3]))
                    if m:
                        name = next(g for g in m.groups() if g)
                        found.append((name, "nix", str(rel), i + 1, body_hash(lines, i)))
                continue
            m = (SH.match(ln) if f.suffix in (".sh", ".bash", "") else
                 PY.match(ln) if f.suffix == ".py" else
                 JS.match(ln) if f.suffix in (".js", ".mjs", ".cjs", ".ts") else None)
            if m:
                name = next(g for g in m.groups() if g)
                found.append((name, f.suffix.lstrip(".") or "sh", str(rel), i + 1, body_hash(lines, i)))
    return [x for x in found if len(x[0]) >= 3 and x[0].lower() not in NOISE and not x[0].startswith("_")]


def twins(repos):
    by = {}
    for label, path in repos:
        for name, kind, rel, line, h in collect(path):
            by.setdefault(name, []).append((label, rel, line, h))
    rows = []
    for name, hits in sorted(by.items()):
        labels = {h[0] for h in hits}
        if len(labels) < 2:
            continue
        same = "same" if len({h[3] for h in hits}) == 1 else "differs"
        rows.append((name, len(labels), same, " ".join(f"{l}:{r}:{n}" for l, r, n, _ in hits)))
    return rows


def resolve(entries, root):
    out = []
    for e in entries:
        p = Path(e).expanduser()
        if not p.is_absolute() and not p.exists():
            p = root / e
        if p.is_dir():
            out.append((e, p))
        else:
            print(f"twins: skipped {e}: no checkout at {p}", file=sys.stderr)
    return out


def self_test():
    import tempfile
    t = Path(tempfile.mkdtemp())
    def mk(repo, rel, text, exe=False):
        p = t / repo / rel; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(text)
        if exe: p.chmod(0o755)
    mk("a", "scripts/ci-land", "#!/bin/sh\necho land\n", exe=True)
    mk("b", "bin/ci-land.sh", "#!/bin/sh\necho  land\n")                 # same body, other path
    mk("a", "lib.sh", "fetch_pins() {\n  curl a\n}\n")
    mk("b", "x/lib.sh", "fetch_pins() {\n  curl b\n}\n")                  # same name, differs
    mk("a", "m.py", "def render_body(x):\n    return x\n")
    mk("c", "n.py", "def render_body(x):\n    return x\n")
    mk("c", "f.nix", '{ pkgs }: pkgs.writeShellApplication {\n  name = "ci-land";\n  text = "x";\n}\n')
    mk("a", "u.sh", "usage() {\n  echo u\n}\n"); mk("b", "u.sh", "usage() {\n  echo v\n}\n")  # noise
    mk("a", "only.sh", "lonely() {\n :\n}\n")
    got = {r[0]: r for r in twins([("a", t / "a"), ("b", t / "b"), ("c", t / "c")])}
    checks = [
        ("exec twin across scripts/ and bin/ + a nix app", got.get("ci-land", (0, 0))[1] == 3),
        ("same-named function, different bodies -> differs", got.get("fetch_pins", ("", 0, ""))[2] == "differs"),
        ("identical python defs -> same", got.get("render_body", ("", 0, ""))[2] == "same"),
        ("noise names skipped", "usage" not in got),
        ("a name in one repo is not a twin", "lonely" not in got),
    ]
    bad = 0
    for label, ok in checks:
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {label}")
    print(f"twins self-test: {len(checks) - bad}/{len(checks)} passed")
    return 1 if bad else 0


def main(argv):
    if argv[:1] == ["--self-test"]:
        return self_test()
    root = Path(os.environ.get("TWINS_ROOT", "~/Developer")).expanduser()
    if "--root" in argv:
        i = argv.index("--root"); root = Path(argv[i + 1]).expanduser(); del argv[i:i + 2]
    if argv[:1] == ["--repos-file"] and len(argv) == 2:
        entries = [ln.split("#")[0].strip() for ln in open(argv[1])]
        repos = resolve([e for e in entries if e], root)
    elif len(argv) >= 2 and not argv[0].startswith("-"):
        repos = resolve(argv, root)
    else:
        print("usage: twins.py REPO_DIR REPO_DIR... | --repos-file FILE [--root DIR] | --self-test", file=sys.stderr)
        return 2
    print("name\trepos\tbodies\twhere")
    for r in twins(repos):
        print("\t".join(map(str, r)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
