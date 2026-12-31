// Reads a servarr app's API key (Prowlarr, Radarr, Sonarr) from its config.xml in-process.
// Errors never carry the key.
import fs from "node:fs";

/** @param {string} path @param {string} app the name used in the error, e.g. "radarr" */
export function readApiKey(path, app) {
  const unavailable = (why) => {
    const e = new Error(`${app} API key unavailable: ${why}`);
    e.code = "E_UNAVAILABLE";
    return e;
  };
  let xml;
  try {
    xml = fs.readFileSync(path, "utf8");
  } catch {
    throw unavailable("config.xml unreadable");
  }
  const m = /<ApiKey>\s*([^<\s][^<]*?)\s*<\/ApiKey>/.exec(xml);
  if (!m) throw unavailable("no ApiKey in config.xml");
  return m[1];
}

export function readProwlarrKey(path) {
  return readApiKey(path, "prowlarr");
}
