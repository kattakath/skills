// Output helpers: sanitising, human units, and the capped table. Every field that reaches the
// terminal or a JSON document passes through sanitize(): torrent names and tags are
// attacker-controlled (tracker or uploader text), and a raw escape or newline could repaint the
// screen or fake a row.

// ANSI/VT sequences first (CSI, OSC to BEL or ST, other two-byte ESC forms), then every C0/C1
// control character, newline and tab included, so one field is always one line.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g;
// Also bidi overrides/isolates (U+202A-202E, U+2066-2069) and line/paragraph separators (U+2028/9).
const CONTROL = new RegExp(["[\\x00-\\x1f\\x7f-\\x9f", "\\u202a-\\u202e", "\\u2066-\\u2069", "\\u2028\\u2029]"].join(""), "g");

export function sanitize(value) {
  return String(value ?? "").replace(ANSI, "").replace(CONTROL, "");
}

/** Deep copy with every string (values, array items, object keys) sanitised. */
export function sanitizeDeep(v) {
  if (typeof v === "string") return sanitize(v);
  if (Array.isArray(v)) return v.map(sanitizeDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [sanitize(k), sanitizeDeep(x)]));
  return v;
}

export function humanSize(bytes) {
  let n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0B";
  if (n < 1024) return `${Math.round(n)}B`;
  for (const unit of ["K", "M", "G", "T"]) {
    n /= 1024;
    if (n < 1024 || unit === "T") return `${n.toFixed(1)}${unit}`;
  }
}

/** Age of a unix-seconds timestamp: 12m, 5h, 3d. "-" when unknown. */
export function humanAge(addedOn, nowSec = Math.floor(Date.now() / 1000)) {
  const t = Number(addedOn);
  if (!Number.isFinite(t) || t <= 0) return "-";
  const s = Math.max(0, nowSec - t);
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/**
 * @param {Array<Record<string, any>>} rows
 * @param {Array<{key: string, title: string}>} columns
 * @param {number} maxRows  rows beyond this become one `(+N more)` line
 * @returns {string} header, up to maxRows rows, optional `(+N more)`; newline-terminated
 */
export function renderTable(rows, columns, maxRows) {
  const shown = rows.slice(0, maxRows);
  const cells = shown.map((r) => columns.map((c) => sanitize(r[c.key])));
  const widths = columns.map((c, i) => Math.max(sanitize(c.title).length, ...cells.map((r) => r[i].length)));
  const line = (parts) =>
    parts.map((p, i) => (i === parts.length - 1 ? p : p.padEnd(widths[i]))).join("  ").trimEnd();
  const out = [line(columns.map((c) => sanitize(c.title))), ...cells.map(line)];
  if (rows.length > shown.length) out.push(`(+${rows.length - shown.length} more)`);
  return out.join("\n") + "\n";
}
