#!/usr/bin/env node
// @ts-check
/**
 * native-doc-guard (G1): a PreToolUse adapter on `drive_create_file` that DENIES every route to a
 * Google Doc other than the native one. The operator's rule, verbatim (2026-11-28):
 *
 *   "ABSOLUTELY THERE SHOULD NEVER BE AN OVERRIDE TO MY KATTAKAKATH GOOGLE WORKSPACE FIRST RULE
 *    UNDER NO CIRCUMSTANCES, AMONG WHICH NATIVE GOOGLE DOCS USAGE AND NEVER DOCX ROUTE IS THE CORE."
 *
 * The native route: `textContent` + `contentMimeType: text/markdown`, conversion left on.
 *
 * Why a DENY and never an ask: a hook `ask` is approved silently under bypassPermissions (README §
 * Enforcement by surface, spike S1). A deny is not. Measured before this guard: a Kattakath
 * drive_create_file carrying a base64 .docx with no parent passed write-guard and foreign-guard
 * with exit 0 and no output.
 *
 *   DENY  bytes (`base64Content`, or the deprecated `content`) unless the content type is
 *         application/pdf or image/*: a PDF or an image may be uploaded, a document may not
 *   DENY  any Word / ODF / Office content type (wordprocessingml, msword, opendocument, ...)
 *   DENY  a Markdown or Word-named file kept unconverted (`disableConversionToGoogleType: true`
 *         with text/markdown, or a title ending .md/.docx/.doc/.odt): a human-read file in Drive
 *   DENY  arguments it cannot read: fail closed
 *   ALLOW textContent as text/markdown, text/plain or text/csv (Drive converts it); no content
 *         (an empty native Doc, Sheet, Slides or folder); any other text content type
 *
 * G4, the root deny (operator, 2026-12-23): with the plugin's `drive_inbox` setting configured
 * (README § Settings are per installed copy: `/plugin configure`; Claude Code exports it to hooks
 * as CLAUDE_PLUGIN_OPTION_DRIVE_INBOX), a create that names no
 * folder, a blank one or `root` would land loose at the top level of My Drive, so it is DENIED,
 * and the reason names the inbox id to retry with. Any parent value that is blank or `root`
 * denies, even beside a real one. Unset or blank setting: G4 is off (other installs keep the
 * old behaviour). Folders count too: a new top-level folder is made by hand. Which folder a
 * named parent is stays write-guard C10's question (an ask), not this guard's.
 *
 * Keys are read at the top level only, case- and underscore-insensitively (base64_content counts),
 * as write-guard does. Contract (nix-dev-toolkit references/cli-contract.md): one stdout JSON or
 * nothing, always exit 0. hooks.json sets onFailure: block, so a crash or timeout blocks the call.
 */
"use strict";

const fs = require("node:fs");

const OFFICE = /wordprocessingml|msword|opendocument|spreadsheetml|presentationml|ms-excel|ms-powerpoint|rtf/i;
const BYTES_OK = /^(application\/pdf|image\/[a-z0-9.+-]+)$/i;
const DOC_NAME = /\.(md|markdown|docx?|odt|rtf)$/i;
const ROUTE =
  "Make the Doc natively: drive_create_file with title, textContent (the Markdown; house-style's doc_md.py prepares it) " +
  "and contentMimeType text/markdown, conversion left on. Never a .docx, never a base64 document upload. " +
  "The whole route (prepare, create, style, check, revise) is the house-style skill, section 2a.";

/** @param {Record<string, unknown>} args @param {string} name */
function top(args, name) {
  const want = name.toLowerCase();
  const hits = Object.entries(args).filter(([k]) => k.toLowerCase().replace(/_/g, "") === want);
  return hits.length ? hits[0][1] : undefined;
}

/** @param {unknown} v */
const present = (v) => v !== undefined && v !== null && !(typeof v === "string" && v.trim() === "");

/** The configured inbox folder id, or "" when G4 is off. */
const inbox = () => String(process.env.CLAUDE_PLUGIN_OPTION_DRIVE_INBOX ?? "").trim();

/**
 * G4: the parent values of a create, flattened. A list (or JSON-text list) counts item by item.
 * @param {Record<string, unknown>} a
 * @returns {unknown[]}
 */
function parents(a) {
  /** @type {unknown[]} */
  const out = [];
  for (const [k, v] of Object.entries(a)) {
    if (!k.toLowerCase().replace(/_/g, "").includes("parent")) continue;
    let x = v;
    if (typeof x === "string" && x.trim().startsWith("[")) {
      try {
        x = JSON.parse(x);
      } catch {
        // kept as text: a non-blank, non-root string, so write-guard C10 asks about it
      }
    }
    if (Array.isArray(x)) out.push(...x);
    else if (x !== undefined && x !== null) out.push(x);
  }
  return out;
}

/** @param {Record<string, unknown>} a @returns {string | null} */
function rootReason(a) {
  const box = inbox();
  if (!box) return null;
  const ps = parents(a);
  // null and [] count as no folder (write-guard C10 drops them too); an object or a number
  // passes on to C10, which asks about it.
  const loose = (/** @type {unknown} */ p) =>
    p === undefined || p === null || (Array.isArray(p) && p.length === 0) ||
    (typeof p === "string" && (p.trim() === "" || p.trim().toLowerCase() === "root"));
  if (ps.length && !ps.some(loose)) return null;
  const what = ps.length ? "a blank or `root` parent" : "no parent folder";
  return (
    `native-doc-guard G4: this create names ${what}, so it would land loose at the top level of My Drive, refused. ` +
    `Pass parentId "${box}" (the inbox folder, from this plugin's drive_inbox setting) or the folder it belongs in.`
  );
}

/**
 * @param {unknown} rawArgs  the tool_input
 * @returns {string | null}  a deny reason, or null to stay silent
 */
function classify(rawArgs) {
  let args = rawArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return `native-doc-guard: unreadable drive_create_file arguments, refused (fail closed). ${ROUTE}`;
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return `native-doc-guard: unreadable drive_create_file arguments, refused (fail closed). ${ROUTE}`;
  }
  const a = /** @type {Record<string, unknown>} */ (args);
  const types = [top(a, "contentmimetype"), top(a, "mimetype")].filter(present).map((t) => String(t).trim());
  const bytes = present(top(a, "base64content")) || present(top(a, "content"));
  const text = present(top(a, "textcontent"));
  const keep = top(a, "disableconversiontogoogletype");
  const unconverted = keep === true || String(keep).toLowerCase() === "true";
  const title = present(top(a, "title")) ? String(top(a, "title")).trim() : "";

  const root = rootReason(a);
  if (root) return root;
  const office = types.find((t) => OFFICE.test(t));
  if (office) return `native-doc-guard: ${office} is a Word/Office document type, refused. ${ROUTE}`;
  if (bytes) {
    const ct = types[0] || "(no content type)";
    if (!types.length || !types.every((t) => BYTES_OK.test(t))) {
      return `native-doc-guard: a base64 upload of ${ct} is refused; only a PDF or an image may be uploaded as bytes. ${ROUTE}`;
    }
  }
  if (unconverted && (DOC_NAME.test(title) || (text && types.some((t) => /^text\/markdown$/i.test(t))))) {
    return `native-doc-guard: "${title || "(untitled)"}" would stay a raw document file in Drive (disableConversionToGoogleType: true), refused. ${ROUTE}`;
  }
  return null;
}

function hook() {
  const raw = fs.readFileSync(0, "utf8");
  let evt;
  try {
    evt = JSON.parse(raw);
  } catch {
    evt = null;
  }
  const reason = evt && typeof evt === "object" ? classify(evt.tool_input) : `native-doc-guard: unreadable hook input, refused (fail closed). ${ROUTE}`;
  if (!reason) return;
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) + "\n",
  );
}

if (require.main === module) {
  try {
    hook();
  } catch (e) {
    // A deny guard fails CLOSED: an adapter bug refuses the call rather than letting it through.
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `native-doc-guard: internal error, refused (fail closed): ${String(e).slice(0, 120)}` } }) + "\n",
    );
  }
  process.exit(0);
}
module.exports = { classify, ROUTE, rootReason };
