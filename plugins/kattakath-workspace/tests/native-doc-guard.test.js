// native-doc-guard (G1): every non-native Doc route on drive_create_file is DENIED.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { classify } = require("../scripts/native-doc-guard.js");

const SCRIPT = path.join(__dirname, "..", "scripts", "native-doc-guard.js");
const TOOL = "mcp__claude_ai_Kattakath_Workspace__drive_create_file";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const INBOX_KEY = "CLAUDE_PLUGIN_OPTION_DRIVE_INBOX";
// Hermetic: the operator's own /config must not change these results (spawned hooks inherit it).
delete process.env[INBOX_KEY];

/** Run fn with the drive_inbox setting set to v (undefined = unset), then restore it. */
function withInbox(v, fn) {
  const saved = process.env[INBOX_KEY];
  if (v === undefined) delete process.env[INBOX_KEY];
  else process.env[INBOX_KEY] = v;
  try {
    fn();
  } finally {
    if (saved === undefined) delete process.env[INBOX_KEY];
    else process.env[INBOX_KEY] = saved;
  }
}

const denied = (args) => {
  const r = classify(args);
  assert.ok(r, `expected a deny for ${JSON.stringify(args)}`);
  assert.match(r, /textContent/, "the deny names the text/markdown route");
  return r;
};
const allowed = (args) => assert.equal(classify(args), null, `expected silence for ${JSON.stringify(args)}`);

test("the measured bypass: a base64 .docx with no parent is denied", () => {
  assert.match(denied({ title: "Card", base64Content: "UEsDBA==", contentMimeType: DOCX }), /Word\/Office/);
});

test("bytes are denied unless they are a PDF or an image", () => {
  denied({ title: "x", base64Content: "AAAA", contentMimeType: "text/markdown" });
  denied({ title: "x", base64Content: "AAAA" });
  denied({ title: "x", content: "AAAA", mimeType: "text/plain" }); // the deprecated pair
  denied({ title: "x", base64_content: "AAAA", content_mime_type: "application/octet-stream" }); // any key spelling
  allowed({ title: "CV.pdf", base64Content: "JVBERi0=", contentMimeType: "application/pdf" });
  allowed({ title: "chart.png", base64Content: "iVBORw==", contentMimeType: "image/png" });
});

test("every Word/ODF/Office type is denied, with or without bytes", () => {
  for (const t of [DOCX, "application/msword", "application/vnd.oasis.opendocument.text",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/rtf"]) {
    denied({ title: "x", textContent: "hi", contentMimeType: t });
  }
});

test("a raw Markdown or Word-named file kept unconverted is denied", () => {
  denied({ title: "notes", textContent: "# hi", contentMimeType: "text/markdown", disableConversionToGoogleType: true });
  denied({ title: "cover-letter.md", textContent: "hi", contentMimeType: "text/plain", disableConversionToGoogleType: "true" });
  denied({ title: "letter.docx", disableConversionToGoogleType: true });
});

test("the native route and plain creates stay silent", () => {
  allowed({ title: "Plan", textContent: "# Plan\n\n| a | b |", contentMimeType: "text/markdown" });
  allowed({ title: "Notes", textContent: "hi", contentMimeType: "text/plain" });
  allowed({ title: "Data", textContent: "a,b\n1,2", contentMimeType: "text/csv" });
  allowed({ title: "Empty Doc" });
  allowed({ title: "Folder", contentMimeType: "application/vnd.google-apps.folder" });
  allowed({ title: "job.json", textContent: "{}", contentMimeType: "application/json", disableConversionToGoogleType: true });
});

test("unreadable arguments fail closed", () => {
  denied("{not json");
  denied(null);
  denied([1]);
});

test("hook entry: a deny is ONE stdout JSON with exit 0; the native route prints nothing", () => {
  const run = (input) => spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8" });
  const bad = run(JSON.stringify({ tool_name: TOOL, tool_input: { title: "x", base64Content: "UEsDBA==", contentMimeType: DOCX } }));
  assert.equal(bad.status, 0);
  const out = JSON.parse(bad.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  const ok = run(JSON.stringify({ tool_name: TOOL, tool_input: { title: "x", textContent: "# x", contentMimeType: "text/markdown" } }));
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout + ok.stderr, "");
  const garbage = run("not json");
  assert.equal(JSON.parse(garbage.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("hooks.json routes every drive_create_file, under any surface prefix, to the guard", () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8"));
  const entry = hooks.hooks.PreToolUse.find((e) => e.hooks.some((h) => (h.args || []).some((a) => a.endsWith("native-doc-guard.js"))));
  assert.ok(entry, "no native-doc-guard entry");
  assert.equal(entry.hooks[0].onFailure, "block");
  const re = new RegExp(entry.matcher);
  for (const p of ["mcp__claude_ai_Kattakath_Workspace__", "mcp__plugin_kattakath-workspace_Kattakath_Workspace__", "mcp__x__"]) {
    assert.ok(re.test(p + "drive_create_file"), `misses ${p}`);
  }
  assert.ok(!re.test("mcp__x__drive_copy_file"));
});

// ---- G4: the root deny ----------------------------------------------------------------
const NATIVE = { textContent: "# x", contentMimeType: "text/markdown" };
const rootDenied = (args) => {
  const r = classify(args);
  assert.ok(r, `expected a G4 deny for ${JSON.stringify(args)}`);
  assert.match(r, /^native-doc-guard G4: /);
  assert.match(r, /parentId "INBOX-FAKE-1"/, "the deny names the configured inbox id");
  return r;
};

test("G4 configured: no parent, a blank parent or root is denied and names the inbox", () => {
  withInbox("INBOX-FAKE-1", () => {
    assert.match(rootDenied({ title: "a", ...NATIVE }), /no parent folder/);
    rootDenied({ title: "a", ...NATIVE, parentId: "" });
    rootDenied({ title: "a", ...NATIVE, parentId: "   " });
    rootDenied({ title: "a", ...NATIVE, parentId: "root" });
    rootDenied({ title: "a", ...NATIVE, parent_id: " ROOT " }); // any key spelling, any case
    rootDenied({ title: "a", ...NATIVE, parents: [] });
    rootDenied({ title: "a", ...NATIVE, parents: ["FOLDER-FAKE-2", "root"] }); // a loose one beside a real one
    rootDenied({ title: "a", ...NATIVE, parents: '["root"]' }); // JSON text
    rootDenied({ title: "a", ...NATIVE, parentId: null });
    rootDenied({ title: "a", ...NATIVE, parents: [null] }); // C10 drops these, so G4 must catch them
    rootDenied({ title: "a", ...NATIVE, parents: [[]] });
    rootDenied({ title: "a", ...NATIVE, parents: ["FOLDER-FAKE-2", null] });
    rootDenied({ title: "Folder", contentMimeType: "application/vnd.google-apps.folder" }); // folders too
  });
});

test("G4 configured: the inbox, a trusted or any other named folder passes G4 (C10 judges the folder)", () => {
  withInbox("INBOX-FAKE-1", () => {
    allowed({ title: "a", ...NATIVE, parentId: "INBOX-FAKE-1" });
    allowed({ title: "a", ...NATIVE, parentId: "TRUSTED-FAKE-3" });
    allowed({ title: "a", ...NATIVE, parentId: "UNTRUSTED-FAKE-4" });
    allowed({ title: "a", ...NATIVE, parents: ["FOLDER-FAKE-2"] });
    allowed({ title: "a", ...NATIVE, parentId: { id: "FOLDER-FAKE-2" } }); // not a string: C10 asks
    allowed({ title: "Folder", contentMimeType: "application/vnd.google-apps.folder", parentId: "INBOX-FAKE-1" });
  });
});

test("G4 configured: the native-Doc denies still apply inside a folder", () => {
  withInbox("INBOX-FAKE-1", () => {
    assert.match(denied({ title: "x", base64Content: "UEsDBA==", contentMimeType: DOCX, parentId: "INBOX-FAKE-1" }), /Word\/Office/);
  });
});

test("G4 unconfigured (other installs, CI): a save with no folder stays silent, as before", () => {
  for (const v of [undefined, "", "   "]) {
    withInbox(v, () => {
      allowed({ title: "a", ...NATIVE });
      allowed({ title: "a", ...NATIVE, parentId: "root" });
      allowed({ title: "Folder", contentMimeType: "application/vnd.google-apps.folder" });
    });
  }
});

test("G4 hook entry: the setting reaches the spawned guard and the deny is one JSON with exit 0", () => {
  const run = (input) => spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8" });
  withInbox("INBOX-FAKE-1", () => {
    const r = run(JSON.stringify({ tool_name: TOOL, tool_input: { title: "x", ...NATIVE } }));
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    assert.equal(out.permissionDecision, "deny");
    assert.match(out.permissionDecisionReason, /G4: .*INBOX-FAKE-1/);
    const ok = run(JSON.stringify({ tool_name: TOOL, tool_input: { title: "x", ...NATIVE, parentId: "INBOX-FAKE-1" } }));
    assert.equal(ok.stdout + ok.stderr, "");
  });
});
