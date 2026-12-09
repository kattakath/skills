#!/bin/sh
# PreToolUse(Bash) entry for totp-guard.js.
#
# With node on PATH this execs the guard, stdin untouched. Without node it can only look at
# text, so it fails closed ON TOPIC and ON THE FLEET only: a command that mentions
# totp/TOTP/oathtool is blocked (exit 2) when some PATH entry's `secret` lives in /nix/store
# (the fleet's), and everything else passes. Off the fleet there is nothing to protect, so it
# passes too, the documented default for a hook whose dependency is absent.
#
# Rejected: `"onFailure": "block"` in hooks.json (superhook's choice). It blocks EVERY Bash
# call when the guard cannot start, which is right for superhook's repo-wide gate and too wide
# for a guard that only cares about one CLI.
command -v node >/dev/null 2>&1 && exec node "${0%/*}/totp-guard.js"

fleet=no
IFS=:
for d in $PATH; do
  [ -n "$d" ] && [ -x "$d/secret" ] || continue
  case "$d/secret" in /nix/store/*) fleet=yes; break ;; esac
  # One symlink hop is enough for the fleet's profile link into the store.
  t=$(readlink "$d/secret" 2>/dev/null) || continue
  case "$t" in /nix/store/*) fleet=yes; break ;; esac
done
unset IFS
[ "$fleet" = yes ] || exit 0

input=$(cat)
case "$input" in
  *totp*|*TOTP*|*oathtool*)
    printf '%s\n' "totp-guard: node is not on PATH, so the guard cannot inspect this command; blocking it because it mentions totp/oathtool. Install Node.js and restart the session." >&2
    exit 2 ;;
esac
exit 0
