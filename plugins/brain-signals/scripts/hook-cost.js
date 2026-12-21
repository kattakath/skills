#!/usr/bin/env node
// @ts-check
/**
 * hook-cost — what hooks cost a session, and how often a reply leaves a decision open.
 * The ONE instrument behind every before/after claim of the behavioural-enforcement
 * work: run it before a change and after, over the SAME frozen corpus.
 *
 * TWO MODES, because a census of old transcripts can never show an "after":
 *
 *   observed  reads what Claude Code recorded. Every hook run leaves an `attachment`
 *             record in the transcript: `hook_success` (with `durationMs`),
 *             `hook_additional_context` (text the MODEL reads), `hook_system_message`
 *             (text only the USER sees), `hook_blocking_error` (a block), and errors.
 *             The `command` field is anonymised ("command hook 8"), so text is
 *             attributed to a source by its leading tag ("silent-instruments:",
 *             "brain-signals stop-limbo", "✔︎ stop-gate:"), and timings per event.
 *             BLIND SPOT: a hook that exits 0 with NO stdout leaves no record, so the
 *             per-call process count is a floor, not the number of processes started.
 *             Count spawns a declarative `if:` filter avoids by replaying the commands
 *             against it, not from this census.
 *   replay    feeds the corpus's recorded inputs through the code AT THIS CHECKOUT:
 *               --replay-decisions   every main-thread turn's final reply through both
 *                                    detectors in limbo-detect.js (legacy and current);
 *               --replay-hook FILE   every Bash call (main and subagents, in time order)
 *                                    through a PostToolUse hook script, counting firings
 *                                    and the characters it would inject.
 *             Run it on the old ref and the new ref; the difference is the change.
 *
 * SANDBOXED. A replayed hook runs with TMPDIR and CLAUDE_PLUGIN_DATA pointed at a fresh
 * scratch dir, so it neither reads the live dedupe markers nor writes the live logs.
 *
 * FROZEN CORPUS. `--save-corpus F` writes the chosen transcripts and a cutoff time;
 * `--corpus F` reuses them, and records after the cutoff are ignored, so a transcript
 * that keeps growing cannot move the baseline.
 *
 * NO REPLY TEXT LEAVES THIS SCRIPT unless `--samples N` asks for hand-check samples, and
 * those print to stdout only. The JSON report holds counts.
 *
 * Usage:
 *   node hook-cost.js [--top N] [--days D] [--corpus F | --save-corpus F]
 *                     [--replay-decisions] [--replay-hook FILE] [--samples N] [--json]
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");
const D = require("./limbo-detect.js");

/** @typedef {import('./limbo-detect.js').Entry} Entry */

// ── args ─────────────────────────────────────────────────────────────────────────

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, any>} */
  const a = { top: 20, days: 30, json: false, samples: 0, replayDecisions: false, replayHook: null, corpus: null, saveCorpus: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === "--top") a.top = Number(v());
    else if (k === "--days") a.days = Number(v());
    else if (k === "--corpus") a.corpus = v();
    else if (k === "--save-corpus") a.saveCorpus = v();
    else if (k === "--replay-decisions") a.replayDecisions = true;
    else if (k === "--replay-hook") a.replayHook = path.resolve(v());
    else if (k === "--samples") a.samples = Number(v());
    else if (k === "--json") a.json = true;
    else if (k === "--projects") a.projects = v();
    else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

// ── corpus ───────────────────────────────────────────────────────────────────────

/** @param {string} root @param {number} top @param {number} days */
function pickCorpus(root, top, days) {
  const since = Date.now() - days * 86400e3;
  /** @type {{file: string, size: number}[]} */
  const mains = [];
  for (const proj of fs.readdirSync(root)) {
    const dir = path.join(root, proj);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const file = path.join(dir, n);
      const st = fs.statSync(file);
      if (st.mtimeMs >= since) mains.push({ file, size: st.size });
    }
  }
  mains.sort((x, y) => y.size - x.size);
  return mains.slice(0, top).map((m) => m.file);
}

// The subagent transcripts that belong to a main transcript: <dir>/<session>/subagents/*.jsonl
/** @param {string} main */
function subagentFiles(main) {
  const dir = path.join(main.replace(/\.jsonl$/, ""), "subagents");
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".jsonl"))
      .map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

/** @param {string} file @param {string} cutoff @returns {Entry[]} */
function readEntries(file, cutoff) {
  /** @type {Entry[]} */
  const out = [];
  const seen = new Set();
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!o || typeof o !== "object") continue;
    if (o.timestamp && cutoff && o.timestamp > cutoff) continue;
    if (o.uuid) {
      if (seen.has(o.uuid)) continue;
      seen.add(o.uuid);
    }
    out.push(o);
  }
  return out;
}

// ── stats ────────────────────────────────────────────────────────────────────────

/** @param {number[]} xs @param {number} q */
function pct(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** @param {unknown} c @returns {string} */
function contentText(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(contentText).join("\n");
  if (c && typeof c === "object") return JSON.stringify(c);
  return "";
}

// The source a hook's text came from, by its leading tag.
/** @param {string} s @param {string} fallback */
function sourceOf(s, fallback) {
  const t = s.replace(/^[\s✔︎✓✗⚠️]+/u, "");
  const m =
    /^(brain-signals [\w-]+|project-sessions|silent-instruments|edit-habit|tool-habits|ci-watch|stop-gate|superhook|auto-staged|Project session for this repo)\b/.exec(t) ||
    /^([A-Za-z][\w.-]{1,40})(?=:|\s\()/.exec(t) ||
    (/^<EXTREMELY_IMPORTANT>\s*You have superpowers/.test(t) ? ["", "superpowers"] : null);
  return m ? m[1] : fallback;
}

/** @param {Entry[][]} files */
function observed(files) {
  /** @type {Record<string, {firings: number, modelChars: number, userChars: number, blocks: number}>} */
  const bySource = {};
  /** @type {Record<string, number[]>} */
  const durByEvent = {};
  /** @type {Record<string, Map<string, {n: number, max: number}>>} */
  const perCall = {}; // event:tool -> toolUseID -> processes, max ms
  let bashCalls = 0;
  const src = (/** @type {string} */ k) => (bySource[k] ||= { firings: 0, modelChars: 0, userChars: 0, blocks: 0 });

  for (const entries of files) {
    for (const e of entries) {
      if (e.type === "assistant") {
        for (const b of D.blocks(e)) if (b && b.type === "tool_use" && b.name === "Bash") bashCalls++;
        continue;
      }
      if (e.type !== "attachment" || !e.attachment) continue;
      const a = e.attachment;
      const t = String(a.type || "");
      if (!t.startsWith("hook_")) continue;
      const ev = String(a.hookEvent || "?");
      const name = String(a.hookName || ev);
      if (typeof a.durationMs === "number" || typeof a.durationMs === "string") {
        const ms = Number(a.durationMs);
        if (Number.isFinite(ms)) {
          (durByEvent[ev] ||= []).push(ms);
          const key = name;
          const m = (perCall[key] ||= new Map());
          const id = String(a.toolUseID || "");
          const cur = m.get(id) || { n: 0, max: 0 };
          cur.n++;
          cur.max = Math.max(cur.max, ms);
          m.set(id, cur);
        }
      }
      if (t === "hook_additional_context") {
        const s = contentText(a.content);
        const k = sourceOf(s, `(untagged ${name})`);
        src(k).firings++;
        src(k).modelChars += s.length;
      } else if (t === "hook_system_message") {
        const s = contentText(a.content);
        const k = sourceOf(s, `(untagged ${name})`);
        src(k).firings++;
        src(k).userChars += s.length;
      } else if (t === "hook_blocking_error") {
        const be = a.blockingError;
        const s = contentText(be && typeof be === "object" && "blockingError" in be ? be.blockingError : be);
        const k = sourceOf(s, `(untagged ${name})`);
        src(k).firings++;
        src(k).blocks++;
        src(k).modelChars += s.length;
      }
    }
  }

  /** @type {Record<string, any>} */
  const events = {};
  for (const [ev, xs] of Object.entries(durByEvent)) {
    events[ev] = { processes: xs.length, p50: pct(xs, 0.5), p90: pct(xs, 0.9) };
  }
  /** @type {Record<string, any>} */
  const calls = {};
  for (const [k, m] of Object.entries(perCall)) {
    const ns = [...m.values()].map((v) => v.n);
    const mx = [...m.values()].map((v) => v.max);
    calls[k] = { calls: m.size, procsP50: pct(ns, 0.5), procsMean: +(ns.reduce((a, b) => a + b, 0) / (ns.length || 1)).toFixed(2), wallP50: pct(mx, 0.5), wallP90: pct(mx, 0.9) };
  }
  const totals = Object.values(bySource).reduce(
    (t, s) => ({ firings: t.firings + s.firings, modelChars: t.modelChars + s.modelChars, userChars: t.userChars + s.userChars, blocks: t.blocks + s.blocks }),
    { firings: 0, modelChars: 0, userChars: 0, blocks: 0 },
  );
  return { bashCalls, totals, bySource, events, calls };
}

// ── replay: decisions ───────────────────────────────────────────────────────────

/** @param {Entry[][]} mains @param {number} samples */
function replayDecisions(mains, samples) {
  let turns = 0;
  let legacy = 0;
  let current = 0;
  let asked = 0;
  /** @type {Record<string, number>} */
  const byReason = {};
  /** @type {string[]} */
  const picked = [];
  for (const entries of mains) {
    /** @type {Entry[]} */
    let turn = [];
    const flush = () => {
      const bl = D.turnBlocks(turn);
      turn = [];
      const text = D.finalTextFrom(bl);
      if (!text) return;
      turns++;
      const a = D.askedAfterText(bl);
      if (a) asked++;
      if (a) return;
      if (D.isOpenQuestion(text)) legacy++;
      const r = D.openDecisionReason(text);
      if (r) {
        current++;
        byReason[r] = (byReason[r] || 0) + 1;
        if (picked.length < samples && (picked.length * 7 + current) % 3 === 0) picked.push(`[${r}] …${text.slice(-400)}`);
      }
    };
    for (const e of entries) {
      if (e.isSidechain === true) continue;
      if (D.startsTurn(e)) flush();
      turn.push(e);
    }
    flush();
  }
  return {
    turns,
    askedWithOptions: asked,
    legacyMisses: legacy,
    legacyMissRate: turns ? +(legacy / turns).toFixed(4) : 0,
    openDecisionMisses: current,
    openDecisionMissRate: turns ? +(current / turns).toFixed(4) : 0,
    byReason,
    samples: picked,
  };
}

// ── replay: a PostToolUse Bash hook ─────────────────────────────────────────────

/** @param {string[]} mainFiles @param {string} cutoff @param {string} hook */
function replayHook(mainFiles, cutoff, hook) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "hook-cost-"));
  const env = { ...process.env, TMPDIR: sandbox, CLAUDE_PLUGIN_DATA: sandbox };
  let calls = 0;
  let fired = 0;
  let chars = 0;
  /** @type {Record<string, number>} */
  const tags = {};
  for (const main of mainFiles) {
    /** @type {{ts: string, sid: string, agent: string | undefined, cmd: string}[]} */
    const bash = [];
    for (const f of [main, ...subagentFiles(main)]) {
      for (const e of readEntries(f, cutoff)) {
        if (e.type !== "assistant") continue;
        for (const b of D.blocks(e)) {
          if (b && b.type === "tool_use" && b.name === "Bash" && b.input && typeof b.input.command === "string") {
            bash.push({ ts: String(e.timestamp || ""), sid: String(e.sessionId || path.basename(main, ".jsonl")), agent: e.agentId, cmd: b.input.command });
          }
        }
      }
    }
    bash.sort((x, y) => (x.ts < y.ts ? -1 : x.ts > y.ts ? 1 : 0));
    for (const c of bash) {
      calls++;
      /** @type {Record<string, unknown>} */
      const payload = { session_id: c.sid, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: c.cmd }, tool_response: {} };
      if (c.agent) payload.agent_id = c.agent;
      const r = cp.spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), env, encoding: "utf8", timeout: 10000 });
      const out = (r.stdout || "").trim();
      if (!out) continue;
      let ctx = out;
      try {
        const j = JSON.parse(out);
        ctx = (j.hookSpecificOutput && j.hookSpecificOutput.additionalContext) || j.systemMessage || out;
      } catch {
        // plain stdout counts as is
      }
      fired++;
      chars += ctx.length;
      for (const m of ctx.matchAll(/\[([A-Z]\d+)\]/g)) tags[m[1]] = (tags[m[1]] || 0) + 1;
    }
  }
  return { hook: path.basename(hook), calls, fired, fireRate: calls ? +(fired / calls).toFixed(4) : 0, chars, tags };
}

// ── main ─────────────────────────────────────────────────────────────────────────

function main() {
  const a = parseArgs(process.argv.slice(2));
  const root = a.projects || path.join(os.homedir(), ".claude", "projects");
  /** @type {{cutoff: string, files: string[]}} */
  let corpus;
  if (a.corpus) {
    corpus = JSON.parse(fs.readFileSync(a.corpus, "utf8"));
  } else {
    corpus = { cutoff: new Date().toISOString(), files: pickCorpus(root, a.top, a.days) };
    if (a.saveCorpus) {
      fs.mkdirSync(path.dirname(path.resolve(a.saveCorpus)), { recursive: true });
      fs.writeFileSync(a.saveCorpus, JSON.stringify(corpus, null, 2));
    }
  }

  const mains = corpus.files.map((f) => readEntries(f, corpus.cutoff));
  const subs = corpus.files.flatMap((f) => subagentFiles(f).map((s) => readEntries(s, corpus.cutoff)));

  /** @type {Record<string, any>} */
  const report = { cutoff: corpus.cutoff, transcripts: corpus.files.length, subagentTranscripts: subs.length, observed: observed([...mains, ...subs]) };
  if (a.replayDecisions) report.decisions = replayDecisions(mains, a.samples);
  if (a.replayHook) report.replay = replayHook(corpus.files, corpus.cutoff, a.replayHook);

  if (a.json) {
    const { samples, ...rest } = report.decisions || {};
    if (report.decisions) report.decisions = rest;
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (samples && samples.length) process.stdout.write("\n--- samples (hand-check, not saved) ---\n" + samples.join("\n\n---\n") + "\n");
    return;
  }
  printReport(report);
}

/** @param {Record<string, any>} r */
function printReport(r) {
  const o = r.observed;
  console.log(`corpus: ${r.transcripts} transcripts + ${r.subagentTranscripts} subagent, cutoff ${r.cutoff}`);
  console.log(`bash calls: ${o.bashCalls}`);
  console.log(`hook text: firings ${o.totals.firings}, to model ${o.totals.modelChars} chars, user-only ${o.totals.userChars} chars, blocks ${o.totals.blocks}`);
  console.log("\nsource                                  firings  model-chars  user-chars  blocks");
  for (const [k, s] of Object.entries(o.bySource).sort((x, y) => y[1].modelChars + y[1].userChars - (x[1].modelChars + x[1].userChars))) {
    console.log(`${k.padEnd(40).slice(0, 40)}${String(s.firings).padStart(7)}${String(s.modelChars).padStart(13)}${String(s.userChars).padStart(12)}${String(s.blocks).padStart(8)}`);
  }
  console.log("\nevent             processes  p50ms  p90ms");
  for (const [k, e] of Object.entries(o.events)) console.log(`${k.padEnd(18)}${String(e.processes).padStart(9)}${String(e.p50).padStart(7)}${String(e.p90).padStart(7)}`);
  console.log("\nhook name (per call)          calls  procs-p50  procs-mean  wall-p50  wall-p90");
  for (const [k, c] of Object.entries(o.calls).sort((x, y) => y[1].calls - x[1].calls).slice(0, 12)) {
    console.log(`${k.padEnd(30).slice(0, 30)}${String(c.calls).padStart(6)}${String(c.procsP50).padStart(11)}${String(c.procsMean).padStart(12)}${String(c.wallP50).padStart(10)}${String(c.wallP90).padStart(10)}`);
  }
  if (r.decisions) {
    const d = r.decisions;
    console.log(`\ndecisions: ${d.turns} turns, ${d.askedWithOptions} asked with AskUserQuestion`);
    console.log(`  legacy open-question misses: ${d.legacyMisses} (${(d.legacyMissRate * 100).toFixed(1)}%)`);
    console.log(`  open-decision misses:        ${d.openDecisionMisses} (${(d.openDecisionMissRate * 100).toFixed(1)}%)  ${JSON.stringify(d.byReason)}`);
    if (d.samples.length) console.log("\n--- samples (hand-check, not saved) ---\n" + d.samples.join("\n\n---\n"));
  }
  if (r.replay) {
    const p = r.replay;
    console.log(`\nreplay ${p.hook}: ${p.calls} Bash calls, fired ${p.fired} (${(p.fireRate * 100).toFixed(1)}%), ${p.chars} chars  ${JSON.stringify(p.tags)}`);
  }
}

main();
