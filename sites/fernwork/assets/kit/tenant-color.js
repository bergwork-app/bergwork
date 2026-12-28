// Fernwork One · tenant colours (ES module, no DOM). A company names a primary and a secondary colour; this module
// computes every brand token from them in OKLCH (the app bar and the rail, hover, pressed, muted text on them, accents
// of the start page and the shell, dark-mode variants) and keeps WCAG AA: text and icons on the app bar and the rail
// reach 4.5:1, the active rail mark and focus rings 3:1 against their bar, accent text on the page 4.5:1. Two ways to
// apply the colours (`scheme`, chosen in the dialog and in tenants/<slug>.json):
//   fill-text (default)  both bars in the primary colour, text and icons on them in the secondary colour
//   two-bars             the app bar in the primary colour, the rail in the secondary one, text white or near-black A colour that misses is darkened or lightened (lightness only, hue and chroma kept
// where the gamut allows) and a note says so. Only `--brand-*` tokens: the tools' accent (`--accent-*`) stays neutral.
// Used by assets/kit/tenant.js (applies the tokens) and by the enterprise dialog (shows the notes).

export const AA = 4.5;
export const SCHEMES = ['fill-text', 'two-bars'];
/** 'fill-text' unless `scheme` names the other way. */
export const normalizeScheme = (scheme) => (SCHEMES.includes(scheme) ? scheme : SCHEMES[0]);
/** Non-text contrast (focus rings, the fill against the page in dark mode). */
export const UI = 3;

// The backgrounds accent text sits on (kit tokens.css: --bg / --surface-2 per theme) and the two text colours on a fill.
const PAGE = { light: ['#ffffff', '#fafafa', '#f4f4f5'], dark: ['#0b0b0c', '#121214', '#18181b'] };
const ON_LIGHT = '#ffffff';
const ON_DARK = '#111111';

// ── sRGB ⇄ OKLab ⇄ OKLCH (Björn Ottosson) ──────────────────────────────────────────────────────────────────
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** '#rgb' | '#rrggbb' → [r, g, b] in 0..1, or null. */
export function parseHex(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const s = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
}
export function toHex(rgb) {
  return '#' + rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');
}
/** Normalises user input ('15803D', '#abc') to '#rrggbb', or null. */
export function normalizeHex(hex) {
  const rgb = parseHex(hex);
  return rgb ? toHex(rgb) : null;
}

export function rgbToOklch([r, g, b]) {
  const lr = toLinear(r); const lg = toLinear(g); const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(A, B);
  const H = C < 1e-6 ? 0 : (Math.atan2(B, A) * 180 / Math.PI + 360) % 360;
  return [L, C, H];
}
function oklchToLinear([L, C, H]) {
  const a = C * Math.cos(H * Math.PI / 180); const b = C * Math.sin(H * Math.PI / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}
/** OKLCH → sRGB, reducing chroma until the colour fits the sRGB gamut (hue and lightness stay). */
export function oklchToRgb([L, C, H]) {
  const l = Math.min(1, Math.max(0, L));
  const fits = (c) => oklchToLinear([l, c, H]).every((v) => v >= -1e-4 && v <= 1 + 1e-4);
  let c = C;
  if (!fits(c)) {
    let lo = 0; let hi = C;
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    c = lo;
  }
  return oklchToLinear([l, c, H]).map((v) => toGamma(Math.min(1, Math.max(0, v))));
}
const lch = (hex) => rgbToOklch(parseHex(hex));
const hexOf = (L, C, H) => toHex(oklchToRgb([L, C, H]));

// ── WCAG 2 contrast ───────────────────────────────────────────────────────────────────────────────────────
export function luminance(hex) {
  const [r, g, b] = parseHex(hex).map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const x = luminance(a); const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const minContrast = (hex, list) => Math.min(...list.map((bg) => contrast(hex, bg)));
/** `t` of `a` blended with `1 - t` of `b` in sRGB. */
export function mixHex(a, b, t) {
  const x = parseHex(a); const y = parseHex(b);
  return toHex(x.map((v, i) => v * t + y[i] * (1 - t)));
}
/** White or near-black, whichever reads better on `fill`. */
export function bestOn(fill) {
  return contrast(ON_LIGHT, fill) >= contrast(ON_DARK, fill) ? ON_LIGHT : ON_DARK;
}

/**
 * The colour nearest to `hex` (by OKLCH lightness only) that passes `ok(candidate)`; steps of 0.005 in both
 * directions, the smaller change wins (ties: `prefer` direction, -1 darker, +1 lighter).
 */
function nearestLightness(hex, ok, prefer = -1) {
  if (ok(hex)) return hex;
  const [L, C, H] = lch(hex);
  for (let d = 0.005; d <= 1; d += 0.005) {
    for (const dir of [prefer, -prefer]) {
      const l = L + dir * d;
      if (l < 0 || l > 1) continue;
      const cand = hexOf(l, C, H);
      if (ok(cand)) return cand;
    }
  }
  return prefer < 0 ? '#000000' : '#ffffff';
}
/** Shift lightness by `d` (OKLCH), clamped. */
function shift(hex, d) {
  const [L, C, H] = lch(hex);
  return hexOf(Math.min(0.99, Math.max(0.02, L + d)), C, H);
}
const rgbTriple = (hex) => parseHex(hex).map((c) => Math.round(c * 255)).join(', ');
const rgba = (hex, a) => `rgba(${rgbTriple(hex)}, ${a})`;
const changed = (a, b) => a.toLowerCase() !== b.toLowerCase();

/**
 * One accent (fill + text + tints) for one theme.
 *   fill      buttons, switches, active marks; `on` (white or near-black) reads on it at ≥ 4.5:1
 *   text      links and active text on the page background at ≥ 4.5:1
 *   ring      focus rings and outlines: fill when it reaches 3:1 against the page, else text
 */
function accentFor(input, theme) {
  const pages = PAGE[theme];
  const onOk = (c) => Math.max(contrast(ON_LIGHT, c), contrast(ON_DARK, c)) >= AA;
  // Dark mode: the fill must also stand out from the near-black page (3:1), as Fernwork's own lighter green does.
  const fillOk = theme === 'dark' ? (c) => onOk(c) && minContrast(c, pages) >= UI : onOk;
  const fill = nearestLightness(input, fillOk, theme === 'dark' ? 1 : -1);
  const on = bestOn(fill);
  // Hover/pressed move away from the text colour (more contrast, never less).
  const dir = on === ON_LIGHT ? -1 : 1;
  const hover = shift(fill, dir * 0.06);
  const press = shift(fill, dir * 0.11);
  const text = nearestLightness(input, (c) => minContrast(c, pages) >= AA, theme === 'dark' ? 1 : -1);
  const ring = minContrast(fill, pages) >= UI ? fill : text;
  const [, C, H] = lch(fill);
  const tints = theme === 'light'
    ? { subtleBg: hexOf(0.975, Math.min(C * 0.25, 0.035), H), subtleHover: hexOf(0.945, Math.min(C * 0.35, 0.05), H),
      border: hexOf(0.86, Math.min(C * 0.6, 0.12), H) }
    : { subtleBg: rgba(fill, 0.12), subtleHover: rgba(fill, 0.18), border: rgba(text, 0.38) };
  return { input, fill, on, hover, press, text, ring, ...tints, rgb: rgbTriple(fill), fillChanged: changed(input, fill), textChanged: changed(input, text) };
}

/**
 * A bar surface (app bar or rail) for one theme.
 *   fill      the bar; `on` reads on it at ≥ 4.5:1, also on `hover` and `press`. `on` is `textInput` moved in
 *             lightness until it does (hue kept), or without `textInput` white or near-black
 *   muted     secondary text and idle icons: `on` blended into the fill as far as 4.5:1 allows
 *   line      separators and the bar's edge
 * The bar keeps the brand colour in both themes (a company's title bar does not change with dark mode), except white
 * or a near-white grey, which means "no colour": in dark mode that bar is the dark surface instead of a white slab.
 */
function barFor(input, theme, textInput = null) {
  const onOk = (c) => Math.max(contrast(ON_LIGHT, c), contrast(ON_DARK, c)) >= AA;
  let fill = nearestLightness(input, onOk, -1);
  const [L0, C] = lch(fill);
  const plain = L0 > 0.93 && C < 0.03;
  if (theme === 'dark' && plain) fill = PAGE.dark[2];
  const L = lch(fill)[0];
  // Hover and pressed move away from the text colour (more contrast). Near the ends of the scale (black, white, the
  // dark surface) that change is invisible; there they blend towards the text colour as far as AA allows.
  const tones = (on) => {
    const tone = (d) => {
      const away = shift(fill, (lch(on)[0] > L ? -1 : 1) * d);
      if (contrast(away, fill) >= 1 + d * 2) return away;
      const toward = mixHex(on, fill, d * 2);
      return contrast(on, toward) >= AA ? toward : away;
    };
    return [tone(0.05), tone(0.1)];
  };
  const readsOn = (c, bgs) => bgs.every((bg) => contrast(c, bg) >= AA);
  let on = bestOn(fill);
  let [hover, press] = tones(on);
  if (textInput) {
    // The secondary colour as text: nearest lightness that reads on the bar, then also on its hover and pressed tones.
    const prefer = L < 0.6 ? 1 : -1;
    let cand = nearestLightness(textInput, (c) => readsOn(c, [fill]), prefer);
    let t = tones(cand);
    if (!readsOn(cand, [fill, ...t])) {
      cand = nearestLightness(textInput, (c) => readsOn(c, [fill, ...tones(c)]), prefer);
      t = tones(cand);
    }
    if (readsOn(cand, [fill, ...t])) { on = cand; [hover, press] = t; }
  }
  const muted = [0.72, 0.8, 0.88, 1].map((t) => mixHex(on, fill, t))
    .find((c) => [fill, hover, press].every((bg) => contrast(c, bg) >= AA)) || on;
  return { input, fill, on, muted, hover, press, line: rgba(on, 0.18), fillChanged: changed(input, fill), plain,
    textChanged: !!textInput && changed(textInput, on) };
}

/**
 * Every derived colour for a tenant theme `{ primary, secondary, scheme }` (hex, see SCHEMES). Returns
 *   { light: { primary, secondary, bar, rail, mark }, dark: { … }, notes: [string], primary, secondary, scheme }
 * or null when the primary colour is not a hex colour. A missing secondary uses the primary.
 *   primary, secondary   accents on the page (start page, shell dialogs, menus): fill, text, tints
 *   bar, rail            the app bar and rail surfaces: fill-text both in the primary colour with the secondary as
 *                        text; two-bars the app bar primary, the rail secondary
 *   mark                 the active rail entry's marker: fill-text the text colour; two-bars the primary colour when
 *                        it stands out from the rail (3:1), else the rail's text colour
 */
export function deriveColors({ primary, secondary, scheme } = {}) {
  const p = normalizeHex(primary);
  if (!p) return null;
  const s = normalizeHex(secondary) || p;
  const mode = normalizeScheme(scheme);
  const out = { primary: p, secondary: s, scheme: mode, light: {}, dark: {}, notes: [] };
  for (const theme of ['light', 'dark']) {
    const t = out[theme];
    t.primary = accentFor(p, theme);
    t.secondary = accentFor(s, theme);
    if (mode === 'fill-text') {
      t.bar = t.rail = barFor(p, theme, s);
      t.mark = t.bar.on;
    } else {
      t.bar = barFor(p, theme);
      t.rail = barFor(s, theme);
      t.mark = contrast(t.bar.fill, t.rail.fill) >= UI ? t.bar.fill : t.rail.on;
    }
  }
  const { bar, rail, primary: lp } = out.light;
  const { bar: db, rail: dr, primary: dp } = out.dark;
  if (mode === 'fill-text') {
    if (bar.fillChanged) out.notes.push(`The bars use ${bar.fill} instead of ${p} so text on them can stay readable (WCAG AA).`);
    if (bar.textChanged) out.notes.push(`Text and icons on the bars use ${bar.on} instead of ${s} so they stay readable (WCAG AA).`);
    if (db.on !== bar.on) out.notes.push(`In dark mode text and icons on the bars use ${db.on}.`);
    if (db.plain) out.notes.push('In dark mode white bars become the dark surface.');
  } else {
    if (bar.fillChanged) out.notes.push(`The title bar uses ${bar.fill} instead of ${p} so its text stays readable (WCAG AA).`);
    if (rail.fillChanged) out.notes.push(`The side bar uses ${rail.fill} instead of ${s} so its icons stay readable.`);
    if (dr.plain || db.plain) out.notes.push(`In dark mode a white ${db.plain ? 'title bar' : 'side bar'} becomes the dark surface.`);
  }
  if (lp.textChanged) out.notes.push(`Links and highlighted text on the start page use ${lp.text} so they stay readable on white.`);
  if (dp.textChanged) out.notes.push(`Dark mode uses ${dp.text} for links on the start page.`);
  return out;
}

/**
 * CSS custom properties for one theme: only `--brand-*` and `--brand-2-*` (kit tokens.css § brand). The app bar and
 * the rail take the `--brand-solid*` / `--brand-2-solid*` surfaces through the `[data-tenant]` switch in tokens.css.
 */
export function themeVars(colors, theme) {
  const { primary: a, secondary: b, bar, rail, mark } = colors[theme];
  return {
    '--brand-fill': a.fill, '--brand-fill-hover': a.hover, '--brand-fill-press': a.press, '--brand-on': a.on,
    '--brand-text': a.text, '--brand-subtle-bg': a.subtleBg, '--brand-subtle-hover': a.subtleHover,
    '--brand-border': a.border, '--brand-ring': a.ring,
    '--brand-2-fill': b.fill, '--brand-2-on': b.on, '--brand-2-text': b.text, '--brand-2-subtle-bg': b.subtleBg,
    '--brand-solid': bar.fill, '--brand-solid-on': bar.on, '--brand-solid-muted': bar.muted,
    '--brand-solid-hover': bar.hover, '--brand-solid-press': bar.press, '--brand-solid-line': bar.line,
    '--brand-2-solid': rail.fill, '--brand-2-solid-on': rail.on, '--brand-2-solid-muted': rail.muted,
    '--brand-2-solid-hover': rail.hover, '--brand-2-solid-press': rail.press, '--brand-2-solid-line': rail.line,
    '--brand-2-solid-mark': mark,
  };
}
