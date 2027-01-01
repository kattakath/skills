#!/usr/bin/env bash
# skill-usage.py against fixture transcripts and a copy of this repo, at a fixed date.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$here/../../../../.." && pwd)   # tests -> skill -> skills/ -> plugin -> plugins/ -> repo root
# Ages come from git history, and CI checks out one commit. So copy this repo's entries
# into a scratch repo whose single commit is dated 2026-09-01: every entry is 91 days old.
repo=$(mktemp -d); trap 'rm -rf "$repo"' EXIT
(cd "$src" && git ls-files '.claude-plugin/*' 'index/*' '*.md' | tar -cf - -T -) | tar -xf - -C "$repo"
# jsonresume-tailor gets harvest's deprecation marker, as a `deprecate` operation would add.
# Injected with python3, not sed, and the reason is this suite's own subject. The line
# here used to be `sed -i '0,/re/s//.../'`, which needs THREE GNU-only behaviours: `-i`
# with no backup suffix (BSD requires `-i ''`), the `0,/re/` address range, and `\n` as a
# newline in the replacement. CI runs ubuntu, so it was green there and died on macOS with
# `sed: invalid command code f` — a suite that passed in CI while being broken on the
# machine the operator actually runs it on. python3 is already this file's workhorse
# (every assertion below parses JSON with it), so sed was the odd one out.
#
# It also no longer no-ops silently: a missing anchor now exits non-zero HERE, rather than
# surfacing three assertions later as a confusing `want deprecated, got active`.
python3 - "$repo/plugins/jsonresume-tailor/skills/jsonresume-tailor/SKILL.md" <<'INJECT'
import io, sys
p = sys.argv[1]
lines = io.open(p, encoding="utf-8").readlines()
for i, l in enumerate(lines):
    if l.rstrip("\n") == "name: jsonresume-tailor":
        lines[i:i + 1] = [l, "deprecated: true\n", "replaced_by: rag\n"]
        break
else:
    sys.exit("fixture: anchor 'name: jsonresume-tailor' not found in " + p)
io.open(p, "w", encoding="utf-8").writelines(lines)
INJECT
git -C "$repo" init -q && git -C "$repo" add -A
GIT_AUTHOR_DATE=2026-09-01T00:00:00Z GIT_COMMITTER_DATE=2026-09-01T00:00:00Z \
  git -C "$repo" -c user.name=t -c user.email=t@t commit -qm fixture
out=$(python3 "$here/../scripts/skill-usage.py" --repo "$repo" --projects "$here/fixtures/projects" --now 2026-12-01 --json)
state() { printf '%s' "$out" | python3 -c "import json,sys;print({e['name']:e['state'] for e in json.load(sys.stdin)['entries']}['$1'])"; }
fail=0
expect() { got=$(state "$1"); if [ "$got" = "$2" ]; then echo "ok   $1 = $2"; else echo "FAIL $1: want $2, got $got"; fail=1; fi; }
expect rag active                   # model Skill call 6 days ago
expect pgp-ops stale                # user /pgp-ops:pgp-ops 21 days ago (totp, the case
                                    # before it, left this marketplace for nix-secrets;
                                    # brain-signals, the one before that, is a dependency
                                    # of house-style now: exempt)
expect brain-signals exempt         # house-style's plugin.json depends on it
expect llmstxt archive-candidate    # last use 42 days ago
expect android-phone archive-candidate  # never used across a 77-day window, old enough
expect harvest pinned
expect jsonresume-tailor deprecated  # frontmatter marker wins over usage and age
expect superhook exempt             # another entry refers to it
# Non-Skill uses (fixtures/projects/-demo/s2.jsonl): each kind once per transcript per day.
expect page-tools active            # two mcp__plugin_page-tools_* calls on 2026-11-28
expect gif-meme active              # two output_style attachments on 2026-11-27
expect silent-instruments active    # a hook_success run from the plugin's cache root
kinds() { printf '%s' "$out" | python3 -c "import json,sys;print({e['name']:e for e in json.load(sys.stdin)['entries']}['$1']['by_kind'])"; }
for pair in "page-tools|{'mcp': 1}" "gif-meme|{'output_style': 1}" "silent-instruments|{'hook': 1}"; do
  got=$(kinds "${pair%%|*}")
  [ "$got" = "${pair#*|}" ] && echo "ok   ${pair%%|*} by_kind $got" || { echo "FAIL ${pair%%|*} by_kind: want ${pair#*|}, got $got"; fail=1; }
done
# `command hook N` and an unexpanded ${CLAUDE_PLUGIN_ROOT} name no plugin: nothing counted.
third=$(printf '%s' "$out" | python3 -c "import json,sys;print(','.join(json.load(sys.stdin)['third_party']))")
[ "$third" = "someone-else:thing" ] && echo "ok   third-party reported" || { echo "FAIL third-party: $third"; fail=1; }
# A 3-day window cannot prove 30 days of disuse: old, never-used skills stay active.
short=$(python3 "$here/../scripts/skill-usage.py" --repo "$repo" --projects "$here/fixtures/short-window" --now 2026-12-01 --json)
n=$(printf '%s' "$short" | python3 -c "import json,sys;print(sum(e['state'] in ('stale','archive-candidate') for e in json.load(sys.stdin)['entries']))")
[ "$n" = 0 ] && echo "ok   short window proposes nothing" || { echo "FAIL short window proposed $n"; fail=1; }
exit $fail
