#!/usr/bin/env node
// @ts-check
/**
 * launch-guard: PreToolUse(Bash). A command that runs the host's sandboxed runner gets
 * permissionDecision "ask" unless `project-session role` confirms that THIS session is the
 * repo's project session, the only session meant to launch it. The rule's one home is the
 * host's own config (it names the runner); this hook only enforces it.
 *
 *   PROJECT_SESSIONS_RUNNER                  the runner's command prefix (e.g. `run-`). Unset or
 *                                            invalid -> the hook does nothing.
 *   PROJECT_SESSIONS_LAUNCH_GUARD_TIMEOUT_MS the `role` check's bound, default 3000 (a test seam).
 *
 * FAILS TOWARD ASKING: a failed or timed-out `role` check asks. It never denies, and it stays
 * silent (no decision, so the normal permission flow runs) for a confirmed project session and
 * for any command that does not run the runner. Unreadable input: silent, as there is no command
 * to judge.
 *
 * MATCH: the prefix at a command position: the start of the command or of a line, or after
 * `;`, `&`, `|`, `(`, `$(` or a backtick, past any `env`/`command`/`exec`/`nohup`/`time`/`sudo`
 * and `NAME=value` words, with an optional directory (`/nix/…/bin/run-x`). An argument that only
 * mentions the prefix (`grep run- log`) does not match. Known limit: a runner reached through an
 * alias, a variable or `bash -c '…'` is not seen.
 */

"use strict";

const fs = require("fs");
const { runnerPrefix, projectRole } = require("./task-list.js");

/** @param {string} s */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `cmd` runs a command whose name starts with `prefix`. @param {unknown} cmd @param {string} prefix */
function runsRunner(cmd, prefix) {
  if (typeof cmd !== "string" || !cmd) return false;
  const wrap = String.raw`(?:(?:env|command|exec|nohup|time|sudo)\s+(?:-\S+\s+)*)*`;
  const assign = String.raw`(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*`;
  const re = new RegExp(String.raw`(?:^|[\n;&|(\x60]|\$\()\s*` + wrap + assign + wrap + String.raw`(?:[^\s;&|()<>'"]*/)?` + esc(prefix));
  return re.test(cmd);
}

/** @param {any} input @param {NodeJS.ProcessEnv} [env] @returns {object | null} the hook's stdout object, or null for silence */
function decide(input, env = process.env) {
  if (!input || typeof input !== "object" || input.tool_name !== "Bash") return null;
  const prefix = runnerPrefix(env);
  if (!prefix) return null;
  if (!runsRunner(input.tool_input && input.tool_input.command, prefix)) return null;
  const ms = Number(env.PROJECT_SESSIONS_LAUNCH_GUARD_TIMEOUT_MS) > 0 ? Number(env.PROJECT_SESSIONS_LAUNCH_GUARD_TIMEOUT_MS) : 3000;
  let role;
  try {
    role = projectRole(input, ms);
  } catch {
    role = "failed";
  }
  if (role === "project") return null;
  const why = {
    other: "this session is not this repo's project session",
    "no-session": "the hook input carried no session id",
    timeout: `the project-session check timed out after ${ms} ms`,
    failed: "the project-session check failed",
  }[role] || "the project-session check failed";
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: `project-sessions launch guard: \`${prefix}…\` runs the sandboxed runner, which only this repo's project session launches, and ${why}.`,
    },
  };
}

if (require.main === module) {
  let out = null;
  try {
    out = decide(JSON.parse(fs.readFileSync(0, "utf8")));
  } catch {
    out = null; // unreadable input: nothing to judge
  }
  if (out) process.stdout.write(JSON.stringify(out));
  process.exitCode = 0;
}

module.exports = { runsRunner, decide };
