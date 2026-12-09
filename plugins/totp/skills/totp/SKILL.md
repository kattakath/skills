---
name: totp
compatibility: "macOS. Requires the fleet `totp` and `secret` CLIs and the contract.json shipped with `secret` (kattakath/nix-config keychain-secrets)."
description: >-
  Enroll and use TOTP two-factor (2FA) codes from macOS Keychain with the fleet `totp` CLI
  (kattakath/nix-config, packages.aarch64-darwin.totp): add a site's authenticator setup key,
  mirror it into Passwords.app, and submit a 6-digit code without ever printing it. Also the
  rules for handing ANY Keychain credential to a program with `secret exec` without printing
  it. Use when the user says "set up 2FA", "enable two-factor", "add an authenticator", "save
  the setup key", "TOTP", "one-time code", "verification code", "authenticator code", "enter
  the 2FA code", "log in with 2FA", "copy my 2FA code", "put it in Passwords too", or a login
  flow stops at a "6-digit code from your authenticator app" prompt. Not for SMS or email
  codes, passkeys, or hardware keys.
---

# totp — 2FA codes from Keychain, never in the transcript

**Rule: the agent names a credential and never holds one.** `totp` is the only front door to a
TOTP seed and `secret` to every other Keychain item; neither hands the agent a value as text.
The plugin's `totp-guard` hook enforces the shapes that would break this (table at the end);
everything below is the path that passes it.

## The contract is the source of truth

The CLI's names, flags, reserved prefixes and clear times live in ONE file shipped with
`secret` (nix-config `cli-contract.nix`). Read it instead of trusting this page when they
might differ:

```sh
jq . "$(dirname "$(dirname "$(realpath "$(whence -p secret 2>/dev/null || command -v secret)")")")/share/keychain-secrets/contract.json"
```

- **On the fleet, no contract means no credential commands.** The guard reads it from that
  `/nix/store` path only, and denies every `secret`/`totp`/`oathtool` command when it is
  missing or incomplete. The fix is the user running `activate`, never a workaround.
- **Off the fleet** (no nix-config `secret` in `/nix/store`) this skill does not apply: the
  CLIs are absent, and the guard stands down.

## The CLI (no short flags)

| Command | Does | Agent use |
|---|---|---|
| `totp doctor` | one `ok`/`FAIL` line each: oathtool, `secret`, `pb-conceal`, the RFC 6238 T=59 vector, Keychain reachable; exit 0 / 1 | run first, once per task |
| `totp add <issuer> <account> --from-clipboard` | stores the setup key (base32 or `otpauth://totp/` URI, SHA1/6/30 only). It only reads the clipboard: the key **stays there** until something overwrites it. It no longer copies the seed back | the only allowed `add` form |
| `totp add … --force` | replaces an existing seed **silently** (no confirm; no ask rule either) | only on the user's explicit say-so |
| `totp add … --force --mirror` | re-stores the key and puts it on the clipboard, concealed, for Passwords.app | **human-only**: the guard blocks it |
| `totp code <issuer> <account> [--no-clip]` | current code to the clipboard (concealed, auto-cleared; seconds in `clipboardSeconds.totpCode`) | for a human, or a paste |
| `totp code … --print` | code on stdout | **human-only** |
| `totp exec <issuer> <account> -- CMD…` | runs CMD with the code in env `TOTP` (`totp.execEnv`); waits if <5 s left; the seed never reaches CMD | how an agent types a code |
| `totp ls` | `<issuer> <account>` per line, real names | safe |
| `totp rm <issuer> <account> --yes` | deletes the seed; **nothing asks first** (D4 residual) | only on the user's explicit say-so |

### Names

Type the real account (e.g. an email). totp stores it as `totp:<issuer>:<account>` with every
byte outside `[A-Za-z0-9.-]` written as `_XX` hex (`_` included), so `user@example.org` becomes
`totp:example.com:user_40example.org`; `totp ls` prints the real name. The live rule is
`totp.accountEncoding` and `totp.issuerPattern` in the contract. Issuer: the site's domain.

- **Exit codes:** 0 ok, 1 runtime failure, 64 usage. `add` exits 1 on an empty clipboard and
  on an existing item without `--force`.
- **Not on PATH?** It ships with the keychain-secrets feature in nix-config: the user runs
  `activate`. Never rebuild it from `oathtool`, `secret` or `security`.

## Enroll a site (the human handles the seed)

The setup key is the seed: whoever sees it can mint codes forever. A Bash hook cannot see a
browser snapshot or a screenshot, so this part is procedure, not enforcement.

1. **Agent:** drive the site to its "Set up authenticator app" page, then **stop reading the
   page**. No snapshot, screenshot or page-text read while a QR code or setup key is on
   screen: each one puts the seed in the transcript.
2. **Human:** click "can't scan? / enter key manually" and copy the key.
3. **Human, first:** Passwords.app → the site's entry → **Edit** → **Set Up Verification
   Code** → **Enter Setup Key** → paste (macOS 15 labels, from memory, not re-checked).
4. **Agent:** `totp add <issuer> <account> --from-clipboard`. Tell the human the setup key is
   **still on the clipboard** afterwards, so they can overwrite it.
   - **Mirroring an already-stored seed is NOT SUPPORTED** (no verb, none planned). Set up
     Passwords.app before the add, or the human re-supplies the key in their own terminal
     with `totp add <i> <a> --force --mirror`.
5. **Human confirms both agree, in their OWN terminal:** `totp code <issuer> <account> --print`
   must match Passwords.app for the same 30 s window. If not, the key was mistyped: the human
   re-copies it and the agent replaces it with `--force` only on their explicit say-so.
6. **Agent:** submit the site's confirmation code with the flow below.
7. **Human only (D6):** recovery codes. The agent never reads, stores or relays them.

## Submit a code (agent)

**Pick the row for the target. A code never goes into an MCP tool parameter** (`browser_type`,
`fill`, `mobile_type_keys`): every tool argument is in the transcript.

| Target | Command | Status |
|---|---|---|
| Android device or emulator | `totp exec <i> <a> -- sh -c 'adb shell input text "$TOTP"'` | **unverified** end to end |
| Own script / Playwright test | `totp exec <i> <a> -- ./submit-code.sh` (reads `$TOTP`) | env passing is the CLI's contract |
| macOS app with focus | `totp exec <i> <a> -- osascript -e 'tell application "System Events" to keystroke (system attribute "TOTP")'` | needs Accessibility; **unverified** |
| Browser via page-tools MCP | `totp code <i> <a>`, click the field, `press_key` `Meta+V`, submit in the same step | **unverified** |

- **Single quotes around the `sh -c` body are load-bearing:** unquoted, the OUTER shell
  expands `$TOTP` (unset) to nothing before `totp` runs.
- **Don't snapshot between paste and submit:** a snapshot reads input values.
- **Inside `totp exec`, no inline interpreter** (`python -c`, `node -e`, `awk`, `perl -e`)
  may read `$TOTP`, except an osascript body that only keystrokes it. Use a script by path.

## Hand any credential to a program (`secret exec`)

`secret exec NAME=<service> -- <program>` puts the value in `$NAME` for that program only.

- **Use is fine, printing is not.** `curl -H "Authorization: Bearer $NAME"`, a script by path,
  `printf %s "$NAME" | gh secret set X` or `| pbcopy`, or `$(…)` that consumes it: all pass.
- **Blocked:** `echo`/`printf`/`print` of `$NAME` (or anything assigned from it) whose output
  reaches the screen, directly or only through text filters (`base64`, `tr`, `grep`, `cat`…);
  `printenv NAME`; a herestring into a filter; env dumps (`env`, `printenv`, `export -p`,
  `set`, `declare -p`).
- **Reserved items have one door.** `secret` refuses fenced verbs on a reserved prefix for
  every caller (the CLI fence), and the guard denies the literal forms earlier with a clearer
  message.
- A bare `secret exec <service>` binds a name the guard cannot see, so there ANY `$VAR` counts
  as the credential.

## What the guard blocks (exit 2, reason on stderr)

| Rule | Blocks | Instead |
|---|---|---|
| R1 | a human-only flag (`--print`, `--mirror`) or an internal verb (`__…`) | clipboard, `totp exec`, or the human's terminal |
| R2 | `totp add` without the clipboard source, with a fed stdin, or after `pbcopy` on the same line | the human copies the key |
| R3 | `secret <fenced verb>` on a reserved-prefix service; `secret reveal`; `secret bind` on a no-export prefix; `security` on a reserved item | the matching `totp` verb |
| R4 | `oathtool` with anything but `--help`/`--version` | `totp code` / `totp exec` |
| R5 | printing or dumping a bound credential (see above) | pipe it into the program that uses it |
| — | any `secret`/`totp`/`oathtool` command when the contract is missing | the user runs `activate` |

A deny is final for that shape: **do not reword the command to get past it** (another
wrapper, a script file written just to run it, an MCP shell tool). Use the row's "Instead", or
ask the user.
