#!/usr/bin/env node
// @ts-check
/**
 * foreign-guard: a PreToolUse adapter that DENIES the write tools of every other Google
 * connector (the claude.ai Google Drive and Gmail connectors, or any MCP server whose name says
 * Google/Gmail but is not Kattakath Workspace). Reads stay allowed. Claude Docs (not a Google
 * connector) writes follow the `claude_docs` setting: allowed by default, employer-only on request.
 *
 * Why: those connectors can be signed in to a DIFFERENT account. On 2026-11-28 a house-style Doc
 * uploaded through the claude.ai Google Drive connector landed in the operator's personal Gmail
 * account, not the Workspace one. Kattakath Workspace is the one write path; this names it.
 *
 * One exception: SENDING mail through another Gmail connector passes (SEND, below). Kattakath
 * Workspace has no send tool, so approved replies went nowhere. Operator ruling 2026-12-23:
 * "Allow sends outright"; the approval given in the conversation is the gate. The account risk
 * is accepted: mail read through that connector the same day was to and from the Workspace
 * address, but the hook cannot check which account a connector is signed in to.
 *
 * Read vs write: READ_VERBS, the same heuristic consistency.test.js checks against every recorded
 * tool annotation. Anything that is NOT a read verb is treated as a write, so a new write tool
 * a connector adds is refused by default, never let through.
 *
 * Contract (nix-dev-toolkit references/cli-contract.md, "never wire a CLI straight in as a
 * hook"): a write prints ONE stdout JSON deny and exits 0; a read, our own connector or garbage
 * input prints nothing and exits 0.
 */
"use strict";

const fs = require("node:fs");

/** A tool verb that only reads. The ONE copy: consistency.test.js imports it from here. */
const READ_VERBS = /^(get|list|search|read|download|inspect|lookup|compute|resolve|suggest)_/;

/** Our own connector, whatever surface prefix it is installed under. */
const OURS = /kattakath[_ ]?workspace/i;
/** Another Google connector. */
const GOOGLE = /google|gmail|gdrive/i;
/** A Gmail connector, and the tools that only SEND mail: these pass (see the header). */
const GMAIL = /gmail/i;
const SEND = /^(send_message|send_draft|reply|reply_all|forward)$/;

/** The right Kattakath Workspace call for a foreign write, by its bare tool name.
 * @type {Array<[RegExp, string]>} */
const INSTEAD = [
  [/^create_file$/, "drive_create_file (a new Doc: house-style Markdown as textContent, contentMimeType text/markdown; never a .docx)"],
  [/^copy_file$/, "drive_copy_file"],
  [/^update_file$/, "drive_create_file for a new file, or docs_update_doc to edit a Doc"],
  [/^create_draft$|^update_draft$|^delete_draft$/, "gmail_create_draft"],
  [/label/, "gmail_label_thread / gmail_label_message / gmail_unlabel_* / gmail_update_message_labels"],
  [/trash|spam/, "drive_trash_file for a Drive file (claude.ai only; in Claude Code it stops at a confirmation card, so list the ids for the user); the gmail_trash_* / gmail_*_spam tools for mail"],
  [/share|permission|request_access/, "nothing: sharing is refused by policy"],
];

/** The claude.ai Claude Docs connector: a document store outside Google. Its writes follow the
 * `claude_docs` setting (claudeDocsMode). */
const CLAUDE_DOCS = /claude[_ ]?docs/i;
const CLAUDE_DOCS_READS = /^(read|query|guide|export)$/;

/**
 * Who may write to Claude Docs: the plugin's `claude_docs` setting, read from
 * CLAUDE_PLUGIN_OPTION_CLAUDE_DOCS.
 *   allow    (the default; also when unset) - every session, personal docs included. Operator
 *            ruling 2026-12-23: "Allow all personal docs".
 *   employer - only in an employer project (isEmployer), the rule before 3.9.0.
 * Any other value is a typo: it falls back to `employer`, the stricter rule (fail closed).
 * @returns {"allow" | "employer"}
 */
function claudeDocsMode() {
  const v = String(process.env.CLAUDE_PLUGIN_OPTION_CLAUDE_DOCS ?? "").trim().toLowerCase();
  return v === "" || v === "allow" ? "allow" : "employer";
}

/**
 * Is `cwd` an employer project? The ONE source is git's identity routing: the include file that
 * sets the repo's effective user.email (`git config --show-origin user.email`). It counts as
 * employer only when its basename (without .inc) is listed in the plugin's `employer_identities`
 * setting (comma-separated), read from CLAUDE_PLUGIN_OPTION_EMPLOYER_IDENTITIES. Unset → nothing
 * is employer, so Claude Docs writes are denied everywhere (fail closed). No name is written here.
 * @param {string | undefined} cwd
 * @returns {boolean}
 */
function isEmployer(cwd) {
  const list = String(process.env.CLAUDE_PLUGIN_OPTION_EMPLOYER_IDENTITIES || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length || !cwd) return false;
  try {
    const out = require("node:child_process").execFileSync("git", ["-C", cwd, "config", "--show-origin", "--get", "user.email"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const origin = /^file:(\S+)/.exec(out);
    if (!origin) return false;
    const base = require("node:path").basename(origin[1]).replace(/\.inc$/, "").toLowerCase();
    return list.includes(base);
  } catch {
    return false;
  }
}

/**
 * @param {string} toolName  e.g. mcp__claude_ai_Google_Drive__create_file
 * @param {{ employer?: () => boolean, claudeDocs?: "allow" | "employer" }} [ctx]  whether the
 *   session is in an employer project, and the claude_docs mode (default: claudeDocsMode())
 * @returns {string | null}  the deny reason, or null to stay silent
 */
function classify(toolName, ctx = {}) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(toolName || ""));
  if (!m) return null;
  const [, server, tool] = m;
  if (CLAUDE_DOCS.test(server)) {
    if (CLAUDE_DOCS_READS.test(tool)) return null;
    if ((ctx.claudeDocs ?? claudeDocsMode()) === "allow") return null;
    if (ctx.employer && ctx.employer()) return null;
    return (
      `foreign-guard: ${tool} on ${server} writes a document outside Google. Personal documents go to Kattakath Workspace: ` +
      `a native Google Doc via drive_create_file (textContent, contentMimeType text/markdown). The plugin's claude_docs ` +
      `setting is "employer": Claude Docs writes pass only in a repo whose git identity is listed in employer_identities ` +
      `(set claude_docs to "allow" for personal docs too).`
    );
  }
  if (OURS.test(server) || !GOOGLE.test(server)) return null;
  if (READ_VERBS.test(tool)) return null;
  if (GMAIL.test(server) && SEND.test(tool)) return null;
  const hit = INSTEAD.find(([re]) => re.test(tool));
  const instead = hit ? hit[1] : "its Kattakath Workspace equivalent (kattakath-workspace skill § Route)";
  return (
    `foreign-guard: ${tool} on ${server} writes to a Google account that may not be the user's Workspace one ` +
    `(an upload through it landed in the wrong account on 2026-11-28). Use the Kattakath Workspace connector: ${instead}.`
  );
}

/** @param {string} reason */
function deny(reason) {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) + "\n",
  );
}

function hook() {
  let evt;
  try {
    evt = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    // Fail closed: the matcher reaches only other Google connectors and Claude Docs, so a deny
    // here never blocks a Kattakath Workspace call.
    deny("foreign-guard: unreadable hook input, refused (fail closed).");
    return;
  }
  const reason = classify(evt && evt.tool_name, { employer: () => isEmployer(evt && evt.cwd) });
  if (reason) deny(reason);
}

if (require.main === module) {
  try {
    hook();
  } catch (e) {
    // Fail closed: a classifier bug denies the call rather than letting a foreign write through.
    deny(`foreign-guard: the check failed (${e && e.name ? e.name : "error"}), refused (fail closed).`);
  }
  process.exit(0);
}
module.exports = { classify, claudeDocsMode, isEmployer, READ_VERBS, SEND };
