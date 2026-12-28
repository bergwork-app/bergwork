// Company colours stay readable (FW-ENT-1): assets/kit/tenant-color.js derives every brand token from a primary and
// a secondary colour and darkens or lightens what misses WCAG AA, with a note for the "For enterprise" dialog. The
// title bar takes the primary colour, the side bar (rail) the secondary one: text and icons on both reach 4.5:1 (also
// hovered and pressed), the active rail mark and focus rings 3:1, in light and dark (Welle 17).
import assert from 'node:assert/strict';
import test from 'node:test';

import { AA, UI, SCHEMES, contrast, deriveColors, normalizeHex, normalizeScheme, oklchToRgb, rgbToOklch, parseHex, toHex, themeVars } from '../../../assets/kit/tenant-color.js';

const PAGES = { light: ['#ffffff', '#fafafa', '#f4f4f5'], dark: ['#0b0b0c', '#121214', '#18181b'] };
// Dark red / grey, light yellow (the hard case), white, black, pure blue, a pastel, Fernwork's own green.
const BRANDS = ['#cc5500', '#797979', '#8b1e2d', '#4b5563', '#facc15', '#fde047', '#ffffff', '#000000', '#0000ff', '#f9a8d4', '#15803d', '#ff6600', '#00ffff'];

test('OKLCH round trip keeps sRGB colours', () => {
  for (const hex of ['#15803d', '#8b1e2d', '#facc15', '#123456', '#ffffff', '#000000']) {
    assert.equal(toHex(oklchToRgb(rgbToOklch(parseHex(hex)))), hex);
  }
  assert.equal(normalizeHex('ABC'), '#aabbcc');
  assert.equal(normalizeHex('#12345'), null);
  assert.equal(deriveColors({ primary: 'red' }), null);
});

for (const brand of BRANDS) {
  test(`${brand}: text on the accent and accent text on the page reach AA in both themes`, () => {
    const c = deriveColors({ primary: brand, secondary: brand, scheme: 'two-bars' });
    for (const theme of ['light', 'dark']) {
      for (const role of ['primary', 'secondary']) {
        const a = c[theme][role];
        const at = `${theme} ${role}`;
        assert.ok(contrast(a.on, a.fill) >= AA, `${at}: on ${a.on} / fill ${a.fill} = ${contrast(a.on, a.fill).toFixed(2)}`);
        assert.ok(contrast(a.on, a.hover) >= AA, `${at}: on / hover ${a.hover}`);
        assert.ok(contrast(a.on, a.press) >= AA, `${at}: on / press ${a.press}`);
        for (const page of PAGES[theme]) {
          assert.ok(contrast(a.text, page) >= AA, `${at}: text ${a.text} on ${page} = ${contrast(a.text, page).toFixed(2)}`);
          assert.ok(contrast(a.ring, page) >= UI, `${at}: ring ${a.ring} on ${page}`);
          if (theme === 'dark') assert.ok(contrast(a.fill, page) >= UI, `${at}: fill ${a.fill} on ${page}`);
        }
      }
    }
    for (const theme of ['light', 'dark']) {
      for (const role of ['bar', 'rail']) {
        const b = c[theme][role];
        const at = `${theme} ${role} ${b.fill}`;
        for (const bg of [b.fill, b.hover, b.press]) {
          assert.ok(contrast(b.on, bg) >= AA, `${at}: on ${b.on} / ${bg} = ${contrast(b.on, bg).toFixed(2)}`);
          assert.ok(contrast(b.muted, bg) >= AA, `${at}: muted ${b.muted} / ${bg} = ${contrast(b.muted, bg).toFixed(2)}`);
        }
        assert.ok(contrast(b.on, b.fill) >= UI, `${at}: focus ring (on) / bar`);
        assert.notEqual(b.hover, b.fill, `${at}: hover is visible`);
      }
      const { rail, mark } = c[theme];
      assert.ok(contrast(mark, rail.fill) >= UI, `${theme}: active rail mark ${mark} / rail ${rail.fill} = ${contrast(mark, rail.fill).toFixed(2)}`);
      assert.ok(contrast(rail.on, rail.press) >= AA, `${theme}: active rail entry text / its background`);
    }
    const vars = themeVars(c, 'light');
    assert.equal(vars['--brand-fill'], c.light.primary.fill);
    assert.equal(vars['--brand-solid'], c.light.bar.fill);
    assert.equal(vars['--brand-2-solid'], c.light.rail.fill);
  });
}

// Both ways of applying the colours, with every pair of the test brands as primary and secondary.
for (const scheme of SCHEMES) {
  test(`${scheme}: text and icons on the title bar and the side bar reach AA for every colour pair`, () => {
    for (const p of BRANDS) {
      for (const s of BRANDS) {
        const c = deriveColors({ primary: p, secondary: s, scheme });
        for (const theme of ['light', 'dark']) {
          for (const role of ['bar', 'rail']) {
            const b = c[theme][role];
            const at = `${scheme} ${p}/${s} ${theme} ${role}`;
            for (const bg of [b.fill, b.hover, b.press]) {
              assert.ok(contrast(b.on, bg) >= AA, `${at}: on ${b.on} / ${bg} = ${contrast(b.on, bg).toFixed(2)}`);
              assert.ok(contrast(b.muted, bg) >= AA, `${at}: muted ${b.muted} / ${bg}`);
            }
          }
          assert.ok(contrast(c[theme].mark, c[theme].rail.fill) >= UI, `${scheme} ${p}/${s} ${theme}: active mark`);
        }
      }
    }
  });
}

test('fill-text (the default): both bars in the primary colour, the secondary colour as text and icons', () => {
  assert.equal(normalizeScheme(undefined), 'fill-text');
  assert.equal(normalizeScheme('two-bars'), 'two-bars');
  assert.equal(normalizeScheme('rainbow'), 'fill-text');
  const blue = deriveColors({ primary: '#1d4ed8', secondary: '#ffffff' });
  assert.equal(blue.scheme, 'fill-text');
  for (const theme of ['light', 'dark']) {
    assert.equal(blue[theme].bar.fill, '#1d4ed8');
    assert.equal(blue[theme].rail.fill, '#1d4ed8');
    assert.equal(blue[theme].bar.on, '#ffffff');
    assert.equal(blue[theme].mark, '#ffffff');
  }
  assert.deepEqual(blue.notes.filter((n) => /bars/.test(n)), []);
  const vars = themeVars(blue, 'light');
  assert.equal(vars['--brand-solid'], '#1d4ed8'); assert.equal(vars['--brand-2-solid'], '#1d4ed8');
  assert.equal(vars['--brand-solid-on'], '#ffffff'); assert.equal(vars['--brand-2-solid-on'], '#ffffff');
  // A secondary colour too close to the bar is moved in lightness, its hue kept, with a note.
  const red = deriveColors({ primary: '#8b1e2d', secondary: '#4b5563' });
  const on = red.light.bar.on;
  assert.notEqual(on, '#4b5563');
  assert.ok(contrast(on, '#8b1e2d') >= AA);
  const hue = (hex) => rgbToOklch(parseHex(hex))[2];
  assert.ok(Math.abs(hue(on) - hue('#4b5563')) < 12, `hue ${hue(on)} vs ${hue('#4b5563')}`);
  assert.ok(red.notes.some((n) => n.startsWith(`Text and icons on the bars use ${on}`)), red.notes.join(' | '));
});

test('a company design sets brand tokens only, never the tools\' accent', () => {
  for (const theme of ['light', 'dark']) {
    const names = Object.keys(themeVars(deriveColors({ primary: '#8b1e2d', secondary: '#4b5563' }), theme));
    assert.deepEqual(names.filter((n) => !/^--brand-(2-)?/.test(n)), []);
    assert.ok(names.includes('--brand-solid') && names.includes('--brand-2-solid') && names.includes('--brand-2-solid-mark'));
  }
});

test('two-bars: the bars keep the brand colour in dark mode; white means the plain surface there', () => {
  const c = deriveColors({ primary: '#8b1e2d', secondary: '#ffffff', scheme: 'two-bars' });
  assert.equal(c.light.bar.fill, '#8b1e2d');
  assert.equal(c.dark.bar.fill, '#8b1e2d');
  assert.equal(c.light.rail.fill, '#ffffff');
  assert.equal(c.dark.rail.fill, '#18181b');
  assert.ok(c.notes.some((n) => /dark mode a white side bar/.test(n)), c.notes.join(' | '));
  // The primary colour marks the active rail entry where it stands out from the rail.
  assert.equal(c.light.mark, '#8b1e2d');
  const grey = deriveColors({ primary: '#8b1e2d', secondary: '#4b5563', scheme: 'two-bars' });
  assert.equal(grey.light.mark, grey.light.rail.on);
});

test('a colour that needs no change keeps its value and gets no note', () => {
  const c = deriveColors({ primary: '#8b1e2d', secondary: '#4b5563', scheme: 'two-bars' });
  assert.equal(c.light.primary.fill, '#8b1e2d');
  assert.equal(c.light.primary.text, '#8b1e2d');
  assert.equal(c.light.primary.on, '#ffffff');
  assert.equal(c.light.bar.fill, '#8b1e2d');
  assert.equal(c.light.rail.fill, '#4b5563');
  assert.ok(!c.notes.some((n) => /title bar|side bar|Links and/.test(n)), c.notes.join(' | '));
});

test('a light yellow is darkened for text and keeps dark text on its fill, with a note', () => {
  const c = deriveColors({ primary: '#fde047', secondary: '#facc15' });
  assert.equal(c.light.primary.fill, '#fde047', 'the button keeps the brand colour');
  assert.equal(c.light.primary.on, '#111111');
  assert.notEqual(c.light.primary.text, '#fde047');
  assert.ok(c.notes.some((n) => n.includes(c.light.primary.text)), c.notes.join(' | '));
  // Focus rings fall back to the readable text colour where the fill is too pale on white.
  assert.equal(c.light.primary.ring, c.light.primary.text);
});

test('a mid colour that fails with both white and black text on it is moved and noted', () => {
  // #cc5500: white 4.31:1, near-black 4.38:1.
  const c = deriveColors({ primary: '#cc5500', scheme: 'two-bars' });
  assert.notEqual(c.light.primary.fill, '#cc5500');
  assert.notEqual(c.light.bar.fill, '#cc5500');
  assert.ok(c.notes.some((n) => n.startsWith('The title bar uses')), c.notes.join(' | '));
  assert.ok(c.notes.some((n) => n.startsWith('The side bar uses')), c.notes.join(' | '));
  const f = deriveColors({ primary: '#cc5500', secondary: '#ffffff' });
  assert.ok(f.notes.some((n) => n.startsWith('The bars use')), f.notes.join(' | '));
});
