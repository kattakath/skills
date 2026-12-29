#!/usr/bin/env bash
# ok/bad always return 0, so A && ok || bad is if/else; "~/" is a case label, not a path.
# shellcheck disable=SC2015,SC2088
# Case suite for egress-check.sh: the pure range logic (se_judge) fed fixed IPs, the
# config parser, and the whole check end to end against a stub curl and a local listener.
# No network, no proxy, no credentials.
#
# Addresses are documentation ranges only: 198.51.100.0/24 and 203.0.113.0/24 (RFC 5737)
# and 2001:db8::/32 (RFC 3849). Two IPv4 ranges are needed because "a different /24 is
# ok" cannot be shown inside a single /24.
set -uo pipefail
# Unit runs never take a real wg-lease lease (a fleet Mac with mail on-demand would);
# the K2 cases in egress-cases.sh clear this on purpose.
export MAIL_CLOAK_IN_LEASE=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=../scripts/egress-check.sh
. "$ROOT/scripts/egress-check.sh"
pass=0; fail=0
TMP=$(mktemp -d)
LPID=""
cleanup() { [ -n "$LPID" ] && kill "$LPID" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

ok()  { printf '  ok    %s\n' "$1"; pass=$((pass+1)); }
bad() { printf '  FAIL  %s — %s\n' "$1" "$2"; fail=$((fail+1)); }

judge() { # name want(ok|refuse) d4 d6 proxied
  local out rc
  out=$(se_judge "$3" "$4" "$5" 2>/dev/null); rc=$?
  local got=ok; [ "$rc" = 0 ] || got=refuse
  local okfield
  okfield=$(printf '%s' "$out" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["ok"])' 2>/dev/null)
  local want_field=False; [ "$2" = ok ] && want_field=True
  if [ "$got" = "$2" ] && [ "$okfield" = "$want_field" ]; then
    ok "$(printf '%-52s %s' "$1" "$got")"
  else
    bad "$1" "want=$2 got=$got json=$out"
  fi
}

echo "se_judge must REFUSE"
judge "proxied unmeasured"                     refuse 198.51.100.7 ""           ""
judge "proxied not an IP"                      refuse 198.51.100.7 ""           "nope"
judge "proxied == direct v4"                   refuse 198.51.100.7 ""           198.51.100.7
judge "proxied == direct v6"                   refuse 198.51.100.7 2001:db8:1::1 2001:db8:1::1
judge "proxied in the direct v4 /24"           refuse 198.51.100.7 ""           198.51.100.200
judge "/24 edges: .0 vs .255"                  refuse 198.51.100.0 ""           198.51.100.255
judge "proxied in the direct v6 /48"           refuse 198.51.100.7 2001:db8:1::1 2001:db8:1:ffff::2
judge "no direct IP at all"                    refuse ""           ""           203.0.113.9

echo "se_judge must ALLOW"
judge "v4 in a different /24"                  ok 198.51.100.7 ""            203.0.113.9
judge "v6 in a different /48"                  ok 198.51.100.7 2001:db8:1::1 2001:db8:2::1
judge "v4 proxied, direct v6 present"          ok 198.51.100.7 2001:db8:1::1 203.0.113.9
judge "v6 proxied, direct v6 missing"          ok 198.51.100.7 ""            2001:db8:2::1
judge "v4 proxied, only direct v6"             ok ""           2001:db8:1::1 203.0.113.9

echo "JSON line"
out=$(se_judge 198.51.100.7 2001:db8:1::1 203.0.113.9 2>/dev/null)
keys=$(printf '%s' "$out" | python3 -I -c 'import json,sys; print(",".join(sorted(json.load(sys.stdin))))')
[ "$keys" = "direct_v4,direct_v6,ok,proxied" ] && ok "keys are direct_v4,direct_v6,proxied,ok" || bad "keys" "$keys"
[ "$(printf '%s\n' "$out" | grep -c '')" = 1 ] && ok "exactly one line" || bad "one line" "$out"
err=$(se_judge 198.51.100.7 "" 198.51.100.8 2>&1 >/dev/null)
case "$err" in "egress-check: REFUSED — "*) ok "refusal reason is one line on stderr" ;; *) bad "reason" "$err" ;; esac

echo "config parser (parsed, never sourced)"
CFG="$TMP/config"
cat >"$CFG" <<EOF
# comment
MSMTP_CONFIG=~/mail/msmtprc
MSMTP_ACCOUNT="work"
PROBE_RECIPIENT='probe@example.net'
SOCKS_PORT = 1080
EVIL=\$(touch $TMP/pwned)
ALLOWLIST_FILE=\$(touch $TMP/pwned2)
EOF
MAIL_CLOAK_CONFIG="$CFG" se_load_config
[ "$SE_MSMTP_CONFIG" = "$HOME/mail/msmtprc" ] && ok "~/ expands to \$HOME" || bad "tilde" "$SE_MSMTP_CONFIG"
[ "$SE_MSMTP_ACCOUNT" = work ] && ok "double quotes stripped" || bad "dquote" "$SE_MSMTP_ACCOUNT"
[ "$SE_PROBE_RECIPIENT" = probe@example.net ] && ok "single quotes stripped" || bad "squote" "$SE_PROBE_RECIPIENT"
[ "$SE_SOCKS_PORT" = 1080 ] && ok "spaces around = tolerated" || bad "spaces" "$SE_SOCKS_PORT"
[ "$SE_SOCKS_HOST" = 127.0.0.1 ] && ok "SOCKS_HOST defaults to 127.0.0.1" || bad "default host" "$SE_SOCKS_HOST"
[ ! -e "$TMP/pwned" ] && [ ! -e "$TMP/pwned2" ] && ok "a \$(…) value never executes" || bad "exec" "config ran a command"
MAIL_CLOAK_CONFIG="$TMP/absent" se_load_config
[ "$SE_SOCKS_PORT" = 25344 ] && ok "SOCKS_PORT defaults to 25344" || bad "default port" "$SE_SOCKS_PORT"

echo "end to end (stub curl, local listener)"
# A port that is closed: bind, read the number, close.
CLOSED=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
printf 'SOCKS_PORT=%s\n' "$CLOSED" >"$TMP/c-closed"
out=$(MAIL_CLOAK_CONFIG="$TMP/c-closed" bash "$ROOT/scripts/egress-check.sh" 2>"$TMP/err"); rc=$?
[ "$rc" = 1 ] && grep -q 'not listening' "$TMP/err" && printf '%s' "$out" | grep -q '"ok": false' \
  && ok "closed port, no WIREPROXY_CONFIG → refuse before any network call" || bad "closed port" "rc=$rc out=$out err=$(cat "$TMP/err")"

python3 -I -c '
import socket, sys
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(16)
open(sys.argv[1], "w").write(str(s.getsockname()[1]))
while True:
    c, _ = s.accept(); c.close()' "$TMP/port" &
LPID=$!
for _ in $(seq 1 50); do [ -s "$TMP/port" ] && break; sleep 0.1; done
PORT=$(cat "$TMP/port")
printf 'SOCKS_PORT=%s\n' "$PORT" >"$TMP/c-open"
mkdir -p "$TMP/bin"
cat >"$TMP/bin/curl" <<'EOF'
#!/usr/bin/env bash
for a in "$@"; do case "$a" in --socks5-hostname) echo "ip=$STUB_PROXIED"; exit 0 ;; esac; done
for a in "$@"; do case "$a" in -6) [ -n "$STUB_V6" ] || exit 7; echo "ip=$STUB_V6"; exit 0 ;; -4) echo "ip=$STUB_V4"; exit 0 ;; esac; done
exit 7
EOF
chmod +x "$TMP/bin/curl"
e2e() { # name want-rc v4 v6 proxied
  local out rc
  out=$(PATH="$TMP/bin:$PATH" STUB_V4="$3" STUB_V6="$4" STUB_PROXIED="$5" MAIL_CLOAK_CONFIG="$TMP/c-open" \
    bash "$ROOT/scripts/egress-check.sh" 2>/dev/null); rc=$?
  [ "$rc" = "$2" ] && ok "$(printf '%-52s rc=%s %s' "$1" "$rc" "$out")" || bad "$1" "rc=$rc out=$out"
}
e2e "proxy is a different exit → ok"           0 198.51.100.7 2001:db8:1::1 203.0.113.9
e2e "proxy leaks the same v4 → refuse"         1 198.51.100.7 ""            198.51.100.7
e2e "no v6 on this machine is fine"            0 198.51.100.7 ""            203.0.113.9
e2e "proxy unreachable (empty ip=) → refuse"   1 198.51.100.7 ""            ""

echo "direct leg ignores an ambient proxy (REAL curl, local trace server, dead proxy port)"
python3 -I -c '
import http.server, socketserver, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        b = b"ip=198.51.100.7\n"
        self.send_response(200); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
s = socketserver.TCPServer(("127.0.0.1", 0), H)
open(sys.argv[1], "w").write(str(s.server_address[1]))
s.serve_forever()' "$TMP/hport" &
HPID=$!
for _ in $(seq 1 50); do [ -s "$TMP/hport" ] && break; sleep 0.1; done
DEAD=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
# $1 is a NAME=value pair; export accepts that form (SC2163 assumes a bare name).
# shellcheck disable=SC2163
direct() { # env-assignment → the direct v4 ip, measured by the real curl on PATH
  ( export "$1"; SE_TRACE_URL="http://127.0.0.1:$(cat "$TMP/hport")/cdn-cgi/trace"; se_trace_direct -4 )
}
# shellcheck disable=SC2163
plain() { # the same request WITHOUT --noproxy: the control that shows the env proxy bites
  ( export "$1"; SE_TRACE_URL="http://127.0.0.1:$(cat "$TMP/hport")/cdn-cgi/trace"; se_trace_ip -4 )
}
for v in "ALL_PROXY=socks5h://127.0.0.1:$DEAD" "http_proxy=http://127.0.0.1:$DEAD"; do
  [ -z "$(plain "$v")" ] && ok "control: ${v%%=*} to a dead port breaks a plain request" \
    || bad "control ${v%%=*}" "curl ignored the env proxy, so this case can't discriminate"
  got=$(direct "$v")
  [ "$got" = 198.51.100.7 ] && ok "se_trace_direct goes direct despite ${v%%=*}" || bad "direct ${v%%=*}" "got '$got'"
done
kill "$HPID" 2>/dev/null

echo "never spawn wireproxy while a launchd agent owns the port"
mkdir -p "$TMP/agentbin"
# The stub knows ONLY the wg-egress roster label (nix-config d93fcb98), so the default list
# must include it.
printf '#!/bin/sh\n[ "$1" = print ] && case "$2" in */org.nix-community.home.wireproxy-mail) exit 0 ;; esac\nexit 1\n' >"$TMP/agentbin/launchctl"
cat >"$TMP/agentbin/wireproxy" <<EOF
#!/bin/sh
[ "\$1" = -n ] && exit 0
touch "$TMP/spawned"
exit 0
EOF
chmod +x "$TMP/agentbin/launchctl" "$TMP/agentbin/wireproxy"
printf 'SOCKS_PORT=%s\nWIREPROXY_CONFIG=%s\n' "$CLOSED" "$TMP/wp.conf" >"$TMP/c-agent"
: >"$TMP/wp.conf"
rm -f "$TMP/spawned"
out=$(PATH="$TMP/agentbin:$PATH" MAIL_CLOAK_CONFIG="$TMP/c-agent" XDG_STATE_HOME="$TMP/state" \
  bash "$ROOT/scripts/egress-check.sh" 2>"$TMP/err"); rc=$?
[ "$rc" = 1 ] && grep -q 'AGENT-OWNS-PORT' "$TMP/err" && [ ! -e "$TMP/spawned" ] \
  && grep -q 'wireproxy-mail owns' "$TMP/err" \
  && ok "wg-egress agent present, port closed → AGENT-OWNS-PORT, rc 1, no spawn" \
  || bad "agent owns port" "rc=$rc spawned=$([ -e "$TMP/spawned" ] && echo yes || echo no) err=$(cat "$TMP/err")"
printf '#!/bin/sh\nexit 113\n' >"$TMP/agentbin/launchctl"
# A PATH with NO wg-lease: a fleet Mac has the real one on its PATH, and it would (rightly)
# block the fallback. Only python3 is borrowed, through a symlink, so its directory can't
# bring a wg-lease along.
mkdir -p "$TMP/pybin"; ln -sf "$(command -v python3)" "$TMP/pybin/python3"
NOLEASE="$TMP/agentbin:$TMP/pybin:/usr/bin:/bin"
rm -f "$TMP/spawned"
out=$(PATH="$NOLEASE" MAIL_CLOAK_CONFIG="$TMP/c-agent" XDG_STATE_HOME="$TMP/state" \
  bash "$ROOT/scripts/egress-check.sh" 2>"$TMP/err"); rc=$?
[ -e "$TMP/spawned" ] && ! grep -q 'AGENT-OWNS-PORT\|WG-LEASE-OWNS-LANE' "$TMP/err" \
  && ok "no agent, no wg-lease → the nohup fallback still spawns wireproxy" \
  || bad "fallback" "rc=$rc spawned=$([ -e "$TMP/spawned" ] && echo yes || echo no) err=$(cat "$TMP/err")"

echo "never spawn wireproxy while wg-lease owns the lane (stub wg-lease)"
# wg-lease knows the consumer → refuse, whatever the mode; inside a lease (MAIL_CLOAK_IN_LEASE=1,
# exported above) a closed port means the lane failed, and spawning would bypass its budget.
cat >"$TMP/agentbin/wg-lease" <<'EOF'
#!/bin/sh
[ "$1" = mode ] && [ -n "${STUB_MODE:-}" ] && { echo "$STUB_MODE"; exit 0; }
exit 64
EOF
chmod +x "$TMP/agentbin/wg-lease"
for m in on-demand always-on; do
  rm -f "$TMP/spawned"
  out=$(PATH="$NOLEASE" STUB_MODE=$m MAIL_CLOAK_CONFIG="$TMP/c-agent" XDG_STATE_HOME="$TMP/state" \
    bash "$ROOT/scripts/egress-check.sh" 2>"$TMP/err"); rc=$?
  [ "$rc" = 1 ] && [ ! -e "$TMP/spawned" ] && grep -q 'WG-LEASE-OWNS-LANE' "$TMP/err" \
    && grep -q "($m)" "$TMP/err" && grep -q 'wg-lease run mail -- ' "$TMP/err" \
    && ok "wg-lease mode $m, port closed → WG-LEASE-OWNS-LANE naming 'wg-lease run mail', no spawn" \
    || bad "wg-lease $m" "rc=$rc spawned=$([ -e "$TMP/spawned" ] && echo yes || echo no) err=$(cat "$TMP/err")"
done
rm -f "$TMP/spawned"
out=$(PATH="$NOLEASE" STUB_MODE=on-demand MAIL_CLOAK_LEASE_CONSUMER=mail2 MAIL_CLOAK_CONFIG="$TMP/c-agent" \
  XDG_STATE_HOME="$TMP/state" bash "$ROOT/scripts/egress-check.sh" 2>"$TMP/err"); rc=$?
grep -q 'wg-lease run mail2 -- ' "$TMP/err" && [ ! -e "$TMP/spawned" ] \
  && ok "MAIL_CLOAK_LEASE_CONSUMER names that consumer in the refusal" || bad "consumer refusal" "$(cat "$TMP/err")"
rm -f "$TMP/spawned"
out=$(PATH="$NOLEASE" MAIL_CLOAK_CONFIG="$TMP/c-agent" XDG_STATE_HOME="$TMP/state" \
  bash "$ROOT/scripts/egress-check.sh" 2>"$TMP/err"); rc=$?
[ -e "$TMP/spawned" ] && ! grep -q 'WG-LEASE-OWNS-LANE' "$TMP/err" \
  && ok "wg-lease without the consumer (mode exits 64) → the nohup fallback spawns" \
  || bad "unknown consumer" "rc=$rc spawned=$([ -e "$TMP/spawned" ] && echo yes || echo no) err=$(cat "$TMP/err")"
rm -f "$TMP/agentbin/wg-lease"

echo "on-demand egress through wg-lease (stub wg-lease; the real one is kept off PATH)"
mkdir -p "$TMP/leasebin"
cat >"$TMP/leasebin/wg-lease" <<'EOF'
#!/bin/sh
case "$1" in
  mode) [ -n "${STUB_MODE:-}" ] || exit 64; echo "$STUB_MODE"; exit 0 ;;
  run) echo "$*" >>"$LEASE_LOG"; [ -n "${STUB_RUN_RC:-}" ] && exit "$STUB_RUN_RC"
       while [ "$1" != "--" ]; do shift; done; shift; exec "$@" ;;
esac
exit 64
EOF
chmod +x "$TMP/leasebin/wg-lease"
LPATH="$TMP/leasebin:$(dirname "$(command -v python3)"):/usr/bin:/bin"
lease() { # name want-rc want-runs [env...] — egress-check on a closed port; counts `run` calls
  local name=$1 want=$2 runs=$3 rc got; shift 3
  : >"$TMP/lease.log"
  env -u MAIL_CLOAK_IN_LEASE PATH="$LPATH" LEASE_LOG="$TMP/lease.log" MAIL_CLOAK_CONFIG="$TMP/c-closed" "$@" \
    bash "$ROOT/scripts/egress-check.sh" >/dev/null 2>"$TMP/err"; rc=$?
  got=$(grep -c '' "$TMP/lease.log")
  [ "$rc" = "$want" ] && [ "$got" = "$runs" ] && ok "$(printf '%-52s rc=%s runs=%s' "$name" "$rc" "$got")" \
    || bad "$name" "rc=$rc runs=$got err=$(cat "$TMP/err")"
}
lease "always-on → no lease, runs as before"        1 0 STUB_MODE=always-on
lease "no mode subcommand (64) → no lease"          1 0
lease "on-demand → one lease, the check runs inside" 1 1 STUB_MODE=on-demand
grep -q -- 'run mail -w 30 -- env MAIL_CLOAK_IN_LEASE=1 bash ' "$TMP/lease.log" \
  && ok "lease call: run mail -w 30 -- env MAIL_CLOAK_IN_LEASE=1 bash <self>" || bad "lease args" "$(cat "$TMP/lease.log")"
grep -q 'not listening' "$TMP/err" && ok "inside the lease, a closed port still refuses (fail-safe)" \
  || bad "inner refusal" "$(cat "$TMP/err")"
lease "already inside a lease → never wraps twice"    1 0 STUB_MODE=on-demand MAIL_CLOAK_IN_LEASE=1
lease "no slot (75) → exit 75"                       75 1 STUB_MODE=on-demand STUB_RUN_RC=75
grep -q 'no free slot' "$TMP/err" && ok "75 has a one-line reason" || bad "75 reason" "$(cat "$TMP/err")"
lease "not ready (69) → exit 69"                     69 1 STUB_MODE=on-demand STUB_RUN_RC=69
lease "consumer override → leases that consumer"      1 1 STUB_MODE=on-demand MAIL_CLOAK_LEASE_CONSUMER=mail2
grep -q -- 'run mail2 ' "$TMP/lease.log" && ok "MAIL_CLOAK_LEASE_CONSUMER is passed to run" || bad "consumer" "$(cat "$TMP/lease.log")"
: >"$TMP/lease.log"
env -u MAIL_CLOAK_IN_LEASE PATH="$LPATH" LEASE_LOG="$TMP/lease.log" STUB_MODE=on-demand bash "$ROOT/scripts/send.sh" --help >/dev/null 2>&1
[ ! -s "$TMP/lease.log" ] && ok "--help never leases" || bad "help" "$(cat "$TMP/lease.log")"

echo
echo "passed ${pass}, failed ${fail}"
[ "$fail" -eq 0 ]
