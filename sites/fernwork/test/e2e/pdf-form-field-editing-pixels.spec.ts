import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, TextAlignment, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';
import { deviceOptions } from './support/editor';

// formular5 (re-check 2, Rückmeldung: „zählen statt schätzen“): a clicked field must look as before the click. Counted per
// field and moment against the picture before the click: differing pixels inside the field (text) and in a ring
// around it (a focus frame the PDF does not have).

const PAGE = { width: 420, height: 420 };
const FIELDS = {
  plain: { x: 40, y: 360, w: 300, h: 26 },
  framed: { x: 40, y: 315, w: 300, h: 26 },
  times: { x: 40, y: 270, w: 300, h: 28 },
  lines: { x: 40, y: 160, w: 300, h: 80 },
} as const;
const ALIGNED = {
  center: { x: 40, y: 115, w: 300, h: 26 },
  right: { x: 40, y: 70, w: 300, h: 26 },
  comb: { x: 40, y: 25, w: 240, h: 26 },
} as const;
const DESKTOP_FIELDS = { ...FIELDS, ...ALIGNED };
const ALL_FIELDS = { ...DESKTOP_FIELDS, small: { x: 40, y: 2, w: 160, h: 16 } };
type Name = keyof typeof ALL_FIELDS;

async function pixelsPdf(phone: boolean) {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const times = await pdf.embedFont(StandardFonts.TimesRoman);
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const form = pdf.getForm();
  const add = (name: Name, value: string, options: Record<string, unknown>, font = helvetica, size = 12) => {
    const field = form.createTextField(name);
    const rect = ALL_FIELDS[name];
    field.addToPage(page, { x: rect.x, y: rect.y, width: rect.w, height: rect.h, font, ...options });
    if (name === 'lines') field.enableMultiline();
    if (name === 'center') field.setAlignment(TextAlignment.Center);
    if (name === 'right') field.setAlignment(TextAlignment.Right);
    if (name === 'comb') field.setMaxLength(8);
    field.setFontSize(size);
    field.setText(value);
    field.updateAppearances(font);
    if (name === 'comb') field.enableCombing();
  };
  add('plain', 'Ohne Rahmen und Grund', { textColor: rgb(0, 0, 0.8), borderWidth: 0, borderColor: undefined, backgroundColor: undefined });
  add('framed', 'Mit Rahmen', { textColor: rgb(0, 0, 0), backgroundColor: rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: 1 });
  add('times', 'Gruene Times', { textColor: rgb(0, 0.5, 0), backgroundColor: rgb(0.85, 0.9, 1), borderColor: rgb(0.8, 0, 0), borderWidth: 1 }, times, 16);
  add('lines', 'Zeile eins\nZeile zwei\nZeile drei rot', { textColor: rgb(0.8, 0, 0), backgroundColor: rgb(1, 1, 0),
    borderColor: rgb(0, 0, 0.8), borderWidth: 1 }, helvetica, 11);
  for (const name of Object.keys(ALIGNED) as (keyof typeof ALIGNED)[]) {
    add(name, name === 'comb' ? '12345678' : 'rechts', { textColor: rgb(1, 0, 0), backgroundColor: rgb(1, 1, 1),
      borderWidth: 1, borderColor: rgb(0, 0, 1) }, helvetica, name === 'comb' ? 14 : 12);
  }
  if (phone) add('small', 'Small', { textColor: rgb(0, 0, 0.8), borderWidth: 0,
    borderColor: undefined, backgroundColor: undefined }, helvetica, 9);
  return pdf.save({ updateFieldAppearances: false });
}

type Count = { fit: { dx: number; dy: number }; inside: number; ring: number; ink: number; best: { dx: number; dy: number; inside: number } };

// Pixels that differ by more than 64 in a channel, inside the field and in the 4 px ring around it; `ink`: dark pixels
// of the picture before the click inside the field (the text to compare with).
async function differences(page: Page, before: Buffer, after: Buffer, ring: number, redInk = false,
  shift = { dx: 0, dy: 0 }): Promise<Count> {
  return page.evaluate(async ([a64, b64, margin, onlyRed, offset]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(a.width, a.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, bitmap === b ? offset.dx : 0, bitmap === b ? offset.dy : 0);
      return context.getImageData(0, 0, a.width, a.height).data;
    };
    const [pa, pb] = [read(a), read(b)];
    // A regenerated comb has vertical cell borders. Compare only the red glyphs, excluding that blue grid.
    if (onlyRed) for (const pixels of [pa, pb]) {
      for (let i = 0; i < pixels.length; i += 4) {
        const ink = Math.max(0, pixels[i] - Math.max(pixels[i + 1], pixels[i + 2]));
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 255 - ink;
      }
    }
    const energy = new Map<number, number>();
    let minimum = Infinity;
    let xBest = 0, yBest = 0;
    const result = { fit: { dx: 0, dy: 0 }, inside: 0, ring: 0, ink: 0, best: { dx: 0, dy: 0, inside: Infinity } };
    // Where the edited picture matches the one before best: (0, 0) unless the text moved.
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      let count = 0, squared = 0;
      for (let y = margin + 2; y < a.height - margin - 2; y += 1) for (let x = margin + 2; x < a.width - margin - 2; x += 1) {
        const i = (y * a.width + x) * 4;
        const j = ((y + dy) * a.width + (x + dx)) * 4;
        const delta = Math.max(Math.abs(pa[i] - pb[j]), Math.abs(pa[i + 1] - pb[j + 1]), Math.abs(pa[i + 2] - pb[j + 2]));
        if (delta > 64) count += 1;
        squared += delta * delta;
      }
      energy.set(dy * 5 + dx, squared);
      if (squared < minimum || (squared === minimum && dx === 0 && dy === 0)) {
        minimum = squared;
        xBest = dx;
        yBest = dy;
      }
      if (count < result.best.inside || (count === result.best.inside && dx === 0 && dy === 0)) result.best = { dx, dy, inside: count };
    }
    // Retain the threshold counts. For antialiased glyphs, fit the minimum of the squared colour
    // error on each axis using the adjacent samples. Never extrapolate beyond the measured window.
    const center = yBest * 5 + xBest;
    const fit = (position: number, step: number) => {
      if (Math.abs(position) === 2) return position;
      const left = energy.get(center - step)! - minimum;
      const right = energy.get(center + step)! - minimum;
      return left + right ? position + (left - right) / (2 * (left + right)) : position;
    };
    result.fit = { dx: fit(xBest, 1), dy: fit(yBest, 5) };
    for (let index = 0; index < pa.length; index += 4) {
      const x = (index / 4) % a.width;
      const y = Math.floor(index / 4 / a.width);
      const inside = x >= margin && y >= margin && x < a.width - margin && y < a.height - margin;
      const differs = Math.max(Math.abs(pa[index] - pb[index]), Math.abs(pa[index + 1] - pb[index + 1]),
        Math.abs(pa[index + 2] - pb[index + 2])) > 64;
      if (differs) { if (inside) result.inside += 1; else result.ring += 1; }
      if (inside && pa[index] + pa[index + 1] + pa[index + 2] < 450) result.ink += 1;
    }
    return result;
  }, [before.toString('base64'), after.toString('base64'), ring, redInk, shift] as const);
}

async function settled(page: Page) {
  let last = '';
  let stableSince = Date.now();
  await expect.poll(async () => {
    const state = await page.evaluate(() => {
      const element = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement | null;
      return { shown: element?.dataset.shownRevision ?? null, revision: Number((window as any).__fernworkPdfSession?.revision ?? -1) };
    });
    const key = JSON.stringify(state);
    if (key !== last) { last = key; stableSince = Date.now(); }
    return state.shown !== null && Number(state.shown) >= state.revision && Date.now() - stableSince > 800;
  }, { timeout: 30_000, intervals: [100] }).toBe(true);
}

async function region(page: Page, name: Name, ring: number) {
  const sheet = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
  const zoom = sheet.width / PAGE.width;
  const field = ALL_FIELDS[name];
  return { x: sheet.x + field.x * zoom - ring, y: sheet.y + (PAGE.height - field.y - field.h) * zoom - ring,
    width: field.w * zoom + ring * 2, height: field.h * zoom + ring * 2 };
}

async function openForm(page: Page, testInfo: TestInfo, percent: number, phone = false) {
  await page.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  if (!phone) await page.setViewportSize({ width: 1280, height: 1000 });
  const fixture = testInfo.outputPath('pixels.pdf');
  writeFileSync(fixture, await pixelsPdf(phone));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await page.locator('.oo-pdf-zoom-level').first().click();
  await page.getByRole('button', { name: `Set zoom to ${percent}%`, exact: true }).click();
  await page.keyboard.press('Escape').catch(() => {});
  await expect(page.locator('.oo-pdf-zoom-level').first()).toHaveText(`${percent}%`);
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(Object.keys(phone ? ALL_FIELDS : DESKTOP_FIELDS).length, { timeout: 30_000 });
  await page.waitForFunction(() => Object.keys((window as any).__fernworkFormTextMetrics || {}).length > 3, undefined,
    { timeout: 8_000 }).catch(() => {});
  // Fonts and their measured metrics settle.
  await page.waitForTimeout(500);
}

for (const percent of [100, 200]) {
  test(`clicked fields keep their picture, counted per field (${percent} %)`, async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    await openForm(page, testInfo, percent);
    const ring = 4;
    const report: Record<string, Record<string, Count>> = {};
    for (const name of Object.keys(FIELDS) as Name[]) {
      const input = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
      await input.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.mouse.move(8, 500);
      await settled(page);
      const clip = await region(page, name, ring);
      const before = await page.screenshot({ clip });
      // Into the field, right of its text (the caret then lies past the last glyph).
      await page.mouse.click(clip.x + clip.width * 0.92, clip.y + clip.height / 2);
      await page.waitForTimeout(150);
      const after150 = await page.screenshot({ clip });
      await page.waitForTimeout(850);
      const after1000 = await page.screenshot({ clip });
      await expect(input).toBeFocused();
      await page.mouse.click(clip.x + clip.width + 30, clip.y + clip.height / 2);
      await expect(input).not.toBeFocused();
      await page.mouse.move(8, 500);
      await page.waitForTimeout(400);
      const outside = await page.screenshot({ clip });
      report[name] = {};
      for (const [moment, png] of Object.entries({ after150, after1000, outside })) {
        writeFileSync(testInfo.outputPath(`${name}-${moment}.png`), png);
        report[name][moment] = await differences(page, before, png, ring);
      }
      writeFileSync(testInfo.outputPath(`${name}-before.png`), before);
    }
    console.log(`[editing-pixels] ${percent} % ${JSON.stringify(report)}`);
    for (const [name, moments] of Object.entries(report)) {
      for (const [moment, count] of Object.entries(moments)) {
        expect(count.ring, `${name} ${moment} (${percent} %): no frame around the field`).toBe(0);
        // The browser's glyph raster differs from PDFium's at the edges (counted, reported); the text must not move: the
        // best match lies at (0, 0) or no better than 5 % elsewhere.
        if (moment !== 'outside') {
          expect(count.inside, `${name} ${moment} (${percent} %): text where PDFium drew it ${JSON.stringify(count.best)}`)
            .toBeLessThanOrEqual(Math.ceil(count.best.inside * 1.05) + 4);
        } else {
          expect(count.inside, `${name} ${moment} (${percent} %): PDFium's picture again`).toBe(0);
        }
      }
    }
  });
}

for (const percent of [100, 200]) {
  test(`new text stays where it was typed on blur (${percent} %)`, async ({ page }, info) => {
    await openForm(page, info, percent);
    for (const name of Object.keys(FIELDS) as Name[]) {
      const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
      await field.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await settled(page);
      const clip = await region(page, name, 4);
      await page.mouse.click(clip.x + clip.width * 0.3, clip.y + clip.height / 2);
      await page.keyboard.press('Control+a');
      await page.keyboard.type(name === 'lines' ? 'Neu eins\nNeu zwei' : 'Neu eins 2026', { delay: 20 });
      await expect(field).toBeFocused();
      const during = await page.screenshot({ clip, caret: 'hide', path: info.outputPath(`${name}-typing.png`) });
      await page.mouse.click(clip.x + clip.width + 16, clip.y + clip.height / 2);
      await expect(field).not.toBeFocused();
      await settled(page);
      const after = await page.screenshot({ clip, path: info.outputPath(`${name}-blur.png`) });
      const placement = await page.evaluate(() => Object.values((window as any).__fernworkFormTextMetrics || {})
        .filter((item: any) => item.displayText?.startsWith('Neu'))
        .map((item: any) => [item.fontBaseName, item.fontSize, item.ascent, item.descent, item.x, item.y, item.rows]));
      console.log(`[form-appearance] ${name} ${JSON.stringify(placement)}`);
      const count = await differences(page, during, after, 4);
      console.log(`[form-blur] ${percent}% ${name} ${JSON.stringify(count)}`);
      expect.soft(count.ink, name).toBeGreaterThan(10);
      expect.soft(count.inside, `${name} did not shift (${JSON.stringify(count.best)})`)
        .toBeLessThanOrEqual(Math.ceil(count.best.inside * 1.05) + 4);
    }
  });
}

// Read the real caret (magenta) and first glyph from the same crop. Measure the letter's side bearings
// independently so a font's normal white space is not counted as caret drift.
async function caretDistance(page: Page, clip: Awaited<ReturnType<typeof region>>, name: Name, info: TestInfo) {
  const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
  await page.keyboard.press('Control+Home');
  const before = await page.screenshot({ clip, caret: 'initial', path: info.outputPath(`${name}-caret.png`) });
  await page.keyboard.press('H');
  const after = await page.screenshot({ clip, caret: 'initial', path: info.outputPath(`${name}-letter.png`) });
  return field.evaluate(async (element, [a, b, clipX]) => {
    const read = async (data: string) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const caret: number[] = [];
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 230 && pixels[i + 1] < 30 && pixels[i + 2] > 230) caret.push(i / 4 % bitmap.width);
      }
      return { x: Math.min(...caret), pixels, width: canvas.width, height: canvas.height, context };
    };
    const [start, end] = await Promise.all([read(a), read(b)]);
    const css = getComputedStyle(element);
    end.context.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    const ink = end.context.measureText('H');
    const left = Math.round(element.getBoundingClientRect().left - clipX);
    let first = Infinity, last = -Infinity;
    for (let y = 7; y < end.height - 7; y++) {
      const bg = (y * end.width + end.width - 12) * 4;
      for (let x = left; x < end.x && x < end.width; x++) {
        const pos = (y * end.width + x) * 4;
        if ([0, 1, 2].some(c => Math.abs(end.pixels[pos + c] - end.pixels[bg + c]) > 80)) {
          first = Math.min(first, x);
          last = Math.max(last, x);
        }
      }
    }
    // Measure each side against the glyph edge adjacent to that caret. The last painted pixel
    // occupies [last, last + 1). Do not carry the first edge's raster rounding into the second one.
    return { before: start.x, first, last, after: end.x,
      startError: first + ink.actualBoundingBoxLeft - start.x,
      endError: last + 1 + (ink.width - ink.actualBoundingBoxRight) - end.x };
  }, [before.toString('base64'), after.toString('base64'), clip.x] as const);
}

for (const percent of [100, 200]) {
  test(`focus leaves the PDF intact and the first glyph starts at the caret (${percent} %)`, async ({ page }, info) => {
    await openForm(page, info, percent);
    await page.addStyleTag({ content: '.oo-pdf-form-layer .oo-pdf-form-input:focus { caret-color: magenta !important; caret-animation: manual; }' });
    for (const name of Object.keys(FIELDS) as Name[]) {
      const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
      await field.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await settled(page);
      const clip = await region(page, name, 4);
      const before = await page.screenshot({ clip });
      await page.mouse.click(clip.x + clip.width * 0.3, clip.y + clip.height / 2);
      await expect(field).toBeFocused();
      const focused = await page.screenshot({ clip, caret: 'hide' });
      const count = await differences(page, before, focused, 4);
      const distance = await caretDistance(page, clip, name, info);
      console.log(`[form-caret] ${percent}% ${name} focus=${count.inside} ${JSON.stringify(distance)}`);
      expect.soft(count.inside, name).toBe(0);
      expect.soft(Math.abs(distance.startError), name).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(distance.endError), name).toBeLessThanOrEqual(1);
      await page.mouse.click(clip.x + clip.width + 16, clip.y + clip.height / 2);
    }
  });
}

for (const percent of [100, 200]) {
  test(`centered, right-aligned and comb text keep their horizontal position on blur (${percent} %)`, async ({ page }, info) => {
    await openForm(page, info, percent);
    for (const name of Object.keys(ALIGNED) as (keyof typeof ALIGNED)[]) {
      const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
      await field.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await settled(page);
      const clip = await region(page, name, 4);
      await field.click();
      await page.keyboard.press('Control+a');
      const typed = name === 'comb' ? '87654321' : 'R neu';
      await page.keyboard.type(typed, { delay: 20 });
      await expect(field).toHaveValue(typed);
      const during = await page.screenshot({ clip, caret: 'hide', path: info.outputPath(`${name}-typing.png`) });
      await page.mouse.click(clip.x + clip.width + 16, clip.y + clip.height / 2);
      await expect(field).not.toBeFocused();
      await settled(page);
      const after = await page.screenshot({ clip, path: info.outputPath(`${name}-blur.png`) });
      const count = await differences(page, during, after, 4, true);
      console.log(`[form-align] ${percent}% ${name} ${JSON.stringify(count)}`);
      expect.soft(count.ink, name).toBeGreaterThan(10);
      expect.soft(Math.abs(count.fit.dx), name).toBeLessThan(0.5);
      expect.soft(Math.abs(count.fit.dy), name).toBeLessThan(0.5);
      if (name === 'comb') {
        // Negative controls: the same glyphs translated by one pixel must fail the acceptance limit.
        for (const shift of [{ dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 }]) {
          const moved = await differences(page, during, during, 4, true, shift);
          console.log(`[form-control] ${percent}% ${JSON.stringify(shift)} measured=${JSON.stringify(moved.fit)}`);
          expect(moved.fit.dx).toBeCloseTo(shift.dx, 1);
          expect(moved.fit.dy).toBeCloseTo(shift.dy, 1);
          expect(Math.max(Math.abs(moved.fit.dx), Math.abs(moved.fit.dy))).toBeGreaterThanOrEqual(0.5);
        }
      }
    }
  });
}

test.describe('form alignment on a phone', () => {
  test.use(deviceOptions('phone'));

  test('DPR 3 keeps the PDF on focus and text in place on blur', async ({ page }, info) => {
    test.setTimeout(150_000);
    await openForm(page, info, 100, true);
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    expect(dpr).toBe(3);
    expect(page.viewportSize()!.width).toBe(390);
    for (const name of Object.keys(ALL_FIELDS) as Name[]) {
      const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
      await field.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
      await settled(page);
      // Tapping small fields deliberately zooms and pans to reach 16 CSS px. Keep that zoom,
      // including after the outside tap, and follow the same part of the field at each step.
      await field.tap();
      await expect(field).toBeFocused();
      await settled(page);
      const zoom = (await region(page, name, 0)).width / ALL_FIELDS[name].w;
      if (name === 'plain' || name === 'lines') expect(zoom).toBeGreaterThan(1.3);
      if (name === 'small') expect(zoom).toBeCloseTo(16 / 9, 2);
      const picture = async (step: string) => {
        const rect = await region(page, name, 4);
        expect((rect.width - 8) / ALL_FIELDS[name].w).toBeCloseTo(zoom, 2);
        // Keep the text end visible for right alignment. Centre the crop on a wide comb or centred field.
        const width = Math.min(354, Math.floor(rect.width));
        const start = (rect.width - width) * (name === 'right' ? 1 : name === 'center' || name === 'comb' ? 0.5 : 0);
        await page.locator('.oo-pdf-viewport').evaluate((viewport, left) => {
          viewport.scrollLeft += left - viewport.getBoundingClientRect().left - (viewport.clientWidth - 354) / 2;
        }, rect.x + start);
        const box = await region(page, name, 4);
        const clip = { x: Math.round(box.x + start), y: Math.round(box.y), width, height: Math.floor(box.height) };
        return page.screenshot({ clip, caret: 'hide', scale: 'device', path: info.outputPath(`${name}-${step}.png`) });
      };
      // Establish the untouched page at the automatic zoom. A controlled blur leaves the zoom
      // intact. The exit after typing below is a real touchscreen tap.
      await field.blur();
      await expect(field).not.toBeFocused();
      await settled(page);
      const before = await picture('before');
      // A finger leaves :hover on the field it tapped last; the ring that marks a field under the mouse must not stay.
      expect.soft(await field.evaluate(node => getComputedStyle(node).boxShadow), `${name}: no ring after leaving`).toBe('none');
      await field.tap();
      await expect(field).toBeFocused();
      await settled(page);
      const focused = await picture('focus');
      const typed = name === 'comb' ? '87654321' : name === 'lines' ? 'Neu eins\nNeu zwei' : 'R neu';
      await page.keyboard.press('Control+a');
      await page.keyboard.type(typed);
      await expect(field).toHaveValue(typed);
      const during = await picture('typing');
      const line = await field.evaluate(node => {
        const style = getComputedStyle(node);
        const context = document.createElement('canvas').getContext('2d')!;
        const ascent = (size: string) => {
          context.font = `${style.fontStyle} ${style.fontWeight} ${size} ${style.fontFamily}`;
          return context.measureText('Hg').fontBoundingBoxAscent;
        };
        return { size: style.fontSize, top: style.top, height: style.lineHeight, ascent: ascent(style.fontSize),
          scaled: Math.round(ascent('100px') * parseFloat(style.fontSize) / 100) };
      });
      if (name === 'small') expect(parseFloat(line.size)).toBeCloseTo(16, 1);
      // Reveal the blank left page margin. A tap just above a textarea can be retargeted to it.
      await page.locator('.oo-pdf-viewport').evaluate(view => { view.scrollLeft = 0; });
      const rect = await region(page, name, 0);
      await page.touchscreen.tap(rect.x - 26 * zoom, rect.y + rect.height / 2);
      await expect(field).not.toBeFocused();
      await settled(page);
      const after = await picture('tap');
      await field.tap();
      await expect(field).toBeFocused();
      await settled(page);
      await field.blur();
      await settled(page);
      const blurred = await picture('blur');
      const exits = await differences(page, after, blurred, 4 * dpr);
      const focus = await differences(page, before, focused, 4 * dpr);
      // Exclude the border's antialiasing and the comb's rules. All displacements are device pixels.
      const count = await differences(page, during, after, 6 * dpr, name in ALIGNED);
      console.log(`[form-phone] DPR ${dpr} zoom=${zoom} ${name} focus=${focus.inside} exits=${exits.inside} ${JSON.stringify(count)} font=${JSON.stringify(line)}`);
      expect.soft(focus.inside, name).toBe(0);
      expect.soft(exits.inside, name).toBe(0);
      expect.soft(count.ink, name).toBeGreaterThan(10);
      expect.soft(Math.abs(count.fit.dx) / dpr, name).toBeLessThan(0.5);
      expect.soft(Math.abs(count.fit.dy) / dpr, name).toBeLessThan(0.5);
    }
  });
});

for (const percent of [100, 200]) {
  test(`marking part of the original value keeps its remaining letters in place (${percent} %)`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await openForm(page, info, percent);
    for (const name of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) {
      const field = page.locator(`.oo-pdf-form-layer [data-field-name="${name}"]`);
      await field.evaluate(node => node.scrollIntoView({ block: 'center' }));
      // Scrolling puts the next field under the pointer left by the preceding double-click.
      // Compare against the untouched PDF without the transient hover ring, as in the focus test.
      await page.mouse.move(8, 500);
      await settled(page);
      const clip = await region(page, name, 4);
      const before = await page.screenshot({ clip, caret: 'hide', path: info.outputPath(`${name}-original.png`) });
      await field.click();
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('Shift+ArrowRight');
      await expect(field).not.toHaveAttribute('data-original-picture', '');
      await expect(field).toBeFocused();
      // The first glyph changes colour. Measure the unchanged suffix in the same page coordinates.
      const skip = 24 * percent / 100;
      const suffix = { ...clip, x: clip.x + skip, width: clip.width - skip };
      const selected = await page.screenshot({ clip: suffix, caret: 'hide', path: info.outputPath(`${name}-selected.png`) });
      await page.keyboard.press('ArrowLeft');
      await expect(field).toHaveAttribute('data-original-picture', '');
      const clear = await page.screenshot({ clip, caret: 'hide' });
      const unmarked = await page.screenshot({ clip: suffix, caret: 'hide', path: info.outputPath(`${name}-unmarked.png`) });
      const returned = await differences(page, before, clear, 4);
      const mark = await differences(page, unmarked, selected, 4);
      console.log(`[form-selection] ${percent}% ${name} cleared=${returned.inside} ${JSON.stringify(mark)}`);
      expect.soft(returned.inside, name).toBe(0);
      expect.soft(mark.ink, name).toBeGreaterThan(10);
      expect.soft(Math.abs(mark.fit.dx), name).toBeLessThan(1);
      expect.soft(Math.abs(mark.fit.dy), name).toBeLessThan(1);
      await page.keyboard.press('Control+a');
      await expect(field).not.toHaveAttribute('data-original-picture', '');
      await page.keyboard.press('ArrowRight');
      await expect(field).toHaveAttribute('data-original-picture', '');
      await field.dblclick({ position: { x: 10 * percent / 100, y: 8 * percent / 100 } });
      await expect(field).not.toHaveAttribute('data-original-picture', '');
      await field.blur();
    }
  });
}
