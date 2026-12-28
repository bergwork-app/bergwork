// Release blockers "visible" (interne Notiz): three style changes on native text a user meets in an everyday file.
// font-change-fails-after-bold-underline: after B and U on a source line, Times in Properties must work.
// underline-refused-on-base14-table-cell: U on a Helvetica table cell ("bob@example.com", tables.pdf) must work.
// pattern-fill-text-turns-white-on-style: U on a text filled with a gradient pattern must not turn it white or grey;
// the user's rule: a style change that cannot write the fill faithfully is refused with a clear notice.
// Shipped defaults, real mouse, the bar and Properties as a user uses them (support/everyday.ts).
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  PAGE_H, PAGE_W, TAG, clickBar, faceOf, find, mouseClick, nativeObjects, note, openEveryday, openProperties, pointOn,
  rendered, settle, snap, type NativeObject,
} from './support/everyday';
import type { DecodedPng } from '../helpers/drag-composition-pixels';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const errorsOf = (recorder: { toasts: { type: string; text: string }[] }) =>
  recorder.toasts.filter(t => t.type === 'error' || t.type === 'warning').map(t => t.text);

test('B and U on a source line, then Times in Properties: the line turns Times, no notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Rückfrage an die Planung');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const bold = await clickBar(page, 'Bold', { wait: 1500 });
  const underline = await clickBar(page, 'Underline', { wait: 1500 });
  const panel = await openProperties(page);
  const font = panel.getByRole('combobox', { name: 'Font', exact: true }).first();
  await font.click({ timeout: 5000 });
  const picker = page.getByRole('listbox', { name: 'Font' });
  const search = picker.getByRole('searchbox', { name: 'Search fonts' });
  if (await search.count()) await search.fill('times');
  await picker.getByRole('option', { name: 'Times', exact: true }).first().click({ timeout: 5000 });
  await page.waitForTimeout(1500);
  await settle(page);
  await snap(page, 'bu-times');
  await expect(panel.locator('.oo-rich-text-error')).toHaveCount(0);
  const faces = await faceOf(page, 'Rückfrage an die Planung');
  // Properties names the font the line now has (it showed the replaced "Liberation Sans Bold · Bold").
  const fontField = await font.textContent().catch(() => null);
  const result = { bold, underline, faces, fontField, errors: errorsOf(recorder) };
  note('times', result);
  expect({ bold, underline, times: faces.some(n => /times|tinos|serif/i.test(n)), stillBold: faces.some(n => /bold/i.test(n)),
    field: /^Times/u.test(String(fontField || '').trim()), errors: result.errors },
  JSON.stringify(result)).toEqual({ bold: true, underline: true, times: true, stillBold: true, field: true, errors: [] });
});

test('U on the Helvetica table cell "bob@example.com" (tables.pdf): underlined, no notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, path.resolve('test/fixtures/tables.pdf'));
  const objects = await nativeObjects(page);
  const cell = find(objects, 'bob@example.com');
  const before = await rendered(page, 'bob-before');
  await mouseClick(page, await pointOn(page, cell, 0.5), { wait: 900 });
  const clicked = await clickBar(page, 'Underline', { wait: 1500 });
  await page.waitForTimeout(1000);
  await settle(page);
  await snap(page, 'bob-underline');
  const after = await rendered(page, 'bob-after');
  // An underline is new ink just below the cell's glyph box.
  const band = { left: cell.bounds.left, right: cell.bounds.right, top: cell.bounds.bottom + 1, bottom: cell.bounds.bottom - 4 };
  const inkBefore = darkIn(before, band), inkAfter = darkIn(after, band);
  const result = { clicked, inkBefore, inkAfter, errors: errorsOf(recorder) };
  note('bob', result);
  expect({ clicked, underlined: inkAfter > inkBefore + 20, errors: result.errors }, JSON.stringify(result))
    .toEqual({ clicked: true, underlined: true, errors: [] });
});

test('U on a text filled with a gradient pattern: the fill stays (refused with a notice, never white or grey)', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, await writePatternFixture(test.info().outputPath('pattern-fill.pdf')));
  const objects = await nativeObjects(page);
  const heading = find(objects, 'Gradient heading');
  const before = await rendered(page, 'pattern-before');
  const colourBefore = colourIn(before, heading.bounds);
  await mouseClick(page, await pointOn(page, heading, 0.5), { wait: 900 });
  const clicked = await clickBar(page, 'Underline', { wait: 1500 });
  await page.waitForTimeout(1000);
  await settle(page);
  await snap(page, 'pattern-underline');
  const after = await rendered(page, 'pattern-after');
  const now = await nativeObjects(page);
  const headingNow = now.find(o => /text/i.test(o.type) && o.text.includes('Gradient')) as NativeObject | undefined;
  const colourAfter = colourIn(after, headingNow?.bounds ?? heading.bounds);
  const errors = errorsOf(recorder);
  const result = { clicked, colourBefore, colourAfter, errors, fillBefore: heading.fill, fillAfter: headingNow?.fill };
  note('pattern', result);
  // The gradient's coloured ink stays (at least 80 % of it); when the change is refused, a notice says so.
  const keptFill = colourAfter.coloured >= colourBefore.coloured * 0.8;
  const changed = colourAfter.dark !== colourBefore.dark || headingNow?.text !== heading.text;
  expect({ clicked, gradientBefore: colourBefore.coloured > 200, keptFill, refusedOrKept: errors.length > 0 || keptFill,
    notice: errors.length === 0 ? 'none' : errors.some(e => /pattern|gradient|fill/i.test(e)) ? 'names the fill' : errors.join(' | ') },
  JSON.stringify({ ...result, changed })).toEqual({ clicked: true, gradientBefore: true, keptFill: true, refusedOrKept: true,
    notice: errors.length === 0 ? 'none' : 'names the fill' });
});

/** Dark pixels in a page box. */
function darkIn(image: DecodedPng, b: { left: number; right: number; top: number; bottom: number }) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  let dark = 0;
  for (let py = Math.max(0, Math.floor((PAGE_H - b.top) * sy)); py < Math.min(image.height, Math.ceil((PAGE_H - b.bottom) * sy)); py += 1) {
    for (let px = Math.max(0, Math.floor(b.left * sx)); px < Math.min(image.width, Math.ceil(b.right * sx)); px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 450) dark += 1;
    }
  }
  return dark;
}
/** Ink in a page box: pixels that are not near white, and of those the clearly coloured ones (not grey). */
function colourIn(image: DecodedPng, b: { left: number; right: number; top: number; bottom: number }) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  let dark = 0, coloured = 0;
  for (let py = Math.max(0, Math.floor((PAGE_H - b.top) * sy)); py < Math.min(image.height, Math.ceil((PAGE_H - b.bottom) * sy)); py += 1) {
    for (let px = Math.max(0, Math.floor(b.left * sx)); px < Math.min(image.width, Math.ceil(b.right * sx)); px += 1) {
      const i = (py * image.width + px) * 4;
      const [r, g, bl] = [image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]];
      if (r + g + bl < 600) { dark += 1; if (Math.max(r, g, bl) - Math.min(r, g, bl) > 80) coloured += 1; }
    }
  }
  return { dark, coloured };
}

/** An A4 page: a heading filled with an axial red-to-blue shading pattern, and a plain black line below. */
async function writePatternFixture(file: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const ctx = pdf.context;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fn = ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0.85, 0.05, 0.05], C1: [0.05, 0.1, 0.85], N: 1 });
  const shading = ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [72, 0, 400, 0], Function: fn, Extend: [true, true] });
  const pattern = ctx.register(ctx.obj({ Type: 'Pattern', PatternType: 2, Shading: shading }));
  const content = ctx.register(ctx.stream([
    'BT /F1 36 Tf /Pattern cs /P0 scn 72 700 Td (Gradient heading) Tj ET',
    'BT /F1 14 Tf 0 g 72 640 Td (A plain black line below the heading.) Tj ET',
  ].join('\n')));
  page.node.set(PDFName.of('Contents'), content);
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font.ref }, Pattern: { P0: pattern } }));
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}
