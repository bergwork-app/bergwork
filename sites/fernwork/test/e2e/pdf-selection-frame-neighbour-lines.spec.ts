// selection-frame-through-neighbour-lines (30.11.): a click on the middle line of a tight Writer paragraph (office-report,
// page 1, 100 %, italic "Ergänzungen. Alle Summen …", line pitch 10.9 pt, 2.1 pt between the glyph boxes). The
// selection frame was drawn 4 px outside the glyph box (1.5 px stroke), so its top and bottom edges ran through the
// lines above and below and they looked struck through. Geometry only: every painted frame edge on the page (border,
// outline) against the PDFium glyph boxes of the other text objects; a line with room around it keeps the 4 px gap.
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { TAG, find, mouseClick, nativeObjects, note, openEveryday, pointOn, snap, toScreen, type NativeObject } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(120_000);

type Box = { x1: number; y1: number; x2: number; y2: number };
type Painted = { selected: boolean; text: string; rect: Box; frame: Box | null; bands: (Box & { side: string })[]; outlineOffset: number };

/** The frame lines painted by text boxes on the page (screen px): border sides, the outline and a ::before frame, as
 * stroke bands. */
const paintedFrames = (page: Page): Promise<Painted[]> => page.$$eval('.oo-pdf-sheet .oo-pdf-textbox', els => {
  const visible = (color: string) => !/rgba\([^)]*,\s*0\)|transparent/.test(color);
  const px = (v: string) => parseFloat(v) || 0;
  const borders = (name: string, b: Box, s: CSSStyleDeclaration) => {
    const bands: (Box & { side: string })[] = [];
    for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
      const w = px((s as any)[`border${side}Width`]);
      if (!(w > 0) || (s as any)[`border${side}Style`] === 'none' || !visible((s as any)[`border${side}Color`])) continue;
      const band = side === 'Top' ? { y2: b.y1 + w } : side === 'Bottom' ? { y1: b.y2 - w } : side === 'Left' ? { x2: b.x1 + w } : { x1: b.x2 - w };
      bands.push({ side: `${name}-${side.toLowerCase()}`, ...b, ...band });
    }
    return bands;
  };
  const out: Painted[] = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (!(r.width > 0)) continue;
    const s = getComputedStyle(el);
    const rect = { x1: r.left, y1: r.top, x2: r.right, y2: r.bottom };
    const bands = borders('border', rect, s);
    const ow = px(s.outlineWidth), off = px(s.outlineOffset);
    let frame: Box | null = null;
    if (s.outlineStyle !== 'none' && ow > 0 && visible(s.outlineColor)) {
      frame = { x1: r.left - off - ow, x2: r.right + off + ow, y1: r.top - off - ow, y2: r.bottom + off + ow };
      bands.push(...borders('outline', frame, { borderTopWidth: s.outlineWidth, borderRightWidth: s.outlineWidth,
        borderBottomWidth: s.outlineWidth, borderLeftWidth: s.outlineWidth, borderTopStyle: s.outlineStyle,
        borderRightStyle: s.outlineStyle, borderBottomStyle: s.outlineStyle, borderLeftStyle: s.outlineStyle,
        borderTopColor: s.outlineColor, borderRightColor: s.outlineColor, borderBottomColor: s.outlineColor,
        borderLeftColor: s.outlineColor } as any));
    }
    const b = getComputedStyle(el, '::before');
    if (b.content && b.content !== 'none' && b.position === 'absolute') {
      // An absolutely placed ::before is laid out against the padding box.
      const pad = { x1: r.left + px(s.borderLeftWidth), y1: r.top + px(s.borderTopWidth), x2: r.right - px(s.borderRightWidth), y2: r.bottom - px(s.borderBottomWidth) };
      const box = { x1: pad.x1 + px(b.left), y1: pad.y1 + px(b.top), x2: pad.x2 - px(b.right), y2: pad.y2 - px(b.bottom) };
      const own = borders('before', box, b);
      if (own.length) frame = box;
      bands.push(...own);
    }
    if (bands.length) {
      out.push({ selected: el.classList.contains('is-selected'), text: (el.getAttribute('data-source-text') || '').slice(0, 30),
        rect, frame, bands, outlineOffset: off });
    }
  }
  return out;
});

/** The glyph box of a text object on screen. */
async function glyphBox(page: Page, o: NativeObject): Promise<Box> {
  const a = await toScreen(page, o.bounds.left, o.bounds.top), b = await toScreen(page, o.bounds.right, o.bounds.bottom);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}
const cuts = (band: Box, g: Box, slack = 0.25) =>
  band.x1 < g.x2 - slack && band.x2 > g.x1 + slack && band.y1 < g.y2 - slack && band.y2 > g.y1 + slack;
const r1 = (b: Box) => [b.x1, b.y1, b.x2, b.y2].map(v => +v.toFixed(1));

/** Every frame band against every text glyph box; a frame's own line (its rect holds the box's centre) counts too. */
async function crossings(page: Page, frames: Painted[], objects: NativeObject[]) {
  const texts = objects.filter(o => /text/i.test(o.type) && o.text.trim() && o.bounds.top - o.bounds.bottom > 0.5);
  const boxes = await Promise.all(texts.map(async o => ({ text: o.text.slice(0, 30), box: await glyphBox(page, o) })));
  const found: string[] = [];
  for (const f of frames) for (const band of f.bands) for (const g of boxes) {
    if (cuts(band, g.box)) found.push(`${f.selected ? 'selected' : 'unselected'} "${f.text}" ${band.side} ${JSON.stringify(r1(band))} cuts "${g.text}" ${JSON.stringify(r1(g.box))}`);
  }
  return found;
}

test(`a selected line of a tight Writer paragraph: its frame crosses no glyph of the neighbour lines`, { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const objects = await nativeObjects(page);
  const line = find(objects, 'Ergänzungen. Alle Summen');
  const above = find(objects, 'Diese Liste nennt'), below = find(objects, 'beruhen auf Katalogwerten');
  const pitch = { above: above.bounds.bottom - line.bounds.top, below: line.bounds.bottom - below.bounds.top };
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  await expect(page.locator('.oo-pdf-sheet .oo-pdf-textbox.is-selected')).toHaveCount(1);
  const frames = await paintedFrames(page);
  const found = await crossings(page, frames, objects);
  const handles = await page.$$eval('.oo-pdf-sheet .oo-pdf-textbox.is-selected > .oo-pdf-resize', els => els.map(e => {
    const r = e.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { name: [...e.classList].find(c => c.length <= 2) || '', w: r.width, h: r.height, grabbable: hit === e || e.contains(hit) };
  }));
  const top = (await toScreen(page, 0, line.bounds.top)).y;
  await page.screenshot({ path: test.info().outputPath('selected-line.png'), clip: { x: 440, y: top - 40, width: 560, height: 70 } });
  await snap(page, 'selected-page');
  note('neighbour-frames', { pitch, frames, found, handles });
  expect(pitch.above, 'the fixture is a tight paragraph (gap between glyph boxes, pt)').toBeLessThan(3);
  expect(frames.filter(f => !f.selected), 'unselected lines paint no frame').toEqual([]);
  expect(found, 'frame lines crossing a text glyph box').toEqual([]);
  const [own] = frames.filter(f => f.selected);
  expect(own?.frame, 'the selected line paints a frame').toBeTruthy();
  // Left and right the frame keeps its 4 px gap (the handles sit beside the text, not on it).
  // The baseline hit rectangle includes side bearings. Compare to the PDFium ink instead.
  const ink = await glyphBox(page, line);
  // The browser places boxes on a grid of 1/64 px: one step less is still the same 4.5 px (4.4988 and 4.4905 measured).
  const gap = 4.5 - 1 / 64;
  expect(ink.x1 - own.frame!.x1, 'frame left of the glyphs (px)').toBeGreaterThanOrEqual(gap);
  expect(own.frame!.x2 - ink.x2, 'frame right of the glyphs (px)').toBeGreaterThanOrEqual(gap);
  expect(handles.filter(h => ['nw', 'ne', 'se', 'sw'].includes(h.name)).length, 'four corner handles').toBe(4);
  for (const h of handles) {
    expect(Math.min(h.w, h.h), `${h.name} handle keeps its size`).toBeGreaterThanOrEqual(9);
    expect(h.grabbable, `${h.name} handle is on top at its centre`).toBe(true);
  }
});

// A line closer than 9 pt to its neighbours is tinted instead (pdf-selection-tint.spec.ts); "Stand: 1. November" with
// 6.4 pt to the line above was the example here until the tint came (selection-frame-tight-line-reads-as-underline).
test(`a line with room around it (more than 9 pt to its neighbours) keeps its frame 4 px outside the glyphs`, { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const objects = await nativeObjects(page);
  const line = find(objects, 'Hinweis: Positionen');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const frames = await paintedFrames(page);
  const selected = frames.filter(f => f.selected);
  note('roomy-frame', { selected });
  expect(selected).toHaveLength(1);
  expect(selected[0].outlineOffset, 'outline offset (px)').toBeGreaterThanOrEqual(3.9);
  expect(await page.locator('.oo-pdf-sheet .oo-pdf-textbox.is-selected.is-tint-frame').count(), 'not tinted').toBe(0);
  expect(await crossings(page, frames, objects), 'frame lines crossing a text glyph box').toEqual([]);
});
