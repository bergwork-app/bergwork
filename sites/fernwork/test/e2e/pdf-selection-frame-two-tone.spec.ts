// selection-frame-white-on-page-in-dark-theme (Rückmeldung 2026-12-01, blocker visible): the page is paper and does not
// follow the theme, so the frames on it do not either; and a frame must show on any ground, white paper as well as a dark
// fill or a photo. Every frame on the page is the page accent (the selection blue since Rückmeldung 2026-12-18) with a thin
// light hem on one side and a dark rim on the other (three-tone; the blue alone stands only 2.1:1 off the orange fill).
// Writer export with text on white paper, on a dark fill (#1f2933), on a photo and on an orange fill; shipped defaults,
// a real mouse, light and dark theme. Measured in the picture: along the whole frame edge, one of its lines stands at
// least 3:1 off the ground it is drawn on.
import { expect, Page, test } from '@playwright/test';
import { resolve } from 'node:path';
import { shippedDefaults } from './support/editor';
import { FIXTURES, openPdfTools, selectAllObjects, uploadPdf } from './util';

const FRAME_GROUNDS = resolve(FIXTURES, 'writer', 'frame-grounds.pdf');
const AWAY = { x: 20, y: 880 };

type Rect = { x: number; y: number; width: number; height: number };

async function openFrameGrounds(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript(t => { try { localStorage.setItem('oo-theme', t); } catch {} }, theme);
  await openPdfTools(page, 'document', { realRotateHandle: true });
  await uploadPdf(page, FRAME_GROUNDS);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  // The text boxes exist once every object is known; then nothing stays selected.
  await selectAllObjects(page);
  await page.mouse.click(AWAY.x, AWAY.y);
  await page.waitForTimeout(500);
}

const textBox = (page: Page, prefix: string) => page.locator(`.oo-pdf-textbox[data-source-text^="${prefix}"]`).first();

async function clickText(page: Page, prefix: string, { double = false } = {}) {
  const box = textBox(page, prefix);
  await expect(box).toBeVisible({ timeout: 30_000 });
  const r = (await box.boundingBox())!;
  const at = { x: r.x + Math.min(r.width * 0.3, 60), y: r.y + r.height / 2 };
  if (double) await page.mouse.dblclick(at.x, at.y); else await page.mouse.click(at.x, at.y);
  await page.mouse.move(AWAY.x, AWAY.y, { steps: 2 });
  await page.waitForTimeout(double ? 900 : 600);
  return box;
}

/** For each position along a frame edge (columns of a horizontal band, rows of a vertical one), the best contrast of any
 *  pixel across the band against the same pixel before selecting: the frame's dark line or its light hem, whichever
 *  shows on that ground. Returns the 10th percentile (the frame shows along the whole edge, not in a few spots). */
async function edgeContrast(page: Page, before: Buffer, after: Buffer, across: 'rows' | 'columns') {
  return page.evaluate(async ([a64, b64, dir]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(a.width, a.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, a.width, a.height).data;
    };
    const [pa, pb] = [read(a), read(b)];
    const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = (p: Uint8ClampedArray, i: number) => 0.2126 * lin(p[i]) + 0.7152 * lin(p[i + 1]) + 0.0722 * lin(p[i + 2]);
    const ratio = (i: number) => { const [h, l] = [lum(pa, i), lum(pb, i)].sort((p, q) => q - p); return (h + 0.05) / (l + 0.05); };
    const along = dir === 'rows' ? a.width : a.height; const span = dir === 'rows' ? a.height : a.width;
    const best: number[] = [];
    for (let s = 0; s < along; s += 1) {
      let top = 1;
      for (let t = 0; t < span; t += 1) {
        const [x, y] = dir === 'rows' ? [s, t] : [t, s];
        top = Math.max(top, ratio((y * a.width + x) * 4));
      }
      best.push(top);
    }
    best.sort((p, q) => p - q);
    return { p10: Math.round(best[Math.floor(best.length * 0.1)] * 100) / 100, min: Math.round(best[0] * 100) / 100, n: best.length };
  }, [before.toString('base64'), after.toString('base64'), across] as const);
}

/** The band just above a text box where its frame is drawn (outline 4–5.5 px outside the 1 px border, hem inside it),
 *  between the corner handles; and the band left of it for a tight line's side edge. */
const topBand = (r: Rect): Rect => ({ x: r.x + 14, y: r.y - 8, width: Math.max(10, r.width - 28), height: 7 });
const leftBand = (r: Rect): Rect => ({ x: r.x - 8, y: r.y + r.height * 0.25, width: 7, height: Math.max(4, r.height * 0.5) });

const GROUNDS = [
  { name: 'white paper', line: 'Aushang' },
  { name: 'dark fill', line: 'Öffentliche' },
  { name: 'photo', line: 'Blick' },
  { name: 'orange fill', line: 'Informations' },
] as const;
const TIGHT_GROUNDS = [
  { name: 'white paper', line: 'die Planung' },
  // Rückmeldung 2026-12-01 (toenung): on a dark ground the tint is light (it follows the ground, not the theme): the white
  // text stays at least 4:1 on it and the stripe stands at least 2.2:1 off the fill (1.26:1 with the blue tint). 2.5:1
  // for the stripe as well cannot hold at 1x: the text stands only 9.1:1 off the fill there (2.5 × 4 = 10).
  { name: 'dark fill', line: 'Begründung', darkGround: true, textOnTint: 4 },
  // On a coloured fill the blue tint darkens the fill a little (orange: text 5.4:1 before, 4.2:1 on the tint), so the text
  // is held to 4:1 there, as the mark on a fill in pdf-text-selection-visible (mark-on-coloured-fill-below-paper-contrast).
  { name: 'orange fill', line: 'Anmeldung', textOnTint: 4 },
] as const;

for (const theme of ['light', 'dark'] as const) {
  test.describe(`frames on the page are two-tone, whatever the theme (${theme})`, () => {
    test.use({ colorScheme: theme, viewport: { width: 1280, height: 900 },
      storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

    test(`the frame's colour on the page does not follow the theme (${theme})`, async ({ page }) => {
      test.setTimeout(120_000);
      await openFrameGrounds(page, theme);
      const box = await clickText(page, 'Aushang');
      const style = await box.evaluate(node => {
        const s = getComputedStyle(node);
        const handle = node.querySelector(':scope > .oo-pdf-resize.nw');
        const hem = getComputedStyle(node, '::before');
        const stroke = s.outlineStyle === 'none' ? [hem.borderTopStyle, hem.borderTopColor, hem.borderTopWidth]
          : [s.outlineStyle, s.outlineColor, s.outlineWidth];
        return { line: stroke[0], outline: stroke[1], width: stroke[2], handle: handle ? getComputedStyle(handle).borderTopColor : null, hem: hem.boxShadow };
      });
      // rgb(…) in 0–255, color(srgb …) in 0–1.
      const rgb = (c: string) => { const v = (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number); return c.includes('srgb') ? v.map(x => x * 255) : v; };
      const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      const onPaper = (c: number[]) => 1.05 / (0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]) + 0.05);
      // The box shadows of the hem: the light hem (inset) and the dark rim, each "colour offsets [inset]".
      const shadows = style.hem.split(/,(?![^(]*\))/).map(part => part.trim());
      const hemShadow = shadows.find(part => /inset/.test(part)) || '';
      const rimShadow = shadows.find(part => !/inset/.test(part)) || '';
      test.info().annotations.push({ type: 'frame', description: `${theme}: ${JSON.stringify(style)}` });
      expect(style.line).toBe('solid');
      expect(parseFloat(style.width)).toBeGreaterThanOrEqual(1);
      // The line is the page accent in both themes (the handles' colour), and it shows on the white paper.
      expect(onPaper(rgb(style.outline)), `frame line visible on the white page: ${JSON.stringify(style)}`).toBeGreaterThanOrEqual(3);
      expect(style.outline, 'frame line in the corner handles\' colour').toBe(style.handle);
      expect(rgb(hemShadow).reduce((p, q) => p + q, 0), `a light hem inside the frame line: ${style.hem}`).toBeGreaterThan(600);
      expect(rimShadow, `a dark rim outside the frame line: ${style.hem}`).not.toBe('');
      expect(rgb(rimShadow).reduce((p, q) => p + q, 0), `the rim is dark: ${style.hem}`).toBeLessThan(150);
    });

    for (const ground of GROUNDS) {
      test(`a selected line's frame shows on ${ground.name} (${theme})`, async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        await openFrameGrounds(page, theme);
        const box = textBox(page, ground.line);
        await box.scrollIntoViewIfNeeded();
        const r = (await box.boundingBox())!;
        const band = topBand(r);
        const before = await page.screenshot({ clip: band });
        await clickText(page, ground.line);
        await expect(box).toHaveClass(/is-selected/);
        await expect(box).not.toHaveClass(/is-tint-frame/);
        const after = await page.screenshot({ clip: band });
        await page.screenshot({ path: testInfo.outputPath(`frame-${ground.name.replace(' ', '-')}-${theme}.png`), clip: { x: r.x - 30, y: r.y - 24, width: Math.min(r.width, 600) + 60, height: r.height + 48 } });
        const result = await edgeContrast(page, before, after, 'rows');
        test.info().annotations.push({ type: 'edge', description: `${ground.name} ${theme}: ${JSON.stringify(result)}` });
        expect(result.p10, `frame edge on ${ground.name}: ${JSON.stringify(result)}`).toBeGreaterThanOrEqual(3);
      });
    }

    test(`an edited line's frame shows on the dark fill (${theme})`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await openFrameGrounds(page, theme);
      const box = textBox(page, 'Öffentliche');
      const r = (await box.boundingBox())!;
      const band = topBand(r);
      const before = await page.screenshot({ clip: band });
      await clickText(page, 'Öffentliche', { double: true });
      await expect(box.locator('textarea')).toBeFocused({ timeout: 10_000 });
      const after = await page.screenshot({ clip: band });
      await page.screenshot({ path: testInfo.outputPath(`edit-dark-fill-${theme}.png`), clip: { x: r.x - 30, y: r.y - 24, width: Math.min(r.width, 600) + 60, height: r.height + 48 } });
      const result = await edgeContrast(page, before, after, 'rows');
      test.info().annotations.push({ type: 'edge', description: `editing on the dark fill ${theme}: ${JSON.stringify(result)}` });
      expect(result.p10, `edit frame on the dark fill: ${JSON.stringify(result)}`).toBeGreaterThanOrEqual(3);
    });

    for (const ground of TIGHT_GROUNDS) {
      test(`a tight line's side edges and tint show on ${ground.name} (${theme})`, async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        await openFrameGrounds(page, theme);
        const box = textBox(page, ground.line);
        await box.scrollIntoViewIfNeeded();
        const r = (await box.boundingBox())!;
        const band = leftBand(r);
        const inner = { x: r.x + 3, y: r.y + r.height * 0.2, width: Math.max(4, r.width - 6), height: Math.max(4, r.height * 0.6) };
        const [before, beforeInner] = [await page.screenshot({ clip: band }), await page.screenshot({ clip: inner })];
        await clickText(page, ground.line);
        await expect(box).toHaveClass(/is-tint-frame/);
        const [after, afterInner] = [await page.screenshot({ clip: band }), await page.screenshot({ clip: inner })];
        await page.screenshot({ path: testInfo.outputPath(`tint-${ground.name.replace(' ', '-')}-${theme}.png`), clip: { x: r.x - 30, y: r.y - 24, width: Math.min(r.width, 600) + 60, height: r.height + 48 } });
        const edge = await edgeContrast(page, before, after, 'columns');
        const tint = await tintOnGround(page, beforeInner, afterInner);
        test.info().annotations.push({ type: 'tint', description: `${ground.name} ${theme}: edge ${JSON.stringify(edge)} tint ${JSON.stringify(tint)}` });
        expect(edge.p10, `side edge on ${ground.name}: ${JSON.stringify(edge)}`).toBeGreaterThanOrEqual(3);
        // The tint shows on the ground (ΔE-like: the largest channel change of the ground's median colour) and the text
        // keeps its colour: its median moves little, its contrast to the tinted ground stays at least 4.5:1.
        expect(tint.groundShift, `the tint shows on ${ground.name}: ${JSON.stringify(tint)}`).toBeGreaterThanOrEqual(12);
        expect(tint.textShift, `the text keeps its colour on ${ground.name}: ${JSON.stringify(tint)}`).toBeLessThanOrEqual(40);
        expect(tint.textOnTint, `text readable on the tint on ${ground.name}: ${JSON.stringify(tint)}`).toBeGreaterThanOrEqual('textOnTint' in ground ? ground.textOnTint : 4.5);
        // The tint follows the ground: light on the dark fill and seen without searching, as today on paper and orange.
        const dark = 'darkGround' in ground && ground.darkGround;
        const tintStyle = await box.evaluate(node => ({ dark: node.classList.contains('is-tint-dark-ground'), bg: getComputedStyle(node, '::before').backgroundColor }));
        test.info().annotations.push({ type: 'tint-ground', description: `${ground.name} ${theme}: ${JSON.stringify(tintStyle)}` });
        expect(tintStyle.dark, `the tint follows the ground on ${ground.name}: ${JSON.stringify(tintStyle)}`).toBe(dark);
        if (dark) expect(tint.stripeOnGround, `the stripe stands off the dark fill: ${JSON.stringify(tint)}`).toBeGreaterThanOrEqual(2.2);
      });
    }
  });
}

/** Ground and text inside a tinted line, before and after selecting: the ground is the colour extreme (lightest or
 *  darkest 5 %) that most pixels sit at, the text the other extreme (dark text on a light ground, light on a dark one). */
async function tintOnGround(page: Page, before: Buffer, after: Buffer) {
  return page.evaluate(async ([a64, b64]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(a.width, a.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, a.width, a.height).data;
    };
    const [pa, pb] = [read(a), read(b)];
    const sums: number[] = [];
    for (let i = 0; i < pa.length; i += 4) sums.push(pa[i] + pa[i + 1] + pa[i + 2]);
    const sorted = [...sums].sort((p, q) => p - q);
    // The ground is the extreme (lightest or darkest 5 %) that more pixels sit at; the text is the other extreme.
    const [low, high] = [sorted[Math.floor(sorted.length * 0.05)], sorted[Math.floor(sorted.length * 0.95)]];
    const near = (v: number) => sums.filter(x => Math.abs(x - v) <= 24).length;
    const [groundSum, textSum] = near(high) >= near(low) ? [high, low] : [low, high];
    const ground: number[][][] = [[], []]; const text: number[][][] = [[], []];
    for (let i = 0, k = 0; i < pa.length; i += 4, k += 1) {
      const into = Math.abs(sums[k] - groundSum) <= 24 ? ground : Math.abs(sums[k] - textSum) <= 60 ? text : null;
      if (!into) continue;
      into[0].push([pa[i], pa[i + 1], pa[i + 2]]); into[1].push([pb[i], pb[i + 1], pb[i + 2]]);
    }
    const median = (list: number[][]) => [0, 1, 2].map(c => list.map(p => p[c]).sort((x, y) => x - y)[Math.floor(list.length / 2)] ?? 0);
    const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, bl]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
    const contrast = (x: number[], y: number[]) => { const [h, l] = [lum(x), lum(y)].sort((p, q) => q - p); return (h + 0.05) / (l + 0.05); };
    const shift = (x: number[], y: number[]) => Math.max(...x.map((v, c) => Math.abs(v - y[c])));
    const [g0, g1, t0, t1] = [median(ground[0]), median(ground[1]), median(text[0]), median(text[1])];
    return { ground: [g0, g1], text: [t0, t1], groundPixels: ground[0].length, textPixels: text[0].length,
      groundShift: shift(g0, g1), textShift: shift(t0, t1), textOnTint: Math.round(contrast(t1, g1) * 100) / 100,
      stripeOnGround: Math.round(contrast(g1, g0) * 100) / 100 };
  }, [before.toString('base64'), after.toString('base64')] as const);
}
