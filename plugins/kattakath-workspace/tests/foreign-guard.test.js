// Cases for scripts/foreign-guard.js: other Google connectors write nothing; reads stay allowed.
//
// Run:  node --test plugins/kattakath-workspace/tests/foreign-guard.test.js
//
// Tool names are the real ones the claude.ai Google Drive and Gmail connectors exposed on
// 2026-11-28, plus Kattakath Workspace's own (which this guard must leave alone).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const GUARD = path.join(ROOT, "scripts", "foreign-guard.js");
const { classify } = require(GUARD);

const DRIVE = "mcp__claude_ai_Google_Drive__";
const GMAIL = "mcp__claude_ai_Gmail__";
const OURS = "mcp__claude_ai_Kattakath_Workspace__";

const WRITES = [
  [DRIVE, "create_file"], [DRIVE, "update_file"], [DRIVE, "copy_file"], [DRIVE, "trash_file"],
  [DRIVE, "share_file"], [DRIVE, "request_access"],
  [GMAIL, "send_message"], [GMAIL, "reply"], [GMAIL, "forward"], [GMAIL, "create_draft"],
  [GMAIL, "update_draft"], [GMAIL, "label_thread"], [GMAIL, "trash_message"], [GMAIL, "mark_thread_spam"],
  [GMAIL, "create_label"], [GMAIL, "untrash_thread"],
];
const READS = [
  [DRIVE, "search_files"], [DRIVE, "get_file_metadata"], [DRIVE, "read_file_content"],
  [DRIVE, "download_file_content"], [DRIVE, "list_recent_files"], [DRIVE, "get_file_permissions"],
  [GMAIL, "get_thread"], [GMAIL, "search_threads"], [GMAIL, "list_labels"], [GMAIL, "get_message"],
  [GMAIL, "list_drafts"], [GMAIL, "download_gmail_attachment"],
];

test("every write tool of another Google connector is denied", () => {
  for (const [p, t] of WRITES) assert.ok(classify(p + t), `${p}${t} was let through`);
});

test("every read tool of another Google connector is allowed", () => {
  for (const [p, t] of READS) assert.equal(classify(p + t), null, `${p}${t} was refused`);
});

test("Kattakath Workspace's own tools are never touched, writes included", () => {
  for (const t of ["drive_create_file", "drive_copy_file", "docs_update_doc", "gmail_create_draft", "gmail_label_thread"]) {
    assert.equal(classify(OURS + t), null, `${t} on our own connector was refused`);
  }
});

test("a non-Google MCP server is never touched", () => {
  assert.equal(classify("mcp__claude_ai_Slack__slack_send_message"), null);
  assert.equal(classify("mcp__plugin_page-tools_playwright__browser_click"), null);
  assert.equal(classify("Bash"), null);
});

test("the deny names the right Kattakath call", () => {
  assert.match(classify(DRIVE + "create_file"), /drive_create_file/);
  assert.match(classify(DRIVE + "copy_file"), /drive_copy_file/);
  assert.match(classify(GMAIL + "send_message"), /gmail_create_draft/);
  assert.match(classify(DRIVE + "share_file"), /refused by policy/);
});

test("an unknown future write verb is refused by default", () => {
  assert.ok(classify(DRIVE + "move_file"));
  assert.ok(classify("mcp__some_google_calendar__create_event"));
});

test("the hooks.json matcher reaches foreign Google tools and skips ours", () => {
  const pre = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks", "hooks.json"), "utf8")).hooks.PreToolUse;
  const entry = pre.find((h) => h.hooks.some((x) => (x.args || []).some((a) => a.endsWith("foreign-guard.js"))));
  assert.ok(entry, "no hooks.json entry runs foreign-guard.js");
  assert.equal(entry.hooks[0].onFailure, "block");
  const re = new RegExp(entry.matcher);
  for (const [p, t] of [...WRITES, ...READS]) assert.ok(re.test(p + t), `matcher misses ${p}${t}`);
  for (const t of ["drive_create_file", "gmail_create_draft"]) assert.ok(!re.test(OURS + t), `matcher catches our ${t}`);
});

test("through the real hook entry: a deny is one stdout JSON; a read and garbage are silent", () => {
  const run = (input) => spawnSync("node", [GUARD], { input, encoding: "utf8" });
  const w = run(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: DRIVE + "create_file", tool_input: {} }));
  assert.equal(w.status, 0);
  const out = JSON.parse(w.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, "deny");
  assert.equal(out.hookEventName, "PreToolUse");
  const r = run(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: DRIVE + "search_files", tool_input: {} }));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  const g = run("not json");
  assert.equal(g.status, 0);
  assert.equal(g.stdout, "");
});
