// Fleet helpers (nix-config's torrent-stack-check, torrent-policy-run, torrent-leak-proof): found
// on PATH only, spawned by absolute path with an args array and no shell. Their output is
// untrusted (qbit_manage logs carry torrent titles), so callers parse it and never relay it raw.
import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Absolute path of an executable regular file named `name` on process.env.PATH, else null. */
export function which(name) {
  if (!name || name.includes("/")) return null;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    try {
      if (!statSync(p).isFile()) continue;
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // not here
    }
  }
  return null;
}

/**
 * Run a tool with both streams captured (never printed). A wall-clock timeout kills it.
 * @returns {{ status: number|null, stdout: string, stderr: string, timedOut: boolean, failed: boolean }}
 */
export function runCapture(path, args, timeoutMs) {
  const r = spawnSync(path, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const timedOut = r.error?.code === "ETIMEDOUT";
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    timedOut,
    failed: Boolean(r.error) && !timedOut,
  };
}

/** The qbit_manage summary labels we read (R5/R22), mapped to our output keys. */
export const COUNT_LABELS = [
  ["shareLimitsCleaned", "Torrents Removed from Meeting Share Limits"],
  ["shareLimitsUpdated", "Share Limits Updated"],
  ["orphans", "Orphaned Files"],
  ["trackerErrorTagged", "issue Torrents Tagged"],
];

/**
 * Counts from a qbit_manage run, or null when there is no `Finished Run` marker. Only digits that
 * follow a whitelisted `Total <label>: ` are read, and only from the text after the LAST marker,
 * so a torrent title in the log can neither inject a count nor reach the output. A label the
 * summary omits (it omits zeros) is 0.
 */
export function parseSummary(text) {
  const at = text.lastIndexOf("Finished Run");
  if (at < 0) return null;
  const tail = text.slice(at);
  const out = {};
  for (const [key, label] of COUNT_LABELS) {
    const m = new RegExp(`Total ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: (\\d{1,9})(?!\\d)`).exec(tail);
    out[key] = m ? Number(m[1]) : 0;
  }
  return out;
}
