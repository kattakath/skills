// Reads Prowlarr's API key from its config.xml in-process. Errors never carry the key.
import fs from "node:fs";

export function readProwlarrKey(path) {
  const unavailable = (why) => {
    const e = new Error(`prowlarr API key unavailable: ${why}`);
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
