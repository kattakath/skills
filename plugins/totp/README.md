# totp

Procedure and guardrails for **TOTP 2FA codes and other credentials kept in macOS Keychain**,
around the fleet `totp` and `secret` CLIs. Both live in kattakath/nix-config (the
keychain-secrets feature, flake attrs `packages.aarch64-darwin.totp` and `.secret`); this
plugin holds **no second implementation and no copy of their names**. The split mirrors
android-phone: CLI in Nix, procedure + guards here.

## What it ships

| Piece | Event | What it does |
|---|---|---|
| `skills/totp` | — | enroll a site (the human handles the seed), submit a code without printing it (`totp exec … -- <typer>`), and hand any credential to a program with `secret exec` |
| `scripts/totp-guard.js` via `guard-entry.sh` | `PreToolUse` (Bash) | denies the shapes that put a seed, code or credential value in the transcript (below); exit 2, reason on stderr |
| `scripts/path-check.sh` | `SessionStart` | silent when `totp` is on PATH; otherwise one message pointing at `activate` |

## One source: the contract

Every table the guard uses (reserved prefixes, fenced and print verbs, human-only and
destructive flags, internal verbs, the exec env name) comes from **`contract.json`**, which
nix-config renders from `cli-contract.nix` into the `secret` derivation.

- **Read from the store only:** the guard checks EVERY PATH entry for a `secret` whose
  realpath is under `/nix/store/`, and reads `<that store path>/share/keychain-secrets/contract.json`.
  A non-store `secret` anywhere on PATH, even ahead of the store one, is ignored: it can
  neither hide the fleet nor supply a contract. A mutable path (XDG) lost: it is
  agent-writable, and a present but permissive file would fail open.
- **Fleet: fails closed, on topic only.** With a store `secret` on PATH, a missing, non-JSON or
  `{}` contract, or one lacking a required key or holding an empty list, denies every command
  whose word is `secret`, `totp` or `oathtool`, with a message naming `activate`. Other
  commands never load it.
- **Off the fleet: stands down.** With no store `secret` on PATH there are no fleet seeds to
  protect, and a `secret`/`totp`/`oathtool` there is someone else's tool, so the guard allows
  it. That is Claude Code's documented default for a hook whose dependency is absent
  (code.claude.com/docs/en/hooks: a hook fails open unless `onFailure: "block"`), and how the
  official LSP plugins treat a missing language server.
- **No fallback constants.** Only those three trigger words are literal in the guard.
  Keeping a copy of the CLI's flags as a fallback lost: it is a second copy, and the guard
  already fails closed without the contract.
- **Drift check:** nix-config's `credential-guard-parity` reads this tree at the pin and
  compares `tests/fixtures/contract.json` with the rendered file (`jq -S`).

## What the guard blocks

| Rule | Blocks | Why |
|---|---|---|
| R1 | `totp` with a human-only flag (`totp.humanOnlyFlags`) or an internal verb (`totp.internalVerbs`) | prints a code, or puts the seed on the clipboard |
| R2 | `totp add` without its clipboard source, with a fed stdin, or after `pbcopy` on the same line | the agent would be supplying the seed itself |
| R3 | `secret <fencedVerbs>` on a literal `reservedPrefixes` service; `secret <printVerbs>` on anything; `secret bind` on `noExportPrefixes`; `security` naming a reserved item | one front door per credential. A service built at run time is left to the CLI fence, which refuses fenced verbs on reserved items for every caller |
| R4 | `oathtool` except `--help`/`--version` | its key is an argument or a stdin pipe |
| R5 | **binding-keyed:** every name bound by `totp exec` or `secret exec NAME=svc`, and any name assigned from one, is denied to printers whose output reaches the screen (directly or only through text filters), `printenv NAME`, a herestring into a filter, env dumps, and (inside `totp exec`) inline interpreter bodies | the measured `secret exec PW=… -- sh -c 'echo $PW'` pass |

- **Use passes, printing does not.** A printer piped into a consumer (`gh secret set`,
  `pbcopy`, `gpg`, `ssh`), written to a file, or inside `$(…)` / `<(…)` is use. Measured on
  2026-12-08 over 2,399 distinct agent commands with `secret`/`totp`/`oathtool` in command
  position from local transcripts: the first binding rule denied **86**; following pipes,
  substitutions and `${N:+x}` brought that to 22, and leaving run-time service names to the
  CLI fence brought it to **8 of 2,402 (0.3%)**: 4 print a value through filters only, 2 run
  raw `oathtool`, 2 run `secret reveal`.
- **Command-position aware.** A commit message, grep pattern, single-quoted mention or
  `cat > f <<EOF` body passes. It looks through wrappers (`sudo`, `env`, `timeout`, `nice`,
  `nohup`, `command`, `exec`, `xargs`, `time`), shell keywords, `$(…)`/backticks/`<(…)`,
  `sh|bash|zsh -c`, `eval`, heredocs fed to a shell, `nix shell|develop -c`, `nix run …oath…`,
  `nix-shell --run`, and the CMD after `--`.
- **Red-team table:** `tests/fixtures/red-team-cases.tsv` holds the 33 commands from the
  2026-12-08 hardening study verbatim. 1.0.0 denied 8 of them; 1.1.0 denies the 23 marked
  `guard`, and the other 10 name the layer that owns them (the CLI fence, the ask/deny floor,
  or a declared gap).

## Decisions it follows

| ID | Decision | Here |
|---|---|---|
| D1 | MCP shell tools bypass the Bash matcher: **accepted risk** | listed in known gaps; no matcher added |
| D4 | destructive verbs on fenced seeds (`totp rm --yes`, `totp add --force` over an existing seed, `secret rm totp:*`) are **currently ungated by Claude Code rules**: a declared residual, by the operator's choice when scoping nix-config Phase 2 | listed in known gaps; the skill says "only on the user's explicit say-so" |
| D6 | recovery codes are human-only | the skill keeps the agent away from them |

## Rejected alternatives

| Option | Why it lost |
|---|---|
| `permissions.deny` rules shipped by the plugin | the plugin layout has no permissions field (plugins-reference, read 2026-12-08), and a prefix rule cannot express these checks |
| `"onFailure": "block"` (superhook's choice) | blocks EVERY Bash call when the guard cannot start |
| An MCP server that types codes | the code would travel as a tool parameter or result |
| Denying inline interpreters under `secret exec` too | 17 of 2,399 measured commands are legitimate inline API calls there; interpreters stay a declared residual outside `totp exec` |
| Denying every printer of a bound name | 86 measured denies, most of them `printf %s "$V" \| consumer`, the sanctioned way to feed stdin |
| `claude plugin eval` suite | the rules are deterministic, so case tables prove them exactly |

## Known gaps (declared, not closed)

- **MCP shell tools (D1):** desktop-commander `start_process`, macos-automator
  `execute_script`, page-tools `evaluate_script` / `run_code_unsafe` / network bodies. The
  hook matcher is Bash only.
- **Destructive verbs on fenced seeds (D4):** `totp rm --yes`, `totp add --force` over an
  existing seed (replaces silently) and `secret rm totp:*` are ungated by Claude Code rules
  (operator's choice); the skill is the only friction.
- **Interpreters and scripts:** `python -c` / `node -e` under `secret exec`, and any script
  run by path.
- **Indirection on unfenced items** (a service name held in a variable), `echo "$(printf %s
  "$V")"` (a substitution whose output its caller prints), a value written to a file and read
  back, and consumers that echo their input (`xargs echo`).
- **Contract shape:** the agent's `totp add` key source is derived as the `add` flags minus
  the human-only and destructive ones, so a new `add` flag in the contract widens it.
- **Reads the floor owns:** `pbpaste`, `osascript … the clipboard`, `ps -E` (ask rules in
  nix-config, Phase 2).
- **Browser reads after a paste:** snapshots, screenshots, page text.

## Install

```
/plugin install totp --marketplace kattakath/skills
```

On the fleet, enable it declaratively instead: add `"totp@kattakath"` to `operatorIds`
(macOS-only list) in nix-config's `modules/home/claude-plugins.nix`, then run `activate`.

## Requirements

- `secret` from nix-config with `share/keychain-secrets/contract.json` (nix-config bf18f928 or
  later), and `totp` on PATH. On the fleet, without the contract, credential commands are
  denied.
- Node.js on PATH; without it `guard-entry.sh` fails closed on the fleet only, on commands
  mentioning totp or oathtool.
- **Built for the fleet.** Off it (no nix-config `secret` in `/nix/store` on PATH) the plugin
  does nothing useful: the skill's CLI is missing, the SessionStart hook says so once, and the
  guard stands down, so an unrelated tool named `secret` is never blocked.

## Tests

`bash plugins/totp/tests/run.sh` (needs `nix`): the rule table (deny, allow and
mention-as-data rows per rule), 12 fleet/off-fleet cases against real `nix store add-path`
fixtures (fleet: `{}`, non-JSON, a missing key, an empty list, no file, a planted non-store
`secret` ahead of the store one; off-fleet: only a non-store `secret`, no `secret`), the 33-row
red-team table, every guard-owned red-team row again with a planted `secret` ahead, and the
two sh entries (no-node: blocks on the fleet, passes off it).
