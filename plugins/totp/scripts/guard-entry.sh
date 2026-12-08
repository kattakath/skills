#!/bin/sh
# PreToolUse(Bash) entry for totp-guard.js.
#
# Fail-closed ON TOPIC, open off it. With node on PATH this execs the guard, stdin untouched.
# Without node, a Bash command that mentions totp/TOTP/oathtool is blocked (exit 2) and
# everything else passes, so a missing node cannot leak a seed and cannot wedge unrelated work.
#
# Rejected: `"onFailure": "block"` in hooks.json (superhook's choice). It blocks EVERY Bash
# call when the guard cannot start, which is right for superhook's repo-wide gate and too wide
# for a guard that only cares about one CLI.
command -v node >/dev/null 2>&1 && exec node "$(dirname "$0")/totp-guard.js"
input=$(cat)
case "$input" in
  *totp*|*TOTP*|*oathtool*)
    printf '%s\n' "totp-guard: node is not on PATH, so the guard cannot inspect this command; blocking it because it mentions totp/oathtool. Install Node.js and restart the session." >&2
    exit 2 ;;
esac
exit 0
