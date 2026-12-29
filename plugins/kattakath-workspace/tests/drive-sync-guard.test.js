// drive-sync-guard: G2 (file tools) and G3 (Bash, heuristic) refuse document files in the Drive folder.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
// A host's allowed list, set before the guard loads (it reads the env once): the fixture layout.
const ALLOW = "applications/*/*/status.md:applications/*/*/posting.md:base/profile.md:base/application-profile.md:claude-desktop/instructions-personal.md";
process.env.DRIVE_SYNC_ALLOWED_MD = ALLOW;
const { classify, targets, allowedMd } = require("../scripts/drive-sync-guard.js");

const SCRIPT = path.join(__dirname, "..", "scripts", "drive-sync-guard.js");
const D = "/Users/u/Library/CloudStorage/GoogleDrive-a@b.c/My Drive/jobseek";
const deny = (tool, input) => assert.match(classify(tool, input) || "", /refused/, `${tool} ${JSON.stringify(input)}`);
const allow = (tool, input) => assert.equal(classify(tool, input), null, `${tool} ${JSON.stringify(input)}`);

test("G2: Word/ODF files in Drive are always denied, through every file tool", () => {
  deny("Write", { file_path: `${D}/applications/acme/eng/cover-letter.docx` });
  deny("Edit", { file_path: `${D}/x.doc` });
  deny("mcp__plugin_desktop-commander_desktop-commander__write_file", { path: `${D}/x.odt` });
  deny("mcp__plugin_desktop-commander_desktop-commander__move_file", { source: "/tmp/a.docx", destination: `${D}/a.docx` });
  deny("mcp__plugin_desktop-commander_desktop-commander__edit_block", { file_path: `${D}/a.docx` });
});

test("G2: human .md is denied; only the script-parsed files pass", () => {
  deny("Write", { file_path: `${D}/applications/acme/eng/cover-letter.md` });
  deny("Write", { file_path: `${D}/applications/acme/eng/research.md` });
  deny("Write", { file_path: `${D}/notes.md` });
  allow("Write", { file_path: `${D}/applications/acme/eng/status.md` });
  allow("Edit", { file_path: `${D}/applications/acme/eng/posting.md` });
  allow("Write", { file_path: `${D}/base/profile.md` });
  allow("Write", { file_path: `${D}/base/application-profile.md` });
  // The Claude Desktop personal half: a script assembles the Desktop field from it (2026-12-21).
  allow("Edit", { file_path: `${D}/Machine Config/claude-desktop/instructions-personal.md` });
  deny("Write", { file_path: `${D}/Machine Config/claude-desktop/notes.md` });
  deny("Write", { file_path: `${D}/Machine Config/claude-desktop/instructions-personal.md.bak.md` });
  deny("Write", { file_path: `${D}/applications/acme/status.md` }); // wrong depth
});

test("G2: data files and anything outside Drive pass", () => {
  for (const f of ["job.json", "applications/a/b/job.json", "evidence/approved.jsonl", "cv.pdf"]) allow("Write", { file_path: `${D}/${f}` });
  allow("Write", { file_path: "/Users/u/Developer/repo/README.md" });
  allow("Write", { file_path: "/tmp/out.docx" });
});

test("G3: Bash writes of documents into Drive are denied", () => {
  deny("Bash", { command: `pandoc in.md -o "${D}/applications/a/b/cover-letter.docx"` });
  deny("Bash", { command: `cat draft > "$JOBSEEK_DRIVE_DIR/applications/a/b/research.md"` });
  deny("Bash", { command: `echo hi | tee \${JOBSEEK_DRIVE_DIR}/notes.md` });
  deny("Bash", { command: `cp /tmp/letter.docx "${D}/applications/a/b/"letter.docx` });
  deny("Bash", { command: `cd "$JOBSEEK_DRIVE_DIR/applications/a/b" && cat > cover-letter.md` });
});

test("G3: reads, allowed files and commands that never name Drive pass", () => {
  allow("Bash", { command: `cat "${D}/applications/a/b/cover-letter.md"` });
  allow("Bash", { command: `cat "${D}/x.md" > /tmp/copy.md` });
  allow("Bash", { command: `echo '{}' > "$JOBSEEK_DRIVE_DIR/applications/a/b/job.json"` });
  allow("Bash", { command: `printf 'x' > "$JOBSEEK_DRIVE_DIR/applications/a/b/status.md"` });
  allow("Bash", { command: "pandoc a.md -o /tmp/a.docx" });
  allow("Bash", { command: `ls "${D}" 2>/dev/null` });
});

test("targets() finds redirection, tee, -o and cp/mv destinations", () => {
  assert.deepEqual(targets(`a > x.md; b >> 'y z.md'; c | tee -a w.md; pandoc q -o o.docx; mv a b.md`), ["x.md", "y z.md", "w.md", "o.docx", "b.md"]);
  assert.deepEqual(targets("cmd 2>/dev/null >&2"), []);
});

test("hook entry: a deny is ONE stdout JSON, exit 0; others print nothing", () => {
  const run = (o) => spawnSync(process.execPath, [SCRIPT], { input: typeof o === "string" ? o : JSON.stringify(o), encoding: "utf8" });
  const d = run({ tool_name: "Write", tool_input: { file_path: `${D}/a.docx`, content: "x" } });
  assert.equal(d.status, 0);
  assert.equal(JSON.parse(d.stdout).hookSpecificOutput.permissionDecision, "deny");
  const a = run({ tool_name: "Bash", tool_input: { command: "ls" } });
  assert.equal(a.stdout + a.stderr, "");
  assert.equal(run("garbage").stdout, "");
});

test("hooks.json: both branches are registered (G3 Bash, G2 file tools) and nothing else", () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8"));
  const entries = hooks.hooks.PreToolUse.filter((e) => e.hooks.some((h) => (h.args || []).some((a) => a.endsWith("drive-sync-guard.js"))));
  const hit = (t) => entries.some((e) => new RegExp(e.matcher).test(t));
  for (const t of ["Bash", "Write", "Edit", "MultiEdit", "mcp__plugin_desktop-commander_desktop-commander__write_file",
    "mcp__plugin_desktop-commander_desktop-commander__edit_block", "mcp__plugin_desktop-commander_desktop-commander__move_file"]) {
    assert.ok(hit(t), `drive-sync-guard misses ${t}`);
  }
  for (const t of ["Read", "mcp__plugin_desktop-commander_desktop-commander__read_file", "WriteX"]) assert.ok(!hit(t), `catches ${t}`);
});

// hooks.json runs the guard on Bash only through `if:` rules. They must be a SUPERSET of
// what the guard refuses: every Bash command it denies must contain one rule's substring,
// or the guard would never start for it. Claude Code runs every `if:` hook on a command it
// cannot split (heredoc, $(...)), so substring cover is the whole contract (live-checked on
// 2.1.336, 2026-12-21).
test("hooks.json: the Bash if: rules cover every command the guard denies", () => {
  const pre = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8")).hooks.PreToolUse;
  const runs = pre.flatMap((e) => e.hooks.map((h) => ({ matcher: e.matcher, h }))).filter((x) => (x.h.args || []).join(" ").includes("drive-sync-guard.js"));
  const bash = runs.filter((x) => new RegExp(x.matcher).test("Bash"));
  assert.ok(bash.length >= 1, "no Bash handler for drive-sync-guard");
  const subs = bash.map((x) => {
    const m = /^Bash\(\*([^*]+)\*\)$/.exec(x.h.if || "");
    assert.ok(m, `Bash handler without a substring if: ${x.h.if}`);
    return m[1];
  });
  const denied = [
    `echo hi > "${D}/a.md"`,
    `cp x.docx "${D}/"x.docx`,
    'pandoc in.md -o "$JOBSEEK_DRIVE_DIR/out.docx"',
    'tee "${JOBSEEK_DRIVE_DIR}/notes.md" < x',
    `cd "${D}" && echo hi > notes.md`,
  ];
  for (const c of denied) {
    assert.match(classify("Bash", { command: c }) || "", /refused/, c);
    assert.ok(subs.some((s) => c.includes(s)), `no if: rule covers a denied command: ${c}`);
  }
});

test("DRIVE_SYNC_ALLOWED_MD: the host's list, strict when unset, bad patterns ignored", () => {
  const md = (env, f) => {
    const r = spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: f } }),
      encoding: "utf8",
      env: { ...process.env, DRIVE_SYNC_ALLOWED_MD: env },
    });
    return /"deny"/.test(r.stdout) ? "deny" : "allow";
  };
  const status = `${D}/applications/acme/eng/status.md`;
  assert.equal(md(ALLOW, status), "allow");
  assert.equal(md("", status), "deny", "unset: no .md passes in Drive");
  assert.equal(md("applications/*/status.md", status), "deny", "* is one segment, not many");
  assert.equal(allowedMd("a/(.*)/b.md:../x.md:notes.txt:base/profile.md").length, 1, "regex, .. and non-.md patterns are dropped");
  assert.ok(!allowedMd("base/profile.md")[0].test("base/profileXmd"), "a dot in a pattern is literal");
});
