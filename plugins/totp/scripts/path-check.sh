#!/bin/sh
# SessionStart: say so, once, when the `totp` CLI is not on PATH. Silent when it is.
#
# POSIX sh with builtins only (`command -v`, `printf`), like superhook's node-check.sh, so it
# runs even when node is missing. Always exits 0: a failing SessionStart hook shows as a hook
# error, not as this message.
#
# Only `command -v`, never `totp doctor`: doctor touches the Keychain, and a SessionStart hook
# runs on every session. The skill runs doctor when TOTP work actually starts.
command -v totp >/dev/null 2>&1 && exit 0

printf '%s\n' '{"systemMessage":"totp plugin: the `totp` CLI is not on PATH, so 2FA codes cannot be enrolled or generated. It ships from kattakath/nix-config (flake attr packages.aarch64-darwin.totp, keychain-secrets feature); run `activate` on a fleet Mac.","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"The `totp` CLI is NOT on PATH. Do not reimplement it with oathtool, secret or security. On a fleet Mac the totp-guard hook blocks those routes; off the fleet this plugin does not apply. Tell the user to run `activate` (kattakath/nix-config, packages.aarch64-darwin.totp)."}}'
exit 0
