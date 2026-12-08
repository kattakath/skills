---
name: totp
description: >-
  Enroll and use TOTP two-factor (2FA) codes from macOS Keychain with the fleet `totp` CLI
  (kattakath/nix-config, packages.aarch64-darwin.totp): add a site's authenticator setup key,
  mirror it into Passwords.app, and submit a 6-digit code without ever printing it. Use when
  the user says "set up 2FA", "enable two-factor", "add an authenticator", "save the setup
  key", "TOTP", "one-time code", "verification code", "authenticator code", "enter the 2FA
  code", "log in with 2FA", "copy my 2FA code", "put it in Passwords too", or a login flow
  stops at a "6-digit code from your authenticator app" prompt. Not for SMS or email codes,
  passkeys, or hardware keys.
---

# totp — 2FA codes from Keychain, never in the transcript

**Rule: the `totp` CLI is the only front door to a TOTP seed, and the agent never sees a seed
or a code as text.** The plugin's `totp-guard` hook enforces the shapes that would break this
(table at the end); everything below is the path that passes it.

## The CLI (contract from kattakath/nix-config; no short flags)

| Command | Does | Agent use |
|---|---|---|
| `totp doctor` | one `ok`/`FAIL` line each: oathtool, `secret`, `pb-conceal`, the RFC 6238 T=59 vector, Keychain reachable; exit 0 ok / 1 broken | run first, once per task |
| `totp add <issuer> <account> --from-clipboard [--force]` | stores the setup key (base32 or `otpauth://totp/` URI, SHA1/6/30 only) as Keychain item `totp:<issuer>:<account>`; then puts the key back on the clipboard **concealed + auto-cleared** for Passwords.app | the only allowed `add` form |
| `totp code <issuer> <account> [--no-clip]` | current code to the clipboard (concealed, ~30 s auto-clear); stderr shows seconds left | for a human, or a paste |
| `totp exec <issuer> <account> -- CMD…` | runs CMD with the code in env `TOTP`; waits for the next period if <5 s left; the seed never reaches CMD | how an agent types a code |
| `totp ls` | `<issuer> <account>` per line | safe |
| `totp rm <issuer> <account> --yes` | deletes the item (`--yes` is required without a TTY) | only when asked |

- **Names:** issuer `[A-Za-z0-9._-]+` — use the site's domain (`github.com`). Account: no
  whitespace, `:` or `=` (use the login email or username).
- **Exit codes:** 0 ok, 1 runtime failure, 64 usage error. `add` exits 1 on an empty
  clipboard ("empty key; nothing stored") and on an existing item without `--force`.
- **`--from-clipboard` wins over stdin**, so it works under the Bash tool's non-TTY stdin.
- **Not on PATH?** It ships with the keychain-secrets feature in nix-config: tell the user to
  run `activate`. Do not rebuild it from `oathtool`, `secret` or `security` — the guard blocks
  those routes.

## Enroll a site (human copies the key, agent stores it)

The setup key is the seed: whoever sees it can mint codes forever. A Bash hook cannot see a
browser snapshot or a screenshot, so this part is procedure, not enforcement.

1. **Agent:** drive the site to its "Set up authenticator app" page, then **stop reading the
   page**. No `browser_snapshot`, `take_snapshot`, screenshot or `get_page_text` while a QR
   code or setup key is on screen: each one puts the seed in the transcript.
2. **Human:** click the site's "can't scan? / enter key manually" link and copy the key.
3. **Agent:** `totp add <issuer> <account> --from-clipboard`. The key is now in Keychain and
   back on the clipboard, concealed, until it auto-clears.
4. **Human, before it clears:** Passwords.app → the site's entry → **Edit** → **Set Up
   Verification Code** → **Enter Setup Key** → paste (macOS 15 Passwords.app labels, from
   memory, not re-checked here).
5. **Human confirms both agree, in their OWN terminal** (not the agent's Bash, where the
   guard blocks it): `totp code <issuer> <account> --print` must match the code Passwords.app
   shows for the same 30 s window. The agent's clipboard copy is concealed, so it cannot be
   compared by eye. If they differ, the key was mistyped or truncated: re-copy it and
   `totp add … --from-clipboard --force`.
6. **Agent:** submit the site's confirmation code with the flow below, then save the site's
   recovery codes the way the user chooses (not in this repo, not in the transcript).

## Submit a code (agent)

**Pick the row for the target. A code never goes into an MCP tool parameter** (`browser_type`,
`fill`, `mobile_type_keys`): every tool argument is in the transcript.

| Target | Command | Status |
|---|---|---|
| Android device or emulator | `totp exec <i> <a> -- sh -c 'adb shell input text "$TOTP"'` | adb `input text` is documented; the flow is **unverified** end to end |
| Own script / Playwright test | `totp exec <i> <a> -- ./submit-code.sh` (script reads `$TOTP` / `process.env.TOTP`) | env passing is the CLI's contract |
| macOS app with focus | `totp exec <i> <a> -- osascript -e 'tell application "System Events" to keystroke (system attribute "TOTP")'` | needs Accessibility; **unverified** |
| Browser via page-tools MCP | `totp code <i> <a>`, click the field, `press_key` `Meta+V`, submit in the same step | paste of the system clipboard into the attached Chrome is **unverified** |

- **Single quotes around the `sh -c` body are load-bearing.** In
  `totp exec i a -- adb shell input text "$TOTP"` the OUTER shell expands `$TOTP` (unset)
  to an empty string before `totp` runs, and nothing is typed.
- **Don't snapshot between paste and submit:** a page snapshot reads input values. After
  submit the code is used up, so a later snapshot is harmless.
- **Never** `echo`/`printf` `$TOTP`, `printenv TOTP`, or dump env inside `totp exec`; never
  `pbpaste` after `totp code` (the guard cannot see that one — it is on you).

## What the guard blocks (exit 2, reason on stderr)

| Rule | Blocks | Instead |
|---|---|---|
| R1 | `totp code … --print` | clipboard, or `totp exec` |
| R2 | `totp add` without `--from-clipboard`, or with stdin piped/redirected/heredoc | human copies key; `--from-clipboard` |
| R3 | `secret <anything but ls/fp> … totp:*` | the matching `totp` subcommand |
| R4 | `oathtool` with anything but `--help`/`--version` | `totp code` / `totp exec` |
| R5 | `echo`/`printf`/`print` of `$TOTP`, `printenv TOTP`, bare env dumps inside `totp exec` | pass `$TOTP` straight to the typer |

A deny is final for that shape: **do not reword the command to get past it** (another
wrapper, a script file written just to run it). Use the row's "Instead", or ask the user.
