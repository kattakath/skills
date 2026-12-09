#!/bin/sh
# SessionStart: say so, once, when the `android-phone` CLI is not on PATH. Silent when it is.
#
# POSIX sh with builtins only (`command -v`, `printf`), like totp's path-check.sh, so it runs
# even when node is missing. Always exits 0: a failing SessionStart hook shows as a hook error,
# not as this message. Only `command -v`: a SessionStart hook runs on every session.
command -v android-phone >/dev/null 2>&1 && exit 0

printf '%s\n' '{"systemMessage":"android-phone plugin: the `android-phone` CLI is not on PATH, so the android-phone skill cannot pair, connect or mirror a physical device (the android-emulator skill and the mobile-mcp server still work). It ships from kattakath/nix-config (packages/android-phone.nix); run `activate` on a fleet Mac.","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"The `android-phone` CLI is NOT on PATH. Do not rebuild or imitate it by hand; it ships from kattakath/nix-config (packages/android-phone.nix). Tell the user to run `activate`."}}'
exit 0
