// note-probe: paste as the function body of page-tools' evaluate_script on a /note page.
// It walks every step through window.__note and returns the JSON note-gate.js `dom` and
// `render` judge. Set the viewport (375 or 1240) and colour scheme BEFORE running it;
// `consoleErrors` comes from list_console_messages, so add it to the JSON yourself. Emulate
// prefers-reduced-motion: reduce first: show() then scrolls instantly, so the view is final.
() => {
  const svg = document.querySelector('.wrap svg');
  const groups = svg ? [...svg.querySelectorAll('[data-k]')] : [];
  const n = (window.__note && window.__note.steps) || 0;
  // the first screen: where the map stands on load, before any step is clicked
  scrollTo(0, 0);
  let mapAtLoad = null;
  if (svg) {
    const r = (svg.closest('.wrap') || svg).getBoundingClientRect();
    const seen = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    mapAtLoad = { top: Math.round(r.top), height: Math.round(r.height), visiblePx: Math.round(seen) };
  }
  const steps = [];
  for (let i = 0; i < n; i++) {
    window.__note.show(i);
    const s = { lit: 0, dimmed: 0, boxes: groups.map(g => { const b = g.getBBox(); return [b.x, b.y, b.width, b.height].map(v => Math.round(v)); }) };
    const view = (svg.closest('.wrap') || svg).getBoundingClientRect();
    s.litOffscreen = 0;  // a lit part the reader cannot see without scrolling the map
    for (const g of groups) {
      const on = g.classList.contains('on'), dim = svg.classList.contains('focus') && !on;
      const r = g.getBoundingClientRect();
      // out of view: scrolled sideways out of the map, or above or below the page fold
      if (on && (r.right <= view.left || r.left >= view.right || r.bottom <= 0 || r.top >= innerHeight)) s.litOffscreen++;
      if (on) s.lit++;
      if (dim) s.dimmed++;
    }
    // how tall the lit parts stand together: taller than the screen, no scroll shows them all
    const lr = groups.filter(g => g.classList.contains('on')).map(g => g.getBoundingClientRect());
    s.litSpan = lr.length ? Math.round(Math.max(...lr.map(r => r.bottom)) - Math.min(...lr.map(r => r.top))) : 0;
    steps.push(s);
  }
  // jumps: a reader clicks step 2 then step 5, not only 1, 2, 3. A caption of another height
  // moves the map, so test every ordered pair (capped at 12 steps = 132 pairs)
  const out = () => groups.filter(g => g.classList.contains('on')).filter(g => { const r = g.getBoundingClientRect(), v = (svg.closest('.wrap') || svg).getBoundingClientRect();
    return r.right <= v.left || r.left >= v.right || r.bottom <= 0 || r.top >= innerHeight; }).length;
  const jumpsOffscreen = [];
  for (let i = 1; i < Math.min(n, 12); i++) for (let j = 1; j < Math.min(n, 12); j++) if (i !== j) {
    window.__note.show(i); window.__note.show(j); const k = out(); if (k) jumpsOffscreen.push([i, j, k]);
  }
  // keys: does ArrowRight from 0 reach every step, and does each number key land?
  const pressed = () => [...document.querySelectorAll('#steps button')].findIndex(b => b.getAttribute('aria-pressed') === 'true');
  let keysReachAll = n > 0;
  window.__note.show(0);
  const seen = new Set([pressed()]);
  const key = k => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));  // as a real key: target body, bubbles to window
  for (let i = 1; i < n; i++) { key('ArrowRight'); seen.add(pressed()); }
  if (seen.size !== n) keysReachAll = false;
  for (let i = 0; i < Math.min(n, 10); i++) { key(String(i)); if (pressed() !== i) keysReachAll = false; }
  window.__note.show(0);
  const css = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules].map(r => r.cssText); } catch { return []; } }).join('\n');
  // the opacities as authored: a computed value read mid-transition would lie
  const dimOpacity = +((css.match(/\.focus \[data-k\]\s*\{\s*opacity:\s*([\d.]+)/) || [])[1] || 1);
  const litOpacity = +((css.match(/\.focus \[data-k\]\.on\s*\{\s*opacity:\s*([\d.]+)/) || [])[1] || 1);
  const bgOf =el => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
  const text = [...document.querySelectorAll('p, li, td, th, b, summary, h1, h2, button, .cap')].filter(e => e.offsetParent && e.textContent.trim()).slice(0, 200).map(e => {
    const cs = getComputedStyle(e);
    return { sample: e.textContent.trim().slice(0, 40), role: /^(P|LI|TD)$/.test(e.tagName) ? 'body' : 'other', color: cs.color, bg: bgOf(e),
      fontSize: parseFloat(cs.fontSize), lineHeight: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2, italic: cs.fontStyle === 'italic',
      underline: /underline/.test(cs.textDecorationLine) && !e.closest('a'), family: cs.fontFamily, overImage: /url\(/.test(getComputedStyle(e).backgroundImage) };
  });
  const labels = svg ? [...svg.querySelectorAll('text')].filter(t => getComputedStyle(t).display !== 'none') : [];
  const boxes = labels.map(t => [t.textContent.trim(), t.getBBox()]);
  const labelCollisions = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, A] = boxes[i], [b, B] = boxes[j];
    if (A.x < B.x + B.width - 1 && B.x < A.x + A.width - 1 && A.y < B.y + B.height - 1 && B.y < A.y + A.height - 1) labelCollisions.push([a, b]);
  }
  // rendered label size: font size in user units times the SVG's on-screen scale
  let svgLabelMinPx = 0, svgLabelMinText = '';
  for (const t of labels) {
    const m = t.getScreenCTM(), px = m ? +(parseFloat(getComputedStyle(t).fontSize) * Math.hypot(m.a, m.b)).toFixed(1) : 0;
    if (px && (!svgLabelMinPx || px < svgLabelMinPx)) { svgLabelMinPx = px; svgLabelMinText = t.textContent.trim().slice(0, 30); }
  }
  return {
    width: innerWidth, height: innerHeight, mapAtLoad, svgLabelMinPx, svgLabelMinText, mode: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', steps, keysReachAll,
    reducedMotion: /prefers-reduced-motion/.test(css), motionReducedNow: matchMedia('(prefers-reduced-motion: reduce)').matches, jumpsOffscreen,
    hrefs: [...new Set([...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')))], autoplay: !!document.querySelector('[autoplay]') || /setInterval\(\s*\(\)\s*=>\s*show/.test(document.body.innerHTML),
    text, overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, labelCollisions, litOpacity, dimOpacity,
  };
}
