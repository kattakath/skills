#!/usr/bin/env node
// @ts-check
/**
 * PostToolUse home-path lint (Write|Edit), .nix only.
 *
 * Enforces the runtime-path direction of the "Paths — two axes" convention
 * (CLAUDE.md § Conventions): a *runtime* path must be $HOME/XDG-relative, never a
 * hardcoded per-user home dir. So a `.nix` VALUE line containing `/Users/<name>`
 * or `/home/<name>` is flagged for reconsideration (use $HOME / XDG /
 * config.home.homeDirectory instead) — except the one line that DECLARES a
 * home, `users.users.<name>.home = "/Users/<name>";`, where the literal is
 * required (see HOME_DECLARATION_BEFORE below).
 *
 * Gate half: nix-config's ast-grep/rules/nix-hardcoded-home-path.yml carries the
 * same regex and runs in CI on every commit, not just on Claude's own writes. The
 * regex MUST stay in sync — change one, change the other. Last synced 2026-11-07
 * (the rule's leading `(^|[^a-zA-Z])` guard; see HOME_PATH). Exempt user names are
 * NOT in this file: they arrive from the host (NIX_HOME_PATH_EXEMPT_USERS, below).
 *
 * Deliberately NOT flagged (the other axis): Nix SOURCE path literals like
 * `../../claude/CLAUDE.md` — those are eval-relative to the .nix file, copied to
 * /nix/store, and MUST be repo-relative. This lint only ever sees absolute
 * /Users//home/ strings, which are never source literals, so that axis is safe.
 *
 * Advisory, not a hard gate: comment lines are ignored, and a hardcoded home
 * path can rarely be intentional — so it surfaces the finding to Claude to
 * reconsider, without reverting the write. Channel: exit 0 with stdout JSON
 * `hookSpecificOutput.additionalContext`, the documented PostToolUse way to add
 * context next to the tool result (https://code.claude.com/docs/en/hooks); exit 2
 * also reached Claude but made the UI print "hook returned blocking error" for
 * advice. Never wedges a turn: any unexpected error exits 0.
 *
 * Input: hook JSON on stdin, parsed by hook-input.js (shared with autostage-nix.js).
 */

const fs = require("node:fs");
const path = require("node:path");
const { readNixTarget } = require("./hook-input.js");

// Types only — erased at run time, so the hook still needs nothing but `node`. They come
// from Anthropic's own SDK (CI installs it as a dev dependency and runs tsc over this file).
/** @typedef {import('@anthropic-ai/claude-agent-sdk').SyncHookJSONOutput} SyncHookJSONOutput */

// A per-user home dir: /Users/<name> (macOS) or /home/<name> (Linux), where
// <name> starts lowercase (so /Users/Shared, a bare /home, and /Users/$USER are
// NOT matched).
//
// TERMINATOR, not a literal trailing slash (synced with nix-config PR #532,
// 2026-09-16). The old pattern required a `/` AFTER the user segment, so a path
// that ENDS at the home directory — `home = "/Users/izzy";` — slipped through
// both this hook and its gate half. `(?:$|[^a-z0-9._-])` accepts end-of-line or
// any character that cannot continue a username, so `/Users/izzy`,
// `/Users/izzy/x`, `/Users/izzy"` and `/Users/izzy ` all match. `$` is
// end-of-STRING here (no `m` flag) — correct, because the test runs per line.
// Same regex as nix-config's ast-grep/rules/nix-hardcoded-home-path.yml, whose
// `($|[^a-z0-9._-])` is the same set.
//
// LEADING GUARD (synced 2026-11-07): the rule's regex opens with `(^|[^a-zA-Z])`, so
// a `/home/` that continues a word — `/var/home/alice` (Fedora Atomic), `/data/home/x`
// — is not a match there. This hook lacked the guard while both headers claimed the
// same regex, so it flagged what the gate passes. `(?<![a-zA-Z])` is that guard as a
// lookbehind (it consumes nothing, so `m.index` still points at the path).
const HOME_PATH = /(?<![a-zA-Z])\/(?:Users|home)\/[a-z][a-z0-9._-]*(?:$|[^a-z0-9._-])/g;

// User segments that are NOT a real home on the consumer's machines (a VM guest account,
// a test-fixture user, an option-example placeholder), read from the hook's process env:
//   NIX_HOME_PATH_EXEMPT_USERS="admin tester me"     (space- or comma-separated)
// DEFAULT EMPTY: a marketplace plugin carries no host's fixtures (skills CLAUDE.md
// § Conventions; fleet audit d3a-02 found nix-config's three names hardcoded here, so
// every other consumer silently stopped seeing /Users/admin etc.). A host that has such
// names sets the variable where Claude Code's hooks inherit it: the `env` block of Claude
// settings (reaches GUI-launched sessions too), or the environment that launches `claude`.
// The list is the consumer's env var (nix-config derives it from its ast-grep rule,
// ast-grep/rules/nix-hardcoded-home-path.yml). Each name must look like a username (`[a-z][a-z0-9._-]*`);
// anything else is ignored, so the env value can never inject regex syntax. Global flag:
// every exempt match on a line is REMOVED before the line is tested, so an exempt path
// alongside a real one never hides the real one.
const EXEMPT_NAMES = (process.env.NIX_HOME_PATH_EXEMPT_USERS || "")
  .split(/[\s,]+/)
  .filter((s) => /^[a-z][a-z0-9._-]*$/.test(s));
const EXEMPT_USER = EXEMPT_NAMES.length
  ? new RegExp(
      `\\/(?:Users|home)\\/(?:${EXEMPT_NAMES.map((s) => s.replace(/\./g, "\\.")).join("|")})(?:$|[^a-z0-9._-])`,
      "g",
    )
  : null;

// STRUCTURAL exemption: `users.users.<name>.home = "/Users/<name>";` DECLARES
// where a home is. It is the one place the literal is not just allowed but
// required — $HOME is undefined at eval, and `config.users.users.<n>.home` there
// would be a self-reference. The ast-grep rule exempts it by SHAPE (a string
// inside a binding whose attrpath matches `(^|\.)home$`), so it survives an
// account rename and every OTHER use of a home path stays an error.
//
// LINE-BASED APPROXIMATION of that shape (added 2026-09-16, nix-config PR #532):
// the text on the same line BEFORE the home path must end with an attrpath whose
// last segment is `home`, then `=`, then the opening `"` — i.e. the string is
// the direct value of a `…home =` binding. That covers every spelling the rule's
// tests pin, plus the one-line form nix-config's checks.nix actually uses:
//   users.users.izzy.home = "/Users/izzy";          (dotted attrpath)
//   home = "/Users/izzy";                           (inside users.users.izzy = { … })
//   { users.users.alice.home = "/Users/alice"; }    (one-line attrset)
// Known limits, accepted for an advisory hook:
//   * The binding must be on ONE line. `home =` with the string on the next line
//     is FLAGGED (false positive) — the LHS is not on the string's line.
//   * Any attrpath ending in `.home` is exempt (e.g. `programs.foo.home = …`),
//     exactly as the rule's `(^|\.)home$` is — the shape is the name, not the
//     `users.users.` prefix, in both places.
//   * The rule's `inside … stopBy: end` also exempts a string NESTED anywhere
//     under a `home = { … }` attrset. This hook does NOT (only the string that
//     is the binding's DIRECT value is exempt), so here the hook is the STRICTER
//     of the two.
//   * Only a `"…"` string is recognised, not an `''…''` indented string — a
//     home DECLARATION in an indented string does not occur.
const HOME_DECLARATION_BEFORE = /(?:^|[\s{;(])(?:[^\s=]+\.)?home\s*=\s*"$/;

try {
  const t = readNixTarget(); // shared with autostage-nix.js: same files, same boundary
  if (!t) process.exit(0);
  const { projectDir, abs } = t;

  let content = "";
  try {
    content = fs.readFileSync(abs, "utf8");
  } catch {
    process.exit(0); // file gone / unreadable — nothing to lint
  }

  /** @type {{ n: number, text: string }[]} */
  const hits = [];
  content.split("\n").forEach((line, i) => {
    // Strip a trailing comment so `# … /Users/ismail …` prose is ignored; only
    // the code portion of the line is linted. (A `#` inside a string alongside a
    // home path is vanishingly rare and acceptable for an advisory lint.)
    const bare = line.split("#")[0];
    const code = EXEMPT_USER ? bare.replace(EXEMPT_USER, "") : bare;
    for (const m of code.matchAll(HOME_PATH)) {
      if (HOME_DECLARATION_BEFORE.test(code.slice(0, m.index))) continue;
      hits.push({ n: i + 1, text: line.trim() });
      break;
    }
  });

  if (hits.length === 0) process.exit(0);

  const rel = path.relative(projectDir, abs);
  const lines = hits
    .slice(0, 5)
    .map((h) => `  ${rel}:${h.n}: ${h.text}`)
    .join("\n");
  const more = hits.length > 5 ? `\n  …and ${hits.length - 5} more` : "";

  const advice =
    `Hardcoded per-user home path in a .nix value (CLAUDE.md § Conventions → "Paths — two axes"):\n` +
    `${lines}${more}\n` +
    `Runtime paths must be $HOME/XDG-relative — use $HOME, config.home.homeDirectory, or an XDG dir, ` +
    `not a literal /Users/<name> or /home/<name>. (Nix SOURCE path literals like ../../foo are exempt and correct — ` +
    `this only flags absolute home dirs.) Reconsider unless this absolute path is genuinely intentional.`;
  /** @type {SyncHookJSONOutput} */
  const out = { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: advice } };
  process.stdout.write(JSON.stringify(out) + "\n");
  process.exit(0); // surface to Claude to reconsider; does not revert the write
} catch {
  process.exit(0); // a PostToolUse lint must never wedge a turn
}
