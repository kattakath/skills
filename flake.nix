# kattakath/skills on the fleet's shared repo shape (github:ismailkattakath/repo-kit).
#
#   nix develop           → git (the marketplace's own checks run through npx/python3; CLAUDE.md
#                           § Validating before you push)
#   nix fmt               → treefmt (nixfmt) over this flake only — never plugins/**
#   nix flake check       → treefmt + toolchain-complete + the generated-file drift checks
#                           + plugin-lib's plugin-shape / plugin-deps + plugin-lib-parity
#   nix run .#plugin-checks -- version-bump --root . <BASE_REF> → plugin-lib's bump gate
#   nix run .#write-files → regenerate LICENSE, .envrc, .editorconfig, devcontainer.json,
#                           .github/dependabot.yml
#   nix run .#sync-plugin-lib → copy the files vendored from kattakath/plugin-lib (VENDORED
#                           below) into each plugin and bump each changed plugin's patch version
#
# A lean flake on purpose: its jobs are the generated files and the plugin-lib vendoring. The
# plugins' `.nix` assets are TEMPLATES (validate.yml parses them, it cannot evaluate them), so
# the formatter must not touch them — and anything under plugins/ ships to every install
# through `stable`.
{
  description = "kattakath/skills — the kattakath Claude Code plugin marketplace";

  inputs = {
    repo-kit.url = "github:ismailkattakath/repo-kit";
    nixpkgs.follows = "repo-kit/nixpkgs";
    flake-parts.follows = "repo-kit/flake-parts";
    # Shared code a plugin cannot import from a sibling (each installs as its own subtree), so
    # it ships vendored. Unpinned on purpose: update-flake-lock moves it weekly, and its
    # pre-land-run re-syncs the copies (or refuses a parser change; see sync-plugin-lib).
    plugin-lib = {
      url = "github:kattakath/plugin-lib";
      inputs.repo-kit.follows = "repo-kit";
    };
  };

  outputs =
    inputs@{ flake-parts, repo-kit, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [ repo-kit.flakeModules.default ];

      repoKit = {
        name = "skills";
        license = {
          spdx = "MIT";
          year = "2026";
          holder = "Ismail Kattakath";
        };
        # .claude/settings.json: no AI attribution on commits or PRs (fleet audit A1).
        claude.enable = true;
        # .github/dependabot.yml, generated: GitHub Actions only, weekly, one group, 7-day
        # cooldown. Every action here is SHA-pinned (a `# vX` comment for readability, the
        # `uses:` line takes the SHA), including anthropics/claude-plugins-community's
        # validate-plugins action, whose own RELEASING.md requires a commit pin: a mutable ref
        # would let anyone who can push to that repo run code in this repo's CI. Left alone,
        # pins rot silently; Dependabot bumps them and its PR goes through `validate` and the
        # ruleset before it merges.
        dependabot.enable = true;
        # The root package-lock.json (dev-only: the hook type-check's TypeScript and agent-sdk
        # types). Weekly, one grouped PR; repo-kit adds the 7-day cooldown to every entry.
        dependabot.updates = [
          {
            package-ecosystem = "npm";
            directory = "/";
            schedule.interval = "weekly";
            groups.npm.patterns = [ "*" ];
            # TypeScript 7 is native: its compiler arrives as an optionalDependency
            # (@typescript/typescript-<platform>), and the type-check's `npm ci --omit=optional`
            # drops it, so tsc 7 cannot resolve (#204 failed this way). --omit=optional stays:
            # it keeps out the agent SDK's ~290 MB native CLI binaries. Majors of typescript are
            # a deliberate change of their own (validate.yml, "Hook scripts type-check").
            ignore = [
              {
                dependency-name = "typescript";
                update-types = [ "version-update:semver-major" ];
              }
              # markdownlint-cli2 follows nixpkgs, not npm: house-style's Doc gate runs the
              # nixpkgs build on the operator's machine and CI runs this devDependency, so both
              # must be one version (nix-config's checks.markdownlint-cli2-parity fails
              # otherwise). Dependabot moved it to 0.25.0 ahead of nixpkgs' 0.24.2 (5edacc3).
              # Bump it by hand when nixpkgs ships the new version.
              { dependency-name = "markdownlint-cli2"; }
            ];
          }
        ];
      };

      perSystem =
        {
          pkgs,
          lib,
          inputs',
          ...
        }:
        let
          # VENDORED: plugin → the plugin-lib files it carries, at the same relative path
          # (settings-doc.js requires ../lib/config.js, so the layout is part of the interface).
          js3 = [
            "lib/config.js"
            "scripts/shell-split.js"
            "scripts/settings-doc.js"
          ];
          VENDORED = {
            opera-bookmarks = js3;
            opera-pinboards = js3;
            torrent-ops = js3;
            apify-harness = [ "hooks/shellseg.py" ];
            scrape-harness = [ "hooks/shellseg.py" ];
          };
          # A change to a parser is a guard change: the unattended weekly bump refuses it.
          parsers = [
            "hooks/shellseg.py"
            "scripts/shell-split.js"
          ];
          pairs = lib.concatLists (
            lib.mapAttrsToList (
              p:
              map (f: {
                inherit p f;
              })
            ) VENDORED
          );
          pluginLib = inputs'.plugin-lib.packages.default;
          pluginChecks = inputs.plugin-lib.lib.pluginChecks {
            inherit pkgs;
            root = ./.;
          };
          vendoredSrc = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions (map (x: ./. + "/plugins/${x.p}/${x.f}") pairs);
          };
        in
        {
          repoKit = {
            devPackages = [ pkgs.git ];
            requiredBins = [ "git" ];
          };

          treefmt.settings.global.excludes = [ "plugins/**" ];

          # The marketplace checks `claude plugin validate` does not know live in plugin-lib (their
          # one home since #131): shape (agent descriptions, requires-fleet, hook matchers) and
          # deps (every dependency range met in this tree) run here as flake checks; version-bump
          # needs git history, so CI runs it through packages.plugin-checks below.
          checks.plugin-shape = pluginChecks.plugin-shape;
          checks.plugin-deps = pluginChecks.plugin-deps;
          # `nix run .#plugin-checks -- <shape|deps|version-bump> --root . [BASE_REF]`, at the rev
          # flake.lock pins (the one pin; the weekly lock bump moves it).
          packages.plugin-checks = inputs'.plugin-lib.packages.plugin-checks;

          # Every vendored copy equals plugin-lib's file at the locked rev; every drift is listed.
          checks.plugin-lib-parity = pkgs.runCommand "plugin-lib-parity" { } ''
            fail=0
            ${lib.concatMapStrings (x: ''
              if ! cmp -s ${vendoredSrc}/plugins/${x.p}/${x.f} ${pluginLib}/${x.f}; then
                echo "plugin-lib drift: plugins/${x.p}/${x.f} — run: nix run .#sync-plugin-lib" >&2
                fail=1
              fi
            '') pairs}
            [ "$fail" = 0 ] || exit 1
            echo "plugin-lib-parity: ${toString (builtins.length pairs)} vendored file(s) equal"
            touch $out
          '';

          # Run from the repo root. Copies each drifted file and bumps each changed plugin's patch
          # version once (a re-run with nothing drifted changes nothing). --unattended (the weekly
          # update-flake-lock pre-land-run) refuses, before writing anything, when a parser file
          # would change: a guard change goes to a human, never self-lands.
          apps.sync-plugin-lib = {
            type = "app";
            meta.description = "Sync the files vendored from kattakath/plugin-lib";
            program = lib.getExe (
              pkgs.writeShellApplication {
                name = "sync-plugin-lib";
                runtimeInputs = [
                  pkgs.coreutils
                  pkgs.diffutils
                  pkgs.gnused
                  pkgs.gnugrep
                ];
                text = ''
                  unattended=0
                  case "''${1:-}" in
                    "") ;;
                    --unattended) unattended=1 ;;
                    *) echo "usage: sync-plugin-lib [--unattended]" >&2; exit 64 ;;
                  esac
                  [ -f .claude-plugin/marketplace.json ] && [ -d plugins ] \
                    || { echo "sync-plugin-lib: run from the kattakath/skills root" >&2; exit 1; }
                  src=${pluginLib}
                  pairs=(${lib.concatMapStringsSep " " (x: "${x.p}:${x.f}") pairs})
                  parsers=" ${lib.concatStringsSep " " parsers} "
                  drift=()
                  for pf in "''${pairs[@]}"; do
                    p=''${pf%%:*} f=''${pf#*:}
                    cmp -s "$src/$f" "plugins/$p/$f" || drift+=("$pf")
                  done
                  if [ "''${#drift[@]}" = 0 ]; then echo "sync-plugin-lib: in sync, nothing to do"; exit 0; fi
                  if [ "$unattended" = 1 ]; then
                    held=()
                    for pf in "''${drift[@]}"; do
                      case "$parsers" in *" ''${pf#*:} "*) held+=("plugins/''${pf%%:*}/''${pf#*:}") ;; esac
                    done
                    if [ "''${#held[@]}" -gt 0 ]; then
                      echo "parser change in plugin-lib: needs human review (''${held[*]})." >&2
                      echo "Nothing was written. Review the plugin-lib diff, then on this branch run: nix run .#sync-plugin-lib" >&2
                      exit 1
                    fi
                  fi
                  re='^  "version": "([0-9]+)\.([0-9]+)\.([0-9]+)",$'
                  # Every manifest to bump is checked before the first write, so a bad one can
                  # never leave a file synced without its bump.
                  for pf in "''${drift[@]}"; do
                    pj=plugins/''${pf%%:*}/.claude-plugin/plugin.json
                    [ "$(grep -cE "$re" "$pj")" = 1 ] \
                      || { echo "sync-plugin-lib: $pj has no single top-level \"version\" line; nothing written" >&2; exit 1; }
                  done
                  bumped=" "
                  for pf in "''${drift[@]}"; do
                    p=''${pf%%:*} f=''${pf#*:}
                    install -m 0644 "$src/$f" "plugins/$p/$f"
                    echo "synced plugins/$p/$f"
                    case "$bumped" in *" $p "*) continue ;; esac
                    pj=plugins/$p/.claude-plugin/plugin.json
                    old=$(sed -nE "s/$re/\1.\2.\3/p" "$pj")
                    new=''${old%.*}.$((''${old##*.} + 1))
                    sed -E -i "s/$re/  \"version\": \"$new\",/" "$pj"
                    echo "bumped $p $old -> $new"
                    bumped="$bumped$p "
                  done
                '';
              }
            );
          };
        };
    };
}
