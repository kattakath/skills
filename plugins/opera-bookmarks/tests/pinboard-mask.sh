#!/usr/bin/env bash
# opera-bookmarks masks the board token in every Pinboards edit URL it prints
# (https://pinboard.opera.com/edit/<id>/<token> -> …/edit/<id>/<token>) in ls, tree, find and
# export, JSON and text (and HTML export), and leaves a non-pinboard URL with the same shape
# untouched. --unmasked prints the raw URL (opera-pinboards reads boards with it, in-process).
# FILE mode against a SYNTHETIC Bookmarks file; the token is a fake, JWT-shaped string.
# shellcheck disable=SC2015
set -euo pipefail
bin="$1"
dir="$(mktemp -d)"
export OPERA_PROFILE="$dir"
export OPERA_CDP_PORT=1 # nothing listens: forces file mode
fail=0
no() { echo "FAIL $*" >&2; fail=1; }
ok() { echo "ok   $*"; }

# Built at run time so no JWT-shaped literal sits in the repo (the leak gates scan for one).
b64() { printf '%s' "$1" | base64 | tr -d '=\n' | tr '+/' '-_'; }
TOKEN="$(b64 '{"typ":"JWT","alg":"none"}').$(b64 '{"id":"fake"}').$(b64 'fakesignature')"
LOOK="https://code.example.invalid/edit/abc-1/${TOKEN}"
cat >"$dir/Bookmarks" <<JSON
{ "checksum": "0", "version": 1, "roots": {
  "bookmark_bar": { "id": "1", "name": "Bar", "type": "folder", "children": [
    { "id": "20", "name": "Lookalike board", "type": "url", "url": "${LOOK}" } ] },
  "other": { "id": "2", "name": "Imported", "type": "folder", "children": [] },
  "synced": { "id": "3", "name": "Mobile", "type": "folder", "children": [] },
  "custom_root": {
    "unsorted": { "id": "4", "name": "Unsorted", "type": "folder", "children": [] },
    "userRoot": { "id": "5", "name": "Other", "type": "folder", "children": [] },
    "speedDial": { "id": "6", "name": "Speed Dials", "type": "folder", "children": [] },
    "pinboard": { "id": "7", "name": "Pinboard", "type": "folder", "children": [
      { "id": "30", "name": "Test board", "type": "url", "url": "https://pinboard.opera.com/edit/abc-1/${TOKEN}" } ] },
    "unsyncedPinboard": { "id": "8", "name": "Unsynced Pinboard", "type": "folder", "children": [] },
    "trash": { "id": "9", "name": "Trash", "type": "folder", "children": [] } } } }
JSON

MASKED="https://pinboard.opera.com/edit/abc-1/<token>"
check() { # $1 label, then the command
  local label="$1"; shift
  local out; out="$("$bin" "$@" 2>&1)" || true
  local pin; pin="$(grep -c 'pinboard.opera.com/edit/abc-1/' <<<"$out" || true)"
  [[ "$out" != *"pinboard.opera.com/edit/abc-1/${TOKEN}"* && "$out" == *"edit/abc-1/"*"token"* && "$pin" -ge 1 ]] && ok "$label: token masked" || no "$label: token not masked"
}
check "ls json" ls pinboard --json
check "ls text" ls pinboard
check "tree json" tree pinboard --json
check "tree text" tree pinboard
check "find json" find "Test board" --json
check "find text" find "Test board"
check "export json" export pinboard
check "export html" export pinboard --format html
check "export all json" export
# the exact replacement, in JSON
"$bin" ls pinboard --json | grep -qF "\"url\": \"${MASKED}\"" && ok "masked form is …/edit/<id>/<token>" || no "masked form"
# a non-pinboard URL of the same shape stays whole, in every verb
for args in "ls bar --json" "ls bar" "tree bar" "find Lookalike --json" "export bar" "export bar --format html" "export"; do
  # shellcheck disable=SC2086
  "$bin" $args | grep -qF "$LOOK" && ok "lookalike untouched: $args" || no "lookalike changed: $args"
done
# --unmasked: the raw URL, for an in-process caller
"$bin" ls pinboard --json --unmasked | grep -qF "pinboard.opera.com/edit/abc-1/${TOKEN}" && ok "--unmasked prints the raw URL" || no "--unmasked"
exit "$fail"
