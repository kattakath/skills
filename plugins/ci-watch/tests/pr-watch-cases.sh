#!/usr/bin/env bash
# Case suite for scripts/pr-watch.js. No network: `gh` is tests/fixtures/gh-stub.js, serving
# pr-state.<k>.json (the GraphQL read) and pr-checks.<k>.json (`gh pr checks --required`) per call.
#
# The halves that matter:
#   ends-on-first  MERGED, CLOSED, RED, DEQUEUED, READY and the timeout each end it, with its
#                  EXIT code and one stdout line
#   red-is-early   ONE failed or cancelled required check is RED while others still run (the
#                  measured nix-config #1184 blind spot), and it names the check and its link
#   never-silent   an armed PR ejected from the queue is DEQUEUED, not a wait to the timeout
#   never-false    "no required checks yet" is pending, never RED or READY; the auto-merge ->
#                  queue hand-over is not a disarm; a PR that arms inside the grace is not READY
# Run:  bash plugins/ci-watch/tests/pr-watch-cases.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PW="$HERE/../scripts/pr-watch.js"
STUB="$HERE/fixtures/gh-stub.js"
pass=0; fail=0
ROOT="$(cd "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$ROOT"' EXIT

check() { # label got want
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n  got:  %s\n  want: %s\n' "$1" "$2" "$3"; fi
}

fx() { F="$ROOT/$1"; mkdir -p "$F"; printf '{"nameWithOwner":"o/r"}' >"$F/repo.json"; }
# st <k> <state> <armed: none|auto|queue> [removal reason]  -> pr-state.<k>.json
st() {
  local am=null mq=null nodes='[]'
  [ "$3" = auto ] && am='{"enabledAt":"2027-01-02T00:00:00Z"}'
  [ "$3" = queue ] && mq='{"state":"AWAITING_CHECKS"}'
  [ -n "${4:-}" ] && nodes="[{\"reason\":\"$4\"}]"
  # $MSS sets mergeStateStatus (default CLEAN); $DRAFT=true marks a draft.
  printf '{"data":{"repository":{"pullRequest":{"state":"%s","title":"bump x","url":"https://github.com/o/r/pull/7","isDraft":%s,"mergeStateStatus":"%s","autoMergeRequest":%s,"mergeQueueEntry":%s,"timelineItems":{"nodes":%s}}}}}' \
    "$2" "${DRAFT:-false}" "${MSS:-CLEAN}" "$am" "$mq" "$nodes" >"$F/pr-state.$1.json"
}
# ck <k> <name:bucket>... | NONE | FAIL  -> pr-checks.<k>.json
ck() {
  local k=$1; shift
  case "${1:-}" in NONE | FAIL) printf '%s' "$1" >"$F/pr-checks.$k.json"; return ;; esac
  local a="" sep=""
  for c in "$@"; do a+="$sep{\"name\":\"${c%%:*}\",\"bucket\":\"${c#*:}\",\"link\":\"https://x/${c%%:*}\",\"workflow\":\"wf\"}"; sep=","; done
  printf '[%s]' "$a" >"$F/pr-checks.$k.json"
}
# pw [args...]  -> OUT, ERR, RC; zero poll interval, so a case runs in milliseconds
pw() {
  OUT=$(env CI_WATCH_FIXTURE="$F" CI_WATCH_GH="$STUB" PR_WATCH_POLL_S=0 PR_WATCH_READY_GRACE_S="${GRACE:-0}" \
    PR_WATCH_TIMEOUT_S="${TMO:-5}" node "$PW" "$@" 2>"$F/err"); RC=$?
  ERR=$(cat "$F/err")
}
polls() { cat "$F/.pr-state-count" 2>/dev/null || echo 0; }

# ── ends-on-first ─────────────────────────────────────────────────────────────────────────────
fx merged; st 1 OPEN auto; st 2 MERGED none; ck 1 gate:pending; pw --pr 7 --repo o/r
check "merged: exit 0, one MERGED line naming the PR and its url" "$RC:$(grep -c '^pr-watch MERGED: o/r#7 "bump x" — https://github.com/o/r/pull/7$' <<<"$OUT")" "0:1"
check "merged: nothing on stderr" "$ERR" ""
fx closed; st 1 CLOSED none; ck 1 gate:fail; pw --pr 7 --repo o/r
check "closed: exit 7 (CLOSED), even with a red check (closed wins)" "$RC:$(grep -c '^pr-watch CLOSED' <<<"$OUT")" "7:1"
check "closed: it never read the checks" "$(cat "$F/.pr-checks-count" 2>/dev/null || echo 0)" 0

# ── red-is-early ──────────────────────────────────────────────────────────────────────────────
fx red; st 1 OPEN auto; ck 1 "lego-bump-scope:fail" "gate:pending" "build:pending"; pw --pr 7 --repo o/r
check "red: ONE failed required check while others pend is RED, exit 1" "$RC:$(grep -c '^pr-watch RED' <<<"$OUT")" "1:1"
check "red: it names the failed check with its workflow and link" "$(grep -c 'wf / lego-bump-scope (fail) https://x/lego-bump-scope' <<<"$OUT")" 1
check "red: it does not name the pending ones as failed" "$(grep -c 'gate (pending)' <<<"$OUT")" 0
check "red: it ended on the first poll" "$(polls)" 1
fx cancel; st 1 OPEN queue; ck 1 gate:pass; ck 2 "gate:cancel"; pw --pr 7 --repo o/r
check "cancel: a cancelled required check is RED too" "$RC:$(grep -c '^pr-watch RED.*gate (cancel)' <<<"$OUT")" "1:1"
fx later; st 1 OPEN auto; ck 1 NONE; ck 2 gate:pending; ck 3 gate:fail; pw --pr 7 --repo o/r
check "later: checks that register, pend, then fail end RED on poll 3" "$RC:$(polls)" "1:3"
fx two; st 1 OPEN auto; ck 1 "a:fail" "b:cancel" "c:pass"; pw --pr 7 --repo o/r
check "two: every red check is named, the passing one is not" "$(grep -oE '\((fail|cancel|pass)\)' <<<"$OUT" | tr -d '\n')" "(fail)(cancel)"

# ── never-silent: ejected from the merge queue ───────────────────────────────────────────────
fx deq; st 1 OPEN queue; st 2 OPEN none failed_checks; ck 1 gate:pass; pw --pr 7 --repo o/r
check "dequeued: queued, then open and unarmed twice, is DEQUEUED (exit 1)" "$RC:$(grep -c '^pr-watch DEQUEUED' <<<"$OUT")" "1:1"
check "dequeued: it names the queue's removal reason" "$(grep -c 'left the merge queue: failed_checks' <<<"$OUT")" 1
check "dequeued: it takes two unarmed polls (3 in all)" "$(polls)" 3
fx disarm; st 1 OPEN auto; st 2 OPEN none; ck 1 gate:pending; pw --pr 7 --repo o/r
check "disarmed: auto-merge turned off, no queue event, says so" "$RC:$(grep -c 'DEQUEUED.*auto-merge was turned off' <<<"$OUT")" "1:1"

# ── never-false ───────────────────────────────────────────────────────────────────────────────
fx handover; st 1 OPEN auto; st 2 OPEN none; st 3 OPEN queue; st 4 MERGED none; ck 1 gate:pending; pw --pr 7 --repo o/r
check "hand-over: one unarmed poll between auto-merge and the queue is not a disarm" "$RC:$(grep -c '^pr-watch MERGED' <<<"$OUT")" "0:1"
fx none; st 1 OPEN auto; ck 1 NONE; TMO=0 pw --pr 7 --repo o/r
check "no checks yet: pending, so the timeout ends it (STILL_RUNNING, exit 4)" "$RC:$(grep -c '^pr-watch STILL_RUNNING.*no required checks reported, armed' <<<"$OUT")" "4:1"
fx pend; st 1 OPEN auto; ck 1 "gate:pending" "lint:pass"; TMO=0 pw --pr 7 --repo o/r
check "timeout: it names what is still pending" "$RC:$(grep -c 'pending: wf / gate (pending) https://x/gate, armed' <<<"$OUT")" "4:1"
fx greenarmed; st 1 OPEN auto; ck 1 gate:pass; TMO=0 pw --pr 7 --repo o/r
check "green and armed: not READY (the merge is the armed one's job)" "$RC:$(grep -c 'STILL_RUNNING.*required checks pass, armed' <<<"$OUT")" "4:1"

# ── READY: nothing will merge it ─────────────────────────────────────────────────────────────
fx ready; st 1 OPEN none; ck 1 "gate:pass" "docs:skipping"; pw --pr 7 --repo o/r
check "ready: never armed, every required check passes or skips, exit 8" "$RC:$(grep -c '^pr-watch READY.*a person must merge it' <<<"$OUT")" "8:1"
fx readyempty; st 1 OPEN none; ck 1 NONE; TMO=0 pw --pr 7 --repo o/r
check "ready: no required checks at all is never READY" "$RC" 4
fx arms; st 1 OPEN none; st 2 OPEN auto; st 3 MERGED none; ck 1 gate:pass; GRACE=60 pw --pr 7 --repo o/r
check "ready grace: a PR that arms inside the grace is not READY" "$RC:$(grep -c '^pr-watch MERGED' <<<"$OUT")" "0:1"
fx readypend; st 1 OPEN none; ck 1 gate:pending; TMO=0 pw --pr 7 --repo o/r
check "ready: a pending required check is not READY" "$RC" 4

# ── gh failing ───────────────────────────────────────────────────────────────────────────────
fx flaky; st 1 OPEN auto; st 3 MERGED none; ck 1 FAIL; ck 2 gate:pending; pw --pr 7 --repo o/r
check "flaky: one gh failure is retried, not reported" "$RC:$(grep -c '^pr-watch MERGED' <<<"$OUT")" "0:1"
fx broken; st 1 OPEN auto; ck 1 FAIL; PR_WATCH_MAX_FAILS=3 pw --pr 7 --repo o/r
check "broken: gh failing N times in a row is WATCH_FAILED (exit 9), never a timeout" "$RC:$(grep -c '^pr-watch WATCH_FAILED.*3x in a row.*502' <<<"$OUT")" "9:1"

fx deadline; st 1 OPEN auto; ck 1 FAIL; TMO=0 pw --pr 7 --repo o/r
check "gh failing when the timeout falls: WATCH_FAILED (9), never STILL_RUNNING" "$RC:$(grep -c '^pr-watch WATCH_FAILED.*timed out after 0s with gh failing.*502' <<<"$OUT")" "9:1"
fx quota; st 1 OPEN auto; printf 'API rate limit exceeded' >"$F/pr-checks.1.json"
printf '#!/bin/sh\ncase "$1 $2" in "pr checks") echo "gh: API rate limit exceeded for user ID 1." >&2; exit 1;; esac\nexec node %s "$@"\n' "$STUB" >"$F/gh"; chmod +x "$F/gh"
OUT=$(env CI_WATCH_FIXTURE="$F" CI_WATCH_GH="$F/gh" PR_WATCH_POLL_S=0 PR_WATCH_MAX_FAILS=2 PR_WATCH_TIMEOUT_S=5 node "$PW" --pr 7 --repo o/r 2>/dev/null); RC=$?
check "quota: a rate-limited gh is QUOTA_EXHAUSTED (5), not WATCH_FAILED" "$RC:$(grep -c '^pr-watch QUOTA_EXHAUSTED.*rate limit' <<<"$OUT")" "5:1"
fx gqlerr; printf '{"errors":[{"message":"Could not resolve to a PullRequest with the number of 7."}]}' >"$F/pr-state.1.json"; PR_WATCH_MAX_FAILS=2 pw --pr 7 --repo o/r
check "graphql errors body: counted as a gh failure, ends WATCH_FAILED" "$RC:$(grep -c '^pr-watch WATCH_FAILED.*no pull request o/r#7' <<<"$OUT")" "9:1"

# ── CONFLICT and drafts ──────────────────────────────────────────────────────────────────────
fx dirty; MSS=DIRTY st 1 OPEN auto; ck 1 gate:pass; pw --pr 7 --repo o/r
check "conflict: DIRTY two polls running is CONFLICT (exit 1)" "$RC:$(grep -c '^pr-watch CONFLICT.*conflicts with its base' <<<"$OUT"):$(polls)" "1:1:2"
fx dirtyonce; MSS=DIRTY st 1 OPEN auto; MSS=CLEAN st 2 OPEN auto; MSS=DIRTY st 3 OPEN auto; st 4 MERGED none; ck 1 gate:pass; pw --pr 7 --repo o/r
check "conflict: DIRTY, clear, DIRTY is not two in a row (the count resets)" "$RC:$(grep -c '^pr-watch MERGED' <<<"$OUT")" "0:1"
fx draft; DRAFT=true st 1 OPEN none; ck 1 gate:pass; pw --pr 7 --repo o/r
check "draft: green and unarmed is READY, marked (draft)" "$RC:$(grep -c '^pr-watch READY.*(draft)' <<<"$OUT")" "8:1"

# ── usage and repo resolution ────────────────────────────────────────────────────────────────
fx url; st 1 MERGED none; pw --pr https://github.com/acme/tool/pull/12
check "url: a PR url gives owner/name and number" "$RC:$(grep -c '^pr-watch MERGED: acme/tool#12' <<<"$OUT")" "0:1"
check "url: the GraphQL read asked for that repo and number" "$(grep -c 'owner=acme -F name=tool -F number=12' "$F/calls.log")" 1
fx bare; st 1 MERGED none; pw --pr 7
check "no --repo: gh resolves it from the checkout" "$RC:$(grep -c '^pr-watch MERGED: o/r#7' <<<"$OUT")" "0:1"
fx usage
for a in "" "--pr" "--pr abc" "--pr 0" "--pr 7 --repo bad" "--pr 7 --timeout -1" "--bogus 1"; do
  # shellcheck disable=SC2086
  pw $a; check "usage: '$a' exits 64 with the usage line" "$RC:$(grep -c '^usage: pr-watch.js' <<<"$ERR")" "64:1"
done

printf 'pr-watch: %d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
