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
  [GMAIL, "create_draft"],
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
  assert.match(classify(GMAIL + "create_draft"), /gmail_create_draft/);
  assert.match(classify(DRIVE + "share_file"), /refused by policy/);
});

test("sending mail through another Gmail connector passes (operator ruling 2026-12-23)", () => {
  for (const t of ["send_message", "send_draft", "reply", "reply_all", "forward"]) {
    assert.equal(classify(GMAIL + t), null, t);
    assert.equal(classify("mcp__Gmail__" + t), null, "mcp__Gmail__" + t);
  }
  // only a Gmail connector's send: a Drive connector's look-alike, and Gmail's other writes, stay denied
  assert.match(classify(DRIVE + "send_message"), /foreign-guard/);
  assert.match(classify(GMAIL + "send_message_and_label"), /foreign-guard/);
  assert.match(classify(GMAIL + "trash_message"), /foreign-guard/);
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

test("through the real hook entry: a deny is one stdout JSON; a read is silent; garbage is denied (fail closed)", () => {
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
  const gd = JSON.parse(g.stdout).hookSpecificOutput;
  assert.equal(gd.permissionDecision, "deny");
  assert.match(gd.permissionDecisionReason, /fail closed/);
});

// ---- Claude Docs: a document store outside Google, allowed for employer projects only -----------
const CDOCS = "mcp__claude_ai_Claude_Docs__";
const { isEmployer } = require(GUARD);

/** Run fn with CLAUDE_PLUGIN_OPTION_EMPLOYER_IDENTITIES set to v (undefined = unset), then restore. */
function withSetting(v, fn) {
  const key = "CLAUDE_PLUGIN_OPTION_EMPLOYER_IDENTITIES";
  const saved = process.env[key];
  if (v === undefined) delete process.env[key];
  else process.env[key] = v;
  try {
    fn();
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
}

/** Run fn with CLAUDE_PLUGIN_OPTION_CLAUDE_DOCS set to v (undefined = unset), then restore. */
function withMode(v, fn) {
  const key = "CLAUDE_PLUGIN_OPTION_CLAUDE_DOCS";
  const saved = process.env[key];
  if (v === undefined) delete process.env[key];
  else process.env[key] = v;
  try {
    fn();
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
}

test("claude_docs mode: unset and 'allow' allow; 'employer' and any typo fall back to employer (fail closed)", () => {
  const { claudeDocsMode } = require(GUARD);
  withMode(undefined, () => assert.equal(claudeDocsMode(), "allow"));
  withMode("", () => assert.equal(claudeDocsMode(), "allow"));
  withMode(" Allow ", () => assert.equal(claudeDocsMode(), "allow"));
  withMode("employer", () => assert.equal(claudeDocsMode(), "employer"));
  withMode("alow", () => assert.equal(claudeDocsMode(), "employer"));
});

test("claude_docs=allow (the default): personal Claude Docs writes pass, outside an employer project too", () => {
  for (const t of ["batch", "create", "update", "delete"]) assert.equal(classify(CDOCS + t, { claudeDocs: "allow", employer: () => false }), null);
  withMode(undefined, () => assert.equal(classify(CDOCS + "batch"), null, "unset setting: allowed"));
});

test("claude_docs=allow leaves the guard on other Google connectors as it was", () => {
  withMode("allow", () => {
    assert.match(classify("mcp__claude_ai_Google_Drive__create_file"), /drive_create_file/);
    assert.match(classify("mcp__claude_ai_Gmail__create_draft"), /gmail_create_draft/);
    assert.equal(classify("mcp__claude_ai_Google_Drive__read_file_content"), null);
  });
});

test("claude_docs=employer: writes are denied outside an employer project and name the Kattakath route", () => {
  for (const t of ["batch", "create", "update", "delete"]) {
    const r = classify(CDOCS + t, { claudeDocs: "employer", employer: () => false });
    assert.ok(r, `${t} must be denied`);
    assert.match(r, /drive_create_file/);
    assert.match(r, /employer/);
    assert.match(r, /claude_docs/);
  }
  withMode("employer", () => assert.ok(classify(CDOCS + "create"), "no employer context means personal: denied"));
});

test("claude_docs=employer: reads stay allowed; writes pass only in an employer project", () => {
  for (const t of ["read", "query", "guide", "export"]) assert.equal(classify(CDOCS + t, { claudeDocs: "employer", employer: () => false }), null);
  for (const t of ["batch", "create", "update"]) assert.equal(classify(CDOCS + t, { claudeDocs: "employer", employer: () => true }), null);
});

test("isEmployer: an unset setting, no cwd or no repo is never employer (fail closed)", () => {
  withSetting(undefined, () => assert.equal(isEmployer(process.cwd()), false));
  withSetting("anything", () => {
    assert.equal(isEmployer(undefined), false);
    assert.equal(isEmployer("/nonexistent/dir"), false);
  });
});

test("isEmployer reads the include file that sets user.email (a temp repo with its own .inc)", () => {
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fg-emp-"));
  const inc = path.join(dir, "acme.inc");
  fs.writeFileSync(inc, "[user]\n\temail = someone@example.com\n");
  spawnSync("git", ["init", "-q", dir]);
  spawnSync("git", ["-C", dir, "config", "include.path", inc]);
  withSetting("other, acme", () => assert.equal(isEmployer(dir), true));
  withSetting("other", () => assert.equal(isEmployer(dir), false));
});

test("the hooks.json matcher reaches Claude Docs", () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks", "hooks.json"), "utf8"));
  const entry = hooks.hooks.PreToolUse.find((e) => e.hooks.some((h) => (h.args || []).some((a) => a.endsWith("foreign-guard.js"))));
  assert.ok(new RegExp(entry.matcher).test(CDOCS + "create"));
});
