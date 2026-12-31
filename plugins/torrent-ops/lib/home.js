// @ts-check
/**
 * `~/` expansion for torrent-ops path settings: the one copy, used by the CLI (lib/settings.mjs)
 * and the guard hook (scripts/guard.js). CommonJS so the hook can require it on any Node.
 * It lives outside lib/config.js on purpose: that file is a byte-identical copy shared with the
 * opera plugins (R1, R10).
 */
"use strict";

const os = require("node:os");

/**
 * `~` or `~/x` becomes the home directory; `~user`, an inner `~` and "" pass through.
 * @param {string} p @param {string} [home]
 */
function expandHome(p, home = os.homedir()) {
  if (p === "~") return home;
  return p.startsWith("~/") ? home + p.slice(1) : p;
}

module.exports = { expandHome };
