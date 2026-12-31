// Settings for the CLI: the shared lib/config.js loader (flat dotted keys, R8) plus the one
// thing it deliberately does not do, expanding a leading `~/` in path settings (R1). config.js
// is a byte-identical copy shared with the opera plugins, so the expansion lives here.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const config = require("./config.js");

/** Path settings whose value may start with `~/`. */
const PATH_KEYS = ["qbittorrent.ini", "prowlarr.configPath", "radarr.configPath", "sonarr.configPath", "jackett.configPath", "policy.path"];

/** `~` or `~/x` becomes the home directory (one copy in ./home.js, shared with the guard). */
export const expandHome = require("./home.js").expandHome;

/** @returns {{ values: Record<string, any>, sources: Record<string, string>, errors: string[], file: string }} */
export function loadSettings() {
  const cfg = config.loadConfig();
  for (const k of PATH_KEYS) if (typeof cfg.values[k] === "string") cfg.values[k] = expandHome(cfg.values[k]);
  return cfg;
}
