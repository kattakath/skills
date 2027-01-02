#!/usr/bin/env node
// @ts-check
// Fixture-driven stand-in for `gh`, `glab` and `git`. Every call is appended to
// $CI_WATCH_FIXTURE/calls.log as `<args> @<cwd>`; responses are files in that directory:
//   repo view                 -> repo.json
//   api …/commits/<ref>       -> commit-<ref>.json, else commit.json; the first
//                               $CI_WATCH_FAKE_UNINDEXED calls answer GitHub's not-yet-indexed
//                               422 ("No commit found for SHA"), counted in unindexed.count
//   api …/compare/<a>...<b>   -> compare.json, else {"status":"identical"}
//   api …/actions/runs?… (call k) -> run-list.<k>.json, clamped to the highest k that exists,
//                               served in the REST shape ({total_count, workflow_runs}); a
//                               head_sha=<s> query keeps that sha's runs (headSha, default
//                               the queried sha). $CI_WATCH_FAKE_PAGE caps a page (truncation)
//   api rate_limit            -> {"resources":{"core":…}} from $CI_WATCH_FAKE_RATE
//   run view <id>             -> run-view-<id>.json
//   api …/jobs/<id>/logs      -> job-<id>.log (missing = HTTP 404, exit 1)
//   git rev-parse <rev>       -> $CI_WATCH_FAKE_HEAD (unset = exit 128)
//   git symbolic-ref …        -> $CI_WATCH_FAKE_BRANCH (default main)
//   git ls-remote <r> <ref>   -> "<tip>\t<ref>": tip = $CI_WATCH_FAKE_TIP, else $CI_WATCH_FAKE_HEAD
//                               (landed); "none" = exit 2 (cannot ask). The first
//                               $CI_WATCH_FAKE_TIP_LAG calls answer an older tip (ffff…).
//   git rev-parse --is-inside-work-tree -> true, unless $CI_WATCH_FAKE_NOTREPO
//   git config --get remote.<r>.url     -> $CI_WATCH_FAKE_REMOTE (default a github.com url)
// `api -i <endpoint>` prints HTTP headers first: X-RateLimit-Remaining/-Reset from
// $CI_WATCH_FAKE_RATE ("<remaining>:<reset epoch s>", default 4999:<now+3600>).
// $CI_WATCH_FAKE_QUOTA=<reset epoch s> makes every gh `api` call except rate_limit answer
// like GitHub's primary limit until that time: HTTP 403, remaining 0, and a stderr message;
// exit 1. $CI_WATCH_FAKE_QUOTA_ON=runs limits that to the runs list.
// glab (`api --hostname <h> <endpoint>`; the project is id 42 once resolved):
//   projects/<url-encoded path>            -> gl-project.json
//   projects/42/pipelines?sha=… (call k)   -> gl-pipelines.<k>.json, clamped like run list
//   projects/42/pipelines/<id>/jobs?…      -> gl-jobs-<id>.json
//   projects/42/jobs/<id>/trace            -> gl-trace-<id>.log
//   projects/42/repository/commits/<ref>   -> gl-commit-<ref>.json, else gl-commit.json
//   …/commits/<sha>/diff?…                 -> gl-diff.json, else []
//   …/repository/merge_base?refs[]=<a>&…   -> gl-merge-base.json, else {"id":"<a>"} (on the branch)
const fs = require("node:fs");
const path = require("node:path");

const dir = process.env.CI_WATCH_FIXTURE || "";
const raw = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), `${raw.join(" ")} @${process.cwd()}\n`);
const withHeaders = raw[0] === "api" && raw[1] === "-i";
const args = withHeaders ? [raw[0], ...raw.slice(2)] : raw;
const [fakeRemaining, fakeReset] = (process.env.CI_WATCH_FAKE_RATE || `4999:${Math.floor(Date.now() / 1000) + 3600}`).split(":");
/** @param {string} body */
const out = (body) => {
  if (withHeaders) process.stdout.write(`HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nX-Ratelimit-Remaining: ${fakeRemaining}\r\nX-Ratelimit-Reset: ${fakeReset}\r\n\r\n`);
  process.stdout.write(body);
  process.exit(0);
};
if (args[0] === "api" && args[1] === "rate_limit") {
  const q = Date.now() / 1000 < Number(process.env.CI_WATCH_FAKE_QUOTA || 0) ? process.env.CI_WATCH_FAKE_QUOTA : "";
  out(JSON.stringify({ resources: { core: { limit: 5000, remaining: q ? 0 : Number(fakeRemaining), reset: Number(q || fakeReset) } } }));
}
const quotaOn = process.env.CI_WATCH_FAKE_QUOTA_ON === "runs" ? /\/actions\/runs\?/.test(args[1] || "") : true;
if (args[0] === "api" && args[1] !== "--hostname" && quotaOn && Date.now() / 1000 < Number(process.env.CI_WATCH_FAKE_QUOTA || 0)) {
  const msg = '{"message":"API rate limit exceeded for user ID 1.","documentation_url":"https://docs.github.com/rest/overview/rate-limits-for-the-rest-api"}';
  if (withHeaders) process.stdout.write(`HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${process.env.CI_WATCH_FAKE_QUOTA}\r\n\r\n${msg}`);
  process.stderr.write("gh: API rate limit exceeded for user ID 1. (HTTP 403)\n");
  process.exit(1);
}

/** @param {string} f */
const send = (f) => {
  const p = path.join(dir, f);
  if (!fs.existsSync(p)) {
    process.stderr.write(`gh: HTTP 404: Not Found (${f})\n`);
    process.exit(1);
  }
  out(fs.readFileSync(p, "utf8"));
};

if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") {
  if (process.env.CI_WATCH_FAKE_NOTREPO) process.exit(128);
  process.stdout.write("true\n");
  process.exit(0);
}
if (args[0] === "config") {
  process.stdout.write((process.env.CI_WATCH_FAKE_REMOTE || "git@github.com:o/r.git") + "\n");
  process.exit(0);
}
if (args[0] === "rev-parse") {
  if (!process.env.CI_WATCH_FAKE_HEAD) process.exit(128);
  process.stdout.write(process.env.CI_WATCH_FAKE_HEAD + "\n");
  process.exit(0);
}
if (args[0] === "ls-remote") {
  if (process.env.CI_WATCH_FAKE_TIP === "none") process.exit(2);
  const lf = path.join(dir, "tiplag.count");
  const n = fs.existsSync(lf) ? Number(fs.readFileSync(lf, "utf8")) : 0;
  let tip = process.env.CI_WATCH_FAKE_TIP || process.env.CI_WATCH_FAKE_HEAD || "";
  if (n < Number(process.env.CI_WATCH_FAKE_TIP_LAG || 0)) {
    fs.writeFileSync(lf, String(n + 1));
    tip = "f".repeat(40);
  }
  process.stdout.write(`${tip}\t${args[2]}\n`);
  process.exit(0);
}
if (args[0] === "symbolic-ref") {
  process.stdout.write((process.env.CI_WATCH_FAKE_BRANCH || "main") + "\n");
  process.exit(0);
}
/** @param {string} prefix */
const counted = (prefix, transform = (/** @type {string} */ x) => x) => {
  const counter = path.join(dir, `.${prefix}-count`);
  const k = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0) + 1;
  fs.writeFileSync(counter, String(k));
  let i = k;
  while (i > 1 && !fs.existsSync(path.join(dir, `${prefix}.${i}.json`))) i--;
  const p = path.join(dir, `${prefix}.${i}.json`);
  if (!fs.existsSync(p)) send(`${prefix}.${i}.json`);
  out(transform(fs.readFileSync(p, "utf8")));
};
if (args[0] === "api" && args[1] === "--hostname") {
  const ep = args[3] || "";
  if (/^projects\/[^/?]*%2F[^/?]*$/.test(ep)) send("gl-project.json");
  if (/^projects\/42\/pipelines\?sha=/.test(ep)) counted("gl-pipelines");
  const jobs = /^projects\/42\/pipelines\/(\d+)\/jobs/.exec(ep);
  if (jobs) send(`gl-jobs-${jobs[1]}.json`);
  const trace = /^projects\/42\/jobs\/(\d+)\/trace$/.exec(ep);
  if (trace) send(`gl-trace-${trace[1]}.log`);
  const mb = /^projects\/42\/repository\/merge_base\?refs\[\]=([^&]+)/.exec(ep);
  if (mb) {
    if (fs.existsSync(path.join(dir, "gl-merge-base.json"))) send("gl-merge-base.json");
    process.stdout.write(JSON.stringify({ id: mb[1] }));
    process.exit(0);
  }
  if (/^projects\/42\/repository\/commits\/[^/]+\/diff/.test(ep)) {
    if (fs.existsSync(path.join(dir, "gl-diff.json"))) send("gl-diff.json");
    process.stdout.write("[]");
    process.exit(0);
  }
  const gc = /^projects\/42\/repository\/commits\/([^/?]+)$/.exec(ep);
  if (gc) send(fs.existsSync(path.join(dir, `gl-commit-${gc[1]}.json`)) ? `gl-commit-${gc[1]}.json` : "gl-commit.json");
}
// pr-watch.js: `api graphql` (call k) -> pr-state.<k>.json, `pr checks` (call k) ->
// pr-checks.<k>.json, both clamped like the run list. A pr-checks file holding NONE answers
// gh's "no required checks" (exit 1); one holding FAIL answers an HTTP 502 (exit 1).
/** @param {string} prefix */
const sequenced = (prefix) => {
  const counter = path.join(dir, `.${prefix}-count`);
  const k = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0) + 1;
  fs.writeFileSync(counter, String(k));
  let i = k;
  while (i > 1 && !fs.existsSync(path.join(dir, `${prefix}.${i}.json`))) i--;
  const p = path.join(dir, `${prefix}.${i}.json`);
  if (!fs.existsSync(p)) send(`${prefix}.${i}.json`);
  const body = fs.readFileSync(p, "utf8").trim();
  if (body === "NONE") {
    process.stderr.write("no required checks reported on the 'feature' branch\n");
    process.exit(1);
  }
  if (body === "FAIL") {
    process.stderr.write("HTTP 502: Bad Gateway\n");
    process.exit(1);
  }
  out(body);
};
if (args[0] === "api" && args[1] === "graphql") sequenced("pr-state");
if (args[0] === "pr" && args[1] === "checks") sequenced("pr-checks");
if (args[0] === "repo" && args[1] === "view") send("repo.json");
if (args[0] === "run" && args[1] === "list") counted("run-list");
if (args[0] === "run" && args[1] === "view") send(`run-view-${args[2]}.json`);
if (args[0] === "api" && /\/actions\/runs\?/.test(args[1])) {
  const q = new URLSearchParams(args[1].split("?")[1]);
  const sha = q.get("head_sha");
  const page = Number(q.get("page") || 1);
  const cap = sha ? 100 : Number(process.env.CI_WATCH_FAKE_PAGE || 100);
  counted("run-list", (body) => {
    const all = JSON.parse(body)
      .map((/** @type {any} */ r) => ({
        id: r.databaseId, name: r.workflowName, event: r.event, status: r.status, conclusion: r.conclusion || null,
        html_url: r.url, created_at: r.createdAt, head_sha: r.headSha || sha || process.env.CI_WATCH_FAKE_HEAD || "", head_branch: r.headBranch || "main",
      }))
      .filter((/** @type {any} */ r) => !sha || r.head_sha === sha);
    return JSON.stringify({ total_count: all.length, workflow_runs: all.slice((page - 1) * cap, page * cap) });
  });
}
if (args[0] === "api") {
  const logs = /actions\/jobs\/(\d+)\/logs$/.exec(args[1]);
  if (logs) send(`job-${logs[1]}.log`);
  if (/\/compare\//.test(args[1])) {
    // The hook's on-branch check reads compare.json; the SUPERSEDED check (watch end) reads
    // compare-end.json when present, so one fixture can be "on the branch" then "moved past".
    const end = fs.existsSync(path.join(dir, "compare-end.json")) && fs.existsSync(path.join(dir, ".compared"));
    fs.writeFileSync(path.join(dir, ".compared"), "1");
    if (end) send("compare-end.json");
    if (fs.existsSync(path.join(dir, "compare.json"))) send("compare.json");
    out('{"status":"identical"}');
  }
  const c = /commits\/([^/]+)$/.exec(args[1]);
  if (c && Number(process.env.CI_WATCH_FAKE_UNINDEXED || 0) > 0) {
    const cf = path.join(dir, "unindexed.count");
    const n = fs.existsSync(cf) ? Number(fs.readFileSync(cf, "utf8")) : 0;
    if (n < Number(process.env.CI_WATCH_FAKE_UNINDEXED)) {
      fs.writeFileSync(cf, String(n + 1));
      const msg = `{"message":"No commit found for SHA: ${c[1]}","status":"422"}`;
      if (withHeaders) process.stdout.write(`HTTP/2.0 422 Unprocessable Entity\r\nX-Ratelimit-Remaining: ${fakeRemaining}\r\nX-Ratelimit-Reset: ${fakeReset}\r\n\r\n${msg}`);
      process.stderr.write(`gh: No commit found for SHA: ${c[1]} (HTTP 422)\n`);
      process.exit(1);
    }
  }
  if (c) send(fs.existsSync(path.join(dir, `commit-${c[1]}.json`)) ? `commit-${c[1]}.json` : "commit.json");
}
process.stderr.write(`gh-stub: unhandled: ${args.join(" ")}\n`);
process.exit(2);
