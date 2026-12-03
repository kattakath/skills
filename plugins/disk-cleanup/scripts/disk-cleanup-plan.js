#!/usr/bin/env node
/**
 * disk-cleanup-plan: the plan state the disk-cleanup guard reads.
 *
 *   disk-cleanup-plan save    --session ID --report FILE   start a plan from a disk-report --json file
 *   disk-cleanup-plan approve --session ID --items 1,4      record items the operator approved
 *   disk-cleanup-plan halt    --session ID                  drop every approval (operator reversal)
 *   disk-cleanup-plan show    --session ID                  print the plan
 *   disk-cleanup-plan end     --session ID                  finish: the guard goes quiet again
 *
 * The skill never passes --session itself: the guard hook adds the calling session's id to
 * any `disk-cleanup-plan` call that names none (the hook input carries `session_id`; no
 * environment variable does). So a plan binds to the one session that made it, and the
 * guard stays silent in every other session.
 *
 * The state file lives in $XDG_STATE_HOME/disk-cleanup/ (default ~/.local/state), never in
 * a repo: it holds real paths. It stores, per report item, the path, risk and the
 * `cleaner` string disk-report emitted. This script holds no cleaner map and no risk rules
 * of its own; those live in disk-report's rules file (nix-config).
 *
 * Exit codes: 0 ok, 2 usage or a refused approval, 3 the report predates `cleaner`.
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function stateDir() {
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(base, "disk-cleanup");
}

function planPath(session) {
  return path.join(stateDir(), `plan-${session}.json`);
}

function die(code, msg) {
  process.stderr.write(`disk-cleanup-plan: ${msg}\n`);
  process.exit(code);
}

function expand(p) {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function args(argv) {
  const out = { cmd: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--session" || a === "--report" || a === "--items") out[a.slice(2)] = argv[++i];
    else die(2, `unknown argument ${a}`);
  }
  return out;
}

function load(session) {
  let raw;
  try {
    raw = fs.readFileSync(planPath(session), "utf8");
  } catch {
    die(2, "no plan for this session: run `save` first");
  }
  try {
    return JSON.parse(raw);
  } catch {
    die(2, "the plan file is not JSON");
  }
}

function write(plan) {
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const file = planPath(plan.session);
  fs.writeFileSync(file + ".tmp", JSON.stringify(plan, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}

const gib = (n) => (n / 1024 ** 3).toFixed(1);

function save(o) {
  if (!o.report) die(2, "save needs --report FILE (disk-report --json output)");
  let report;
  try {
    report = JSON.parse(fs.readFileSync(o.report, "utf8"));
  } catch (e) {
    die(2, `cannot read the report: ${e.message}`);
  }
  const items = Array.isArray(report.items) ? report.items : [];
  if (!items.length || !items.every((it) => "cleaner" in it)) {
    die(3, "this disk-report has no `cleaner` field: it predates the cleaner change; activate the fleet, then re-run");
  }
  if (items.some((it) => String(it.path).startsWith("<"))) {
    die(2, "this report was made with --redact: plan from an unredacted report");
  }
  const plan = {
    version: 1,
    session: o.session,
    created: new Date().toISOString(),
    report: path.resolve(o.report),
    halted: false,
    items: items.map((it, i) => ({
      n: i + 1,
      path: expand(String(it.path)),
      risk: it.risk,
      category: it.category,
      size: it.size,
      reclaim: it.reclaim,
      cleaner: it.cleaner ?? null,
      cleaner_null: it.cleaner_null ?? null,
    })),
    keep: items.filter((it) => it.risk === "keep").map((it) => expand(String(it.path))),
    approved: [],
  };
  write(plan);
  const counts = { safe: 0, ask: 0, keep: 0 };
  for (const it of plan.items) counts[it.risk] = (counts[it.risk] || 0) + 1;
  console.log(`plan saved: ${plan.items.length} items (safe ${counts.safe}, ask ${counts.ask}, keep ${counts.keep}); nothing approved yet`);
}

function approve(o) {
  const plan = load(o.session);
  if (plan.halted) die(2, "the plan is halted (the operator reversed it): start a new one with `save`");
  const ns = String(o.items || "").split(",").map((s) => Number(s.trim())).filter(Boolean);
  if (!ns.length) die(2, "approve needs --items N[,N...]");
  for (const n of ns) {
    const it = plan.items.find((x) => x.n === n);
    if (!it) die(2, `no item ${n}`);
    if (it.risk === "keep") die(2, `item ${n} is KEEP: never offered, never approved`);
    if (!it.cleaner) die(2, `item ${n} has no cleaner (${it.cleaner_null || "none"})`);
  }
  for (const n of ns) if (!plan.approved.includes(n)) plan.approved.push(n);
  write(plan);
  for (const n of ns) {
    const it = plan.items.find((x) => x.n === n);
    console.log(`approved #${n} ${it.risk} ${gib(it.reclaim)} GiB: ${it.cleaner}`);
  }
}

function halt(o) {
  const plan = load(o.session);
  plan.halted = true;
  plan.approved = [];
  write(plan);
  console.log("plan halted: every approval dropped; the guard now asks on every removal");
}

function end(o) {
  load(o.session);
  fs.unlinkSync(planPath(o.session));
  console.log("plan ended: the guard is quiet again in this session");
}

function main() {
  const o = args(process.argv.slice(2));
  if (!["save", "approve", "halt", "show", "end"].includes(o.cmd)) {
    die(2, "usage: disk-cleanup-plan <save|approve|halt|show|end> [--report FILE] [--items 1,2]");
  }
  if (!o.session || !/^[A-Za-z0-9._-]{1,128}$/.test(o.session)) {
    die(2, "no --session: run it from Claude Code, whose disk-cleanup guard adds the session id");
  }
  if (o.cmd === "save") save(o);
  else if (o.cmd === "approve") approve(o);
  else if (o.cmd === "halt") halt(o);
  else if (o.cmd === "end") end(o);
  else console.log(JSON.stringify(load(o.session), null, 2));
}

module.exports = { planPath, stateDir };
if (require.main === module) main();
