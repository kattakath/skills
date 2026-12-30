#!/usr/bin/env node
// note-gate: one gate per /note role, each a count a script can run. Node stdlib only.
// Usage: note-gate.js <gate> [files...]   exit 0 pass, 1 fail (one "- " line per problem), 64 usage.
//   spec   <note-spec.json>                        Story & Form Planner
//   ledger <skin.json> <ledger.json> [page.html [note-spec.json]]   Art Director (page = drift)
//   hooks  <note-spec.json> <hooks.json>           Retrieval Coach
//   peg    <peg.json> [note-spec.json]             Memory Peg
//   cut    <cut.json> <note-spec.json>             Interview Cut
//   dom    <probe.json>                            Builder (probe = assets/note-probe.js output)
//   render <probe.json> [probe-375.json]           Rendered-Defect Critic
//   quiz   <cold-read.json> <page.html>            Cold Reader & Claim Checker
//   fill   <note-spec.json> <skin.json> <svg> [hooks.json] [peg.json] [cut.json]   Builder: page on stdout
//   tone                                           the Memory Peg tone from the user's config
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');

const read = f => fs.readFileSync(f, 'utf8');
const json = f => JSON.parse(read(f));
const SHELL = path.join(__dirname, '..', 'assets', 'note-shell.html');
const TONES = ['plain', 'playful', 'cheeky'];
const AXES = ['palette', 'heading', 'form', 'motif', 'frame'];
// the ledger Sheet's columns, in order: it is also the one index of notes, so a row carries
// the link that reopens its note and a short topic tag to find it by
const LEDGER_COLUMNS = ['note', 'date', ...AXES, 'vote', 'recall', 'url', 'topic'];
const ARTIFACT_URL = /^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]+$/;

// the row the Art Director appends: dated, the shipped skin's axes, a link, a topic
function gateRow(row, skin) {
  const p = [];
  if (!row.note) p.push('row has no note title');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date || '')) p.push(`row date "${row.date || ''}" is not YYYY-MM-DD`);
  if (!ARTIFACT_URL.test(row.url || '')) p.push(`row url "${row.url || ''}" is not a claude.ai artifact link: without it the index cannot reopen the note`);
  if (!row.topic || String(row.topic).length > 40) p.push(`row topic "${row.topic || ''}" must be a short tag (1-40 characters), e.g. "how: agent sandbox"`);
  if (skin) for (const a of AXES) if (String(row[a] || '') !== String(skin[a] || '')) p.push(`row ${a} "${row[a] || ''}" is not the shipped skin's "${skin[a] || ''}"`);
  for (const k of Object.keys(row)) if (!LEDGER_COLUMNS.includes(k)) p.push(`row key "${k}" is not a ledger column (${LEDGER_COLUMNS.join(', ')})`);
  return p;
}
const BANNED = [/learning[- ]style/i, /visual learner/i, /dopamine/i, /photographic memory/i];
const CONNECTIVE = /\b(because|so|therefore|which means|that is why|then)\b/i;

// ---- colour ----------------------------------------------------------------------------
function rgbOf(c) {
  c = String(c).trim();
  let m = c.match(/^#?([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16));
  m = c.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i);
  return m ? [+m[1], +m[2], +m[3]] : null;
}
function lum(rgb) {
  const [r, g, b] = rgb.map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const A = rgbOf(a), B = rgbOf(b);
  if (!A || !B) return NaN;  // unreadable: the caller reports it
  const [x, y] = [lum(A), lum(B)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// ---- gates -----------------------------------------------------------------------------
const OPEN_KINDS = ['inferred', 'judgement', 'unknown', 'todo'];

function gateSpec(spec) {
  const p = [];
  const steps = spec.steps || [];
  const cast = new Set((spec.cast || []).map(c => c.group));
  if (!['who', 'how much', 'where', 'when', 'how', 'why', 'compare', 'status', 'hard concept', 'simple'].includes(spec.question))
    p.push(`question type "${spec.question}" is not one of the formats`);
  if (!(steps.length === 0 || (steps.length >= 5 && steps.length <= 9))) p.push(`${steps.length} steps; must be 0 (a static map) or 5-9`);
  if (!spec.hook) p.push('no hook question');
  const h1 = String(spec.h1 || '');
  if (!/[.!?]$/.test(h1.trim()) || h1.trim().split(/\s+/).length < 4) p.push(`H1 "${h1}" is a label, not a takeaway sentence (4+ words ending in . ! or ?)`);
  if (!(spec.cast || []).length) p.push('empty cast');
  steps.forEach((s, i) => {
    const n = i + 1;
    if ((s.chunks || []).length > 4) p.push(`step ${n} has ${s.chunks.length} chunks; at most 4`);
    if (!(s.lights || []).length) p.push(`step ${n} lights no group`);
    for (const g of s.lights || []) if (!cast.has(g)) p.push(`step ${n} lights "${g}", which is not in the cast`);
    if (i < steps.length - 1) {
      const next = steps[i + 1];
      if (!CONNECTIVE.test(s.link || '') || !String(s.link || '').toLowerCase().includes(String(next.label || '').toLowerCase()))
        p.push(`step ${n} has no because/so link naming step ${n + 1} ("${next.label}")`);
    }
  });
  for (const m of spec.metaphors || []) if (!(m.breaks || []).length) p.push(`metaphor "${m.name}" has no breaks[]`);
  for (const [i, e] of (spec.evidence || []).entries()) {
    if (!e.url) p.push(`evidence row ${i + 1} ("${e.claim}") has no source url`);
    for (const a of [].concat(e.also || [])) if (!a || !a.url) p.push(`evidence row ${i + 1} ("${e.claim}") has an \`also\` source with no url`);
  }
  // an open item states what KIND of claim it is, so a judgement never passes as a finding
  // (a pilot note: "the biggest risk is data leaving through hosts I allowed", untagged)
  for (const [i, o] of (spec.open || []).entries()) if (!OPEN_KINDS.includes(o.kind)) p.push(`open item ${i + 1} ("${o.title}") needs a kind: ${OPEN_KINDS.join(', ')}`);
  for (const [i, t] of (spec.terms || []).entries()) if (!t.term || !t.def) p.push(`term ${i + 1} needs both term and def`);
  return p;
}

function gateLedger(skin, ledger, page, spec, row) {
  const p = row ? gateRow(row, skin) : [];
  for (const a of AXES) if (!skin[a]) p.push(`skin axis "${a}" is empty`);
  for (const row of (ledger.rows || ledger).slice(-6)) {
    const diff = AXES.filter(a => String(row[a] || '').toLowerCase() !== String(skin[a] || '').toLowerCase()).length;
    if (diff < 3) p.push(`only ${diff} of 5 axes differ from ledger note "${row.note}"; need 3`);
  }
  const concepts = skin.colors || [];
  for (const c of concepts) {
    if (!c.concept) p.push(`colour ${c.hex} stands for no concept (orphan)`);
    if (spec && c.concept && !(spec.cast || []).some(x => [x.concept, x.group].includes(c.concept))) p.push(`colour ${c.hex} stands for "${c.concept}", which is not a cast concept`);
    if (!['label', 'dash', 'glyph'].includes(c.cue)) p.push(`colour ${c.hex} (${c.concept}) has no label, dash or glyph cue`);
  }
  for (const mode of ['light', 'dark']) {
    const m = (skin.modes || {})[mode];
    if (!m) { p.push(`no ${mode} mode`); continue; }
    const r = contrast(m.ink, m.bg);
    if (Number.isNaN(r)) p.push(`${mode} colours unreadable (${m.ink} on ${m.bg})`);
    else if (r < 4.5) p.push(`${mode} body contrast ${r.toFixed(2)}:1 < 4.5:1`);
  }
  if (page) {
    const hexes = new Set((page.match(/#[0-9a-f]{6}\b/gi) || []).map(h => h.toLowerCase()));
    for (const c of concepts) if (!hexes.has(c.hex.toLowerCase())) p.push(`drift: ${c.hex} (${c.concept}) is not in the shipped page`);
    const svgPart = (page.match(/<svg[\s\S]*<\/svg>/) || [''])[0];
    const mine = new Set(concepts.map(c => c.hex.toLowerCase()));
    for (const h of new Set((svgPart.match(/#[0-9a-f]{6}\b/gi) || []).map(x => x.toLowerCase()))) if (!mine.has(h)) p.push(`orphan colour ${h} in the SVG: no concept in the skin`);
    if (skin.heading && !page.includes(skin.heading)) p.push(`drift: heading face "${skin.heading}" is not in the shipped page`);
  }
  return p;
}

function gateHooks(spec, hooks) {
  const p = [], steps = spec.steps || [];
  const pr = hooks.predict;
  if (!pr || !pr.q || !pr.a) p.push('no predict-first prompt with an answer');
  else if (pr.skippable !== true) p.push('the predict prompt is not skippable');
  const cards = hooks.cards || [];
  if (cards.length < 3 || cards.length > 5) p.push(`${cards.length} recall cards; need 3-5`);
  const text = JSON.stringify(spec).toLowerCase();
  cards.forEach((c, i) => {
    const s = steps[c.step - 1];
    if (!s) { p.push(`card ${i + 1} maps to step ${c.step}, which does not exist`); return; }
    for (const g of c.lights || []) if (!(s.lights || []).includes(g)) p.push(`card ${i + 1} shows "${g}", which step ${c.step} does not light`);
    if (!c.answer_from || !text.includes(String(c.answer_from).toLowerCase())) p.push(`card ${i + 1}'s answer is not in the note ("${c.answer_from}")`);
  });
  const rev = hooks.revisits || [];
  if (rev.length !== 3) p.push(`${rev.length} revisit reminders; need 3 (about 1 day, 1 week, 1 month)`);
  return p;
}

function gatePeg(peg, spec) {
  const p = [];
  if (!TONES.includes(peg.tone)) p.push(`tone "${peg.tone}" is not ${TONES.join(' | ')}`);
  if ((peg.map || []).length < 4) p.push(`${(peg.map || []).length} mapped parts; need at least 4`);
  if (!(peg.breaks || []).length) p.push('no "where it breaks" entry');
  if (!String(peg.spoken || '').trim()) p.push('no spoken (interview) version');
  if (peg.spoken_tone !== 'plain') p.push('the spoken version must be plain, whatever the dial says');
  if (spec) {
    const cast = new Set((spec.cast || []).map(c => c.group));
    for (const m of peg.map || []) if (m.group && !cast.has(m.group)) p.push(`peg part "${m.peg}" maps to "${m.group}", not in the cast`);
    for (const m of peg.map || []) if (!m.group) p.push(`peg part "${m.peg}" is tied to no cast group, so the hero picture would carry ornament`);
  }
  return p;
}

function gateCut(cut, spec) {
  const p = [], v = String(cut.verdict || '').trim();
  if ((v.match(/[.!?](\s|$)/g) || []).length !== 1 || !/[.!?]$/.test(v)) p.push('the verdict is not exactly one sentence');
  const pts = cut.points || [];
  if (pts.length !== 3) p.push(`${pts.length} points; need exactly 3`);
  pts.forEach((x, i) => { if (!String(x.slot || '').trim()) p.push(`point ${i + 1} has no proof-story slot`); });
  const n = (spec.steps || []).length;
  const drills = cut.drills || [];
  if (!drills.length) p.push('no retrieval drills');
  drills.forEach((d, i) => { if (!(d.step >= 0 && d.step <= n)) p.push(`drill ${i + 1} maps to step ${d.step}, which does not exist`); });
  if (cut.tone && cut.tone !== 'plain') p.push('the interview cut renders plain, whatever the dial says');
  return p;
}

// every source url the spec names, the evidence row's own and each `also` source
const specUrls = spec => (spec.evidence || []).flatMap(e => [e.url, ...[].concat(e.also || []).map(a => a && a.url)]).filter(Boolean);

function gateDom(pr, spec) {
  const p = [], st = pr.steps || [];
  if (!st.length) return ['the probe saw no steps'];
  // a source the spec cites but the page never links is invisible to the reader, and to the
  // cold reader's "every cell linked" check (a pilot note: a row's second source was dropped)
  if (spec) { const on = new Set(pr.hrefs || []); for (const u of specUrls(spec)) if (!on.has(u)) p.push(`the spec cites ${u} but the page never links it`); }
  if (st[0].dimmed !== 0) p.push(`step 0 (whole picture) dims ${st[0].dimmed} groups; must dim none`);
  st.slice(1).forEach((s, i) => { if (s.lit < 1) p.push(`step ${i + 1} lights no group`); });
  const base = JSON.stringify(st[0].boxes);
  st.forEach((s, i) => { if (JSON.stringify(s.boxes) !== base) p.push(`step ${i}: group boxes moved`); });
  if (!pr.keysReachAll) p.push('arrow and number keys do not reach every step');
  if (!pr.reducedMotion) p.push('no prefers-reduced-motion rule');
  if (pr.autoplay) p.push('something autoplays');
  if ((pr.consoleErrors || 0) > 0) p.push(`${pr.consoleErrors} console error(s)`);
  return p;
}

function gateRender(...probes) {
  const p = [];
  for (const pr of probes) {
    const w = pr.width || '?';
    for (const t of pr.text || []) {
      const r = contrast(t.color, t.bg);
      if (Number.isNaN(r)) p.push(`${w}px ${pr.mode}: unreadable colour for "${t.sample}" (${t.color} on ${t.bg})`);
      else if (r < 4.5) p.push(`${w}px ${pr.mode}: "${t.sample}" contrast ${r.toFixed(2)}:1 < 4.5:1`);
      if (t.role === 'body' && t.lineHeight / t.fontSize < 1.5) p.push(`${w}px ${pr.mode}: body line-height ${(t.lineHeight / t.fontSize).toFixed(2)} < 1.5`);
      if (t.role === 'body' && (t.italic || t.underline)) p.push(`${w}px ${pr.mode}: italic or underlined body text "${t.sample}"`);
      if (t.role === 'body' && !/sans|inter|system-ui/i.test(t.family)) p.push(`${w}px ${pr.mode}: body face "${t.family}" is not sans-serif`);
      if (/dyslexi/i.test(t.family)) p.push(`${w}px ${pr.mode}: a "dyslexia font" is used`);
      if (t.overImage) p.push(`${w}px ${pr.mode}: text over an image or texture`);
    }
    if (pr.overflowX) p.push(`${w}px ${pr.mode}: horizontal page overflow`);
    // the whole picture at a glance: on load the map must stand on the first screen. A
    // judgement-call bar (a real note, 2026-12-23, had its map wholly below the fold at
    // 375x812 under a tall header): on a wide screen 60% of the map, or of the screen if the
    // map is taller; on a phone, the map's top in the upper three quarters of the screen
    const ml = pr.mapAtLoad;
    if (ml && pr.height) {
      const wide = (pr.width || 0) >= 1000;
      const need = wide ? Math.min(0.6 * ml.height, 0.6 * pr.height) : 0.25 * pr.height;
      if (ml.visiblePx < need) p.push(`${w}px ${pr.mode}: on load only ${ml.visiblePx}px of the map is on screen (top at ${ml.top}px of ${pr.height}); need ${Math.round(need)}px: shorten what stands above it`);
    }
    for (const c of pr.labelCollisions || []) p.push(`${w}px ${pr.mode}: SVG labels collide: "${c[0]}" / "${c[1]}"`);
    // a wide viewBox scaled onto a phone shrinks its labels below reading size (first real
    // note, 2026-12-23: 13-unit captions rendered at about 8px at 375 px)
    (pr.steps || []).forEach((s, i) => {
      // lit parts taller together than the screen: no scroll shows them all, so the Builder
      // draws them closer (the shell scrolls only as far as the top of the lit parts)
      if (pr.height && s.litSpan > pr.height - 32) p.push(`${w}px ${pr.mode}: step ${i}'s lit parts span ${s.litSpan}px, taller than the ${pr.height}px screen: draw them closer`);
      else if (s.litOffscreen > 0) p.push(`${w}px ${pr.mode}: step ${i} lights ${s.litOffscreen} part(s) out of view (scrolled out of the map, or past the page fold)`);
    });
    for (const [a, b, k] of pr.jumpsOffscreen || []) p.push(`${w}px ${pr.mode}: a jump from step ${a} to step ${b} leaves ${k} lit part(s) out of view`);
    // a smooth scroll still moving when measured reads as a pass or a fail at random
    if (pr.motionReducedNow === false) p.push(`${w}px ${pr.mode}: probe ran without prefers-reduced-motion: reduce emulated, so the scroll was still moving`);
    if (pr.svgLabelMinPx && pr.svgLabelMinPx < 12) p.push(`${w}px ${pr.mode}: smallest SVG label renders at ${pr.svgLabelMinPx}px < 12px ("${pr.svgLabelMinText}")`);
    if (pr.litOpacity && pr.dimOpacity && pr.litOpacity / pr.dimOpacity < 4) p.push(`${w}px ${pr.mode}: lit/dim opacity ratio ${(pr.litOpacity / pr.dimOpacity).toFixed(1)} < 4`);
  }
  return p;
}

// who fixes a cold-read failure: the Cold Reader names the role, so a fix is never routed by guess
const OWNERS = ['planner', 'art-director', 'hooks', 'builder', 'peg', 'cut'];
const owned = x => (x && typeof x === 'object' && OWNERS.includes(x.owner) ? x.owner : null);
const tagOf = x => { const o = owned(x); return o ? ` [owner: ${o}]` : ` [owner: MISSING, the Cold Reader names one of ${OWNERS.join(', ')}]`; };

function gateQuiz(cr, page) {
  const p = [];
  const qs = cr.quiz || [];
  if (qs.length < 5 || qs.length > 8) p.push(`${qs.length} sealed quiz questions; need 5-8`);
  const got = qs.filter(q => q.answered_from_note).length;
  if (got < Math.ceil(qs.length * 7 / 8)) {
    const miss = qs.map((q, i) => [q, i]).filter(([q]) => !q.answered_from_note).map(([q, i]) => `q${i + 1}${tagOf(q)}`);
    p.push(`${got} of ${qs.length} answered from the note alone; need ${Math.ceil(qs.length * 7 / 8)}. Missed: ${miss.join('; ')}`);
  }
  // A claim beyond its source is the error that mattered on every cold read of the first real
  // note (2, 2, 1, 0): always a failure. An undefined term fails only when a quiz answer needs
  // it ({"term", "needed_for": [quiz index]}); any other term is advice for the page's open
  // list, because a fresh reader always finds more (measured: README.md's /note evidence table).
  for (const c of cr.claims_beyond_source || []) p.push(`claim beyond its source: ${typeof c === 'string' ? c : `${c.claim} (${c.source})`}${tagOf(c)}`);
  for (const t of cr.undefined_terms || []) {
    const need = typeof t === 'object' && t ? (t.needed_for || []) : [];
    if (need.length) p.push(`undefined term "${t.term}" is needed for quiz question(s) ${need.map(i => i + 1).join(', ')}${tagOf(t)}`);
  }
  for (const s of cr.untagged_illustrative || []) p.push(`illustrative step not tagged "illustrative": ${typeof s === 'string' ? s : s.step}${tagOf(s)}`);
  const data = (page.match(/<script type="application\/json" id="note-data">([\s\S]*?)<\/script>/) || [])[1];
  if (!data) p.push('the page carries no note-data');
  else {
    const n = JSON.parse(data);
    for (const [i, e] of (n.evidence || []).entries()) if (!/^https?:\/\//.test(e.url || '')) p.push(`evidence cell ${i + 1} ("${e.claim}") links no source [owner: planner]`);
  }
  const textOnly = page.replace(/<style[\s\S]*?<\/style>/g, '');
  for (const re of BANNED) if (re.test(textOnly)) p.push(`banned rationale on the page: ${re} [owner: planner]`);
  return p;
}

// ---- builder + config ------------------------------------------------------------------
function fill(spec, skin, svg, hooks, peg, cut) {
  const vars = [];
  const m = skin.modes || {};
  const ld = k => (m.light && m.dark && m.light[k] && m.dark[k]) ? `light-dark(${m.light[k]},${m.dark[k]})` : null;
  for (const k of ['bg', 'ink', 'card', 'zone', 'mute', 'line']) if (ld(k)) vars.push(`--${k}:${ld(k)}`);
  if (skin.hot) vars.push(`--hot:${skin.hot}`);
  if (skin.heading) vars.push(`--head:"${skin.heading}"`);
  if (skin.dash) vars.push(`--dash:${skin.dash}`);
  for (const c of skin.colors || []) vars.push(`--c-${String(c.concept).toLowerCase().replace(/[^a-z0-9]+/g, '-')}:${c.hex}`);
  const font = skin.heading && skin.heading !== 'Inter'
    ? `<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(skin.heading).replace(/%20/g, '+')}:wght@600;700&display=swap" rel="stylesheet">` : '';
  const note = {
    h1: spec.h1, lead: spec.lead, whole: spec.whole, steps: spec.steps, evidence: spec.evidence, open: spec.open, terms: spec.terms,
    predict: hooks && hooks.predict, cards: hooks && (hooks.cards || []).map(c => ({ q: c.q, a: c.a })),
    peg: peg && { map: peg.map, breaks: peg.breaks },
    cut: cut && { verdict: cut.verdict, points: cut.points, drills: cut.drills },
  };
  const safe = JSON.stringify(note).replace(/</g, '\\u003c');
  // function replacers: a string one would expand $& $' $` $$ inside a note about shell or regex
  // claude:search (the artifact server asks every page for one): 2-4 plain sentences, < 600
  // chars, from the spec's own words, so it names nothing the page does not show.
  const n = (spec.steps || []).length;
  const search = (spec.search || `${spec.h1} ${spec.hook || ''} A stepped explainer page: a diagram whose parts light up one step at a time${n ? `, ${n} steps` : ''}, with recall cards and an interview summary.`)
    .replace(/\s+/g, ' ').trim().slice(0, 590).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return read(SHELL).replace('{{TITLE}}', () => spec.h1.replace(/[<&]/g, '')).replace('{{SEARCH}}', () => search).replace('{{HEAD_FONT_LINK}}', () => font)
    .replace('/*{{SKIN_CSS}}*/', () => `:root{${vars.join(';')}}`).replace('{{SVG}}', () => svg.trim()).replace('{{NOTE_JSON}}', () => safe);
}

function tone(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
  try {
    const t = (json(path.join(base, 'brain-signals', 'config.json')).note || {}).tone;
    return TONES.includes(t) ? t : 'plain';
  } catch { return 'plain'; }
}

// ---- cli -------------------------------------------------------------------------------
const GATES = {
  spec: a => gateSpec(json(a[0])),
  ledger: a => gateLedger(json(a[0]), json(a[1]), a[2] ? read(a[2]) : null, a[3] ? json(a[3]) : null, a[4] ? json(a[4]) : null),
  hooks: a => gateHooks(json(a[0]), json(a[1])),
  peg: a => gatePeg(json(a[0]), a[1] ? json(a[1]) : null),
  cut: a => gateCut(json(a[0]), json(a[1])),
  dom: a => gateDom(json(a[0]), a[1] && json(a[1])),
  render: a => gateRender(...a.map(json)),
  quiz: a => gateQuiz(json(a[0]), read(a[1])),
};
if (require.main === module) {
  const [g, ...a] = process.argv.slice(2);
  if (g === 'tone') { console.log(tone()); process.exit(0); }
  // the row as Sheet cells, in column order, for the Workspace append
  // bare `cells`: the header row, LEDGER_COLUMNS itself, so prose can point here instead of
  // restating the order (canon-review F60, kattakath/.github#8)
  if (g === 'cells' && a.length === 0) { console.log(JSON.stringify([LEDGER_COLUMNS])); process.exit(0); }
  if (g === 'cells' && a.length === 1) { const r = json(a[0]); console.log(JSON.stringify([LEDGER_COLUMNS.map(c => r[c] == null ? '' : String(r[c]))])); process.exit(0); }
  if (g === 'fill' && a.length >= 3) {
    const [spec, skin, svg, hooks, peg, cut] = a;
    process.stdout.write(fill(json(spec), json(skin), read(svg), hooks && json(hooks), peg && json(peg), cut && json(cut)));
    process.exit(0);
  }
  if (!GATES[g] || !a.length) { console.error('usage: note-gate.js <spec|ledger|hooks|peg|cut|dom|render|quiz|fill|tone|cells> files...'); process.exit(64); }
  const problems = GATES[g](a);
  for (const x of problems) console.log('- ' + x);
  console.log(`note-gate ${g}: ${problems.length ? 'FAIL' : 'PASS'}, ${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}
module.exports = { OWNERS, LEDGER_COLUMNS, gateRow, gateSpec, gateLedger, gateHooks, gatePeg, gateCut, gateDom, gateRender, gateQuiz, fill, tone, contrast };
