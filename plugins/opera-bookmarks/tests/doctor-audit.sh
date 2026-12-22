#!/usr/bin/env bash
# opera-bookmarks: settings loader, audit log and doctor, against a SYNTHETIC profile (every
# URL *.example.invalid; no real titles). $1 = the binary under test.
# shellcheck disable=SC2015 # `test && ok || no`: ok() only echoes, so `|| no` never fires after a pass
set -euo pipefail
bin="$1"
dir="$(mktemp -d)"
export OPERA_PROFILE="$dir/profile" XDG_CONFIG_HOME="$dir/config" XDG_STATE_HOME="$dir/state"
export OPERA_CDP_PORT=1 # nothing listens: file mode
mkdir -p "$OPERA_PROFILE" "$XDG_CONFIG_HOME/opera-bookmarks"
fail=0
no() { echo "FAIL $*" >&2; fail=1; }
ok() { echo "ok   $*"; }
rc() { set +e; "$bin" "$@" >/dev/null 2>&1; local r=$?; set -e; echo "$r"; }

cat >"$OPERA_PROFILE/Bookmarks" <<'JSON'
{ "checksum": "0", "version": 1, "roots": {
  "bookmark_bar": { "id": "1", "name": "Bar", "type": "folder", "children": [
    { "id": "20", "name": "Alpha", "type": "url", "url": "https://a.example.invalid/" } ] },
  "other": { "id": "2", "name": "Imported", "type": "folder", "children": [] },
  "synced": { "id": "3", "name": "Mobile", "type": "folder", "children": [] },
  "custom_root": {
    "unsorted": { "id": "4", "name": "Unsorted", "type": "folder", "children": [] },
    "userRoot": { "id": "5", "name": "Other", "type": "folder", "children": [] },
    "speedDial": { "id": "6", "name": "Speed Dials", "type": "folder", "children": [] },
    "pinboard": { "id": "7", "name": "Pinboard", "type": "folder", "children": [] },
    "unsyncedPinboard": { "id": "8", "name": "Unsynced Pinboard", "type": "folder", "children": [] },
    "trash": { "id": "9", "name": "Trash", "type": "folder", "children": [] } } } }
JSON

want="$(jq -r .version "$(cd "$(dirname "$0")/.." && pwd)/.claude-plugin/plugin.json")"
[ "$("$bin" version)" = "$want" ] && ok "version comes from plugin.json ($want)" || no "version"

# doctor on a healthy synthetic profile: no FAIL, live and sync are warnings.
d="$("$bin" doctor --json)" && ok "doctor exits 0 with no FAIL" || no "doctor rc: $d"
[ "$(jq -r '[.rows[] | select(.check=="roots")][0].status' <<<"$d")" = ok ] && ok "doctor: roots ok" || no "doctor roots"
[ "$(jq -r '[.rows[] | select(.check=="cdp.live")][0].status' <<<"$d")" = warn ] && ok "doctor: no Opera is a warning" || no "doctor live"
[ "$(jq -r '[.rows[] | select(.check=="sync")][0].status' <<<"$d")" = warn ] && ok "doctor: no sync_metadata is a warning" || no "doctor sync"

# The cdp.live remedy: a lease through `opera-cdp exec` when that helper is on PATH (never
# `opera-cdp restart` since 1.2.0), else the launch flags.
stub="$dir/stub"; mkdir -p "$stub"; printf '#!/bin/sh\nexit 2\n' >"$stub/opera-cdp"; chmod +x "$stub/opera-cdp"
live() { jq -r '.rows[] | select(.check=="cdp.live") | .detail'; }
PATH="$stub:$PATH" "$bin" doctor --json | live | grep -qF 'opera-cdp exec -- opera-bookmarks' && ok "doctor: names opera-cdp exec when it is on PATH" || no "remedy with helper"
PATH="$stub:$PATH" "$bin" doctor --json | live | grep -qF 'restart' && no "doctor still names restart" || ok "doctor: no restart remedy"

# A write in file mode exits 3 and prints the exact command to re-run under a lease.
set +e; err="$(XDG_STATE_HOME="$dir/state-exit3" PATH="$stub:$PATH" "$bin" mkdir bar "New Folder" 2>&1 >/dev/null)"; r=$?; set -e
[ "$r" = 3 ] && ok "write without CDP exits 3" || no "write rc $r"
grep -qF "opera-cdp exec -- opera-bookmarks mkdir bar 'New Folder'" <<<"$err" && ok "exit 3 names opera-cdp exec with the quoted command" || no "exit-3 remedy: $err"
grep -qF 'restart' <<<"$err" && no "exit 3 still names restart" || ok "exit 3: no restart remedy"

# The endpoint comes from OPERA_CDP_URL (what `opera-cdp exec` exports) over OPERA_CDP_PORT.
d="$(OPERA_CDP_URL=http://127.0.0.1:7 OPERA_CDP_PORT=1 "$bin" doctor --json)"
[ "$(jq -r '[.rows[] | select(.check=="cdp.url")][0].status' <<<"$d")" = ok ] && ok "doctor: cdp.url ok" || no "cdp.url row"
live <<<"$d" | grep -qF '127.0.0.1:7' && ok "OPERA_CDP_URL's port overrides OPERA_CDP_PORT" || no "url override: $(live <<<"$d")"
OPERA_CDP_URL=http://127.0.0.1:7 "$bin" mode | grep -qF 'port 7' && ok "mode uses the OPERA_CDP_URL port" || no "mode url port"
OPERA_CDP_PORT=8 "$bin" mode | grep -qF 'port 8' && ok "mode uses OPERA_CDP_PORT without a URL" || no "mode env port"
[ "$(OPERA_CDP_URL=ws://127.0.0.1:7 rc doctor)" = 1 ] && ok "doctor: a non-http OPERA_CDP_URL FAILS" || no "bad url"
OPERA_CDP_URL=nonsense OPERA_CDP_PORT=8 "$bin" mode | grep -qF 'port 8' && ok "an unparseable URL falls back to the port" || no "bad url fallback"
nodedir="$(dirname "$(command -v node)")"
PATH="$nodedir:/usr/bin:/bin" "$bin" doctor --json | live | grep -qF -- '--remote-debugging-port=1 --remote-debugging-address=127.0.0.1' \
  && ok "doctor: names the launch flags without opera-cdp" || no "remedy without helper"

# A non-loopback bind fails doctor unless allowRemote.
[ "$(OPERA_BOOKMARKS_CDP_BIND=0.0.0.0 rc doctor)" = 1 ] && ok "doctor: bind 0.0.0.0 FAILS" || no "bind fail"
[ "$(OPERA_BOOKMARKS_CDP_BIND=0.0.0.0 OPERA_BOOKMARKS_CDP_ALLOW_REMOTE=true rc doctor)" = 0 ] && ok "doctor: allowRemote accepts it" || no "allowRemote"

# A listener bound to every interface is caught by the exposure probe.
port="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
node -e 'require("net").createServer(c=>c.end()).listen(+process.argv[1],"0.0.0.0");setTimeout(()=>process.exit(0),8000)' "$port" &
srv=$!
sleep 0.5
if node -e 'const o=require("os").networkInterfaces();process.exit(Object.values(o).flat().some(a=>!a.internal)?0:1)'; then
  [ "$(OPERA_CDP_PORT=$port rc doctor)" = 1 ] && ok "doctor: port on 0.0.0.0 FAILS (exposure)" || no "exposure"
else
  ok "doctor exposure: skipped (host has no non-loopback interface)"
fi
kill "$srv" 2>/dev/null || true

# Settings: config.json, env precedence, bad values.
# A free ephemeral port, never a fixed one: a browser already listening on a fixed port (a host
# Chrome held 9333 on 2026-12-22) turns "no Opera on CDP port N" into "port N is Chrome".
cfgport="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
echo "{\"cdp\":{\"port\":$cfgport}}" >"$XDG_CONFIG_HOME/opera-bookmarks/config.json"
env -u OPERA_CDP_PORT "$bin" mode | grep -qF "CDP port $cfgport" && ok "config.json sets cdp.port" || no "config file"
OPERA_CDP_PORT=1 "$bin" mode | grep -qF 'CDP port 1;' && ok "env beats config.json" || no "env precedence"
echo '{"cdp":{"port":"x"},"nope":1}' >"$XDG_CONFIG_HOME/opera-bookmarks/config.json"
[ "$(rc doctor)" = 1 ] && ok "doctor: invalid config.json FAILS" || no "invalid config"
[ "$(env -u OPERA_CDP_PORT "$bin" config --json | jq -c '.settings[] | select(.key=="cdp.port") | [.value,.source]')" = '[9222,"default"]' ] \
  && ok "invalid value falls back to the default" || no "fallback"
[ "$(rc config)" = 1 ] && ok "config exits 1 while config.json is invalid" || no "config rc"
rm "$XDG_CONFIG_HOME/opera-bookmarks/config.json"

# Audit: a write (refused in file mode, exit 3) leaves one line: ids, counts, exit. No titles/URLs.
log="$XDG_STATE_HOME/opera-bookmarks/audit.jsonl"
rc rm 20 >/dev/null
rc add bar "Some title" https://x.example.invalid/ >/dev/null
rc ls bar >/dev/null
[ "$(grep -c '' "$log")" = 2 ] && ok "audit: one line per write, none for reads" || no "audit count: $(cat "$log")"
[ "$(head -1 "$log" | jq -c '{verb,ids,exit}')" = '{"verb":"rm","ids":["20"],"exit":3}' ] && ok "audit: rm line" || no "audit rm: $(head -1 "$log")"
grep -q 'example.invalid\|Some title' "$log" && no "audit leaked a title or URL" || ok "audit: no titles or URLs"
[ "$(jq -r 'keys|join(",")' <"$log" | sort -u)" = "counts,exit,ids,ts,verb" ] && ok "audit: exactly ts, verb, ids, counts, exit" || no "audit keys"
OPERA_BOOKMARKS_AUDIT_ENABLE=false rc rm 20 >/dev/null
[ "$(grep -c '' "$log")" = 2 ] && ok "audit.enable=false writes nothing" || no "audit disable"

# Runtime: without a global WebSocket (Node <22, or 22+ with it switched off) every verb but
# doctor/config/version exits 64 with one clear line, and doctor FAILs its node row.
nows="--no-experimental-websocket"
if node "$nows" -e '' 2>/dev/null; then
  err="$(NODE_OPTIONS="$nows" "$bin" ls bar 2>&1 >/dev/null || true)"
  [ "$(NODE_OPTIONS="$nows" rc ls bar)" = 64 ] && grep -qF 'Node 22 or newer is required' <<<"$err" \
    && ok "no WebSocket: exit 64 with one clear line" || no "old runtime: $err"
  [ "$(NODE_OPTIONS="$nows" "$bin" doctor --json | jq -r '.rows[] | select(.check=="node") | .status')" = fail ] \
    && ok "no WebSocket: doctor node row FAILS" || no "doctor node row"
else
  no "this node cannot switch WebSocket off; run the suite on Node 22+"
fi
[ "$("$bin" doctor --json | jq -r '.rows[] | select(.check=="node") | .status')" = ok ] && ok "doctor node row ok on this node" || no "doctor node ok"

exit "$fail"
