#!/usr/bin/env node
// @ts-check
/**
 * drive-sync-guard (G2 + G3): DENIES writing a document file into the Google Drive sync folder
 * (…/CloudStorage/GoogleDrive-…/…, or $JOBSEEK_DRIVE_DIR). A human-read document in Drive is a
 * native Google Doc, made through Kattakath Workspace; never a .docx, never a loose .md. The
 * operator's rule, verbatim (2026-11-28):
 *
 *   "ABSOLUTELY THERE SHOULD NEVER BE AN OVERRIDE TO MY KATTAKAKATH GOOGLE WORKSPACE FIRST RULE
 *    UNDER NO CIRCUMSTANCES, AMONG WHICH NATIVE GOOGLE DOCS USAGE AND NEVER DOCX ROUTE IS THE CORE."
 *
 *   DENY  .docx / .doc / .odt, always
 *   DENY  .md, unless it is a file a script parses: a path pattern in DRIVE_SYNC_ALLOWED_MD
 *         (below). Human documents become native Docs (operator's choice), so the list names
 *         only files a program reads; which files those are is the host's fact, not this file's.
 *   ALLOW everything else (.json, .jsonl, job.json, PDFs, …)
 *
 * Branches:
 *   G2  file tools: Write / Edit (file_path), desktop-commander write_file / edit_block (path,
 *       file_path) and move_file (destination).
 *   G3  Bash: HEURISTIC. It finds write targets in the command text (`>`/`>>`, tee, `-o`, the
 *       last argument of cp / mv / install) and refuses a document target that is in Drive, or a
 *       relative one when the command names the Drive folder. A command that builds the path
 *       some other way (a variable it set itself, a script it runs) is not seen; G1 and the
 *       skills are the rest of the defence.
 *
 * Every refusal is a DENY, never an ask: an ask is approved silently under bypassPermissions.
 * Contract: one stdout JSON or nothing, exit 0. hooks.json sets onFailure: block.
 */
"use strict";

const fs = require("node:fs");

const DRIVE = /CloudStorage\/GoogleDrive-|\$\{?JOBSEEK_DRIVE_DIR\}?/;
const WORD = /\.(docx?|odt)$/i;
const MD = /\.(md|markdown)$/i;
// The script-parsed Markdown files a host allows in Drive, from the host's environment (CLAUDE.md:
// a plugin carries no host's fixtures). DRIVE_SYNC_ALLOWED_MD holds path patterns separated by `:`
// or newlines; `*` matches one path segment, and a pattern matches the END of a path:
//   DRIVE_SYNC_ALLOWED_MD="applications/*/*/status.md:base/profile.md"
// A pattern that is not plain path characters ending in .md is ignored (so it can only deny more).
// Unset or empty: no .md is allowed in Drive, the strict default for every other consumer.
/** @param {string | undefined} raw @returns {RegExp[]} */
function allowedMd(raw) {
  return String(raw || "")
    .split(/[:\n]/)
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9._ \-/*]+\.md$/.test(s) && !s.split("/").includes(".."))
    .map((s) => new RegExp(`(^|/)${s.split("*").map((x) => x.replace(/[.\-/ ]/g, "\\$&")).join("[^/]+")}$`));
}
const ALLOWED_MD = allowedMd(process.env.DRIVE_SYNC_ALLOWED_MD);
const ROUTE =
  "A human-read document in Drive is a native Google Doc: Kattakath Workspace drive_create_file with textContent " +
  "(the Markdown) and contentMimeType text/markdown. Never a .docx, never a loose .md in the Drive folder. " +
  "The whole route (prepare, create, style, check, revise) is the house-style skill, section 2a.";

/** @param {string} p */
const strip = (p) => p.replace(/^["']|["']$/g, "");

/**
 * The refusal for one document path, or null. `inDrive` says whether the path is in the sync folder.
 * @param {string} p @param {boolean} inDrive
 */
function pathReason(p, inDrive) {
  const f = strip(p);
  if (!inDrive) return null;
  if (WORD.test(f)) return `drive-sync-guard: ${f} is a Word/ODF file in the Google Drive folder, refused. ${ROUTE}`;
  if (MD.test(f) && !ALLOWED_MD.some((re) => re.test(f))) {
    return `drive-sync-guard: ${f} is a human-read Markdown file in the Google Drive folder, refused (only a script-parsed file named in DRIVE_SYNC_ALLOWED_MD may be written; ${ALLOWED_MD.length} pattern(s) set). ${ROUTE}`;
  }
  return null;
}

/** @param {string} p */
const fileReason = (p) => pathReason(p, DRIVE.test(p));

/**
 * G3: write targets found in a shell command.
 * @param {string} cmd
 * @returns {string[]}
 */
function targets(cmd) {
  /** @type {string[]} */
  const out = [];
  for (const m of cmd.matchAll(/(?:^|[^0-9&>])>>?\s*("[^"]+"|'[^']+'|[^\s;|&<>]+)/g)) out.push(m[1] || "");
  for (const m of cmd.matchAll(/\btee\s+(?:-a\s+)?("[^"]+"|'[^']+'|[^\s;|&]+)/g)) out.push(m[1] || "");
  for (const m of cmd.matchAll(/\s(?:-o|--output(?:=|\s))\s*("[^"]+"|'[^']+'|[^\s;|&]+)/g)) out.push(m[1] || "");
  for (const seg of cmd.split(/;|&&|\|\||\|/)) {
    const words = seg.trim().match(/"[^"]+"|'[^']+'|\S+/g) || [];
    if (words.length > 2 && /^(cp|mv|install|rsync)$/.test(words[0] || "")) out.push(words[words.length - 1] || "");
  }
  return out.map(strip);
}

/** @param {string} cmd */
function bashReason(cmd) {
  const named = DRIVE.test(cmd);
  if (!named) return null;
  for (const t of targets(cmd)) {
    const relative = !/^[/~$]/.test(t);
    const r = pathReason(t, DRIVE.test(t) || relative);
    if (r) return `${r} (G3 reads the command text; heuristic)`;
  }
  return null;
}

/**
 * @param {string} toolName
 * @param {Record<string, unknown>} input
 * @returns {string | null}
 */
function classify(toolName, input) {
  const t = String(toolName || "");
  const a = input && typeof input === "object" ? input : {};
  const s = (/** @type {string} */ k) => (typeof a[k] === "string" ? /** @type {string} */ (a[k]) : "");
  if (t === "Bash") return bashReason(s("command"));
  if (t === "Write" || t === "Edit" || t === "MultiEdit") return fileReason(s("file_path"));
  if (/__(write_file|edit_block)$/.test(t)) return fileReason(s("path") || s("file_path"));
  if (/__move_file$/.test(t)) return fileReason(s("destination"));
  return null;
}

function hook() {
  let evt;
  try {
    evt = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    return; // not a tool call we can read; the file tools' own checks still run
  }
  const reason = classify(evt && evt.tool_name, evt && evt.tool_input);
  if (!reason) return;
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) + "\n",
  );
}

if (require.main === module) {
  try {
    hook();
  } catch {
    // An adapter bug on a general tool (Bash, Write) must not block every call: silent, exit 0.
  }
  process.exit(0);
}
module.exports = { classify, targets, ALLOWED_MD, allowedMd };
