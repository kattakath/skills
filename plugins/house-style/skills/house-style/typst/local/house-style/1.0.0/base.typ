// The house style as tokens. Fonts, colours, the type scale and the spacing scale are read from
// style.json in this folder, the same file the Google Docs build reads; this file only prints
// them on paper. Layouts (document.typ, and résumé themes elsewhere) import these and add no values
// of their own.
#let style = json("style.json")
#let hex(key) = rgb("#" + style.at(key))
#let color = (
  text: hex("text"), // on-surface
  meta: hex("meta"), // on-surface-variant
  primary: hex("primary"), // links, the page strip, document titles
  outline-variant: hex("border"), // dividers, table grid
  tint: hex("tint"), // table title row / column
)
// Optical size: the 17pt cut for text sizes, the default cut for 18pt and larger. A family with
// no 17pt cut falls through to its default.
#let font = (style.font + " 17pt", style.font)
#let display-font = style.font
#let mono = style.mono

// Type: M3 tokens (m3.material.io/styles/typography/type-scale-tokens) as size, line height and
// tracking in spec px, plus weight. The values are style.json's `scale`, so a web page can set the
// same type; a token's `font` names a style.json font key and means "the display cut". Print
// scale: CSS Values 4 fixes 1px = 0.75pt.
#let scale = {
  let out = (:)
  for (name, t) in style.scale {
    out.insert(name, if "font" in t { t + (font: style.at(t.font)) } else { t })
  }
  out
}
#let k = 0.75pt // per spec px

// Spacing: M3 system spacing tokens, an 8dp scale (space100 = 8dp), from style.json's `space`.
// space1200 = 96dp is custom (the multiplier pattern): exactly 1in at 1px = 0.75pt.
#let space(n) = style.space.at(str(n)) * k

// Apply a token: size, tracking, weight, optical cut, and an exact line pitch. With par leading
// 0 a line's pitch is top-edge − bottom-edge, so splitting the half-leading around a 0.8/0.2 em
// box makes every line exactly `lh` tall.
#let tok(t) = (
  size: t.size * k,
  tracking: t.track * k,
  weight: t.weight,
  ..if "font" in t { (font: t.font) } else { (:) },
  top-edge: 0.8 * t.size * k + (t.lh - t.size) * k / 2,
  bottom-edge: -(0.2 * t.size * k + (t.lh - t.size) * k / 2),
)
#let styled(t, body) = text(..tok(t), body)
