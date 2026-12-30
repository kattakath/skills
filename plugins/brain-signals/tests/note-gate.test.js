// /note gates on a synthetic topic (a DNS lookup). Each gate: the fixture passes, one
// targeted break fails with the named problem. Run: node --test plugins/brain-signals/tests/note-gate.test.js
'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os');
const G = require('../skills/note/scripts/note-gate.js');

const F = path.join(__dirname, 'note');
const load = f => JSON.parse(fs.readFileSync(path.join(F, f), 'utf8'));
const clone = o => JSON.parse(JSON.stringify(o));
const has = (problems, re) => assert.ok(problems.some(p => re.test(p)), `expected ${re} in:\n${problems.join('\n')}`);
const spec = load('spec.json'), skin = load('skin.json'), ledger = load('ledger.json');
const hooks = load('hooks.json'), peg = load('peg.json'), cut = load('cut.json');
const svg = fs.readFileSync(path.join(F, 'map.svg'), 'utf8');
const page = G.fill(spec, skin, svg, hooks, peg, cut);

test('spec (Planner): fixture passes; label H1, 4 steps, >4 chunks, unknown group, no link, metaphor without breaks fail', () => {
  assert.deepStrictEqual(G.gateSpec(spec), []);
  let s = clone(spec); s.h1 = 'DNS lookups'; has(G.gateSpec(s), /label, not a takeaway/);
  s = clone(spec); s.steps.pop(); has(G.gateSpec(s), /4 steps; must be 0/);
  s = clone(spec); delete s.open[0].kind; has(G.gateSpec(s), /open item 1 \("Synthetic"\) needs a kind: inferred, judgement, unknown, todo/);
  s = clone(spec); s.open[0].kind = 'opinion'; has(G.gateSpec(s), /open item 1 .* needs a kind/);
  s = clone(spec); s.evidence[0].also = [{ source: 'second' }]; has(G.gateSpec(s), /evidence row 1 .* has an `also` source with no url/);
  s = clone(spec); s.terms = [{ term: 'TTL' }]; has(G.gateSpec(s), /term 1 needs both term and def/);
  s = clone(spec); s.steps = []; assert.deepStrictEqual(G.gateSpec(s), [], 'a simple topic may have 0 steps');
  s = clone(spec); s.steps[0].chunks = ['a', 'b', 'c', 'd', 'e']; has(G.gateSpec(s), /5 chunks; at most 4/);
  s = clone(spec); s.steps[1].lights = ['nowhere']; has(G.gateSpec(s), /not in the cast/);
  s = clone(spec); s.steps[0].link = 'Next.'; has(G.gateSpec(s), /no because\/so link naming step 2/);
  s = clone(spec); s.metaphors[0].breaks = []; has(G.gateSpec(s), /has no breaks/);
  s = clone(spec); delete s.evidence[0].url; has(G.gateSpec(s), /no source url/);
});

test('ledger (Art Director): 3 of 5 axes must differ from each recent note; no orphan colour; contrast; drift', () => {
  assert.deepStrictEqual(G.gateLedger(skin, ledger, page, spec), []);
  let q = clone(skin); q.colors[0].concept = 'mood'; has(G.gateLedger(q, ledger, null, spec), /"mood", which is not a cast concept/);
  has(G.gateLedger(skin, ledger, page.replace('stroke="currentColor"/><text x="40" y="75">', 'stroke="#ff8800"/><text x="40" y="75">')), /orphan colour #ff8800 in the SVG/);
  q = clone(skin); q.modes.light.ink = 'oklch(0.2 0 0)'; has(G.gateLedger(q, ledger), /light colours unreadable/);
  const near = { note: 'synthetic-c', palette: 'ice teal', heading: 'Space Grotesk', form: 'stepper', motif: 'x', frame: 'y' };
  has(G.gateLedger(skin, { rows: [...ledger.rows, near] }), /only 2 of 5 axes differ from ledger note "synthetic-c"/);
  let k = clone(skin); k.colors.push({ hex: '#123456', cue: 'label' }); has(G.gateLedger(k, ledger), /orphan/);
  k = clone(skin); k.colors[0].cue = 'hue'; has(G.gateLedger(k, ledger), /no label, dash or glyph cue/);
  k = clone(skin); k.modes.dark.ink = '#0d3342'; has(G.gateLedger(k, ledger), /dark body contrast/);
  has(G.gateLedger(skin, ledger, page.replace(/#c2185b/gi, '#444444')), /drift: #c2185b/);
  // the row the Art Director appends: the index needs its link and topic
  assert.deepStrictEqual(G.LEDGER_COLUMNS, ['note', 'date', 'palette', 'heading', 'form', 'motif', 'frame', 'vote', 'recall', 'url', 'topic']);
  const row = { note: 'Synthetic', date: '2026-01-02', palette: skin.palette, heading: skin.heading, form: skin.form, motif: skin.motif, frame: skin.frame, url: 'https://claude.ai/artifact/AbC123xyz', topic: 'how: synthetic' };
  assert.deepStrictEqual(G.gateLedger(skin, ledger, null, null, row), []);
  has(G.gateLedger(skin, ledger, null, null, { ...row, url: '' }), /row url "" is not a claude\.ai artifact link/);
  has(G.gateRow({ ...row, topic: '' }, skin), /row topic "" must be a short tag/);
  has(G.gateRow({ ...row, palette: 'other' }, skin), /row palette "other" is not the shipped skin's/);
  has(G.gateRow({ ...row, link: 'x' }, skin), /row key "link" is not a ledger column/);
  assert.ok(G.contrast('#000000', '#ffffff') > 20.9, 'WCAG contrast of black on white is 21:1');
});

test('hooks (Retrieval Coach): skippable predict, 3-5 cards tied to lit groups, answers in the note, 3 revisits', () => {
  assert.deepStrictEqual(G.gateHooks(spec, hooks), []);
  let h = clone(hooks); h.predict.skippable = false; has(G.gateHooks(spec, h), /not skippable/);
  h = clone(hooks); h.cards = h.cards.slice(0, 2); has(G.gateHooks(spec, h), /2 recall cards/);
  h = clone(hooks); h.cards[0].lights = ['root']; has(G.gateHooks(spec, h), /step 2 does not light/);
  h = clone(hooks); h.cards[1].answer_from = 'an invented fact'; has(G.gateHooks(spec, h), /answer is not in the note/);
  h = clone(hooks); h.revisits.pop(); has(G.gateHooks(spec, h), /2 revisit reminders/);
});

test('peg (Memory Peg): >= 4 mapped parts, >= 1 break, a plain spoken version, parts tied to the cast', () => {
  assert.deepStrictEqual(G.gatePeg(peg, spec), []);
  let p = clone(peg); p.map = p.map.slice(0, 3); has(G.gatePeg(p, spec), /3 mapped parts/);
  p = clone(peg); p.breaks = []; has(G.gatePeg(p, spec), /where it breaks/);
  p = clone(peg); p.spoken = ''; has(G.gatePeg(p, spec), /no spoken/);
  p = clone(peg); p.tone = 'cheeky'; p.spoken_tone = 'cheeky'; has(G.gatePeg(p, spec), /spoken version must be plain/);
  p = clone(peg); p.tone = 'cheeky'; assert.deepStrictEqual(G.gatePeg(p, spec), [], 'any dial value is fine for the private peg');
  p = clone(peg); p.tone = 'loud'; has(G.gatePeg(p, spec), /not plain \| playful \| cheeky/);
  p = clone(peg); p.map.forEach(m => delete m.group); has(G.gatePeg(p, spec), /ornament/);
});

test('cut (Interview Cut): one-sentence verdict, exactly 3 points, a slot each, drills mapped to steps, plain', () => {
  assert.deepStrictEqual(G.gateCut(cut, spec), []);
  let c = clone(cut); c.verdict = 'Caches win. Mostly.'; has(G.gateCut(c, spec), /exactly one sentence/);
  c = clone(cut); c.points.push({ point: 'x', slot: 'y' }); has(G.gateCut(c, spec), /4 points; need exactly 3/);
  c = clone(cut); c.points[2].slot = ''; has(G.gateCut(c, spec), /point 3 has no proof-story slot/);
  c = clone(cut); c.drills[0].step = 9; has(G.gateCut(c, spec), /step 9, which does not exist/);
  c = clone(cut); c.tone = 'playful'; has(G.gateCut(c, spec), /renders plain/);
});

const probe = () => {
  const boxes = [[20, 40, 160, 60], [20, 180, 160, 60], [260, 110, 180, 60], [520, 40, 160, 60], [720, 180, 160, 60]];
  return { width: 1240, mode: 'light', keysReachAll: true, reducedMotion: true, autoplay: false, consoleErrors: 0,
    steps: [{ lit: 0, dimmed: 0, boxes }, ...spec.steps.map(s => ({ lit: s.lights.length, dimmed: 5 - s.lights.length, boxes }))],
    text: [{ sample: 'body', role: 'body', color: 'rgb(6, 34, 46)', bg: 'rgb(227, 242, 246)', fontSize: 16, lineHeight: 24.8, italic: false, underline: false, family: 'Inter, system-ui, sans-serif' }],
    overflowX: false, labelCollisions: [], litOpacity: 1, dimOpacity: 0.15 };
};

test('dom (Builder): whole picture undimmed, every step lights, boxes never move, keys, reduced motion, no autoplay', () => {
  assert.deepStrictEqual(G.gateDom(probe()), []);
  let p = probe(); p.steps[0].dimmed = 2; has(G.gateDom(p), /step 0 \(whole picture\) dims 2/);
  p = probe(); p.steps[3].lit = 0; has(G.gateDom(p), /step 3 lights no group/);
  const sp = { evidence: [{ claim: 'c', url: 'https://a.example/1', also: [{ source: 's2', url: 'https://b.example/2' }] }] };
  p = probe(); p.hrefs = ['https://a.example/1']; has(G.gateDom(p, sp), /the spec cites https:\/\/b\.example\/2 but the page never links it/);
  p = probe(); p.hrefs = ['https://a.example/1', 'https://b.example/2']; assert.deepStrictEqual(G.gateDom(p, sp), []);
  p = probe(); p.steps[2].boxes = [[0, 0, 1, 1]]; has(G.gateDom(p), /step 2: group boxes moved/);
  p = probe(); p.keysReachAll = false; has(G.gateDom(p), /keys do not reach/);
  p = probe(); p.consoleErrors = 1; has(G.gateDom(p), /console error/);
});

test('render (Critic): contrast, line-height, italics, serif body, overflow, collisions, lit/dim ratio', () => {
  assert.deepStrictEqual(G.gateRender(probe()), []);
  const t = o => { const p = probe(); Object.assign(p.text[0], o); return G.gateRender(p); };
  has(t({ color: 'rgb(150, 150, 150)', bg: 'rgb(255, 255, 255)' }), /contrast .* < 4.5/);
  has(t({ lineHeight: 19 }), /line-height 1.19 < 1.5/);
  has(t({ italic: true }), /italic or underlined/);
  has(t({ family: 'Georgia, serif' }), /not sans-serif/);
  has(t({ family: 'OpenDyslexic, sans-serif' }), /dyslexia font/);
  let p = probe(); p.width = 375; p.overflowX = true; has(G.gateRender(p), /375px light: horizontal page overflow/);
  p = probe(); p.labelCollisions = [['Root', 'Resolver']]; has(G.gateRender(p), /labels collide/);
  p = probe(); p.dimOpacity = 0.5; has(G.gateRender(p), /lit\/dim opacity ratio 2.0 < 4/);
  // both found on the first real note at 375 px (2026-12-23), invisible to the fixture
  p = probe(); p.width = 375; p.svgLabelMinPx = 8.1; p.svgLabelMinText = 'ticks'; has(G.gateRender(p), /smallest SVG label renders at 8.1px < 12px \("ticks"\)/);
  p = probe(); p.width = 375; p.steps = [{ lit: 0, dimmed: 0, litOffscreen: 0 }, { lit: 2, dimmed: 3, litOffscreen: 1 }]; has(G.gateRender(p), /step 1 lights 1 part\(s\) out of view \(scrolled out of the map, or past the page fold\)/);
  p = probe(); p.height = 900; p.steps = [{ lit: 0, dimmed: 0, litOffscreen: 0, litSpan: 0 }, { lit: 2, dimmed: 3, litOffscreen: 1, litSpan: 1880 }]; has(G.gateRender(p), /step 1's lit parts span 1880px, taller than the 900px screen: draw them closer/);
  p = probe(); p.jumpsOffscreen = [[2, 5, 1]]; has(G.gateRender(p), /a jump from step 2 to step 5 leaves 1 lit part\(s\) out of view/);
  p = probe(); p.motionReducedNow = false; has(G.gateRender(p), /without prefers-reduced-motion: reduce emulated/);
  p = probe(); p.height = 812; p.width = 375; p.mapAtLoad = { top: 900, height: 700, visiblePx: 0 }; has(G.gateRender(p), /on load only 0px of the map is on screen \(top at 900px of 812\); need 203px/);
  p = probe(); p.height = 900; p.width = 1240; p.mapAtLoad = { top: 700, height: 1339, visiblePx: 200 }; has(G.gateRender(p), /need 540px/);
  p = probe(); p.height = 900; p.width = 1240; p.mapAtLoad = { top: 200, height: 1339, visiblePx: 700 }; assert.ok(!G.gateRender(p).some(x => /on load/.test(x)));
  p = probe(); p.svgLabelMinPx = 13.3; assert.deepStrictEqual(G.gateRender(p), [], 'a 13px label passes');
});

test('quiz (Cold Reader): >= 7/8 answered, every evidence cell linked, no gaps, no banned rationale', () => {
  const cr = { quiz: Array.from({ length: 8 }, (_, i) => ({ q: `q${i}`, answered_from_note: i !== 3 })), undefined_terms: [], untagged_illustrative: [] };
  assert.deepStrictEqual(G.gateQuiz(cr, page), []);
  let c = clone(cr); c.quiz[5].answered_from_note = false; c.quiz[5].owner = 'peg'; has(G.gateQuiz(c, page), /6 of 8 answered .*Missed: q4 \[owner: MISSING.*; q6 \[owner: peg\]/);
  c = clone(cr); c.claims_beyond_source = [{ claim: 'x', source: 's', owner: 'peg' }]; has(G.gateQuiz(c, page), /claim beyond its source: x \(s\) \[owner: peg\]/);
  c = clone(cr); c.claims_beyond_source = [{ claim: 'x', source: 's', owner: 'nobody' }]; has(G.gateQuiz(c, page), /\[owner: MISSING, the Cold Reader names one of planner, art-director, hooks, builder, peg, cut\]/);
  c = clone(cr); c.undefined_terms = [{ term: 'TTL', needed_for: [4] }]; has(G.gateQuiz(c, page), /undefined term "TTL" is needed for quiz question\(s\) 5/);
  c = clone(cr); c.undefined_terms = ['TTL', { term: 'stub resolver', needed_for: [] }]; assert.deepStrictEqual(G.gateQuiz(c, page), [], 'a term no quiz answer needs is advice, not a failure');
  c = clone(cr); c.claims_beyond_source = [{ claim: 'TTL is always 300 s', source: 'RFC 1035' }]; has(G.gateQuiz(c, page), /claim beyond its source: TTL is always 300 s \(RFC 1035\)/);
  c = clone(cr); c.untagged_illustrative = ['step 2']; has(G.gateQuiz(c, page), /not tagged "illustrative"/);
  has(G.gateQuiz(cr, page.replace('"https://www.rfc-editor.org/rfc/rfc1035"', '""')), /links no source/);
  has(G.gateQuiz(cr, page.replace('</main>', '<p>Built for a visual learner.</p></main>')), /banned rationale/);
});

test('shell: structure only, and fill() touches only its six slots', () => {
  const shell = fs.readFileSync(path.join(__dirname, '..', 'skills', 'note', 'assets', 'note-shell.html'), 'utf8');
  for (const slot of ['{{TITLE}}', '{{SEARCH}}', '{{HEAD_FONT_LINK}}', '/*{{SKIN_CSS}}*/', '{{SVG}}', '{{NOTE_JSON}}']) assert.ok(shell.includes(slot), slot);
  assert.ok(!/<text\b|<td>(?!\$\{)/.test(shell), 'the shell carries no SVG labels or table rows');
  assert.deepStrictEqual(shell.match(/<meta name="claude:search"[^>]*>/g), ['<meta name="claude:search" content="{{SEARCH}}">'], 'page metadata is a slot, never a source page\'s text');
  const meta = page.match(/<meta name="claude:search" content="([^"]*)">/)[1];
  assert.ok(meta.length > 0 && meta.length < 600 && meta.startsWith(spec.h1), 'fill() writes a claude:search line under 600 chars from the spec');
  assert.ok(/prefers-reduced-motion/.test(shell) && /min-height:44px/.test(shell) && /16px\/1\.55/.test(shell), 'fixed accessibility floor');
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(page), 'every slot filled');
  assert.ok(page.includes('--head:"Space Grotesk"') && page.includes('family=Space+Grotesk'), 'the heading face is the only font that varies');
  assert.ok(page.includes('data-k="resolver"') && page.includes('"h1":"A name lookup asks'), 'svg and note data land in the page');
  assert.ok(!/<\/script>/.test(page.split('id="note-data">')[1].split('</script>')[0]), 'note data cannot close its script tag');
  const s$ = clone(spec); s$.steps[0].chunks = ["grep -o \"$'x' $& $` $$\""];
  const p$ = G.fill(s$, skin, svg);
  assert.ok(p$.includes("$'x' $& $` $$") && !/\{\{[A-Z_]+\}\}/.test(p$), 'a note containing $& $\' $` $$ renders verbatim (function replacers)');
});

test('team: SKILL.md names 8 agents; each exists, is named so, and runs the gate it owns', () => {
  const root = path.join(__dirname, '..');
  const skill = fs.readFileSync(path.join(root, 'skills', 'note', 'SKILL.md'), 'utf8');
  const rows = [...skill.matchAll(/^\| \d \| [^|]+\(`brain-signals:(note-[a-z-]+)`\) \| [^|]+ \| `([a-z]+)`/gm)].map(m => [m[1], m[2]]);
  assert.strictEqual(rows.length, 8, 'eight roles in the table, each dispatched by its namespaced name');
  for (const [agent, gate] of rows) {
    const body = fs.readFileSync(path.join(root, 'agents', `${agent}.md`), 'utf8');
    assert.match(body, new RegExp(`^---\\nname: ${agent}\\n`), `${agent}: frontmatter name`);
    assert.match(body, new RegExp(`note-gate\\.js ${gate}\\b`), `${agent}: runs the ${gate} gate`);
    assert.ok(['spec', 'ledger', 'hooks', 'peg', 'cut', 'dom', 'render', 'quiz'].includes(gate), gate);
  }
});

test('tone: read from $XDG_CONFIG_HOME/brain-signals/config.json, plain on anything else', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'note-tone-'));
  assert.strictEqual(G.tone({ XDG_CONFIG_HOME: d }), 'plain', 'no config: plain');
  fs.mkdirSync(path.join(d, 'brain-signals'));
  fs.writeFileSync(path.join(d, 'brain-signals', 'config.json'), JSON.stringify({ note: { tone: 'playful' } }));
  assert.strictEqual(G.tone({ XDG_CONFIG_HOME: d }), 'playful');
  fs.writeFileSync(path.join(d, 'brain-signals', 'config.json'), JSON.stringify({ note: { tone: 'graphic' } }));
  assert.strictEqual(G.tone({ XDG_CONFIG_HOME: d }), 'plain', 'an unknown value falls back to plain');
  fs.writeFileSync(path.join(d, 'brain-signals', 'config.json'), '{not json');
  assert.strictEqual(G.tone({ XDG_CONFIG_HOME: d }), 'plain', 'a broken file falls back to plain');
});

test('cells: bare prints the header row (LEDGER_COLUMNS, the one home of the order)', () => {
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '../skills/note/scripts/note-gate.js'), 'cells'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout), [G.LEDGER_COLUMNS]);
});
