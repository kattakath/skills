# totp

Procedure and guardrails for **TOTP 2FA codes kept in macOS Keychain**, around the fleet
`totp` CLI. The CLI lives in kattakath/nix-config
(`modules/features/keychain-secrets/packages/totp.nix`, flake attr
`packages.aarch64-darwin.totp`); this plugin holds **no second implementation**. The split
mirrors android-phone: CLI in Nix, procedure + guards here.

## What it ships

| Piece | Event | What it does |
|---|---|---|
| `skills/totp` | — | enroll a site (human copies the key → `totp add --from-clipboard` → Passwords.app → compare codes) and submit a code without printing it (`totp exec … -- <typer>`) |
| `scripts/totp-guard.js` via `guard-entry.sh` | `PreToolUse` (Bash) | blocks five shapes that put a seed or code in the transcript (below); exit 2, reason on stderr |
| `scripts/path-check.sh` | `SessionStart` | silent when `totp` is on PATH; otherwise one message pointing at `activate` |

## What the guard blocks

| Rule | Blocks | Why |
|---|---|---|
| R1 | `totp code … --print` | the code lands on stdout, so in the transcript |
| R2 | `totp add` without `--from-clipboard`, or with a piped/redirected/heredoc stdin | the agent has no TTY for the hidden prompt; stdin and argv put the seed in the command |
| R3 | `secret <sub> … totp:*` for every `<sub>` but `ls`/`list`/`fp` | one front door: copy/exec/bind/reveal expose the seed, set/adopt/rm skip `totp`'s validation |
| R4 | `oathtool` with anything but `--help`/`--version` | its key is an argument or a stdin pipe |
| R5 | `echo`/`printf`/`print` of `$TOTP`, `printenv TOTP`, bare `env`/`printenv`/`export -p`/`set`/`declare -p` inside `totp exec` | prints the live code |

- **Command-position aware.** A commit message, grep pattern, single-quoted `'$TOTP'` or
  `cat > f <<EOF` body that only mentions a shape passes. It looks through
  `sudo`/`env`/`timeout`/`nice`/`nohup`/`command`/`exec`/`xargs`/`time`, shell keywords
  (`if !`, `do`, `{`), `$(…)` and backticks (quoted or not), `sh|bash|zsh -c '…'`, `eval`, a
  heredoc fed to a shell, `nix shell|develop -c`, `nix run …oath…`, `nix-shell --run`, and the
  CMD after `--` in `totp exec` and `secret exec`. Anything else it cannot parse as a command
  (e.g. `python -c`, `node -e`) is a known gap.
- **Deny, not advice.** Every blocked shape is a secret egress the fleet's written policy
  already forbids (redact secret values; `secret reveal` and Keychain `-w` are in the fleet
  `permissions.deny`), and none has a legitimate agent use the CLI does not cover. Contrast
  tool-habits' in-place-edit rule, which advises because it would hit 8.5% of Bash calls.
- **Fails closed on topic only.** Without node, `guard-entry.sh` blocks any Bash command that
  mentions totp/TOTP/oathtool and passes the rest; an internal guard error does the same.

## Rejected alternatives

| Option | Why it lost |
|---|---|
| `permissions.deny` rules shipped by the plugin | the plugin layout and manifest have no permissions field (code.claude.com/docs/en/plugins-reference, read 2026-12-08), and a prefix rule cannot express "`--print` anywhere", "no `--from-clipboard`" or "`$TOTP` inside `sh -c`" |
| `"onFailure": "block"` (superhook's choice) | blocks EVERY Bash call when the guard cannot start; right for a repo-wide gate, too wide for one CLI |
| An MCP server that types codes | the code would travel as a tool parameter or result, which is the transcript |
| Re-implementing TOTP here (`oathtool` + `secret`) | a second implementation of the nix-config CLI; one source |
| Advisory (exit 0 + context) instead of deny | the advice arrives after the code or seed is already printed |
| `claude plugin eval` suite (kattakath-workspace has one) | the rules are deterministic, so a case table proves them exactly; an eval measures model behaviour and needs a live model per run |

## Known gaps (a Bash hook cannot see these)

- **Browser and device reads:** a `browser_snapshot`, screenshot or `get_page_text` of a setup-key
  page, or of a filled code field. The skill says when not to read the page.
- **`pbpaste` after `totp code`:** blocking `pbpaste` everywhere would be too broad.
- **Scripts run by path** (`./x.sh`) are not opened; neither are MCP tool calls.

## Install

```
/plugin install totp --marketplace kattakath/skills
```

On the fleet, enable it declaratively instead: add `"totp@kattakath"` to `operatorIds`
(macOS-only list) in nix-config's `modules/home/claude-plugins.nix`, then run `activate`.

## Requirements

- The `totp` CLI on PATH (fleet Mac, `activate`). The SessionStart hook says when it is missing.
- Node.js on PATH for the guard; without it the sh entry fails closed on totp commands.

## Tests

`bash plugins/totp/tests/run.sh`: the guard case table through the real hook entry (each rule
has deny, allow and mention-as-data rows), plus the two sh entries with PATH stubbed.
