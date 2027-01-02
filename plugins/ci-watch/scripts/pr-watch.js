#!/usr/bin/env node
// @ts-check
/**
 * pr-watch: wait on ONE pull request until something needs a person, then print one line and
 * exit. Run it with run_in_background: true; its exit is the wake-up. It exists because an
 * armed PR (auto-merge or the merge queue) is NOT a wait that ends on its own: GitHub neither
 * merges nor closes a PR whose required check went red, and a PR the merge queue ejected is
 * open, unarmed and silent. Measured: nix-config #1184's required check went red 20 s after
 * opening and a merged/closed-only watcher hid it (2027-01-02); skills #175/#204 and
 * nix-config #1131/#1157 left the queue as `failed_checks` and stayed open.
 *
 *   node pr-watch.js --pr <number | PR url> [--repo <owner/name>] [--timeout <s>]
 *
 * The FIRST of these ends it (the exit codes are ci-watch.js's one EXIT table):
 *   MERGED        0  merged
 *   RED           1  a required check's bucket is `fail` or `cancel` (named, with its link),
 *                    even while others still run; or DEQUEUED: it was armed or queued, and is
 *                    now open with neither (the queue's removal reason is named); or CONFLICT:
 *                    GitHub reads it as conflicting with its base (`DIRTY`) two polls running
 *   STILL_RUNNING 4  the timeout passed with the PR still open (what is still pending is named)
 *   QUOTA_EXHAUSTED 5 / WATCH_FAILED 9  `gh` kept failing: rate limit, or anything else (also
 *                    when the timeout falls while the last poll failed: a blind watcher never
 *                    reports STILL_RUNNING)
 *   CLOSED        7  closed without merging
 *   READY         8  never armed, and every required check passed: nothing will merge it, so
 *                    a person must (held for PR_WATCH_READY_GRACE_S first, so a PR that
 *                    arms itself a few seconds after opening does not wake anyone)
 *   usage         64
 *
 * One poll is one GraphQL read (state, arming, queue entry, last queue removal) plus one
 * `gh pr checks --required --json` (gh's own notion of required, rulesets included). Measured
 * on gh 2.106.1: with --json a failing check still exits 0, and a PR with no checks yet exits
 * 1 with "no (required) checks reported on the '<branch>' branch", which counts as pending.
 * A push to the PR branch WHILE it waits needs no new watch: each poll reads the current head's
 * checks. Once it has ended (RED, DEQUEUED, CONFLICT), start a new one after the fix or re-arm.
 *
 * Tunables (env, seconds): PR_WATCH_POLL_S 30, PR_WATCH_TIMEOUT_S 2700 (or --timeout),
 * PR_WATCH_READY_GRACE_S 120; count: PR_WATCH_MAX_FAILS 5 consecutive gh failures.
 * `gh` is CI_WATCH_GH, like ci-watch.js, so the same fixture stub drives both.
 */
"use strict";

const { execFileSync } = require("node:child_process");
const { EXIT, QUOTA_TEXT, errMsg, num, sleep, GH } = require("./ci-watch.js");

const T = {
  poll: num("PR_WATCH_POLL_S", 30),
  timeout: num("PR_WATCH_TIMEOUT_S", 2700),
  grace: num("PR_WATCH_READY_GRACE_S", 120),
  maxFails: Math.max(1, Math.floor(num("PR_WATCH_MAX_FAILS", 5))),
};
const RED_BUCKETS = new Set(["fail", "cancel"]);
const OK_BUCKETS = new Set(["pass", "skipping"]);
const NO_CHECKS = /no (required )?checks reported/i;

const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  state title url isDraft mergeStateStatus autoMergeRequest{enabledAt} mergeQueueEntry{state}
  timelineItems(last:1,itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT]){nodes{... on RemovedFromMergeQueueEvent{reason}}}}}}`;

/** @param {string[]} args */
const gh = (args) => execFileSync(GH, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 << 20, timeout: 30_000 });

/**
 * @typedef {{ state: string, title: string, url: string, isDraft: boolean, mergeStateStatus?: string, autoMergeRequest: object | null,
 *   mergeQueueEntry: { state: string } | null, timelineItems: { nodes: { reason?: string }[] } }} Pr
 * @typedef {{ name: string, bucket: string, link?: string, workflow?: string }} Check
 */

/** @param {string} repo @param {number} number @returns {Pr} */
function readPr(repo, number) {
  const [owner, name] = repo.split("/");
  const out = gh(["api", "graphql", "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${number}`, "-f", `query=${QUERY}`]);
  const pr = JSON.parse(out)?.data?.repository?.pullRequest;
  if (!pr || typeof pr.state !== "string") throw new Error(`no pull request ${repo}#${number} (${out.slice(0, 200)})`);
  return pr;
}

/** @param {string} repo @param {number} number @returns {Check[]} */
function readChecks(repo, number) {
  const args = ["pr", "checks", String(number), "--repo", repo, "--required", "--json", "name,bucket,link,workflow"];
  let out;
  try {
    out = gh(args);
  } catch (e) {
    const x = /** @type {{ stdout?: unknown, stderr?: unknown }} */ (e);
    const text = `${x.stdout || ""}\n${x.stderr || ""}`;
    if (NO_CHECKS.test(text)) return [];
    // A non-zero exit that still printed the JSON (gh's exit 8 "pending", without --json) is data.
    if (/^\s*\[/.test(String(x.stdout || ""))) out = String(x.stdout);
    else throw e;
  }
  const list = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error(`gh pr checks: not a list (${out.slice(0, 200)})`);
  return list;
}

/** @param {Check} c */
const named = (c) => `${c.workflow ? `${c.workflow} / ` : ""}${c.name} (${c.bucket})${c.link ? ` ${c.link}` : ""}`;

/**
 * @param {string} status @param {string} label @param {Pr | null} pr @param {string} detail
 */
const line = (status, label, pr, detail) =>
  `pr-watch ${status}: ${label}${pr ? ` "${pr.title}"` : ""}${detail ? ` — ${detail}` : ""}${pr ? ` — ${pr.url}` : ""}`;

/**
 * The watch loop. Pure of process state apart from time and gh, so the cases drive it through
 * the CLI with a stub.
 * @param {string} repo @param {number} number @param {number} timeoutS
 * @returns {{ code: number, text: string }}
 */
function watch(repo, number, timeoutS) {
  const label = `${repo}#${number}`;
  const deadline = Date.now() + timeoutS * 1000;
  let everArmed = false;
  let unarmedPolls = 0;
  let dirtyPolls = 0;
  /** @type {unknown} */
  let lastErr = null;
  /** @type {number | null} */
  let readySince = null;
  let fails = 0;
  let quota = false;
  /** @type {Pr | null} */
  let pr = null;
  /** @type {Check[]} */
  let checks = [];
  for (;;) {
    try {
      pr = readPr(repo, number);
      if (pr.state === "MERGED") return { code: EXIT.GREEN, text: line("MERGED", label, pr, "") };
      if (pr.state === "CLOSED") return { code: EXIT.CLOSED, text: line("CLOSED", label, pr, "closed without merging") };
      checks = readChecks(repo, number);
      fails = 0;
      quota = false;
    } catch (e) {
      fails++;
      lastErr = e;
      quota = QUOTA_TEXT.test(errMsg(e));
      if (fails >= T.maxFails) {
        const status = quota ? "QUOTA_EXHAUSTED" : "WATCH_FAILED";
        return { code: quota ? EXIT.QUOTA_EXHAUSTED : EXIT.WATCH_FAILED, text: line(status, label, null, `gh failed ${fails}x in a row: ${errMsg(e)}`) };
      }
      if (Date.now() + T.poll * 1000 > deadline) break;
      sleep(T.poll);
      continue;
    }
    const bad = checks.filter((c) => RED_BUCKETS.has(c.bucket));
    if (bad.length) return { code: EXIT.RED, text: line("RED", label, pr, `required check(s) ${bad.map(named).join("; ")}`) };
    // GitHub computes mergeability lazily (UNKNOWN first), so DIRTY must hold two polls running.
    if (pr.mergeStateStatus === "DIRTY") {
      if (++dirtyPolls >= 2) return { code: EXIT.RED, text: line("CONFLICT", label, pr, "it conflicts with its base branch; nothing will merge it until a person resolves that") };
    } else dirtyPolls = 0;

    if (pr.autoMergeRequest || pr.mergeQueueEntry) {
      everArmed = true;
      unarmedPolls = 0;
    } else if (everArmed) {
      // Two polls in a row, so the auto-merge -> queue hand-over is never read as a disarm.
      if (++unarmedPolls >= 2) {
        const reason = pr.timelineItems?.nodes?.[0]?.reason;
        const why = reason ? `left the merge queue: ${reason}` : "auto-merge was turned off";
        return { code: EXIT.RED, text: line("DEQUEUED", label, pr, `${why}; open and unarmed, nothing will merge it`) };
      }
    } else if (checks.length && checks.every((c) => OK_BUCKETS.has(c.bucket))) {
      readySince ??= Date.now();
      if (Date.now() - readySince >= T.grace * 1000)
        return { code: EXIT.READY, text: line("READY", label, pr, `required checks pass and it is not armed${pr.isDraft ? " (draft)" : ""}: a person must merge it`) };
    } else readySince = null;

    if (Date.now() + T.poll * 1000 > deadline) break;
    sleep(T.poll);
  }
  if (fails) {
    const status = quota ? "QUOTA_EXHAUSTED" : "WATCH_FAILED";
    return { code: quota ? EXIT.QUOTA_EXHAUSTED : EXIT.WATCH_FAILED, text: line(status, label, null, `timed out after ${timeoutS}s with gh failing (${fails}x): ${errMsg(lastErr)}`) };
  }
  const pending = checks.filter((c) => !OK_BUCKETS.has(c.bucket) && !RED_BUCKETS.has(c.bucket));
  const detail = `open after ${timeoutS}s; ${pending.length ? `pending: ${pending.map(named).join("; ")}` : checks.length ? "required checks pass" : "no required checks reported"}${everArmed ? ", armed" : ", not armed"}`;
  return { code: EXIT.STILL_RUNNING, text: line("STILL_RUNNING", label, pr, detail) };
}

/** @param {string[]} argv */
function cli(argv) {
  /** @type {{ pr?: string, repo?: string, timeout?: string }} */
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if ((k === "--pr" || k === "--repo" || k === "--timeout") && v) {
      o[/** @type {"pr" | "repo" | "timeout"} */ (k.slice(2))] = v;
      i++;
    } else return usage();
  }
  if (!o.pr) return usage();
  let repo = o.repo || "";
  let number = NaN;
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/.exec(o.pr);
  if (url) {
    repo ||= url[1];
    number = Number(url[2]);
  } else if (/^\d+$/.test(o.pr)) number = Number(o.pr);
  const timeoutS = o.timeout === undefined ? T.timeout : Number(o.timeout);
  if (!Number.isInteger(number) || number < 1 || !Number.isFinite(timeoutS) || timeoutS < 0) return usage();
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) return usage();
  if (!repo) {
    try {
      repo = JSON.parse(gh(["repo", "view", "--json", "nameWithOwner"])).nameWithOwner;
    } catch (e) {
      process.stderr.write(`pr-watch: cannot resolve the repo (pass --repo): ${errMsg(e)}\n`);
      return EXIT.USAGE;
    }
  }
  const r = watch(repo, number, timeoutS);
  process.stdout.write(r.text + "\n");
  return r.code;
}

function usage() {
  process.stderr.write("usage: pr-watch.js --pr <number | PR url> [--repo <owner/name>] [--timeout <s>]\n");
  return EXIT.USAGE;
}

if (require.main === module) process.exitCode = cli(process.argv.slice(2));

module.exports = { watch, readChecks, NO_CHECKS };
