#!/usr/bin/env node
// @ts-check
/**
 * ci-watch: wait on every GitHub Actions run (or GitLab pipeline) that a commit pushed to
 * the default branch triggered. EVERY outcome writes a JSON report and prints a summary: a
 * one-line FYI when they pass (GREEN), the resolved detail when red, nothing checked it,
 * still running at the ceiling, or the watch itself failing. A green push and a lost
 * watch must never look the same, so green is never silent.
 *
 *   node ci-watch.js [--sha <sha>] [--repo <owner/name> | gitlab.com/<path>] [--cwd <dir>]
 *       CLI. The forge comes from --repo, else from the checkout's `origin` URL. Exit 0 green
 *       (the GREEN line on stdout), 1 red, 3 no runs, 4 still running, 5 GitHub quota
 *       exhausted, 6 superseded (cancelled by a newer push), 64 usage/lookup error.
 *   node ci-watch.js --hook
 *       PostToolUse(Bash) asyncRewake hook. Exit 0 only for not-a-push-to-default (or a
 *       sha already watched). A watched push always exits 2, which wakes the session with
 *       the summary (stderr) — including GREEN, as a one-line FYI.
 *
 * Everything comes from `gh` (GitHub), `glab` (GitLab, gitlab.com remotes) and `git`; there
 * is no model in this loop. Each forge is one adapter that returns runs and jobs in the
 * same shape, so the wait, the verdict and the report are shared. A GitLab pipeline is a
 * "run"; its jobs carry no steps, so `step` is null and the excerpt is cut by error line. The traps it is
 * built around are silent-instruments' §C:
 * - A short sha matches no runs (C10), so every sha is a full 40 chars.
 * - Zero runs, or runs that all skipped, is NOT green: something must have succeeded.
 * - Runs register late (a `workflow_run` chain starts when its parent ENDS), so "done"
 *   means every run completed AND the set has not changed for SETTLE_S.
 * - A commit can carry older runs from a PR or another branch; the hook counts only runs
 *   created since the push.
 * - `--log-failed` loses step attribution, so the failing step's lines come from the raw
 *   job log, cut by the step's own start/end timestamps.
 * - `glab api projects/<group%2Fname>/repository/…` answers 404 where the same path by
 *   numeric project id answers 200 (measured, glab 1.110.0), so the GitLab adapter resolves
 *   the id once and uses it for every later call.
 * - A GitLab job with `allow_failure: true` is a warning, not a cause; it is never reported.
 *
 * GitHub's REST quota (5,000/h per account) is shared by every watcher and every other `gh`
 * call on the machine, so the GitHub poll is built not to multiply it:
 * - Watchers SHARE one runs list per repo (`actions/runs?created>=…`, filtered by head_sha
 *   here), through a cache file + lock file in <dir>/cache. Whoever finds the cache older
 *   than POLL_S refreshes it; everyone else reads it. N concurrent pushes to one repo cost one
 *   list call per interval, not N. A truncated list (more runs than MAX_PAGES pages) is
 *   never trusted for a sha: that watcher falls back to its own `head_sha` query.
 * - Every REST call goes through `gh api -i`, and its X-RateLimit-Remaining/-Reset headers
 *   land in one shared <dir>/cache/rate-github.json. Below RATE_FLOOR remaining, the poll
 *   interval stretches toward the reset; at 0, the watcher makes NO call and sleeps to the
 *   reset plus jitter while that fits under the ceiling.
 * - A quota failure is QUOTA_EXHAUSTED with the reset time, never WATCH_FAILED: "GitHub said
 *   wait" and "the watch broke" need different actions.
 * - A run whose every non-success is `cancelled`, on a sha its branch has since moved past,
 *   is SUPERSEDED (a newer push cancelled it through a per-ref concurrency group), a one-line
 *   FYI like GREEN. If the sha is still the tip, or the lookup fails, it stays RED.
 *
 * Tunables (env, seconds): CI_WATCH_APPEAR_S 180, CI_WATCH_SETTLE_S 90, CI_WATCH_POLL_S 20,
 * CI_WATCH_CEILING_S 2700 (clamped to 2700), CI_WATCH_JITTER_S 10, CI_WATCH_INDEX_S 60 and
 * CI_WATCH_INDEX_BACKOFF_S 1 (the not-yet-indexed sha retry, below), CI_WATCH_BG_WAIT_S 900
 * (how long a backgrounded push is waited for, below); counts: CI_WATCH_RATE_FLOOR
 * 200, CI_WATCH_MAX_PAGES 3. Each gh/glab call times out at 30 s and a
 * report reads at most 5 failed jobs, so the worst case stays under hooks.json's 3600 s timeout
 * and the script reports STILL_RUNNING instead of being killed silently. Quota sleeps count
 * against the same ceiling. CI_WATCH_DIR is
 * the report dir (default $CLAUDE_PLUGIN_DATA, else <tmp>/ci-watch). CI_WATCH_GH /
 * CI_WATCH_GLAB / CI_WATCH_GIT swap the binaries (tests).
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** @typedef {import('@anthropic-ai/claude-agent-sdk').PostToolUseHookInput} PostToolUseHookInput */
/** @typedef {"github" | "gitlab"} ForgeName */
/** @typedef {{ forge: ForgeName, repo: string, branch: string, host?: string, pid?: number }} RepoRef */
/** @typedef {RepoRef & { sha: string, since?: number }} Target */
/** @typedef {{ databaseId: number, workflowName: string, event: string, status: string, conclusion: string, url: string, createdAt: string, headSha?: string, headBranch?: string }} Run */
/** @typedef {{ remaining: number, reset: number, at: number }} Rate  reset and at in epoch ms */
/** @typedef {{ number: number, name: string, conclusion: string, startedAt?: string, completedAt?: string }} Step */
/** @typedef {{ databaseId: number, name: string, conclusion: string, url: string, steps: Step[] }} Job */
/** @typedef {{ n: number, text: string }} LogLine */
/** @typedef {{ f: Failure, step: Step | null, jc: string }} Found */
/** @typedef {{ ts: RegExp, isErr: (text: string) => boolean, clean: (text: string) => string }} LogFormat */
/**
 * @typedef {{
 *   run_id: number, workflow: string, run_url: string, conclusion: string,
 *   job_id: number | null, job: string | null, job_url: string | null,
 *   step: { number: number, name: string, started_at: string | null, completed_at: string | null } | null,
 *   log: { total_lines: number, error_lines: number[], lines: LogLine[] } | { error: string } | null,
 *   commands: { view: string, rerun: string }
 * }} Failure
 */
/**
 * @typedef {{
 *   schema: "ci-watch/report@1",
 *   status: "GREEN" | "RED" | "NO_RUNS" | "STILL_RUNNING" | "WATCH_FAILED" | "QUOTA_EXHAUSTED" | "SUPERSEDED",
 *   repo: string, branch: string, sha: string, subject: string, commit_url: string,
 *   changed_files: string[], started_at: string, finished_at: string, note: string,
 *   runs: { id: number, workflow: string, event: string, status: string, conclusion: string, url: string }[],
 *   failures: Failure[], pending: string[]
 * }} Report
 */

const PASS = new Set(["success", "skipped", "neutral"]);
const SHA40 = /^[0-9a-f]{40}$/;
// The one exit table for both watchers. CLOSED, READY and WATCH_FAILED are pr-watch.js's only
// (GREEN there is MERGED); 2 stays unused because the hook's exit 2 means "wake".
const EXIT = { GREEN: 0, RED: 1, NO_RUNS: 3, STILL_RUNNING: 4, QUOTA_EXHAUSTED: 5, SUPERSEDED: 6, CLOSED: 7, READY: 8, WATCH_FAILED: 9, USAGE: 64 };
const MAX_FAILED_JOBS = 5;

/** @param {string} name @param {number} dflt */
const num = (name, dflt) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : dflt;
};
/** The hard cap on CI_WATCH_CEILING_S: every limit derived from it reads this. */
const CEILING_MAX_S = 2700;
const T = {
  appear: num("CI_WATCH_APPEAR_S", 180),
  settle: num("CI_WATCH_SETTLE_S", 90),
  poll: num("CI_WATCH_POLL_S", 20),
  ceiling: Math.min(num("CI_WATCH_CEILING_S", CEILING_MAX_S), CEILING_MAX_S),
  jitter: num("CI_WATCH_JITTER_S", 10),
  index: num("CI_WATCH_INDEX_S", 60),
  bgWait: num("CI_WATCH_BG_WAIT_S", 900),
  indexBackoff: num("CI_WATCH_INDEX_BACKOFF_S", 1),
};
const RATE_FLOOR = num("CI_WATCH_RATE_FLOOR", 200);
const MAX_PAGES = Math.max(1, Math.floor(num("CI_WATCH_MAX_PAGES", 3)));
/** The hook and the CLI set this at start; quota sleeps never run past it. */
let deadline = Date.now() + T.ceiling * 1000;

/** @param {number} s */
const sleep = (s) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.round(s * 1000));
const now = () => new Date().toISOString();
const reportDir = () => process.env.CI_WATCH_DIR || process.env.CLAUDE_PLUGIN_DATA || path.join(os.tmpdir(), "ci-watch");

/**
 * @param {string} bin @param {string[]} args @param {string} [cwd]
 * @returns {string}
 */
function capture(bin, args, cwd) {
  return execFileSync(bin, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20, timeout: 30_000 });
}
const GH = process.env.CI_WATCH_GH || "gh";
const GLAB = process.env.CI_WATCH_GLAB || "glab";
const GIT = process.env.CI_WATCH_GIT || "git";

/** GitHub said "wait": the primary quota is spent, or a secondary limit tripped. Not a broken watch. */
class QuotaError extends Error {
  /** @param {string} message @param {number | null} reset epoch ms, null when unknown @param {"primary" | "secondary"} kind */
  constructor(message, reset, kind) {
    super(message);
    this.reset = reset;
    this.kind = kind;
  }
}
const QUOTA_TEXT = /rate limit|abuse detection/i;

/** @param {number} ms */
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const cacheDir = () => path.join(reportDir(), "cache");

// A `watched-*` marker dedupes the hooks one push fires AND a re-push of the same sha (an
// "Everything up-to-date" push must not wake twice), so it outlives its watch on purpose.
// Older than this it guards nothing: the worst-case watch is about 52 min. Nothing removed
// them before 1.8.0 — measured 2026-12-21: 906 markers on one machine.
const MARKER_TTL_MS = 2 * 60 * 60 * 1000;

// Remove `watched-*` markers older than the TTL, on every watched push. Best effort: any
// error leaves the file in place.
function sweepMarkers() {
  try {
    const dir = reportDir();
    const cut = Date.now() - MARKER_TTL_MS;
    for (const n of fs.readdirSync(dir)) {
      if (!n.startsWith("watched-")) continue;
      const f = path.join(dir, n);
      try {
        if (fs.statSync(f).mtimeMs < cut) fs.unlinkSync(f);
      } catch {
        // raced with another sweeper, or unreadable: leave it
      }
    }
  } catch {
    // no dir yet
  }
}
const rateFile = () => path.join(cacheDir(), "rate-github.json");

/** Write a file whole or not at all (tmp + rename), so a concurrent reader never sees half. @param {string} file @param {unknown} data */
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
/** @param {string} file @returns {any} null when missing or unreadable */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
/** @returns {Rate | null} */
const readRate = () => readJson(rateFile());
/** @param {Rate} r */
function saveRate(r) {
  try {
    writeAtomic(rateFile(), r);
  } catch {
    // An unwritable dir costs the sharing, not the watch.
  }
}

/**
 * Split `gh api -i` output into its headers (lower-cased) and body.
 * @param {string} raw @returns {{ status: number, headers: Record<string, string>, body: string }}
 */
function parseHttp(raw) {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!/^HTTP\/\S+ \d{3}/.test(raw) || !m) return { status: 0, headers: {}, body: raw };
  const head = raw.slice(0, m.index).split(/\r?\n/);
  /** @type {Record<string, string>} */
  const headers = {};
  for (const l of head.slice(1)) {
    const i = l.indexOf(":");
    if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  }
  return { status: Number(head[0].split(" ")[1]), headers, body: raw.slice(m.index + m[0].length) };
}

/** Record the quota a response reported. @param {Record<string, string>} h */
function noteRate(h) {
  const remaining = Number(h["x-ratelimit-remaining"]);
  const reset = Number(h["x-ratelimit-reset"]);
  if (h["x-ratelimit-remaining"] !== undefined && Number.isFinite(remaining) && Number.isFinite(reset)) {
    saveRate({ remaining, reset: reset * 1000, at: Date.now() });
  }
}

/**
 * The reset of the spent quota, from `gh api rate_limit` — which GitHub does not count
 * against the quota. Null when even that fails.
 * @returns {number | null}
 */
function lookupReset() {
  try {
    const core = JSON.parse(capture(GH, ["api", "rate_limit"])).resources.core;
    saveRate({ remaining: Number(core.remaining), reset: Number(core.reset) * 1000, at: Date.now() });
    return Number(core.reset) * 1000;
  } catch {
    return null;
  }
}

/**
 * Turn a failed gh call into a QuotaError when GitHub refused on quota; anything else is
 * rethrown unchanged (and stays WATCH_FAILED).
 * @param {unknown} e @returns {never}
 */
function rethrow(e) {
  const x = /** @type {{ stdout?: unknown, stderr?: unknown }} */ (e || {});
  const res = parseHttp(String(x.stdout || ""));
  noteRate(res.headers);
  const text = `${String(x.stderr || "")} ${res.body}`;
  if (!QUOTA_TEXT.test(text) && res.status !== 429) throw e;
  const secondary = /secondary|abuse/i.test(text) || res.headers["retry-after"] !== undefined;
  /** @type {number | null} */
  let reset = null;
  if (secondary) reset = Date.now() + 1000 * (Number(res.headers["retry-after"]) || 60);
  else if (res.headers["x-ratelimit-reset"]) reset = Number(res.headers["x-ratelimit-reset"]) * 1000;
  else reset = lookupReset();
  throw new QuotaError(errMsg(e), reset, secondary ? "secondary" : "primary");
}

/**
 * Before a REST call: when the shared state says the quota is spent, make no call. Sleep to
 * the reset plus jitter if that fits before the deadline, else give up as QuotaError.
 */
function quotaGate() {
  const r = readRate();
  if (!r || r.remaining > 0 || r.reset <= Date.now()) return;
  const until = r.reset + Math.random() * T.jitter * 1000;
  if (until > deadline) throw new QuotaError(`the GitHub REST quota is spent until ${iso(r.reset)}`, r.reset, "primary");
  sleep((until - Date.now()) / 1000);
}

/**
 * The poll interval for the quota left. Above RATE_FLOOR it is POLL_S. Below, it stretches
 * linearly toward the time left to the reset: at FLOOR/2 remaining, half way there.
 * @param {Rate | null} r @param {number} [at] @returns {number} seconds
 */
function pollInterval(r, at = Date.now()) {
  if (!r || r.remaining >= RATE_FLOOR || r.reset <= at) return T.poll;
  const toReset = (r.reset - at) / 1000;
  return Math.max(T.poll, T.poll + (toReset - T.poll) * (1 - Math.max(0, r.remaining) / RATE_FLOOR));
}

/** @param {string[]} args @param {string} [cwd] @returns {any} */
const gh = (args, cwd) => {
  try {
    return JSON.parse(capture(GH, args, cwd));
  } catch (e) {
    return rethrow(e);
  }
};
/**
 * One REST call through `gh api -i`: gated on the shared quota, and its rate headers saved.
 * @param {string} endpoint @returns {any}
 */
function ghApi(endpoint) {
  quotaGate();
  let raw;
  try {
    raw = capture(GH, ["api", "-i", endpoint]);
  } catch (e) {
    return rethrow(e);
  }
  const res = parseHttp(raw);
  noteRate(res.headers);
  return JSON.parse(res.body);
}

/**
 * Run `fetch` at most once per POLL_S per key across every watcher on this machine. A fresh
 * cache entry is read; a stale one is refreshed by whoever takes the lock; the rest wait for
 * that refresh rather than calling too. A lock older than 60 s is a dead holder's and is
 * taken over. Any cache trouble (an unwritable dir) falls back to a direct call.
 * `usable` lets a caller treat a fresh entry that cannot serve it as stale, so it refreshes
 * the shared entry (for everyone) instead of working around it.
 * @template V @param {string} key @param {() => V} fetch
 * @param {(v: V) => boolean} [usable] @returns {V}
 */
function shared(key, fetch, usable = () => true) {
  const file = path.join(cacheDir(), `${key}.json`);
  const lock = `${file}.lock`;
  const fresh = () => {
    const c = readJson(file);
    return c && Date.now() - c.at < T.poll * 1000 && usable(c.value) ? c : null;
  };
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
  } catch {
    return fetch();
  }
  const waitUntil = Date.now() + 35_000; // past one gh call's 30 s timeout
  for (;;) {
    const c = fresh();
    if (c) return c.value;
    let fd = -1;
    try {
      fd = fs.openSync(lock, "wx");
    } catch (e) {
      if (/** @type {{ code?: string }} */ (e).code !== "EEXIST") return fetch();
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 60_000) fs.unlinkSync(lock);
      } catch {
        // The holder finished between the open and the stat: loop and read its result.
      }
    }
    if (fd >= 0) {
      try {
        const value = fetch();
        try {
          writeAtomic(file, { at: Date.now(), value });
        } catch {
          // Unwritable: this watcher still has its answer.
        }
        return value;
      } finally {
        fs.closeSync(fd);
        try {
          fs.unlinkSync(lock);
        } catch {
          // Already taken over as stale.
        }
      }
    }
    if (Date.now() > waitUntil) return fetch();
    sleep(Math.min(0.05, T.poll / 4));
  }
}

/** @param {any} r REST workflow run @returns {Run} */
const restRun = (r) => ({
  databaseId: r.id,
  workflowName: r.name,
  event: r.event,
  status: r.status,
  conclusion: r.conclusion || "",
  url: r.html_url,
  createdAt: r.created_at,
  headSha: r.head_sha,
  headBranch: r.head_branch,
});
/** A repo name as a file-name part. @param {string} repo */
const slug = (repo) => repo.replace(/\//g, "--");
/** The directory where active watchers of one repo branch register their `since`. @param {Target} t */
const activeDir = (t) => path.join(cacheDir(), `active-${slug(t.repo)}--${t.branch.replace(/\//g, "--")}`);
/** A watcher's registration counts for at most the ceiling plus slack, so a crashed one ages out. */
const ACTIVE_MAX_MS = (CEILING_MAX_S + 600) * 1000;

/**
 * Every run on the repo's branch created since the EARLIEST active watcher's `since`: one
 * list serves every watcher of that branch. `complete` is false when the runs did not fit in
 * MAX_PAGES pages, and then no watcher trusts it for its sha.
 * @param {Target} t @returns {{ from: number, complete: boolean, runs: Run[] }}
 */
function branchRuns(t) {
  let from = /** @type {number} */ (t.since);
  try {
    for (const f of fs.readdirSync(activeDir(t))) {
      const p = path.join(activeDir(t), f);
      const since = Number(fs.readFileSync(p, "utf8"));
      if (Date.now() - fs.statSync(p).mtimeMs < ACTIVE_MAX_MS && Number.isFinite(since)) from = Math.min(from, since);
    }
  } catch {
    // No registry: this watcher's own window.
  }
  /** @type {Run[]} */
  const runs = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const q = `branch=${encodeURIComponent(t.branch)}&created=${encodeURIComponent(">=" + iso(from))}&per_page=100&page=${page}&exclude_pull_requests=true`;
    const r = ghApi(`repos/${t.repo}/actions/runs?${q}`);
    const got = (r.workflow_runs || []).map(restRun);
    runs.push(...got);
    if (got.length === 0 || runs.length >= Number(r.total_count)) return { from, complete: true, runs };
  }
  return { from, complete: false, runs };
}
/** @param {string} host @param {string} endpoint @returns {string} */
const glabRaw = (host, endpoint) => capture(GLAB, ["api", "--hostname", host, endpoint]);
/** @param {string} host @param {string} endpoint @returns {any} */
const glab = (host, endpoint) => JSON.parse(glabRaw(host, endpoint));
/** @param {string[]} args @param {string} cwd */
const git = (args, cwd) => capture(GIT, args, cwd).trim();

/**
 * The forge a remote URL points at, or null for anything else (which stays quiet). GitLab
 * is gitlab.com only: nothing here says which other hosts are GitLab, and guessing would
 * point glab at a host it has no login for.
 * @param {string} url
 * @returns {{ forge: "github" } | { forge: "gitlab", host: string, path: string } | null}
 */
function forgeOf(url) {
  if (/github\.com[:/]/.test(url)) return { forge: "github" };
  // scp form `git@gitlab.com:g/r.git`, or a URL `https://[user@]gitlab.com[:port]/g/r.git`.
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?(gitlab\.com)(?::\d+)?\/|(?:[^@/]+@)?(gitlab\.com):)(.+?)(?:\.git)?\/*$/.exec(url.trim());
  return m ? { forge: "gitlab", host: m[1] || m[2], path: m[3] } : null;
}

/** @param {string} s */
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const TS = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?(.*)$/;

/** GitLab's pipeline states that will not move on their own. `manual` waits on a human, so it wakes. */
const GL_DONE = new Set(["success", "failed", "canceled", "skipped", "manual"]);
/** @type {Record<"github" | "gitlab", LogFormat>} */
const LOG_FORMAT = {
  github: { ts: TS, isErr: (t) => t.includes("##[error]"), clean: (t) => stripAnsi(t) },
  // A GitLab trace line is `<ts> <stream><O|E>[ +]<text>`. Section markers carry a bare
  // `\r` mid-line, which `.` does not match, hence `[^]` in the timestamp split.
  gitlab: {
    ts: /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?([^]*)$/,
    isErr: (t) => /^ERROR: /.test(t),
    clean: (t) => stripAnsi(t.replace(/^\d\d[OE][ +]/, "").replace(/section_(?:start|end):\d+:[^\r\n]*?\r/g, "")),
  },
};

/**
 * One adapter per forge. Each returns runs and jobs in the GitHub shape (`Run`, `Job`), so
 * waiting, the verdict, the report and the summary are forge-blind.
 */
const FORGES = {
  github: {
    /** @param {{ cwd?: string, repo?: string }} o @returns {RepoRef} */
    repoOf(o) {
      const view = gh(["repo", "view", ...(o.repo ? [o.repo] : []), "--json", "nameWithOwner,defaultBranchRef"], o.cwd);
      return { forge: "github", repo: String(view.nameWithOwner), branch: String(view.defaultBranchRef && view.defaultBranchRef.name) };
    },
    /** @param {RepoRef} t @param {string} ref @returns {string} */
    sha: (t, ref) => String(ghApi(`repos/${t.repo}/commits/${ref}`).sha),
    /**
     * A hook watch (it has `since`) reads the branch's shared list; a by-hand watch, or a
     * list too long to trust, asks for its own sha (shared too, by watchers of that sha).
     * @param {Target} t @returns {Run[]}
     */
    runs(t) {
      if (t.since) {
        // A cached list fetched before this watcher registered may start after its `since`
        // (two pushes watched at once, the later-registered one with the earlier start).
        // Treat that list as stale: the refresh reads the registry, which now holds this
        // watcher, so its window is covered and the branch keeps ONE shared list. Measured:
        // before this, 2 of 50 concurrent pairs fell back to a per-sha query.
        const since = /** @type {number} */ (t.since);
        const b = shared(
          `runs-${slug(t.repo)}--${t.branch.replace(/\//g, "--")}`,
          () => branchRuns(t),
          (v) => !v.complete || v.from <= since,
        );
        if (b.complete && b.from <= since) return b.runs.filter((r) => r.headSha === t.sha);
      }
      return shared(`runs-${slug(t.repo)}-${t.sha}`, () =>
        (ghApi(`repos/${t.repo}/actions/runs?head_sha=${t.sha}&per_page=100&exclude_pull_requests=true`).workflow_runs || []).map(restRun),
      );
    },
    /** @param {Target} t @param {Run} run @returns {Job[]} */
    jobs: (t, run) => gh(["run", "view", String(run.databaseId), "--repo", t.repo, "--json", "jobs"]).jobs || [],
    /** @param {Target} t @param {number} id */
    log(t, id) {
      quotaGate();
      try {
        return capture(GH, ["api", `repos/${t.repo}/actions/jobs/${id}/logs`, "--allow-escape-sequences"]);
      } catch (e) {
        return rethrow(e);
      }
    },
    /** @param {Target} t @returns {{ subject: string, files: string[] }} */
    commit(t) {
      const c = ghApi(`repos/${t.repo}/commits/${t.sha}`);
      return { subject: String(c.commit && c.commit.message).split("\n")[0], files: (c.files || []).map((/** @type {{ filename: string }} */ f) => f.filename) };
    },
    /** @param {Target} t */
    commitUrl: (t) => `https://github.com/${t.repo}/commit/${t.sha}`,
    /** True when `sha` is the tip of the branch or behind it (so it is ON the branch). @param {Target} t */
    onBranch(t) {
      const st = String(ghApi(`repos/${t.repo}/compare/${t.sha}...${t.branch}`).status);
      return st === "identical" || st === "ahead";
    },
    /**
     * True only when `branch` has moved strictly past the sha (compare says `ahead`): a newer
     * push exists. The tip itself, a diverged or behind sha, or any error is NOT superseded.
     * @param {Target} t @param {string} branch
     */
    movedPast(t, branch) {
      try {
        return String(ghApi(`repos/${t.repo}/compare/${t.sha}...${encodeURIComponent(branch)}`).status) === "ahead";
      } catch {
        return false;
      }
    },
    /** @param {Target} t @param {Run} run @param {Job | null} _job */
    commands: (t, run, _job) => ({ view: `gh run view ${run.databaseId} --repo ${t.repo}`, rerun: `gh run rerun ${run.databaseId} --repo ${t.repo} --failed` }),
    viewSuffix: " --log-failed",
  },
  gitlab: {
    /** @param {{ host: string, path: string }} o @returns {RepoRef} */
    repoOf(o) {
      const p = glab(o.host, `projects/${encodeURIComponent(o.path)}`);
      return { forge: "gitlab", repo: String(p.path_with_namespace), branch: String(p.default_branch), host: o.host, pid: Number(p.id) };
    },
    /** @param {RepoRef} t @param {string} ref @returns {string} */
    sha: (t, ref) => String(glab(String(t.host), `projects/${t.pid}/repository/commits/${encodeURIComponent(ref)}`).id),
    /** @param {Target} t @returns {Run[]} */
    runs: (t) =>
      glab(String(t.host), `projects/${t.pid}/pipelines?sha=${t.sha}&per_page=100`).map(
        (/** @type {{ id: number, name?: string | null, source: string, status: string, web_url: string, created_at: string }} */ p) => ({
          databaseId: p.id,
          workflowName: p.name || `pipeline ${p.id}`,
          event: p.source,
          status: GL_DONE.has(p.status) ? "completed" : p.status,
          conclusion: GL_DONE.has(p.status) ? p.status : "",
          url: p.web_url,
          createdAt: p.created_at,
        }),
      ),
    /** Only the jobs that are a cause: failed or canceled, and not allowed to fail. @param {Target} t @param {Run} run @returns {Job[]} */
    jobs: (t, run) =>
      glab(String(t.host), `projects/${t.pid}/pipelines/${run.databaseId}/jobs?per_page=100`)
        .filter((/** @type {{ status: string, allow_failure?: boolean }} */ j) => (j.status === "failed" || j.status === "canceled") && !j.allow_failure)
        .map((/** @type {{ id: number, name: string, status: string, web_url: string }} */ j) => ({ databaseId: j.id, name: j.name, conclusion: j.status, url: j.web_url, steps: [] })),
    /** @param {Target} t @param {number} id */
    log: (t, id) => glabRaw(String(t.host), `projects/${t.pid}/jobs/${id}/trace`),
    /** @param {Target} t @returns {{ subject: string, files: string[] }} */
    commit(t) {
      const c = glab(String(t.host), `projects/${t.pid}/repository/commits/${t.sha}`);
      const diff = glab(String(t.host), `projects/${t.pid}/repository/commits/${t.sha}/diff?per_page=100`);
      return { subject: String(c.title), files: diff.map((/** @type {{ new_path: string }} */ d) => d.new_path) };
    },
    /** @param {Target} t */
    commitUrl: (t) => `https://${t.host}/${t.repo}/-/commit/${t.sha}`,
    /** The sha is ON the branch when it is its own merge base with the branch tip (no ref list to paginate). @param {Target} t */
    onBranch: (t) => String(glab(String(t.host), `projects/${t.pid}/repository/merge_base?refs[]=${t.sha}&refs[]=${encodeURIComponent(t.branch)}`).id) === t.sha,
    /** SUPERSEDED is GitHub-only: a `canceled` GitLab pipeline stays RED. @param {Target} _t @param {string} _branch */
    movedPast: (_t, _branch) => false,
    /** @param {Target} t @param {Run} run @param {Job | null} job */
    commands: (t, run, job) =>
      job
        ? { view: `glab ci trace ${job.databaseId} -R ${t.repo}`, rerun: `glab ci retry ${job.databaseId} -R ${t.repo}` }
        : { view: `glab ci get -p ${run.databaseId} -R ${t.repo}`, rerun: `glab api -X POST projects/${t.pid}/pipelines/${run.databaseId}/retry` },
    viewSuffix: "",
  },
};

/**
 * GitHub's answer for a sha its API has not indexed yet: `No commit found for SHA: <sha>`,
 * HTTP 422. Right after a push that is a race, not a missing commit (measured 2026-12-29:
 * 8 WATCH_FAILED in one night in nix-config, each 1.8 s after the push, every one GREEN, and
 * each sha resolved minutes later).
 * @param {unknown} e
 */
function unindexed(e) {
  const x = /** @type {{ stdout?: unknown, stderr?: unknown }} */ (e || {});
  return /No commit found for SHA/i.test(`${String(x.stderr || "")} ${parseHttp(String(x.stdout || "")).body}`);
}

/**
 * Expand any ref or short sha to the full sha through the API. A GitHub "No commit found"
 * within CI_WATCH_INDEX_S of the first try is retried with doubling backoff (from
 * CI_WATCH_INDEX_BACKOFF_S, at most 10 s a wait); after that it is a real failure.
 * @param {RepoRef} t @param {string} ref
 */
function fullSha(t, ref) {
  const until = Date.now() + T.index * 1000;
  let wait = T.indexBackoff;
  let sha;
  for (;;) {
    try {
      sha = FORGES[t.forge].sha(t, ref);
      break;
    } catch (e) {
      if (t.forge !== "github" || !unindexed(e) || Date.now() + wait * 1000 > until) throw e;
      sleep(wait);
      wait = Math.min(wait * 2, 10);
    }
  }
  if (!SHA40.test(sha)) throw new Error(`could not resolve a full sha for ${ref}`);
  return sha;
}

/**
 * Poll until every run for the sha is completed AND the set (ids and statuses) has not
 * changed for SETTLE_S. Completion itself is a change, so a run that a parent's completion
 * triggers is still seen.
 * @param {Target} t
 * @returns {{ status: "DONE" | "NO_RUNS" | "STILL_RUNNING", runs: Run[] }}
 */
function waitForRuns(t) {
  const t0 = Date.now();
  let lastChange = t0;
  let key = "";
  /** @type {Run[]} */
  let runs = [];
  for (;;) {
    /** @type {Run[]} */
    let seen;
    try {
      seen = FORGES[t.forge].runs(t);
    } catch (e) {
      // A quota refusal mid-watch: wait out the reset if it fits, then poll again.
      if (!(e instanceof QuotaError) || e.reset === null) throw e;
      const until = e.reset + Math.random() * T.jitter * 1000;
      if (until > deadline) throw e;
      sleep((until - Date.now()) / 1000);
      continue;
    }
    runs = t.since ? seen.filter((r) => Date.parse(r.createdAt) >= /** @type {number} */ (t.since)) : seen;
    const k = runs.map((r) => `${r.databaseId}:${r.status}`).sort().join(",");
    if (k !== key) {
      key = k;
      lastChange = Date.now();
    }
    const elapsed = (Date.now() - t0) / 1000;
    const quiet = (Date.now() - lastChange) / 1000 >= T.settle;
    if (runs.length === 0 && elapsed >= T.appear) return { status: "NO_RUNS", runs };
    if (runs.length > 0 && runs.every((r) => r.status === "completed") && quiet) return { status: "DONE", runs };
    if (elapsed >= T.ceiling) return { status: "STILL_RUNNING", runs };
    // Low quota stretches the interval; never past the ceiling, so STILL_RUNNING stays on time.
    const wait = t.forge === "github" ? pollInterval(readRate()) : T.poll;
    sleep(Math.max(0, Math.min(wait, T.ceiling - (Date.now() - t0) / 1000 + 0.001)));
  }
}

/**
 * The failing step's lines from a raw job log, with real 1-based line numbers.
 * The step's [startedAt, completedAt] window cuts the log. Inside it the excerpt runs
 * from 30 lines before the first `##[error]` through the last one; without a window (no
 * timestamps) it falls back to the whole log. Over 60 lines, the FIRST error keeps its
 * run-up (usually the root cause) and the tail keeps the last errors.
 * @param {string} raw @param {Step | null} step @param {LogFormat} [fmt] error marker + line cleaner, GitHub's by default
 * @returns {{ total_lines: number, error_lines: number[], lines: LogLine[] }}
 */
function excerpt(raw, step, fmt = LOG_FORMAT.github) {
  const all = raw.split(/\r?\n/).map((l, i) => {
    const m = fmt.ts.exec(l);
    return { n: i + 1, ts: m ? Date.parse(m[1]) : NaN, text: fmt.clean(m ? m[2] : l) };
  });
  const from = step && step.startedAt ? Date.parse(step.startedAt) : NaN;
  const to = step && step.completedAt ? Date.parse(step.completedAt) + 1000 : NaN;
  let pool = all.filter((l) => !Number.isNaN(from) && l.ts >= from && (Number.isNaN(to) || l.ts <= to));
  if (pool.length === 0) pool = all;
  const errs = pool.filter((l) => fmt.isErr(l.text));
  let lines;
  if (errs.length) {
    const first = errs[0].n;
    const last = errs[errs.length - 1].n;
    lines = pool.filter((l) => l.n >= Math.max(pool[0].n, first - 30) && l.n <= Math.min(pool[pool.length - 1].n, last + 3));
    if (lines.length > 60) {
      const head = lines.filter((l) => l.n >= first - 25 && l.n <= first + 4);
      lines = [...head, ...lines.filter((l) => l.n > first + 4).slice(-30)];
    }
  } else {
    lines = pool.slice(-40);
  }
  return { total_lines: all.length, error_lines: errs.map((l) => l.n), lines: lines.map(({ n, text }) => ({ n, text })) };
}

/**
 * @param {Target} t @param {Run} run
 * @returns {Found[]} `jc` is the JOB's conclusion (the run's when there is no job); `f.conclusion` stays the run's
 */
function failuresOf(t, run) {
  const base = {
    run_id: run.databaseId,
    workflow: run.workflowName,
    run_url: run.url,
    conclusion: run.conclusion,
    commands: FORGES[t.forge].commands(t, run, null),
  };
  /** @type {Job[]} */
  let jobs;
  try {
    jobs = FORGES[t.forge].jobs(t, run);
  } catch (e) {
    return [{ f: { ...base, job_id: null, job: null, job_url: null, step: null, log: { error: errMsg(e) } }, step: null, jc: run.conclusion }];
  }
  const bad = jobs.filter((j) => !PASS.has(j.conclusion));
  if (bad.length === 0) return [{ f: { ...base, job_id: null, job: null, job_url: null, step: null, log: null }, step: null, jc: run.conclusion }];
  return bad.map((j) => {
    const step = (j.steps || []).find((s) => s.conclusion === "failure") || (j.steps || []).find((s) => !PASS.has(s.conclusion)) || null;
    /** @type {Failure} */
    const f = {
      ...base,
      job_id: j.databaseId,
      job: j.name,
      job_url: j.url,
      commands: FORGES[t.forge].commands(t, run, j),
      step: step && { number: step.number, name: step.name, started_at: step.startedAt || null, completed_at: step.completedAt || null },
      log: null,
    };
    return { f, step, jc: j.conclusion };
  });
}

/** @param {unknown} e */
function errMsg(e) {
  const x = /** @type {{ stderr?: unknown, message?: unknown }} */ (e || {});
  return String(x.stderr || x.message || e).trim().split("\n").slice(0, 3).join(" | ");
}

/**
 * @param {Target} t @param {Report["status"]} status @param {Run[]} runs @param {string} startedAt @param {string} [note]
 * @param {Found[] | null} [pre] failures already read (SUPERSEDED, or RED after that check)
 * @returns {Report}
 */
function buildReport(t, status, runs, startedAt, note = "", pre = null) {
  let subject = "";
  /** @type {string[]} */
  let files = [];
  try {
    const c = FORGES[t.forge].commit(t);
    subject = c.subject;
    files = c.files.slice(0, 100);
  } catch {
    // The report still names the sha; a missing subject is not worth failing over.
  }
  const red = status === "RED" ? runs.filter((r) => r.status === "completed" && !PASS.has(r.conclusion)) : [];
  // Logs only for the first MAX_FAILED_JOBS jobs: each is a download with its own timeout,
  // and the hook's total runtime has to stay under its timeout. A SUPERSEDED report keeps
  // its cancelled jobs but reads no log: there is nothing to diagnose.
  const found = pre || red.flatMap((r) => failuresOf(t, r));
  if (status === "RED") found.forEach(({ f, step }, i) => {
    if (f.job_id === null || f.log) return;
    if (i >= MAX_FAILED_JOBS) {
      f.log = { error: `log not fetched: only the first ${MAX_FAILED_JOBS} failed jobs are read` };
      return;
    }
    try {
      f.log = excerpt(FORGES[t.forge].log(t, f.job_id), step, LOG_FORMAT[t.forge]);
    } catch (e) {
      f.log = { error: errMsg(e) };
    }
  });
  return {
    schema: "ci-watch/report@1",
    status,
    repo: t.repo,
    branch: t.branch,
    sha: t.sha,
    subject,
    commit_url: FORGES[t.forge].commitUrl(t),
    changed_files: files,
    started_at: startedAt,
    finished_at: now(),
    note,
    runs: runs.map((r) => ({ id: r.databaseId, workflow: r.workflowName, event: r.event, status: r.status, conclusion: r.conclusion, url: r.url })),
    failures: found.map((x) => x.f),
    pending: runs.filter((r) => r.status !== "completed").map((r) => r.workflowName),
  };
}

/** @param {Report} r @param {string} file @param {ForgeName} forge */
function summary(r, file, forge) {
  const out = [`ci-watch ${r.status}: ${r.repo}@${r.sha.slice(0, 12)} ${JSON.stringify(r.subject)}`];
  if (r.note) out.push(`- ${r.note}`);
  if (r.status === "STILL_RUNNING") out.push(`- still running after ${T.ceiling}s: ${r.pending.join(", ")}`);
  for (const f of r.failures) {
    const where = [f.workflow, f.job, f.step && `step ${f.step.number} "${f.step.name}"`].filter(Boolean).join(" > ");
    out.push(`- ${f.conclusion.toUpperCase()} ${where}  ${f.job_url || f.run_url}`);
    const log = f.log;
    if (log && "lines" in log) {
      for (const l of log.lines.filter((x) => log.error_lines.includes(x.n)).slice(0, 3)) out.push(`    L${l.n}: ${l.text.slice(0, 200)}`);
    } else if (log && "error" in log) {
      out.push(`    (log unavailable: ${log.error})`);
    }
    out.push(`    ${f.commands.view}${FORGES[forge].viewSuffix}   |   ${f.commands.rerun}`);
  }
  out.push(`Full report (job/step ids, numbered log lines, changed files): ${file}`);
  return out.join("\n");
}

/** The one-line GREEN summary: FYI, not a call to act. @param {Report} r */
function greenLine(r) {
  const ok = r.runs.filter((x) => x.conclusion === "success");
  const names = [...new Set(ok.map((x) => x.workflow))].join(", ");
  return `ci-watch GREEN: ${r.repo}@${r.sha.slice(0, 12)} ${JSON.stringify(r.subject)} — ${ok.length} run${ok.length === 1 ? "" : "s"} passed (${names})`;
}

/** @param {Report} r @returns {string} */
function save(r) {
  const dir = reportDir();
  fs.mkdirSync(dir, { recursive: true });
  // Every slash: a GitLab subgroup path (g/sub/r) would otherwise name a missing directory.
  // A WATCH_FAILED before the repo resolved has no repo name yet.
  const file = path.join(dir, `${(r.repo || "unresolved").replace(/\//g, "--")}-${r.sha}.json`);
  fs.writeFileSync(file, JSON.stringify(r, null, 2) + "\n");
  return file;
}

/**
 * Watch one target to the end. Returns the exit code and the summary (one line on green).
 * @param {Target} t
 * @returns {{ code: number, text: string }}
 */
function watch(t) {
  const startedAt = now();
  // Register for the shared branch list, so whoever refreshes it covers this watcher's window.
  const reg = t.since ? path.join(activeDir(t), t.sha) : "";
  if (reg) {
    try {
      fs.mkdirSync(activeDir(t), { recursive: true });
      fs.writeFileSync(reg, String(t.since));
    } catch {
      // Unregistered: this watcher falls back to its own sha query when the list misses it.
    }
  }
  try {
    return watchRegistered(t, startedAt);
  } catch (e) {
    if (!(e instanceof QuotaError)) throw e;
    const r = quotaReport(t, t.sha, startedAt, e);
    return { code: EXIT.QUOTA_EXHAUSTED, text: quotaText(r, trySave(r)) };
  } finally {
    if (reg) {
      try {
        fs.unlinkSync(reg);
      } catch {
        // Never registered, or already gone.
      }
    }
  }
}

/** @param {Report} r @returns {string} the path, or why there is none */
function trySave(r) {
  try {
    return save(r);
  } catch (e) {
    return `(report not written: ${errMsg(e)})`;
  }
}

/**
 * The cancelled runs a newer push explains: every non-passing run ended `cancelled`, every
 * failing job in them too (a cancelled run holding a failed job is a real failure), no job
 * lookup failed, and each run's branch has moved past the sha. Null when any of that fails,
 * and the push is RED.
 * @param {Target} t @param {Run[]} red
 * @returns {{ found: Found[] | null, superseded: boolean }} `found` is reused by a RED report
 */
function supersededBy(t, red) {
  if (!red.length || !red.every((r) => r.conclusion === "cancelled")) return { found: null, superseded: false };
  const found = red.flatMap((r) => failuresOf(t, r));
  if (!found.every(({ f, jc }) => jc === "cancelled" && !(f.log && "error" in f.log))) return { found, superseded: false };
  const branches = [...new Set(red.map((r) => r.headBranch || t.branch))];
  return { found, superseded: branches.every((b) => FORGES[t.forge].movedPast(t, b)) };
}

/** @param {Target} t @param {string} startedAt @returns {{ code: number, text: string }} */
function watchRegistered(t, startedAt) {
  const w = waitForRuns(t);
  const redRuns = w.runs.filter((r) => r.status === "completed" && !PASS.has(r.conclusion));
  const red = redRuns.length > 0;
  const checked = w.runs.some((r) => r.conclusion === "success");
  if (w.status === "DONE" && !red && checked) {
    const g = buildReport(t, "GREEN", w.runs, startedAt);
    try {
      save(g);
    } catch {
      // An unwritable report dir costs the receipt, never the verdict: green stays green.
    }
    return { code: EXIT.GREEN, text: greenLine(g) };
  }
  /** @type {Found[] | null} */
  let pre = null;
  if (red && w.status === "DONE") {
    const sup = supersededBy(t, redRuns);
    pre = sup.found;
    if (sup.superseded) {
      const branches = [...new Set(redRuns.map((r) => r.headBranch || t.branch))].join(", ");
      const s = buildReport(t, "SUPERSEDED", w.runs, startedAt, `cancelled by a newer push to ${branches}; nothing to fix`, sup.found);
      const names = [...new Set(redRuns.map((r) => r.workflowName))].join(", ");
      trySave(s);
      return {
        code: EXIT.SUPERSEDED,
        text: `ci-watch SUPERSEDED: ${s.repo}@${s.sha.slice(0, 12)} ${JSON.stringify(s.subject)} — ${redRuns.length} run${redRuns.length === 1 ? "" : "s"} cancelled by a newer push to ${branches} (${names}); nothing to fix`,
      };
    }
  }
  /** @type {"RED" | "NO_RUNS" | "STILL_RUNNING"} */
  const status = red ? "RED" : w.status === "STILL_RUNNING" ? "STILL_RUNNING" : "NO_RUNS";
  const rate = t.forge === "github" ? readRate() : null;
  const note =
    status === "STILL_RUNNING" && rate && rate.remaining < RATE_FLOOR && rate.reset > Date.now()
      ? `the GitHub REST quota was low (${rate.remaining} left until ${iso(rate.reset)}), so the poll was stretched`
      : status !== "NO_RUNS"
        ? ""
        : w.runs.length
          ? `all ${w.runs.length} run(s) were skipped or neutral; nothing checked this commit`
          : `no workflow run appeared within ${T.appear}s; nothing checked this commit`;
  const r = buildReport(t, status, w.runs, startedAt, note, pre);
  return { code: EXIT[status], text: summary(r, save(r), t.forge) };
}

/**
 * A QUOTA_EXHAUSTED report. No forge call: the quota is what ran out.
 * @param {RepoRef | null} rb @param {string} sha @param {string} startedAt @param {QuotaError} e
 * @returns {Report}
 */
function quotaReport(rb, sha, startedAt, e) {
  const when = e.reset ? `until ${iso(e.reset)}` : "until an unknown reset";
  const kind = e.kind === "secondary" ? "a GitHub secondary rate limit" : "the GitHub REST quota (5,000/h, shared by every gh call on this account)";
  const resume = `node ${JSON.stringify(__filename)} --sha ${sha}${rb && rb.repo ? ` --repo ${rb.repo}` : ""}`;
  return { ...failedReport(rb, sha, startedAt, `${kind} is spent ${when}; GitHub refused, the watch is not broken. Resume after the reset: ${resume}`), status: "QUOTA_EXHAUSTED" };
}
/** @param {Report} r @param {string} where */
const quotaText = (r, where) =>
  `ci-watch QUOTA_EXHAUSTED: ${r.repo || "?"}@${r.sha.slice(0, 12)}\n- ${r.note}\nReport: ${where}`;

/**
 * Find the push in a Bash command. Returns the directory it ran in, its arguments and
 * the bare word list, or null when no segment is a real `git … push` (dry runs, deletes,
 * tag-only pushes and help are not). A `cd <dir>` earlier in the command, or
 * `git -C <dir>`, moves the directory. Wrappers (sudo, env, command, exec, nice, time,
 * `nix develop -c`, a subshell paren) are skipped.
 * @param {string} cmd @param {string} cwd
 * @returns {{ dir: string, args: string[], land?: boolean } | null}
 */
function findPush(cmd, cwd) {
  let dir = cwd;
  for (const raw of cmd.split(/&&|\|\||;|\||\n/)) {
    const w = raw.trim().replace(/^\(+/, "").replace(/\)+$/, "").trim().split(/\s+/).filter(Boolean);
    let i = 0;
    for (;;) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i] || "")) i++;
      else if (["sudo", "command", "exec", "nice", "time", "env"].includes(w[i])) i++;
      else if (w[i] === "nix" && w[i + 1] === "develop") {
        const c = w.indexOf("-c", i);
        if (c < 0) break;
        i = c + 1;
      } else break;
    }
    if (w[i] === "cd" && w[i + 1]) {
      dir = path.resolve(dir, w[i + 1].replace(/^~(?=\/|$)/, os.homedir()));
      continue;
    }
    // ci-land (this plugin's landing command) pushes HEAD to the default branch itself.
    // --dry-run, --help and `worktree` push nothing. A refused run pushes nothing either; the
    // remote-tip check in hook() then reports NOT_LANDED (quoting ci-land's last line).
    const bare = String(w[i] || "").replace(/^["']|["']$/g, "");
    if (bare === "ci-land" || bare.endsWith("/ci-land")) {
      let ldir = dir;
      let k = i + 1;
      if (w[k] === "-C" && w[k + 1]) {
        ldir = path.resolve(ldir, w[k + 1].replace(/^~(?=\/|$)/, os.homedir()));
        k += 2;
      }
      const rest = w.slice(k);
      if (rest.some((a) => /^(--dry-run|--help|-h|worktree)$/.test(a))) continue;
      return { dir: ldir, args: [], land: true };
    }
    if (!(w[i] === "git" || (w[i] || "").endsWith("/git"))) continue;
    let gdir = dir;
    let j = i + 1;
    while (j < w.length && w[j].startsWith("-")) {
      if (w[j] === "-C" && w[j + 1]) gdir = path.resolve(gdir, w[j + 1].replace(/^~(?=\/|$)/, os.homedir()));
      j += w[j] === "-C" || w[j] === "-c" ? 2 : 1;
    }
    if (w[j] !== "push") continue;
    const args = w.slice(j + 1);
    if (args.some((a) => /^(--dry-run|-n|--delete|-d|--tags|--help|-h|--mirror)$/.test(a) || a.startsWith(":"))) continue;
    return { dir: gdir, args };
  }
  return null;
}

/**
 * The source and destination of a push: `git push [remote] [src[:dst]]`. Bare `git push`
 * pushes HEAD to the current branch's name (the default `push.default=simple` shape).
 * @param {string[]} args @param {string} dir
 * @returns {{ src: string, dst: string }}
 */
function refspecOf(args, dir) {
  const pos = args.filter((a) => !a.startsWith("-"));
  const spec = pos[1];
  const strip = (/** @type {string} */ r) => r.replace(/^\+/, "").replace(/^refs\/heads\//, "");
  if (!spec) return { src: "HEAD", dst: git(["symbolic-ref", "--short", "HEAD"], dir) };
  const [s, d] = spec.split(":");
  const src = strip(s) || "HEAD";
  return { src, dst: d === undefined ? (src === "HEAD" ? git(["symbolic-ref", "--short", "HEAD"], dir) : src) : strip(d) };
}

/**
 * A WATCH_FAILED report from whatever was known when the watch broke. No forge call: the
 * forge is what just failed.
 * @param {RepoRef | null} rb @param {string} sha @param {string} startedAt @param {string} note
 * @returns {Report}
 */
function failedReport(rb, sha, startedAt, note) {
  return {
    schema: "ci-watch/report@1",
    status: "WATCH_FAILED",
    repo: rb ? rb.repo : "",
    branch: rb ? rb.branch : "",
    sha,
    subject: "",
    commit_url: "",
    changed_files: [],
    started_at: startedAt,
    finished_at: now(),
    note,
    runs: [],
    failures: [],
    pending: [],
  };
}

/**
 * PostToolUse(Bash) entry. Before a push is identified, anything unexpected exits 0
 * (this hook sees every Bash call). After it, every outcome wakes the session, green
 * included: a push that landed and is not watched must never look like a pass, and a
 * pass must never look like a lost watch.
 */
function hook() {
  const hookStart = Date.now();
  deadline = hookStart + T.ceiling * 1000;
  /** @type {PostToolUseHookInput} */
  let evt;
  try {
    evt = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  const cmd = String((/** @type {{ command?: unknown }} */ (evt && evt.tool_input) || {}).command || "");
  const push = findPush(cmd, evt.cwd || process.cwd());
  if (!push) return 0;
  const resp = /** @type {{ stderr?: unknown, stdout?: unknown }} */ (evt.tool_response || {});
  if (/\[rejected\]|error: failed to push/.test(String(resp.stderr || "") + String(resp.stdout || ""))) return 0;

  // Quiet ONLY when there is nothing to watch: not a git checkout, a remote that is neither
  // GitHub nor gitlab.com, or a checkout with no branch. "Could not look it up" is a
  // different thing and wakes below.
  if (!fs.existsSync(push.dir)) {
    process.stderr.write(`ci-watch WATCH_FAILED: a push ran in ${push.dir}, which does not exist here (a shell variable?). Watch it by hand with --sha.\n`);
    return 2;
  }
  /** @type {{ src: string, dst: string }} */
  let spec;
  let pushed;
  /** @type {ReturnType<typeof forgeOf>} */
  let fg;
  let remote = "origin";
  try {
    if (git(["rev-parse", "--is-inside-work-tree"], push.dir) !== "true") return 0;
    remote = push.args.filter((a) => !a.startsWith("-"))[0] || "origin";
    const url = /[:/]/.test(remote) ? remote : git(["config", "--get", `remote.${remote}.url`], push.dir);
    fg = forgeOf(url);
    if (!fg) return 0;
    spec = refspecOf(push.args, push.dir);
    pushed = git(["rev-parse", `${spec.src}^{commit}`], push.dir);
  } catch {
    return 0;
  }
  // From here a GitHub or GitLab push happened, so every outcome wakes the session.
  const startedAt = now();
  /** @type {RepoRef | null} */
  let rb = null;
  try {
    rb = fg.forge === "gitlab" ? FORGES.gitlab.repoOf(fg) : FORGES.github.repoOf({ cwd: push.dir });
    if (push.land) spec = { src: "HEAD", dst: rb.branch }; // ci-land always targets the default branch
    if (spec.dst !== rb.branch) return 0; // a feature-branch push
    // CONFIRM THE LANDING BEFORE CLAIMING IT. The hook keys on the command, so a ci-land run
    // that died on a rebase conflict (nothing pushed), or a push still running in the
    // background, used to read as "the push landed but could not be watched". Ask the remote
    // for the branch tip: only a tip equal to the sha is a landing. Measured 2026-12-29 in
    // nix-config: two false "landed" wake-ups, one on a conflict, one before the push ran.
    const tipOf = () => {
      try {
        const m = /^([0-9a-f]{40})\s/.exec(git(["ls-remote", remote, `refs/heads/${rb && rb.branch}`], push.dir));
        return m ? m[1] : "";
      } catch {
        return null; // could not ask (offline, auth): keep the old behaviour, watch the sha
      }
    };
    const bg = (/** @type {{ run_in_background?: unknown }} */ (evt.tool_input || {})).run_in_background === true;
    if (bg) {
      // Still running: wait quietly until the remote tip is the checkout's sha (ci-land's
      // HEAD moves when it rebases, so it is re-read), then watch it. Never landed: silent.
      const until = Date.now() + T.bgWait * 1000;
      for (;;) {
        const cur = push.land ? git(["rev-parse", "HEAD^{commit}"], push.dir) : String(pushed);
        const tip = tipOf();
        if (tip === null) return 0; // cannot tell; a background push stays unwatched rather than guessed
        if (tip === cur) {
          pushed = cur;
          // The wait comes off the watch's ceiling, so wait + watch stays under hooks.json's
          // 3600 s timeout (the ceiling's own budget) and STILL_RUNNING still reports in time.
          T.ceiling = Math.max(0, T.ceiling - (Date.now() - hookStart) / 1000);
          break;
        }
        if (Date.now() >= until) return 0;
        sleep(T.poll);
      }
    } else {
      const tip = tipOf();
      if (tip !== null && tip !== pushed) {
        const said = (String(resp.stderr || "") + "\n" + String(resp.stdout || "")).split("\n").map((l) => l.trim()).filter(Boolean);
        const last = said.length ? said[said.length - 1].slice(0, 200) : "(no output)";
        process.stderr.write(
          `ci-watch NOT_LANDED: ${rb.repo}@${String(pushed).slice(0, 12)} — ${rb.branch} on ${remote} is ${tip ? tip.slice(0, 12) : "missing"}, not this sha, so nothing was watched. Last output: ${last}\n`,
        );
        return 2;
      }
    }
    const t = { ...rb, sha: fullSha(rb, pushed), since: hookStart - 120_000 };
    if (!FORGES[t.forge].onBranch(t)) return 0; // the push did not land (rejected, or rewritten)
    // One watcher per sha: exclusive create, so a second hook for the same push exits here.
    // Only the MARKER's EEXIST means "already watched": mkdir on a path that is a plain file
    // also throws EEXIST, and reading that as a dedupe would drop the watch silently.
    try {
      fs.mkdirSync(reportDir(), { recursive: true });
    } catch {
      // An unwritable dir only costs the dedupe; the watch still runs.
    }
    sweepMarkers();
    try {
      fs.closeSync(fs.openSync(path.join(reportDir(), `watched-${t.repo.replace(/\//g, "--")}-${t.sha}`), "wx"));
    } catch (e) {
      if (/** @type {{ code?: string }} */ (e).code === "EEXIST") return 0;
    }
    process.stderr.write(watch(t).text + "\n");
  } catch (e) {
    if (e instanceof QuotaError) {
      // GitHub refused a lookup on quota: say so, so it is not read as a broken watch.
      const r = quotaReport(rb, String(pushed), startedAt, e);
      process.stderr.write(quotaText(r, trySave(r)) + "\n");
      return 2;
    }
    const note = `the push landed but could not be watched: ${errMsg(e)}`;
    let where = "";
    try {
      where = `\nReport: ${save(failedReport(rb, String(pushed), startedAt, note))}`;
    } catch (e2) {
      where = `\n(report not written: ${errMsg(e2)})`;
    }
    // Name the repo once it resolved; the checkout path only when it never did.
    const label = `${rb ? rb.repo : push.dir}@${String(pushed).slice(0, 12)}`;
    process.stderr.write(`ci-watch WATCH_FAILED: ${label} — ${note}${where}\n`);
  }
  return 2;
}

/** @param {string[]} argv */
function cli(argv) {
  /** @type {{ cwd?: string, repo?: string, sha?: string }} */
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if ((k === "--sha" || k === "--repo" || k === "--cwd") && v) {
      o[/** @type {"sha" | "repo" | "cwd"} */ (k.slice(2))] = v;
      i++;
    } else {
      process.stderr.write("usage: ci-watch.js [--sha <sha>] [--repo <owner/name> | gitlab.com/<path>] [--cwd <dir>] | --hook\n");
      return EXIT.USAGE;
    }
  }
  deadline = Date.now() + T.ceiling * 1000;
  /** @type {Target} */
  let t;
  try {
    // --repo names the forge when it is a gitlab.com path or URL; without it, `origin` does.
    let url = o.repo ? (/^gitlab\.com\//.test(o.repo) ? `https://${o.repo}` : o.repo) : "";
    if (!o.repo) {
      try {
        url = git(["config", "--get", "remote.origin.url"], o.cwd || process.cwd());
      } catch {
        // No checkout or no origin: gh resolves the repo (or says why it cannot).
      }
    }
    const fg = forgeOf(url);
    const rb = fg && fg.forge === "gitlab" ? FORGES.gitlab.repoOf(fg) : FORGES.github.repoOf(o);
    t = { ...rb, sha: fullSha(rb, o.sha || rb.branch) };
  } catch (e) {
    if (e instanceof QuotaError) {
      const q = quotaReport(null, o.sha || "", now(), e);
      process.stderr.write(quotaText(q, trySave(q)) + "\n");
      return EXIT.QUOTA_EXHAUSTED;
    }
    process.stderr.write(`ci-watch: ${errMsg(e)}\n`);
    return EXIT.USAGE;
  }
  const r = watch(t);
  // Green and superseded are FYIs, not errors: their one line goes to stdout, the rest to stderr.
  (r.code === EXIT.GREEN || r.code === EXIT.SUPERSEDED ? process.stdout : process.stderr).write(r.text + "\n");
  return r.code;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  process.exitCode = argv[0] === "--hook" ? hook() : cli(argv);
}

module.exports = { findPush, excerpt, forgeOf, pollInterval, parseHttp, EXIT, QUOTA_TEXT, errMsg, num, sleep, GH };
