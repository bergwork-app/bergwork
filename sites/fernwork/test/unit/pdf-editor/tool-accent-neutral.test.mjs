// The tools' accent "Graphit" (Rückmeldung 2026-12-18, before: pure ink/paper from wave 17, wirkte nicht hochwertig genug): two
// variables, --accent-base (the fill: #3f3f46 in both themes, white on it) and --accent-ink (text, focus ring, borders:
// the fill in light, a light grey in dark). Every --accent-* token derives from them through color-mix(); no hue, so no
// company colour clashes with it. What is hovered or selected on a page and marked text use --select, the selection
// blue, separate from the accent. Success stays green through --success*; the company colours live in --brand-*. This
// test resolves the tokens the way the browser does (var(), color-mix in OKLab) and checks them against WCAG AA.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tokensCss = readFileSync(path.join(site, 'assets/kit/tokens.css'), 'utf8');
const styleCss = readFileSync(path.join(site, 'assets/style.css'), 'utf8');

/** Custom properties declared in the first block whose selector list starts with `selector`, or (`{ comment }`) in
 *  the block that holds that comment. */
function block(css, selector) {
  const start = typeof selector === 'string' ? css.indexOf(`${selector} {`) : css.indexOf(selector.comment);
  assert.ok(start >= 0, `no block ${JSON.stringify(selector)}`);
  const open = typeof selector === 'string' ? css.indexOf('{', start) : css.lastIndexOf('{', start);
  let depth = 0; let end = open;
  for (; end < css.length; end++) {
    if (css[end] === '{') depth++;
    if (css[end] === '}' && --depth === 0) break;
  }
  const vars = {};
  for (const m of css.slice(open + 1, end).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  return vars;
}

const light = block(tokensCss, ':root, [data-theme="light"]');
const derived = block(tokensCss, ':root, [data-theme]');
const THEMES = {
  light,
  dark: { ...light, ...block(tokensCss, ':root[data-theme="dark"], [data-theme="dark"]') },
};
const darkMedia = block(tokensCss, '  :root:not([data-theme="light"])');

// ── colours: hex/rgba, var(), color-mix(in oklab | srgb, a p%, b) ──────────────────────────────────────────
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function oklab([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map((c) => toLin(c / 255));
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromOklab([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((c) => Math.round(Math.min(1, Math.max(0, toGam(c))) * 255));
}
/** [r, g, b, a] of a token value in a theme. */
function resolve(value, t, seen = 0) {
  assert.ok(seen < 12, `var() loop at ${value}`);
  value = value.trim();
  const v = /^var\((--[\w-]+)\)$/.exec(value);
  if (v) {
    const next = t[v[1]] ?? derived[v[1]];
    assert.ok(next, `${v[1]} undefined`);
    return resolve(next, t, seen + 1);
  }
  const mix = /^color-mix\(in (oklab|srgb),\s*(.+?)\s+(\d+)%,\s*(.+)\)$/.exec(value);
  if (mix) {
    const a = resolve(mix[2], t, seen + 1); const b = resolve(mix[4], t, seen + 1); const p = +mix[3] / 100;
    if (mix[1] === 'srgb') return a.map((c, i) => c * p + b[i] * (1 - p));
    const [x, y] = [oklab(a), oklab(b)];
    return fromOklab(x.map((c, i) => c * p + y[i] * (1 - p))).concat(1);
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)$/.exec(value);
  assert.ok(rgb, `not a colour: ${value}`);
  return [+rgb[1], +rgb[2], +rgb[3], rgb[4] === undefined ? 1 : +rgb[4]];
}
const over = (top, base) => top.slice(0, 3).map((c, i) => c * top[3] + base[i] * (1 - top[3])).concat(1);
function luminance([r, g, b]) {
  const lin = (c) => toLin(c / 255);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function ratio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function chroma([r, g, b]) { return (Math.max(r, g, b) - Math.min(r, g, b)) / 255; }

test('two variables: every accent token derives from --accent-base / --accent-ink (and --select for marks)', () => {
  const accents = Object.keys(derived).filter((k) => /^--accent-/.test(k));
  assert.ok(accents.length >= 14, accents.join());
  for (const k of accents) {
    assert.doesNotMatch(derived[k], /#|rgb/, `${k} has a literal colour: ${derived[k]}`);
    assert.match(derived[k], /var\(--(accent-base|accent-ink|select|bg|paper|text-1)\)/, k);
  }
  for (const [name, t] of [['light', light], ['dark', block(tokensCss, ':root[data-theme="dark"], [data-theme="dark"]')], ['dark media', darkMedia]]) {
    const literal = Object.keys(t).filter((k) => /^--accent-/.test(k) && !['--accent-base', '--accent-ink'].includes(k));
    assert.deepEqual(literal, [], `${name} sets accent tokens besides --accent-base and --accent-ink`);
  }
  assert.equal(light['--accent-base'], '#3f3f46');
  assert.equal(light['--accent-ink'], 'var(--accent-base)');
  assert.equal(light['--select'], '#2563eb');
  for (const t of [THEMES.dark, darkMedia]) { assert.equal(t['--accent-ink'], '#d4d4d8'); assert.equal(t['--bg'], 'var(--ink)'); }
  assert.equal(resolve('var(--accent-base)', THEMES.dark).join(), resolve('var(--accent-base)', light).join(), 'the same fill in both themes');
});

for (const [theme, t] of Object.entries(THEMES)) {
  const c = (name) => resolve(`var(${name})`, t);
  const bg = c('--bg');
  const solid = (name) => over(c(name), bg);
  const SURFACES = ['--bg', '--surface-1', '--surface-2', '--surface-sunken', '--surface-overlay', '--surface-overlay-2', '--stage'];
  const check = (min, fg, bgName) => {
    const r = ratio(solid(fg), solid(bgName));
    assert.ok(r >= min, `${theme}: ${fg} on ${bgName} = ${r.toFixed(2)} < ${min}`);
  };

  test(`${theme}: the accent is a grey without a hue; only the selection is blue`, () => {
    for (const name of Object.keys(derived).filter((k) => /^--accent-/.test(k) && !/selection/.test(k))) assert.ok(chroma(c(name)) <= 0.06, `${theme}: ${name} has a hue`);
    assert.ok(chroma(c('--accent-selection-bg')) > 0.06, `${theme}: the UI selection is the selection blue`);
    assert.deepEqual(c('--border-focus'), c('--accent-ring'));
  });

  test(`${theme}: text on the primary fill and accent text reach 4.5:1`, () => {
    for (const fill of ['--accent-fill', '--accent-fill-hover', '--accent-fill-press']) {
      const r = ratio(c('--accent-on'), solid(fill));
      assert.ok(r >= 4.5, `${theme}: --accent-on on ${fill} = ${r.toFixed(2)}`);
    }
    assert.ok(ratio(c('--accent-2-on'), solid('--accent-2-fill')) >= 4.5, `${theme}: --accent-2-on on --accent-2-fill`);
    for (const s of SURFACES) { check(4.5, '--accent-text', s); check(4.5, '--accent-2-text', s); }
    for (const s of ['--accent-subtle-bg', '--accent-subtle-hover', '--accent-2-subtle-bg']) {
      const r = ratio(solid('--accent-text'), solid(s));
      assert.ok(r >= 4.5, `${theme}: --accent-text on ${s} = ${r.toFixed(2)}`);
    }
    const sel = ratio(c('--accent-selection-text'), solid('--accent-selection-bg'));
    assert.ok(sel >= 4.5, `${theme}: selection text = ${sel.toFixed(2)}`);
  });

  // The fill reaches 3:1 in light. In dark the Graphit fill is a raised grey (about 1.9:1 against the page): the white
  // label carries the button (4.5:1 above), as in the variant Florian chose on 2026-12-18 ("passt").
  test(`${theme}: primary button, borders and focus ring reach 3:1 on every surface`, () => {
    for (const s of SURFACES) {
      check(theme === 'light' ? 3 : 1.3, '--accent-fill', s);
      check(3, '--accent-border', s);
      check(3, '--accent-ring', s);
      check(3, '--border-focus', s);
    }
  });
}

// Fernwork's shell (app bar, rail, start page, its menus, search and dialogs) takes --brand-*, which components.css lays
// over --accent-* there. Fernwork's own default is the same Graphit (Rückmeldung 2026-12-21: auch auf fernwork.net soll der
// Akzent nicht mehr grün sein); a company design (kit/tenant.js) replaces it. Green would turn this red.
const brand = block(tokensCss, { comment: '--brand-fill: var(--accent-base);' });
const componentsCss = readFileSync(path.join(site, 'assets/kit/components.css'), 'utf8');
const bars = block(tokensCss, { comment: '--brand-bar-bg: var(--bg);' });
for (const [theme, base] of [...Object.entries(THEMES), ['dark media', { ...light, ...darkMedia }]]) {
  const t = { ...base, ...bars };
  const c = (name) => resolve(brand[name] ?? `var(${name})`, { ...t, ...brand });
  const surface = (name) => over(resolve(`var(${name})`, t), resolve('var(--bg)', t));
  const SURFACES = ['--bg', '--surface-1', '--surface-2', '--surface-sunken', '--surface-overlay', '--surface-overlay-2'];

  test(`${theme}: Fernwork's shell brand is Graphit, the tools' accent, without a hue`, () => {
    const names = Object.keys(brand).filter((k) => /^--brand-/.test(k));
    assert.ok(names.length >= 13, names.join());
    for (const k of names) {
      assert.doesNotMatch(brand[k], /#|rgb/, `${k} has a literal colour: ${brand[k]}`);
      assert.ok(chroma(c(k)) <= 0.06, `${theme}: ${k} has a hue (${c(k).slice(0, 3).join()})`);
    }
    for (const [b, a] of [['--brand-fill', '--accent-fill'], ['--brand-fill-hover', '--accent-fill-hover'], ['--brand-fill-press', '--accent-fill-press'],
      ['--brand-on', '--accent-on'], ['--brand-text', '--accent-text'], ['--brand-ring', '--accent-ring'], ['--brand-border', '--accent-border'],
      ['--brand-subtle-bg', '--accent-subtle-bg'], ['--brand-subtle-hover', '--accent-subtle-hover']]) {
      assert.deepEqual(c(b), resolve(`var(${a})`, t), `${theme}: ${b} differs from ${a}`);
    }
    assert.ok(chroma(resolve(bars['--brand-rail-mark'], { ...t, ...brand })) <= 0.06, 'rail mark');
  });

  test(`${theme}: shell links, primary buttons (also hovered and pressed), focus and active marks reach AA`, () => {
    for (const fill of ['--brand-fill', '--brand-fill-hover', '--brand-fill-press']) {
      const r = ratio(c('--brand-on'), c(fill));
      assert.ok(r >= 4.5, `${theme}: --brand-on on ${fill} = ${r.toFixed(2)}`);
    }
    assert.ok(ratio(c('--brand-2-on'), c('--brand-2-fill')) >= 4.5, `${theme}: --brand-2-on on --brand-2-fill`);
    for (const s of SURFACES) {
      for (const [fg, min] of [['--brand-text', 4.5], ['--brand-2-text', 4.5], ['--brand-ring', 3], ['--brand-border', 3]]) {
        const r = ratio(c(fg), surface(s));
        assert.ok(r >= min, `${theme}: ${fg} on ${s} = ${r.toFixed(2)} < ${min}`);
      }
      const mark = ratio(resolve(bars['--brand-rail-mark'], { ...t, ...brand }), surface(s));
      assert.ok(mark >= 3, `${theme}: the active rail mark on ${s} = ${mark.toFixed(2)} < 3`);
    }
    // Hovered and active entries in the rail, menus and search: the text on the subtle tint.
    for (const s of ['--brand-subtle-bg', '--brand-subtle-hover', '--brand-2-subtle-bg']) {
      const r = ratio(c(s.startsWith('--brand-2') ? '--brand-2-text' : '--brand-text'), c(s));
      assert.ok(r >= 4.5, `${theme}: text on ${s} = ${r.toFixed(2)}`);
    }
  });
}

test('the shell scope lays the brand over the tool accent, focus ring included', () => {
  const scope = block(componentsCss, { comment: '--accent-fill: var(--brand-fill); --accent-fill-hover' });
  for (const k of ['fill', 'fill-hover', 'fill-press', 'on', 'text', 'subtle-bg', 'subtle-hover', 'border', 'ring']) {
    assert.equal(scope[`--accent-${k}`], `var(--brand-${k})`, k);
  }
  assert.equal(scope['--border-focus'], 'var(--brand-ring)');
  assert.match(scope['--focus-ring'], /var\(--brand-ring\)/);
});

test('the dark media block and [data-theme="dark"] agree on the accent', () => {
  const dark = block(tokensCss, ':root[data-theme="dark"], [data-theme="dark"]');
  for (const k of ['--accent-ink', '--bg', '--border-focus']) assert.equal(darkMedia[k], dark[k], k);
});

test('legacy aliases follow the kit tokens, no RGB triple to keep in sync', () => {
  const legacy = block(styleCss, { comment: '/* Legacy tool accent: the kit' });
  assert.equal(legacy['--accent-color'], 'var(--accent-fill)');
  assert.equal(legacy['--accent-legacy-on'], 'var(--accent-on)');
  assert.equal(legacy['--accent-hover'], 'var(--accent-fill-hover)');
  assert.equal(legacy['--accent-color-text'], 'var(--accent-text)');
  assert.doesNotMatch(styleCss, /--accent-rgb/);
  assert.doesNotMatch(legacy['--theme-highlight'], /#/);
});

test('the PDF editor takes the tools\' accent, and the selection blue on the always-white page', () => {
  const host = block(styleCss, { comment: "/* The tools' accent (--accent-base in kit/tokens.css)" });
  assert.equal(host['--pdf-host-accent'], 'var(--accent-fill)');
  assert.equal(host['--pdf-host-accent-strong'], 'var(--accent-text)');
  assert.equal(host['--pdf-host-accent-contrast'], 'var(--accent-on)');
  assert.equal(host['--pdf-host-page-accent'], 'var(--select)');
  const white = [255, 255, 255, 1];
  assert.ok(ratio(resolve('var(--select)', light), white) >= 4.5, 'frames on the page');
  // Black lines on the page: the mark must differ from black too (a black mark on a black line could not be seen).
  assert.ok(ratio(resolve('var(--select)', light), [0, 0, 0, 1]) >= 3, 'frames on black lines');
  assert.ok(ratio(resolve(host['--pdf-host-selection-text'], light), resolve(host['--pdf-host-selection-bg'], light)) >= 4.5);
});

// Marked text lies on the always-white page in both themes (wave 20, Rückmeldung 2026-11-15: markierter Text ist kaum zu
// erkennen). Wave 17's grey #d4d4d8 was 1.5:1 against the paper, and the PDFium editor drew it at 40 % (1.16:1).
// The mark must stand out from the paper (3:1, like a non-text UI part) and keep the text on it readable (4.5:1).
test('marked text stands out on the white page and stays readable, host and editor fallback, both themes', () => {
  const white = [255, 255, 255, 1];
  const host = block(styleCss, { comment: "/* The tools' accent (--accent-base in kit/tokens.css)" });
  const editorCss = readFileSync(path.join(site, '..', '..', 'packages/pdf-editor/src/pdf-tools-theme.css'), 'utf8');
  const fallback = (themeBlock) => {
    const value = block(editorCss, themeBlock);
    const pick = (name) => /var\(--[\w-]+,\s*(#[0-9a-f]{6})\)/i.exec(value[name])?.[1];
    return { bg: pick('--pdf-text-selection-bg'), text: pick('--pdf-text-selection-text') };
  };
  const pairs = {
    host: { bg: host['--pdf-host-selection-bg'], text: host['--pdf-host-selection-text'] },
    'editor dark': fallback('body.oo-pdf-workbench-route,\n.oo-pdf-shell'),
    'editor light': fallback({ comment: '--pdf-checker-tile: #dbe3ee;' }),
  };
  for (const [name, pair] of Object.entries(pairs)) {
    assert.ok(pair.bg && pair.text, `${name}: no selection colours`);
    for (const t of Object.values(THEMES)) {
      const bg = resolve(pair.bg, t); const text = resolve(pair.text, t);
      assert.equal(bg[3], 1, `${name}: the mark is opaque (multiplied over the drawn text, not faded)`);
      assert.ok(ratio(bg, white) >= 3, `${name}: mark ${pair.bg} against the paper = ${ratio(bg, white).toFixed(2)} < 3`);
      assert.ok(ratio(text, bg) >= 4.5, `${name}: text on the mark = ${ratio(text, bg).toFixed(2)} < 4.5`);
      assert.ok(ratio([0, 0, 0, 1], bg) >= 4.5, `${name}: black page text on the mark = ${ratio([0, 0, 0, 1], bg).toFixed(2)} < 4.5`);
    }
  }
  // Every way to mark text on the page uses the one token, at full strength.
  assert.match(editorCss, /\.oo-pdf-reading-text::selection \{ background: var\(--pdf-text-selection-bg\);/);
  assert.match(editorCss, /\.oo-pdf-positioned-selection \{\s*fill: var\(--pdf-text-selection-bg\);/);
  assert.match(editorCss, /\.oo-pdf-page-surface ::selection \{\s*background-color: var\(--pdf-text-selection-bg\);/);
  // A form field's value: the input convention (white on blue), against the field's own light tint.
  const field = /\.oo-pdf-form-layer \.oo-pdf-form-input::selection \{\s*background-color: (#[0-9a-f]{6});\s*color: (#[0-9a-f]{6});/i.exec(editorCss);
  assert.ok(field, 'form fields have their own mark');
  const tint = resolve(/--pdf-form-field-bg, (#[0-9a-f]{6})\)/.exec(editorCss)[1], light);
  assert.ok(ratio(resolve(field[1], light), tint) >= 3, 'form field mark against the field');
  assert.ok(ratio(resolve(field[2], light), resolve(field[1], light)) >= 4.5, 'text on the form field mark');
  const preview = readFileSync(path.join(site, '..', '..', 'packages/pdf-editor/src/pdf-editor/text/pdfium-text-edit-preview.js'), 'utf8');
  assert.doesNotMatch(preview, /style\.opacity\s*=/, 'the PDFium editor fades the mark');
});
