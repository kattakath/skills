#!/usr/bin/env node
/**
 * page-tools `opera` rail: keep chrome-devtools-mcp from taking focus in the operator's Opera.
 *
 * PreToolUse on the `opera` server's tools only (hooks.json matcher). chrome-devtools-mcp
 * 1.13.0 has no flag for this (read from its build, out/…/tools/pages.js):
 *   - `new_page` opens in the FOREGROUND unless `background: true` (its default is false);
 *   - `select_page` with `bringToFront: true` calls `page.bringToFront()`.
 * Either one pulls a tab in front of the operator's work. Denied:
 *   - `new_page` unless `background === true` (a missing or non-true value is foreground);
 *   - `select_page` with `bringToFront === true`.
 * Every other tool, and the allowed shapes, exit 0 with no output. A deny exits 2 with the
 * reason on stderr (this repo's convention for a blocking hook). Unreadable input denies:
 * the hook only fires for this server's focus tools, so failing closed costs one retry.
 */
"use strict";

/** @param {string} why */
function deny(why) {
  process.stderr.write(`page-tools opera guard: ${why}\n`);
  process.exit(2);
}

/**
 * @param {{tool_name?: unknown, tool_input?: unknown}} input
 * @returns {string | null} the deny reason, or null to allow
 */
function check(input) {
  const name = typeof input.tool_name === "string" ? input.tool_name : "";
  const args = input.tool_input && typeof input.tool_input === "object" ? /** @type {Record<string, unknown>} */ (input.tool_input) : {};
  const tool = name.slice(name.lastIndexOf("__") + 2);
  if (tool === "new_page" && args.background !== true)
    return "`new_page` opens in the foreground and takes focus in the operator's Opera. Pass `background: true`.";
  if (tool === "select_page" && args.bringToFront === true)
    return "`select_page` with `bringToFront: true` brings a tab in front of the operator. Omit `bringToFront` (selecting still works).";
  return null;
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  /** @type {any} */
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    deny("could not read the hook input (not JSON); refusing a focus-changing call to be safe.");
  }
  if (!input || typeof input !== "object") deny("hook input is not an object; refusing to be safe.");
  const why = check(input);
  if (why) deny(why);
  process.exit(0);
});
