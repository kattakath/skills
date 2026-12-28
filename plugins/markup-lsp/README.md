# markup-lsp

A Claude Code **LSP plugin** for config and markup files. It registers seven language
servers, so Claude Code gets diagnostics after an edit plus hover, go-to-definition and
find-references through its built-in LSP tool.

| Language | Server |
|---|---|
| YAML | [yaml-language-server](https://github.com/redhat-developer/yaml-language-server) |
| TOML | [taplo](https://github.com/tamasfe/taplo) |
| JSON, HTML, CSS | [vscode-langservers-extracted](https://github.com/hrsh7th/vscode-langservers-extracted) |
| XML | [lemminx](https://github.com/eclipse/lemminx) |
| Markdown | [marksman](https://github.com/artempyanykh/marksman) |

Which file extensions go to which server, and the exact command lines, live only in
[`.lsp.json`](.lsp.json).

The plugin ships **no hooks, no scripts and no MCP servers**, and it installs nothing.
Nix and shell files have their own plugins here: [nixd](../nixd) and
[bash-language-server](../bash-language-server). No extension is claimed twice; the tests
check that across the whole marketplace.

## Requirements

The seven commands must be on `PATH` when Claude Code starts. Without them the config still
loads, but those servers cannot start.

| Files | Role |
|---|---|
| `.lsp.json` | What Claude Code reads: extensions, commands and arguments. |
| `servers.nix` | The nixpkgs packages that provide those commands, as `{ pkgs }: [ … ]`. |
| `flake.nix` | Builds that list (`packages.default`) and checks it against `.lsp.json`. |

Pick one way to get the binaries:

| Way | Command or setting | Notes |
|---|---|---|
| Home Manager / nix-darwin | `home.packages = import "${src}/plugins/markup-lsp/servers.nix" { inherit pkgs; };` | Declarative, on your own nixpkgs pin. `src` is this repo as a non-flake input. |
| Nix profile | `nix profile install 'github:kattakath/skills?dir=plugins/markup-lsp'` | Imperative; uses this flake's pin. |
| One session | `nix shell 'github:kattakath/skills?dir=plugins/markup-lsp' -c claude` | Nothing persists. |

Then install the plugin:

```
/plugin install markup-lsp@kattakath
```

## Cache, measured

On aarch64-darwin with nixpkgs `e713fda5` (2026-12-09, nix-config's pin after its #1146), a
first install **compiles nothing**: `tests/run.sh --cache` printed "nothing to compile; every
server substitutes from cache", and all 7 servers answered `initialize`. Only the `buildEnv`
symlink tree is built locally. The download size was last measured at `d5cc6833`
(2026-11-28): an empty store fetched 68 paths (148.7 MiB) in about **42 s**; not re-measured
for `e713fda5`.

- **marksman needs no override here.** Stock `marksman` and its `dotnet-runtime-9.0.22` are
  both on cache.nixos.org.
- Overriding `dotnetCorePackages.runtime_9_0` to `runtime_9_0-bin` **makes things worse**.
  It changes marksman's hash, so marksman rebuilds from source (dotnet-sdk, NuGet restore,
  xunit).
- That verdict holds for this pin only. If a later pin's darwin `dotnet-runtime` stops being
  cached, the override becomes the better trade: a short marksman build beats a long .NET
  source compile. The gate below is how you find out.
- `tests/run.sh --cache` is the gate. It fails when a dry-run on the current system would
  build anything except the `buildEnv`. A negative run with that override in place lists the
  marksman build, so the gate is not vacuous.

CI runs on Linux only, so the darwin numbers come from a local run. Rerun the gate on a Mac
after a pin bump.

## Bumping the nixpkgs pin (a draft PR CI opens)

The cache verdict above holds only for the rev `flake.lock` pins, and that pin follows
nix-config's. The daily `markup-lsp-pin` workflow runs `tests/lock-parity.py` against
nix-config's `main` (exit codes and cases in `tests/lock-parity-cases.sh`):

- **the pins differ:** it relocks `flake.lock` to nix-config's exact nixpkgs URL, bumps this
  plugin's PATCH version (so the `Plugin version bumped` gate passes), and opens **one
  draft PR** from `bot/markup-lsp-pin`, assigned to the operator. The assignee comes from
  the org variable `OPERATOR_ID` (an immutable numeric id, resolved to a login at run time;
  only a `User` is assigned). It re-pushes that branch only when nix-config's rev moves
  again, so a waiting PR costs no daily CI.
- **the pins match:** it closes a stale bump PR, if one is open.
- **the check itself breaks:** the run **fails**.

The PR uses the CI App token, not `GITHUB_TOKEN`, because a `GITHUB_TOKEN` PR starts no
workflow runs and its `gate` would never report.

**Why draft — the human step:** the darwin half of the cache gate runs only on a Mac, and
CI is Linux. Nothing arms this PR for auto-merge (a draft is skipped, and `auto-merge.yml`
arms only the operator's own PRs, never an App's), so nothing lands unchecked:

```bash
gh pr checkout <n>
bash plugins/markup-lsp/tests/run.sh --cache   # must print "nothing to compile" on aarch64-darwin
```

Then update the rev and numbers in § Cache if they moved, push, and mark the PR ready.
Then merge it (`gh pr merge --squash <n>`) once `gate` is green; nothing merges it for you.

What it beat:

| Option | Why it lost |
|---|---|
| An issue (the fleet's issue-keeper), bump by hand | Left a mechanical relock and version bump to a human (fleet audit L10, detected-drift-manual-fix). |
| `DeterminateSystems/update-flake-lock` | It runs `nix flake update`, which moves the pin to whatever FlakeHub serves now, not to nix-config's rev. Its PR is lock-only (fails the version gate) and its caller arms it, so it would merge before the Mac check. |
| Dependabot `nix` | It doesn't update tarball or FlakeHub URLs, and this pin is a FlakeHub tarball, matching nix-config. |
| `repository_dispatch` from nix-config's bump | It needs a token that writes here from nix-config, and couples nix-config's lock bump to one plugin. |

## Tests

```bash
bash plugins/markup-lsp/tests/run.sh          # static checks, nix flake check, build, LSP smoke
bash plugins/markup-lsp/tests/run.sh --cache  # also the cache gate
```

- **static**: every server has a command and extensions, and no extension is claimed twice
  anywhere in the marketplace.
- **`checks.commands`**: every `command` in `.lsp.json` is an executable in the built
  `bin/`. Package names don't match commands (`vscode-langservers-extracted` ships three
  servers), so the check reads the built output, not the package list.
- **LSP smoke**: each server starts the way Claude Code starts it and must answer
  `initialize` with `capabilities`.

## Why no auto-install hook, and why not adopt a community plugin

Same stance as [nixd](../nixd): installing binaries is your Nix config's job, not a
`SessionStart` hook's.

On 2026-11-28 a GitHub code search on `filename:.lsp.json` found 11–33 hits per server. The
top hits were inspected, alongside the known marketplaces:

| Candidate | Covers | Binaries | Licence | Why not |
|---|---|---|---|---|
| rldyourmnd/rldyour-claudecode (one plugin) | 6 of 7, no XML | PATH | AGPL-3.0 | Copyleft can't sit in this MIT tree. One bundle of 15 servers. |
| zircote/{yaml,json,html-css,markdown}-lsp | 5 of 7, one repo each | PATH, empty hooks | MIT | No TOML or XML. Four repos to pin. 1–3 stars. |
| boostvolt/claude-code-lsps | YAML only, of these | `SessionStart` installs via brew/npm | MIT | The install hook is rejected here. |
| Piebald-AI/claude-code-lsps | HTML, CSS | PATH | none found | No licence, so it cannot be vendored. No JSON, YAML, TOML or XML. |
| scristobal/claude-plugins | YAML, TOML, XML, Markdown | PATH | none found | No licence. No JSON, HTML or CSS. |

Nothing covered all seven under a licence that allows reuse, and none ships a Nix package
list. Each `.lsp.json` entry is a plain fact about a server's documented CLI, written for
this plugin.
