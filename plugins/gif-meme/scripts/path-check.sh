#!/bin/sh
# SessionStart: say so, once, when the `media-gif` CLI is not on PATH. Silent when it is.
#
# POSIX sh with builtins only (`command -v`, `printf`), like totp's path-check.sh, so it runs
# even when node is missing. Always exits 0: a failing SessionStart hook shows as a hook error,
# not as this message. Only `command -v`: a SessionStart hook runs on every session.
command -v media-gif >/dev/null 2>&1 && exit 0

printf '%s\n' '{"systemMessage":"gif-meme plugin: the `media-gif` CLI is not on PATH, so videos cannot be encoded to GIF. It ships from the kattakath/nix-config media-cli capsule (modules/features/media-cli/packages/media-gif.nix, local.mediaCli.enable); run `activate` on a fleet Mac.","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"The `media-gif` CLI is NOT on PATH. Do not rebuild or imitate it by hand; it ships from the kattakath/nix-config media-cli capsule (modules/features/media-cli/packages/media-gif.nix, local.mediaCli.enable). Tell the user to run `activate`."}}'
exit 0
