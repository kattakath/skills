#!/usr/bin/env bash
# Case suite for scripts/silent-instrument-lint.js.
#
# Three halves, because each fails differently:
#   must-FLAG   a rule that stopped matching is a silent regression — the advisory
#               channel goes quiet and nothing reports that it did
#   must-QUIET  THE important half. This hook is enabled in every repo, so a rule that
#               fires on ordinary work trains the reader to ignore the channel, and an
#               ignored channel protects nothing. Noise is worse than a gap here.
#   never-throw an uncaught error exits 0 with no output, which disarms every rule
#               above without saying so — the exact failure class this plugin is about
#
# The hook ALWAYS exits 0; a finding is stdout JSON (hookSpecificOutput.additionalContext).
# So "fired" is asserted by parsing that JSON, and "quiet" by exit 0 AND empty
# stdout AND empty stderr — exit code alone can no longer tell them apart.
#
# Run:  bash plugins/silent-instruments/tests/lint-cases.sh
set -uo pipefail

LINT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/silent-instrument-lint.js"
pass=0; fail=0

# rc <json> -> "exit:<code> out:<bytes> err:<bytes>"
rc() {
  local o e c
  o=$(mktemp); e=$(mktemp)
  printf '%s' "$1" | node "$LINT" >"$o" 2>"$e"; c=$?
  printf 'exit:%s out:%s err:%s' "$c" "$(wc -c <"$o" | tr -d ' ')" "$(wc -c <"$e" | tr -d ' ')"
  rm -f "$o" "$e"
}
# msg <json> -> the additionalContext text, or "" if stdout is not the expected shape
msg() {
  printf '%s' "$1" | node "$LINT" 2>/dev/null | python3 -c '
import json, sys
try:
    h = json.load(sys.stdin)["hookSpecificOutput"]
    assert h["hookEventName"] == "PostToolUse"
    print(h["additionalContext"])
except Exception:
    pass'
}
QUIET_RC="exit:0 out:0 err:0"

bash_json() { python3 -c 'import json,sys;print(json.dumps({"tool_name":"Bash","tool_input":{"command":sys.argv[1]}}))' "$1"; }

# flag <id> <label> <command>
flag() {
  local j; j=$(bash_json "$3")
  local got; got=$(rc "$j")
  local text; text=$(msg "$j")
  if [ "${got%% *}" = "exit:0" ] && printf '%s' "$text" | grep -q "\[$1\]"; then
    printf '  ok    FLAG  %-4s %s\n' "$1" "$2"; pass=$((pass+1))
  else
    printf '  FAIL  FLAG  %-4s %s (exit=%s, matched=%s)\n' "$1" "$2" "$got" \
      "$(printf '%s' "$text" | grep -o "\[$1\]" | head -1)"; fail=$((fail+1))
  fi
}
# quiet <label> <command>
quiet() {
  local got; got=$(rc "$(bash_json "$2")")
  if [ "$got" = "$QUIET_RC" ]; then printf '  ok    QUIET      %s\n' "$1"; pass=$((pass+1))
  else printf '  FAIL  QUIET      %s (exit=%s: %s)\n' "$1" "$got" \
    "$(msg "$(bash_json "$2")" | tr '\n' ' ' | cut -c1-100)"; fail=$((fail+1)); fi
}

echo "== must FLAG — each rule fires on the shape that was measured =="
flag A16 "unquoted for-in-\$var"        'for f in $files; do echo "$f"; done'
flag A16 "braced unquoted for-in"       'for f in ${files}; do echo "$f"; done'
flag A6  "PIPESTATUS without pipefail"  'a | b; echo "${PIPESTATUS[0]}"'
flag A4  "pipeline status via \$? "     'make build | tail -5; if [ $? -ne 0 ]; then exit 1; fi'
flag A21 "ps aux | grep liveness"       'ps aux | grep mydaemon'
flag A20 "curl -s without -f"           'curl -s https://api.example.com/v1/thing | jq .name'
flag A10 "find -exec"                   'find . -name "*.sh" -exec shellcheck {} \;'
flag A1  "local x=\$(...)"              'f(){ local out=$(git rev-parse HEAD); echo "$out"; }'
flag A14 "wc -l counting"               'n=$(wc -l < items.txt); echo "$n"'
flag B4  "merge-base --is-ancestor"     'git merge-base --is-ancestor feature main'
flag B4  "branch --merged"              'git branch --merged main'
flag B5  "git diff --quiet"             'git diff --quiet && echo clean'
flag B1  "git checkout -- path"         'git checkout -- src/app.js'
flag C5  "gh api without --paginate"    'gh api repos/o/r/issues --jq ".[].number"'
flag C11 "jq -r into a variable"         't=$(gh pr view 1 --json title | jq -r .title)'
flag C11 "jq -r into a condition"        'if [ "$(curl -fsS u | jq -r .ok)" = true ]; then echo y; fi'
flag C11 "jq -r into grep -q"            'gh pr view 1 --json state | jq -r .stat | grep -q OPEN'
flag A16 "bare \$var then newline"      $'for f in $files\ndo echo "$f"; done'
flag C5  "list endpoint, piped jq"      'gh api repos/o/r/issues/4423/events -q ".[].event" | tail'
flag C5  "list endpoint after a pipe"   'gh pr view 1 --json title; gh api repos/o/r/pulls/1/comments --jq length'
flag C11 "gh api --jq has no --json"    's=$(gh api repos/o/r/pulls/1 --jq .state)'
flag C11 "--jq typo vs --json field"    's=$(gh pr view 1 --json state --jq .stat)'
flag C11 "--jq nested path"             'oid=$(gh pr view 1 --json mergeCommit --jq .mergeCommit.oid)'
flag C11 "--jq indexes a field"         $'h=$(gh pr view 1 --json headRefOid --jq \'.headRefOid[0:9]\')'
flag C11 "--jq iterates"                $'gh pr list --json number --jq \'.[].number\' | xargs -n1 echo'
flag D2  "forced sandbox, no --rebuild" 'nix build --option sandbox true .#checks.aarch64-darwin.project-gate'
flag D2  "flake check, forced sandbox"  'nix flake check --option sandbox true'

echo "== must stay QUIET — the corrected forms, and ordinary work =="
quiet "quoted expansion in for"          'for f in "$file"; do echo "$f"; done'
quiet "while IFS= read -r"               'while IFS= read -r f; do echo "$f"; done < list.txt'
quiet "explicit glob loop"               'for f in ./*.txt; do echo "$f"; done'
quiet "pipefail present with PIPESTATUS" 'set -o pipefail; a | b; echo "${PIPESTATUS[0]}"'
quiet "pgrep -x"                         'pgrep -x mydaemon'
quiet "curl -fsS"                        'curl -fsS https://api.example.com/v1/thing'
quiet "curl POST with -f"                'curl -fsS -X POST -d @body https://api.example.com/v1'
quiet "find piped to xargs -0 -r"        'find . -name "*.sh" -print0 | xargs -0 -r shellcheck'
quiet "declare then assign"              'f(){ local out; out=$(git rev-parse HEAD); echo "$out"; }'
quiet "grep -c for counting"             'n=$(grep -c "" items.txt); echo "$n"'
quiet "git cherry for content"           'git cherry main feature'
quiet "status --porcelain for clean"     'test -z "$(git status --porcelain)"'
quiet "git checkout HEAD -- path"        'git checkout HEAD -- src/app.js'
quiet "gh api --paginate"                'gh api --paginate repos/o/r/issues'
quiet "gh api graphql"                   'gh api graphql -f query="{viewer{login}}"'
quiet "gh api POST is not a list read"   'gh api -X POST repos/o/r/issues -f title=x'
quiet "jq -e"                            'gh pr view 1 --json title | jq -e -r .title'
# 2026-12-21 audit: the shapes that were most of A10, A14 and C11's firings on ordinary work.
quiet "find -exec … {} + propagates"     'find . -name "*.sh" -exec shellcheck {} +'
quiet "wc -l at the end of a pipe"       'grep -c x f; git ls-files | wc -l'
quiet "jq -r printed for a human"        'gh pr view 1 --json title | jq -r .title'
quiet "gh --jq printed for a human"      'gh api repos/o/r/pulls/1 --jq .state'
quiet "plain ls"                         'ls -la /tmp'
quiet "nix build"                        'nix build --no-link .#checks.aarch64-darwin.formatting'
quiet "git commit"                       'git commit -m "a message with for in it"'
quiet "a pipeline with no status read"   'cat f.txt | sort | uniq'
quiet "forced sandbox WITH --rebuild"    'nix build --rebuild --option sandbox true .#checks.aarch64-darwin.project-gate'
quiet "forced sandbox with --check"      'nix-build --check --option sandbox true ./default.nix'
quiet "sandbox false is the default"     'nix build --option sandbox false .#checks.aarch64-darwin.project-gate'
quiet "reading the sandbox setting"      'nix config show sandbox'
quiet "plain flake check"                'nix flake check --all-systems --no-build'
# Real firings on ordinary work (a client-repo session, 2026-10-27): each must stay quiet.
quiet "for over literal \$D/ words"      'for f in $D/a.jsonl $D/b.jsonl; do echo "$f"; done'
quiet "gh api one check-run by id"       'gh api repos/o/r/check-runs/121740144041 > run.json'
quiet "gh api one comment, PATCH"        'gh api -X PATCH repos/o/r/issues/comments/6438749595 -F body=@c.md'
quiet "gh api job logs blob"             'gh api repos/o/r/actions/jobs/121830686211/logs 2>&1 | grep -E "FAILED"'
quiet "gh api one commit by sha"         'gh api repos/o/r/commits/5be0731db'
quiet "gh api the repo object"           'gh api repos/o/r'
quiet "gh api inside quoted prose"       $'printf \'read it with gh api .../actions/jobs/<id>\\n\' >> notes.md'
quiet "--json fields, bare --jq paths"   $'gh pr view 1 --json state,mergedAt --jq \'"\\(.state) \\(.mergedAt)"\''
quiet "--json field, --jq=form"          'gh pr view 1 --json url --jq=.url'
quiet "--jq text inside a heredoc"       $'python3 - <<\'EOF\'\nt = "gh pr view --jq .x"\nEOF'

echo "== must never throw, and must ignore non-Bash tools =="
for j in \
  '' \
  'not json at all' \
  '{}' \
  '{"tool_name":"Bash"}' \
  '{"tool_name":"Bash","tool_input":{}}' \
  '{"tool_name":"Bash","tool_input":{"command":""}}' \
  '{"tool_name":"Bash","tool_input":{"command":null}}' \
  '{"tool_name":"Write","tool_input":{"command":"for f in $x; do :; done"}}' \
  '{"tool_name":"Edit","tool_input":{"file_path":"/tmp/a","new_string":"for f in $x; do :; done"}}'
do
  got=$(rc "$j")
  label="$(printf '%s' "$j" | cut -c1-44)"; [ -z "$label" ] && label="(empty stdin)"
  if [ "$got" = "$QUIET_RC" ]; then printf '  ok    SAFE       %s\n' "$label"; pass=$((pass+1))
  else printf '  FAIL  SAFE       %s (exit=%s)\n' "$label" "$got"; fail=$((fail+1)); fi
done

echo "== the advisory must name the cross-check, not just the problem =="
text=$(msg "$(bash_json 'for f in $files; do echo "$f"; done')")
for want in "differently shaped" "catalogue.md" "while IFS= read -r"; do
  if printf '%s' "$text" | grep -qi -- "$want"; then
    printf '  ok    TEXT       mentions %s\n' "$want"; pass=$((pass+1))
  else printf '  FAIL  TEXT       missing %s\n' "$want"; fail=$((fail+1)); fi
done

echo "== dedupe per (session, agent, entry): full text once, then nothing =="
DD="$(mktemp -d)"
sess_json() { python3 -c 'import json,sys;print(json.dumps({"tool_name":"Bash","session_id":sys.argv[2],"tool_input":{"command":sys.argv[1]}}))' "$1" "$2"; }
dd_msg() { TMPDIR="$DD" msg "$(sess_json "$1" "$2")"; }
dd_check() { # label got-text want-grep [absent-grep]
  if printf '%s' "$2" | grep -q -- "$3" && { [ -z "${4:-}" ] || ! printf '%s' "$2" | grep -q -- "$4"; }; then
    printf '  ok    DEDUPE     %s\n' "$1"; pass=$((pass+1))
  else printf '  FAIL  DEDUPE     %s (%s)\n' "$1" "$(printf '%s' "$2" | tr '\n' ' ' | cut -c1-120)"; fail=$((fail+1)); fi
}
WC='n=$(wc -l < items.txt); echo "$n"'
dd_check "first hit in a session: full text"   "$(dd_msg "$WC" s-1)" "counts newlines"
got=$(dd_msg "$WC" s-1)
if [ -z "$got" ]; then printf '  ok    DEDUPE     same entry again: silent\n'; pass=$((pass+1))
else printf '  FAIL  DEDUPE     same entry again: silent (%s)\n' "$(printf '%s' "$got" | cut -c1-80)"; fail=$((fail+1)); fi
agent_json() { python3 -c 'import json,sys;print(json.dumps({"tool_name":"Bash","session_id":sys.argv[2],"agent_id":sys.argv[3],"tool_input":{"command":sys.argv[1]}}))' "$1" "$2" "$3"; }
dd_check "a subagent of the same session: full text once" "$(TMPDIR="$DD" msg "$(agent_json "$WC" s-1 a-1)")" "counts newlines"
got=$(TMPDIR="$DD" msg "$(agent_json "$WC" s-1 a-1)")
if [ -z "$got" ]; then printf '  ok    DEDUPE     the same subagent again: silent\n'; pass=$((pass+1))
else printf '  FAIL  DEDUPE     the same subagent again: silent\n'; fail=$((fail+1)); fi
dd_check "another session: full text again"    "$(dd_msg "$WC" s-2)" "counts newlines"
dd_check "new entry + seen entry: new in full, seen not mentioned" \
  "$(dd_msg 'ps aux | grep d; n=$(wc -l < f)' s-1)" "\[A21\]" "A14"
dd_check "no session id: always full text"     "$(TMPDIR="$DD" msg "$(bash_json "$WC")")" "counts newlines"
dd_check "SILENT_INSTRUMENTS_DEDUPE=0: full"   "$(SILENT_INSTRUMENTS_DEDUPE=0 dd_msg "$WC" s-1)" "counts newlines"
rm -rf "$DD"

echo
printf -- "-- pass=%s fail=%s\n" "$pass" "$fail"
[ "$fail" -eq 0 ]
