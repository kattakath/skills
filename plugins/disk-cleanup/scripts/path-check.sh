#!/bin/sh
# SessionStart: say so, once, when the `disk-report` CLI is not on PATH. Silent when it is.
#
# POSIX sh with builtins only (`command -v`, `printf`), like totp's path-check.sh, so it runs
# even when node is missing. Always exits 0: a failing SessionStart hook shows as a hook error,
# not as this message. Only `command -v`: a SessionStart hook runs on every session.
command -v disk-report >/dev/null 2>&1 && exit 0

printf '%s\n' '{"systemMessage":"disk-cleanup plugin: the `disk-report` CLI is not on PATH, so the cleanup plan cannot be measured. It ships from kattakath/nix-config (packages/disk-report.py); run `activate` on a fleet Mac.","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"The `disk-report` CLI is NOT on PATH. Do not rebuild or imitate it by hand; it ships from kattakath/nix-config (packages/disk-report.py). Tell the user to run `activate`."}}'
exit 0
