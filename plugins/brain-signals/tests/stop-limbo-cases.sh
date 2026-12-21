#!/usr/bin/env bash
# Case suite for scripts/stop-limbo.js (the Stop hook).
#
# Three halves, as in silent-instruments' lint-cases.sh:
#   must-WARN   a case that stopped matching is a silent regression
#   must-QUIET  the important half: this hook runs at the end of EVERY turn, so a rule
#               that fires on ordinary replies trains the reader to ignore it
#   never-throw a crash must exit 0 with no output (fail open), never wedge a turn
#
# The hook always exits 0. open-decision BLOCKS: stdout JSON {"decision": "block",
# "reason": "…AskUserQuestion…"}. silent-wait is LOG-ONLY since 1.6.0: no output at all, one
# line in stop-limbo.jsonl (`logged` asserts both). Quiet = exit 0 AND empty stdout AND
# empty stderr. Fixtures are synthetic transcripts in tests/fixtures/.
#
# Run:  bash plugins/brain-signals/tests/stop-limbo-cases.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK="$HERE/../scripts/stop-limbo.js"
FX="$HERE/fixtures"
DATA="$(mktemp -d)"
trap 'rm -rf "$DATA"' EXIT
export CLAUDE_PLUGIN_DATA="$DATA"
LOG="$DATA/stop-limbo.jsonl"
pass=0; fail=0; warns=0

# input <fixture|-> <last_assistant_message|-> <background_tasks json|-> [stop_hook_active]
# "-" omits the field, so both the native path and the transcript fallback are exercised.
input() {
  python3 -I -c '
import json, sys
fx, msg, bg, active = sys.argv[1:5]
d = {"session_id": "test-session", "hook_event_name": "Stop", "stop_hook_active": active == "true"}
if fx != "-": d["transcript_path"] = fx
if msg != "-": d["last_assistant_message"] = msg
if bg != "-": d["background_tasks"] = json.loads(bg)
print(json.dumps(d))' "$1" "$2" "$3" "${4:-false}"
}

# run <json> -> "exit:<code> out:<bytes> err:<bytes>" ; sets $OUT
run() {
  local o e c
  o=$(mktemp); e=$(mktemp)
  printf '%s' "$1" | node "$HOOK" >"$o" 2>"$e"; c=$?
  OUT=$(cat "$o")
  RC="exit:$c out:$(wc -c <"$o" | tr -d ' ') err:$(wc -c <"$e" | tr -d ' ')"
  rm -f "$o" "$e"
}

# The output's shape, as the case tags it carries: open-decision only as a block whose
# reason names AskUserQuestion (or, with the kill switch, a systemMessage). Anything else
# (an unknown key, a warned open-decision, a blocked silent-wait) prints nothing.
shape() {
  printf '%s' "$OUT" | python3 -I -c '
import json, sys
try:
    d = json.load(sys.stdin)
    assert set(d) <= {"decision", "reason", "systemMessage"} and d, sorted(d)
    tags = []
    if "decision" in d:
        assert d["decision"] == "block" and "[open-decision]" in d["reason"] and "AskUserQuestion" in d["reason"]
        tags.append("[open-decision]")
    else:
        assert "reason" not in d
    if "systemMessage" in d:
        assert "[open-decision]" not in d["systemMessage"] or "decision" not in d
        tags.append(d["systemMessage"])
    print(" ".join(tags))
except Exception:
    pass'
}

# warn <case[,case]> <label> <json>   (open-decision means a block; see shape)
warn() {
  run "$3"
  local text; text=$(shape)
  local ok=1 c
  [ "${RC%% *}" = "exit:0" ] || ok=0
  for c in ${1//,/ }; do printf '%s' "$text" | grep -q "\[$c\]" || ok=0; done
  case ,$1, in *,open-decision,*) printf '%s' "$OUT" | grep -q '"decision":"block"' || ok=0 ;; esac
  printf '%s' "$OUT" | grep -q systemMessage && ok=0
  if [ $ok = 1 ]; then
    printf '  ok    WARN   %-28s %s\n' "$1" "$2"; pass=$((pass+1))
    warns=$((warns + $(printf '%s' "$1" | tr ',' '\n' | grep -c .)))
  else
    printf '  FAIL  WARN   %-28s %s (%s: %s)\n' "$1" "$2" "$RC" "$OUT"; fail=$((fail+1))
  fi
}
# quiet <label> <json>
quiet() {
  run "$2"
  if [ "$RC" = "exit:0 out:0 err:0" ]; then printf '  ok    QUIET  %s\n' "$1"; pass=$((pass+1))
  else printf '  FAIL  QUIET  %s (%s: %s)\n' "$1" "$RC" "$OUT"; fail=$((fail+1)); fi
}

# logged <label> <json> [also-block]: silent-wait is log-only — a new log line with case
# silent-wait, and no output unless an open-decision block rides along.
logged() {
  local before after
  before=$(grep -c silent-wait "$LOG" 2>/dev/null); before=${before:-0}
  run "$2"
  after=$(grep -c silent-wait "$LOG" 2>/dev/null); after=${after:-0}
  local ok=1
  [ "$after" -eq $((before + 1)) ] || ok=0
  if [ "${3:-}" = "also-block" ]; then
    [ "$(shape)" = "[open-decision]" ] || ok=0
    warns=$((warns + 1))
  else
    [ "$RC" = "exit:0 out:0 err:0" ] || ok=0
  fi
  if [ $ok = 1 ]; then printf '  ok    LOGGED %s\n' "$1"; pass=$((pass+1)); warns=$((warns+1))
  else printf '  FAIL  LOGGED %s (%s: %s; log %s->%s)\n' "$1" "$RC" "$OUT" "$before" "$after"; fail=$((fail+1)); fi
}

RUNNING='[{"id":"bt1","type":"shell","status":"running","description":"tests","command":"make test"}]'

echo "== loop guard: never block twice in a row =="
quiet "stop_hook_active=true"            "$(input "$FX/open-question.jsonl" 'Want me to open the PR?' '[]' true)"
quiet "stop_hook_active=true, both cases" "$(input "$FX/bg-running.jsonl" 'Started the suite. Want me to push too?' "$RUNNING" true)"

echo "== open-decision: the 1.x open-question shapes still block =="
warn open-decision "native text ends in ?"       "$(input "$FX/open-question.jsonl" $'The build is fixed.\n\nWant me to open the PR?' '[]')"
warn open-decision "transcript fallback"         "$(input "$FX/open-question.jsonl" - '[]')"
warn open-decision "bold **Proceed?**"           "$(input "$FX/open-question.jsonl" $'Ready.\n\n**Proceed?**' '[]')"
warn open-decision "offer without ?"             "$(input "$FX/open-question.jsonl" $'Done.\n\nLet me know if you want the docs too.' '[]')"
warn open-decision "AskUserQuestion only in an earlier turn" "$(input "$FX/ask-previous-turn.jsonl" - '[]')"
quiet "AskUserQuestion after the text"           "$(input "$FX/ask-after-text.jsonl" 'Two layouts fit. Which one do you want?' '[]')"
quiet "statement, not a question"                "$(input "$FX/open-question.jsonl" 'The build is fixed and pushed.' '[]')"
quiet "? only inside a code fence"               "$(input "$FX/open-question.jsonl" $'Pattern:\n\n```\n^a+?\n```' '[]')"
quiet "question mid-reply, verdict last"         "$(input "$FX/open-question.jsonl" $'Why did it fail? A stale lock.\n\nFixed by deleting it.' '[]')"
quiet "\"I'll let you know when it finishes\""   "$(input "$FX/open-question.jsonl" "I'll let you know when it finishes." '[]')"
warn open-decision "question before a trailing --- rule" "$(input "$FX/open-question.jsonl" $'Done.\n\nWant me to push?\n\n---' '[]')"
warn open-decision "typographic quotes around the offer" "$(input "$FX/open-question.jsonl" $'Done.\n\n\u201cShould I push?\u201d' '[]')"
quiet "? only inside inline code"               "$(input "$FX/open-question.jsonl" 'Done. The glob is `foo?`' '[]')"
quiet "verdict, then a trailing --- rule"        "$(input "$FX/open-question.jsonl" $'Done and pushed.\n\n---' '[]')"

echo "== open-decision: the widened shapes (2026-12-21) =="
warn open-decision "buried question, statement last"  "$(input "$FX/open-question.jsonl" $'Two fixes fit.\n\nShould the guard deny or warn?\n\nThe tests are green either way.' '[]')"
warn open-decision "\"I can also\" offer"             "$(input "$FX/open-question.jsonl" $'Fixed and pushed.\n\nI can also add a regression test for the parser.' '[]')"
warn open-decision "\"your call\""                    "$(input "$FX/open-question.jsonl" $'Both work. A is faster, B is simpler. Your call.' '[]')"
warn open-decision "\"if you want\" offer"            "$(input "$FX/open-question.jsonl" $'Landed.\n\nIf you want, I can backport it to 1.x.' '[]')"
warn open-decision "Next: line that asks"             "$(input "$FX/open-question.jsonl" $'Landed.\n\nNext: bump the pin now, or wait for the release?' '[]')"
warn open-decision "options list"                     "$(input "$FX/open-question.jsonl" $'Three ways forward:\n\n- **Option A**: patch in place\n- **Option B**: vendor the fix\n- **Option C**: wait for upstream' '[]')"
warn open-decision "Follow-ups list"                  "$(input "$FX/open-question.jsonl" $'Done.\n\n**Follow-ups**\n- raise the CLI pin\n- add the docs page' '[]')"
warn open-decision "Decisions for you list"           "$(input "$FX/open-question.jsonl" $'Shipped.\n\n## Decisions for you\n1. the retry budget\n2. the cache key' '[]')"
warn open-decision "\"Your call.\" opens a clause"    "$(input "$FX/open-question.jsonl" $'A is faster.\n\nYour call.' '[]')"
quiet "Still open = status (7/8 hand-checked)"        "$(input "$FX/open-question.jsonl" $'Shipped.\n\n## Still open\n- CI is running in a background watch.\n- The release tag follows.' '[]')"
quiet "\"waiting for your call\" is a statement"      "$(input "$FX/open-question.jsonl" $'I stopped and am waiting for your call on the OFF question in the issue thread.' '[]')"
quiet "\"before I can land\" is a statement"          "$(input "$FX/open-question.jsonl" $'They need an image build before I can land them green.' '[]')"
quiet "waiting for a reviewer GO / NO-GO"             "$(input "$FX/open-question.jsonl" $'Waiting for: the reviewer\'s GO / NO-GO on the plan.' '[]')"
quiet "please confirm with Touch ID"                  "$(input "$FX/open-question.jsonl" $'Opera is asking for the passkey. Please confirm with Touch ID; the script waits.' '[]')"
quiet "status update"                                 "$(input "$FX/open-question.jsonl" $'Pushed 3f2a1c to main. CI is green; stable promoted.' '[]')"
quiet "waiting on CI"                                 "$(input "$FX/open-question.jsonl" $'Pushed. Waiting on CI; I’ll report when it lands.' '[]')"
quiet "results list"                                  "$(input "$FX/open-question.jsonl" $'Results:\n\n- parser: 12/12 pass\n- lint: clean\n- tsc: clean' '[]')"
quiet "? inside a code fence mid-reply"               "$(input "$FX/open-question.jsonl" $'The pattern:\n\n```\nfoo?\nbar?\n```\n\nIt matches both.' '[]')"
quiet "Q&A heading ## Why?"                           "$(input "$FX/open-question.jsonl" $'## Why?\n\nThe lock was stale.\n\n## Fix\n\nDeleted it; green now.' '[]')"
quiet "bold Q&A heading mid-reply"                    "$(input "$FX/open-question.jsonl" $'**Why did it fail?**\n\nA stale lock. Fixed.' '[]')"
quiet "\"I can confirm\" is a statement"              "$(input "$FX/open-question.jsonl" $'I can confirm the tests pass on both systems.' '[]')"
quiet "single FYI Next: line"                         "$(input "$FX/open-question.jsonl" $'Landed on main.\n\nNext: ci-watch reports back on the push.' '[]')"
quiet "quoted question"                               "$(input "$FX/open-question.jsonl" $'The issue asked:\n\n> Does it work on Linux?\n\nIt does; verified on aarch64-linux.' '[]')"

# Kill switch: BRAIN_SIGNALS_STOP_LIMBO_BLOCK=0 turns the block into a warning.
o=$(input "$FX/open-question.jsonl" $'Done.\n\nWant me to push?' '[]' | BRAIN_SIGNALS_STOP_LIMBO_BLOCK=0 node "$HOOK" 2>/dev/null)
if printf '%s' "$o" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); assert set(d)=={"systemMessage"} and "[open-decision]" in d["systemMessage"]' 2>/dev/null; then
  printf '  ok    WARN   %-28s %s\n' open-decision "kill switch =0: warns, does not block"; pass=$((pass+1)); warns=$((warns+1))
else printf '  FAIL  WARN   open-decision kill switch =0 (%s)\n' "$o"; fail=$((fail+1)); fi

echo "== silent-wait: log-only, never printed (1.6.0) =="
logged "native background_tasks running" "$(input "$FX/bg-running.jsonl" 'Started the suite.' "$RUNNING")"
logged "fallback: bash launch, no notification" "$(input "$FX/bg-running.jsonl" - -)"
logged "fallback: async agent, no notification" "$(input "$FX/agent-running.jsonl" - -)"
logged "both at once" "$(input "$FX/bg-running.jsonl" 'Started the suite. Want me to push too?' "$RUNNING")" also-block
quiet "native background_tasks empty"                "$(input "$FX/bg-running.jsonl" 'Started the suite.' '[]')"
quiet "native running, reply says waiting"           "$(input "$FX/bg-running.jsonl" "Started the suite in the background; I'll report when it lands." "$RUNNING")"
quiet "native running, reply has ⏳"                 "$(input "$FX/bg-running.jsonl" '⏳ suite running.' "$RUNNING")"
quiet "native running, typographic I\u2019ll report"    "$(input "$FX/bg-running.jsonl" $'Started the suite. I\u2019ll report back.' "$RUNNING")"
quiet "native running, reply names the notification" "$(input "$FX/bg-running.jsonl" 'Started the suite; a notification arrives when it ends.' "$RUNNING")"
quiet "native running, \"still working on\" (2026-11-13)" "$(input "$FX/bg-running.jsonl" 'CI passed. The build agent is still working on smtp-egress 1.1.0.' "$RUNNING")"
quiet "native running, \"in progress\""               "$(input "$FX/bg-running.jsonl" 'Pushed. The release build is in progress.' "$RUNNING")"
logged "native running, \"working\" alone is no wait line" "$(input "$FX/bg-running.jsonl" 'Fixed the hook; it is working now.' "$RUNNING")"
quiet "native: only a teammate in flight"            "$(input "$FX/bg-running.jsonl" 'Started the suite.' '[{"id":"tm1","type":"teammate","status":"running"}]')"
quiet "native: only a paused task"                   "$(input "$FX/bg-running.jsonl" 'Started the suite.' '[{"id":"bt2","type":"subagent","status":"paused","description":"report"}]')"
quiet "native: only a [daemon] shell"                "$(input "$FX/bg-running.jsonl" 'Started the suite.' '[{"id":"bt3","type":"shell","status":"running","description":"SSM tunnel loop [daemon]"}]')"
logged "native: daemon plus real work" "$(input "$FX/bg-running.jsonl" 'Started the suite.' '[{"id":"bt3","type":"shell","status":"running","description":"SSM tunnel [daemon]"},{"id":"bt1","type":"shell","status":"running","description":"tests"}]')"
quiet "native task already completed"                "$(input "$FX/bg-running.jsonl" 'Started the suite.' '[{"id":"bt1","type":"shell","status":"completed"}]')"
quiet "fallback: completed notification"             "$(input "$FX/bg-completed.jsonl" - -)"
quiet "fallback: agent stopped by TaskStop"          "$(input "$FX/agent-stopped.jsonl" - -)"
quiet "fallback: agent running, reply says waiting"  "$(input "$FX/agent-running.jsonl" 'Launched it; waiting for the notification.' -)"

echo "== never-throw (fail open) =="
quiet "malformed transcript, fallback path"          "$(input "$FX/malformed.jsonl" - -)"
quiet "missing transcript, fallback path"            "$(input "$FX/does-not-exist.jsonl" - -)"
quiet "malformed transcript, open question (exemption unknowable)" "$(input "$FX/malformed.jsonl" 'Want me to?' '[]')"
quiet "no transcript_path at all"                    "$(input - - -)"
quiet "stdin is not JSON"                            "not json at all"
quiet "stdin is a JSON array"                        '[1,2,3]'
quiet "stdin empty"                                  ""
logged "native fields still work with a malformed transcript" "$(input "$FX/malformed.jsonl" 'Started.' "$RUNNING")"

echo "== log: one line per warned case, no reply text =="
got=$(python3 -I -c '
import json, sys
n = 0
for line in open(sys.argv[1]):
    d = json.loads(line)
    assert set(d) - {"tasks"} == {"ts", "case", "session_id"}, sorted(d)
    if "tasks" in d:
        assert d["case"] == "silent-wait"
        for t in d["tasks"]:
            assert set(t) == {"type", "status", "description"} and len(t["description"]) <= 80
    assert d["case"] in ("open-decision", "silent-wait") and d["session_id"] == "test-session"
    n += 1
print(n)' "$LOG" 2>&1)
if [ "$got" = "$warns" ]; then printf '  ok    LOG    %s lines, keys ts/case/session_id (+ tasks on silent-wait), no reply text\n' "$got"; pass=$((pass+1))
else printf '  FAIL  LOG    expected %s lines, got: %s\n' "$warns" "$got"; fail=$((fail+1)); fi

# A floor, so a moved fixtures dir or a broken helper cannot pass as zero cases.
total=$((pass + fail))
if [ "$total" -lt 30 ]; then echo "FAIL: only $total cases ran (floor 30)"; fail=$((fail+1)); fi
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
