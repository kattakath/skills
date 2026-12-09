#!/usr/bin/env node
// @ts-check
/**
 * The one settings loader for the CLI (lib/cli.mjs), the guard hook (scripts/guard.js) and
 * doctor. The knobs, their types, defaults and env names live ONLY in ../config.schema.json.
 *
 * Precedence per key: its `x-env` variable, then $XDG_CONFIG_HOME/opera-bookmarks/config.json,
 * then the schema default. Same shape as ci-watch's ci-land literals file
 * (`${CI_LAND_LITERALS:-${XDG_CONFIG_HOME:-$HOME/.config}/ci-land/literals}`).
 *
 * CommonJS on purpose: the hook scripts in this repo are CommonJS `.js` under @ts-check
 * (tsconfig.hooks.json), and the ESM CLI can import a CommonJS module, not the reverse.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config.schema.json"), "utf8"));

/** @param {string} v @param {string} fallback */
const xdg = (v, fallback) => process.env[v] || path.join(os.homedir(), fallback);
const CONFIG_FILE = path.join(xdg("XDG_CONFIG_HOME", ".config"), "opera-bookmarks", "config.json");
const STATE_DIR = path.join(xdg("XDG_STATE_HOME", path.join(".local", "state")), "opera-bookmarks");

/**
 * @typedef {{ key: string, type: string, default: unknown, env?: string, minimum?: number,
 *   maximum?: number, description: string }} Leaf
 */

/**
 * Every leaf setting, as a dotted key, in schema order.
 * @param {any} [node] @param {string} [prefix]
 * @returns {Leaf[]}
 */
function leaves(node = SCHEMA, prefix = "") {
  /** @type {Leaf[]} */
  const out = [];
  for (const [k, v] of Object.entries(/** @type {Record<string, any>} */ (node.properties || {}))) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v.type === "object") out.push(...leaves(v, key));
    else
      out.push({
        key,
        type: v.type,
        default: v.default,
        env: v["x-env"],
        minimum: v.minimum,
        maximum: v.maximum,
        description: v.description,
      });
  }
  return out;
}

/** @param {any} obj @param {string} key */
const dig = (obj, key) => key.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);

/**
 * @param {Leaf} leaf @param {unknown} raw @param {boolean} fromEnv
 * @returns {{ ok: true, value: unknown } | { ok: false, why: string }}
 */
function coerce(leaf, raw, fromEnv) {
  let v = raw;
  if (fromEnv && typeof raw === "string") {
    if (leaf.type === "integer") v = /^-?\d+$/.test(raw) ? Number(raw) : NaN;
    if (leaf.type === "boolean") v = raw === "true" || raw === "1" ? true : raw === "false" || raw === "0" ? false : raw;
  }
  if (leaf.type === "integer") {
    if (typeof v !== "number" || !Number.isInteger(v)) return { ok: false, why: `${leaf.key} must be an integer` };
    if (leaf.minimum !== undefined && v < leaf.minimum) return { ok: false, why: `${leaf.key} must be >= ${leaf.minimum}` };
    if (leaf.maximum !== undefined && v > leaf.maximum) return { ok: false, why: `${leaf.key} must be <= ${leaf.maximum}` };
  } else if (typeof v !== leaf.type) return { ok: false, why: `${leaf.key} must be a ${leaf.type}` };
  return { ok: true, value: v };
}

/**
 * Resolve every setting. Never throws: problems land in `errors` (doctor reports them) and the
 * schema default is used instead, so a broken file cannot widen what the guard allows.
 * @returns {{ values: Record<string, any>, sources: Record<string, string>, errors: string[], file: string }}
 */
function loadConfig() {
  /** @type {any} */
  let file = {};
  /** @type {string[]} */
  const errors = [];
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (e) {
    if (/** @type {any} */ (e).code !== "ENOENT") errors.push(`${CONFIG_FILE}: ${e instanceof Error ? e.message : e}`);
  }
  const known = new Set(leaves().map((l) => l.key));
  /** @param {any} o @param {string} p */
  const walk = (o, p) => {
    for (const [k, v] of Object.entries(o || {})) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) walk(v, key);
      else if (!known.has(key)) errors.push(`${CONFIG_FILE}: unknown setting ${key}`);
    }
  };
  walk(file, "");
  /** @type {Record<string, any>} */
  const values = {};
  /** @type {Record<string, string>} */
  const sources = {};
  for (const leaf of leaves()) {
    /** @type {[unknown, string, boolean][]} */
    const candidates = [
      [leaf.env ? process.env[leaf.env] : undefined, `env ${leaf.env}`, true],
      [dig(file, leaf.key), "config.json", false],
    ];
    let picked = false;
    for (const [raw, src, fromEnv] of candidates) {
      if (raw === undefined || raw === "") continue;
      const c = coerce(leaf, raw, fromEnv);
      if (c.ok) {
        values[leaf.key] = c.value;
        sources[leaf.key] = src;
        picked = true;
        break;
      }
      errors.push(`${src}: ${c.why}`);
    }
    if (!picked) {
      values[leaf.key] = leaf.default;
      sources[leaf.key] = "default";
    }
  }
  if (!values.profile)
    values.profile = path.join(os.homedir(), "Library", "Application Support", "com.operasoftware.Opera", "Default");
  if (!values["audit.path"]) values["audit.path"] = path.join(STATE_DIR, "audit.jsonl");
  return { values, sources, errors, file: CONFIG_FILE };
}

/** Loopback addresses: the only binds allowed without cdp.allowRemote. @param {string} a */
const isLoopback = (a) => /^(127\.\d+\.\d+\.\d+|::1|localhost)$/.test(a);

module.exports = { SCHEMA, CONFIG_FILE, STATE_DIR, leaves, loadConfig, isLoopback };
