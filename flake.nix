# kattakath/skills on the fleet's shared repo shape (github:ismailkattakath/repo-kit).
#
#   nix develop           → git (the marketplace's own checks run through npx/python3; CLAUDE.md
#                           § Validating before you push)
#   nix fmt               → treefmt (nixfmt) over this flake only — never plugins/**
#   nix flake check       → treefmt + toolchain-complete + the generated-file drift checks
#   nix run .#write-files → regenerate LICENSE, .envrc, .editorconfig, devcontainer.json,
#                           .github/dependabot.yml
#
# A lean flake on purpose: its only job is the generated files. The plugins' `.nix` assets are
# TEMPLATES (validate.yml parses them, it cannot evaluate them), so the formatter must not
# touch them — and anything under plugins/ ships to every install through `stable`.
{
  description = "kattakath/skills — the kattakath Claude Code plugin marketplace";

  inputs = {
    repo-kit.url = "github:ismailkattakath/repo-kit";
    nixpkgs.follows = "repo-kit/nixpkgs";
    flake-parts.follows = "repo-kit/flake-parts";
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
        { pkgs, ... }:
        {
          repoKit = {
            devPackages = [ pkgs.git ];
            requiredBins = [ "git" ];
          };

          treefmt.settings.global.excludes = [ "plugins/**" ];
        };
    };
}
