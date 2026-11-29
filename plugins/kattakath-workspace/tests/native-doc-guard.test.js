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
