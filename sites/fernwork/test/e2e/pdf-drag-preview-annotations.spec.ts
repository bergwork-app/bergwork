import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { nativeObjects } from './support/office-drag';
import { openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// A page with a link's box, a mark, a drawn shape or a comment on it: a text dragged there shows its letters, on the page
// and over the next one, and lands as it was shown. One such annotation in view used to leave only an empty dashed frame
// (in every paper written with LaTeX, whose links have boxes, and in every file someone had commented on).
const artifacts = workerArtifacts('drag-preview-annotations');
const native = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
const TEXT = 'LARGE HEADLINE';
const KINDS = ['link', 'highlight', 'square', 'pen', 'note'] as const;
type Kind = typeof KINDS[number];

test.describe.configure({ timeout: 120_000 });
test.use({ trace: 'off', video: 'off' });

/** Two pages, the headline on the first and one annotation where the test drops it. */
async function fixture(kind: Kind) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 420]);
  page.drawText(TEXT, { x: 120, y: 280, size: 40, font, color: rgb(0, 0, 0) });
  doc.addPage([612, 420]);
  const rect = [300, 130, 420, 180];
  const appearance = (ops: string, blend: string) => doc.context.register(doc.context.stream(ops, {
    Type: 'XObject', Subtype: 'Form', BBox: rect,
    Resources: { ExtGState: { G: { Type: 'ExtGState', BM: blend, CA: 1, ca: 1 } } },
  }));
  const annotation: Record<Kind, any> = {
    link: { Subtype: 'Link', Border: [0, 0, 1], C: [1, 0, 0], A: { S: 'URI', URI: '(https://example.org)' } },
    highlight: { Subtype: 'Highlight', C: [1, 0.9, 0], QuadPoints: [300, 180, 420, 180, 300, 130, 420, 130],
      AP: { N: appearance('/G gs 1 0.9 0 rg 300 130 120 50 re f', 'Multiply') } },
    square: { Subtype: 'Square', C: [0, 0.6, 0.6], AP: { N: appearance('/G gs 0 0.6 0.6 rg 300 130 120 50 re f', 'Normal') } },
    pen: { Subtype: 'Ink', C: [0.4, 0.9, 0.4], InkList: [[300, 155, 420, 155]],
      AP: { N: appearance('/G gs 0.4 0.9 0.4 RG 30 w 300 155 m 420 155 l S', 'Multiply') } },
    note: { Subtype: 'Text', Name: 'Comment', Open: false, C: [1, 0.8, 0] },
  };
  const made = doc.context.register(doc.context.obj({ Type: 'Annot', Rect: rect, F: 4, ...annotation[kind] }));
  page.node.set(PDFName.of('Annots'), doc.context.obj([made]));
  const file = path.join(artifacts, `${kind}.pdf`);
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

mkdirSync(artifacts, { recursive: true });

async function openSelected(page: Page, file: string) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  const text = surface.locator(`.oo-pdf-textbox[data-source-text*="${TEXT}"]`).first();
  await text.click();
  // A tap on a selected object arms the 450 ms hit cycle; drag after it.
  await page.waitForTimeout(500);
  const sourceId = await text.getAttribute('data-source-id');
  await expect.poll(() => page.evaluate(id => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && (preview.ready || preview.previewKind === 'outline')
      ? preview.reason || preview.previewKind : 'waiting';
  }, sourceId), { timeout: 30_000, message: 'the preview of the letters is prepared' }).toBe('raster');
  return { surface, text };
}

const shownRevision = (surface: Locator) => surface.getAttribute('data-shown-revision').then(Number);
const press = async (page: Page, text: Locator) => {
  const box = (await text.boundingBox())!;
  const start = { x: box.x + box.width / 4, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  return { start, box };
};
/** The page's picture without the editor's frames and handles. */
const picture = async (page: Page, clip: { x: number; y: number; width: number; height: number }, name: string) => {
  const shot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide',
    style: '.oo-pdf-textbox, .oo-pdf-object, .oo-pdf-native-object, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, .oo-pdf-resize { opacity: 0 !important; }' });
  writeFileSync(test.info().outputPath(`${name}.png`), shot);
  return decodePng(shot);
};
type Picture = Awaited<ReturnType<typeof picture>>;
const share = (image: Picture, of: (at: number) => boolean) => {
  let count = 0;
  for (let at = 0; at < image.rgba.length; at += 4) if (of(at)) count += 1;
  return count / (image.rgba.length / 4);
};

for (const kind of KINDS) test(`${kind}: the dragged text shows its letters and lands as shown`, async ({ page }) => {
  const { surface, text } = await openSelected(page, await fixture(kind));
  const before = await shownRevision(surface);
  const scale = (await surface.boundingBox())!.width / 612;
  const { start, box } = await press(page, text);
  await page.mouse.move(start.x, start.y + 130 * scale, { steps: 12 });
  await expect(surface.locator(native)).toHaveCount(1);
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
  await page.waitForTimeout(300);
  const clip = { x: Math.ceil(box.x) + 6, y: Math.ceil(box.y + 130 * scale) + 4,
    width: Math.floor(box.width) - 12, height: Math.floor(box.height) - 8 };
  const held = await picture(page, clip, `${kind}-held`);
  await page.mouse.up();
  await expect.poll(() => shownRevision(surface), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(surface.locator(native)).toHaveCount(0, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  const landed = await picture(page, clip, `${kind}-landed`);
  expect(share(held, at => held.rgba[at] < 90 && held.rgba[at + 1] < 90 && held.rgba[at + 2] < 90),
    'the letters are there while held').toBeGreaterThan(0.08);
  // Pixels that are clearly another colour after the drop: letters missing, or a mark over or under them wrongly.
  const different = share(held, at => [0, 1, 2].some(channel => Math.abs(held.rgba[at + channel] - landed.rgba[at + channel]) > 110));
  console.log(`${kind}: ${(100 * different).toFixed(2)} % of the pixels change with the drop`);
  expect(different, 'it lands as it was shown').toBeLessThan(0.03);
});

test('over the next page the text shows its letters too, until that page has it', async ({ page }) => {
  const { surface, text } = await openSelected(page, await fixture('link'));
  const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const target = (await second.boundingBox())!;
  const { start } = await press(page, text);
  await page.mouse.move(start.x, target.y + 120, { steps: 12 });
  await expect(second.locator('.oo-pdf-drag-composition-elsewhere')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
  await second.evaluate(node => {
    const frames: any[] = (window as any).__heldFrames = [];
    const landed = () => Boolean(node.querySelector('.oo-pdf-textbox[data-source-text]'));
    const sample = () => {
      frames.push({ held: Boolean(node.querySelector('.oo-pdf-drag-composition-elsewhere')), landed: landed(),
        outline: Boolean(document.querySelector('.oo-pdf-release-outline')) });
      if (frames.length < 3000 && !(window as any).__heldStop) requestAnimationFrame(sample);
    };
    sample();
  });
  const before = await shownRevision(second);
  await page.mouse.up();
  await expect.poll(() => shownRevision(second), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(second.locator(`.oo-pdf-textbox[data-source-text*="${TEXT}"]`)).toHaveCount(1, { timeout: 20_000 });
  const frames = await page.evaluate(() => { (window as any).__heldStop = true; return (window as any).__heldFrames; });
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.filter((frame: any) => frame.outline), 'no picture shows only the frame').toEqual([]);
  await expect(surface.locator(`.oo-pdf-textbox[data-source-text*="${TEXT}"]`)).toHaveCount(0);
});

test('a text moved onto the lines of another page shows its letters when it is dragged there again', async ({ page }) => {
  // It lies on other lines there, so its place and text do not find it, and at its old place in the paint order the other
  // page has another object.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const one = doc.addPage([612, 420]), two = doc.addPage([612, 420]);
  for (let at = 0; at < 3; at += 1) one.drawText(`Zeile ${at + 1} oben`, { x: 60, y: 390 - 20 * at, size: 11, font });
  one.drawText(TEXT, { x: 120, y: 60, size: 12, font });
  let lines = 0;
  for (let y = 400; y > 20; y -= 6, lines += 1) two.drawText(`Andere Zeile auf der zweiten Seite, Hoehe ${y}`, { x: 60, y, size: 12, font });
  const file = path.join(artifacts, 'carried.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  const { text } = await openSelected(page, file);
  const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const target = (await second.boundingBox())!;
  const before = await shownRevision(second);
  const { start } = await press(page, text);
  await page.mouse.move(start.x, target.y + 150, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => shownRevision(second), { timeout: 30_000 }).toBeGreaterThan(before);
  const landed = second.locator(`.oo-pdf-textbox[data-source-text*="${TEXT}"]`);
  await expect(landed).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator('.oo-pdf-drag-composition')).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(1500);
  const again = await press(page, landed);
  await page.mouse.move(again.start.x + 160, again.start.y + 60, { steps: 12 });
  await expect(second.locator(native), 'the letters are held, not a frame').toHaveCount(1);
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
  // Its own letters, not those of the object that has its old place in the paint order: it was painted last.
  const drawn = await page.evaluate(() => (window as any).__fernworkPdfDragPreview?.mapping?.objectIndexes);
  expect(drawn, 'the picture held is this text').toEqual([lines]);
  await page.mouse.up();
});

test('a text moved to a page with a filled background lies on it, not behind it; Undo puts it back in its old order', async ({ page }) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const one = doc.addPage([612, 420]), two = doc.addPage([612, 420]);
  one.drawText(TEXT, { x: 120, y: 280, size: 40, font });
  one.drawText('Danach gemalt', { x: 120, y: 200, size: 14, font });
  two.drawRectangle({ x: 0, y: 0, width: 612, height: 420, color: rgb(0.8, 0.9, 1) });
  two.drawText('Folie mit Hintergrund', { x: 60, y: 40, size: 14, font });
  const file = path.join(artifacts, 'background.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  const { surface, text } = await openSelected(page, file);
  const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const target = (await second.boundingBox())!;
  const before = await shownRevision(second);
  const { start } = await press(page, text);
  await page.mouse.move(start.x, target.y + 150, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => shownRevision(second), { timeout: 30_000 }).toBeGreaterThan(before);
  const landed = second.locator(`.oo-pdf-textbox[data-source-text*="${TEXT}"]`);
  await expect(landed).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator('.oo-pdf-drag-composition, .oo-pdf-release-outline')).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(800);
  const box = (await landed.boundingBox())!;
  const shown = await picture(page, { x: Math.ceil(box.x) + 6, y: Math.ceil(box.y) + 4, width: Math.floor(box.width) - 12,
    height: Math.floor(box.height) - 8 }, 'on-background');
  expect(share(shown, at => shown.rgba[at] < 90 && shown.rgba[at + 1] < 90 && shown.rgba[at + 2] < 90),
    'its letters are seen on the background').toBeGreaterThan(0.08);
  const order = async () => (await nativeObjects(page)).map(object => object.text).filter(Boolean);
  expect(await order()).toEqual(['Danach gemalt']);
  await page.keyboard.press('Control+z');
  await expect(surface.locator(`.oo-pdf-textbox[data-source-text*="${TEXT}"]`)).toHaveCount(1, { timeout: 20_000 });
  expect(await order(), 'painted first, as before').toEqual([TEXT, 'Danach gemalt']);
  await page.keyboard.press('Control+y');
  await expect(landed).toHaveCount(1, { timeout: 20_000 });
  await page.waitForTimeout(800);
  const redone = await picture(page, { x: Math.ceil(box.x) + 6, y: Math.ceil(box.y) + 4, width: Math.floor(box.width) - 12,
    height: Math.floor(box.height) - 8 }, 'redone');
  expect(share(redone, at => redone.rgba[at] < 90 && redone.rgba[at + 1] < 90 && redone.rgba[at + 2] < 90),
    'Redo: on the background again').toBeGreaterThan(0.08);
});

test('two texts moved from a page with transparency to another: Undo goes back to the start, Redo to the end', async ({ page }) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const one = doc.addPage([612, 420]), two = doc.addPage([612, 420]);
  one.drawRectangle({ x: 40, y: 40, width: 300, height: 90, color: rgb(0.2, 0.5, 0.9), opacity: 0.4 });
  one.drawText('Erste Zeile hier', { x: 120, y: 350, size: 16, font });
  one.drawText(TEXT, { x: 120, y: 280, size: 40, font });
  one.drawText('Zweite Zeile hier', { x: 120, y: 200, size: 16, font });
  two.drawRectangle({ x: 300, y: 20, width: 200, height: 60, color: rgb(0.9, 0.5, 0.2), opacity: 0.4 });
  const file = path.join(artifacts, 'transparent-undo.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  const { surface } = await openSelected(page, file);
  const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const target = (await second.boundingBox())!;
  const depth = () => page.locator('.oo-pdf-shell').getAttribute('data-history-depth').then(Number);
  const order = async () => (await nativeObjects(page)).map(object => object.text).filter(Boolean);
  const start = await order();
  for (const [step, words] of [TEXT, 'Zweite Zeile hier'].entries()) {
    const line = surface.locator(`.oo-pdf-textbox[data-source-text*="${words}"]`).first();
    await page.keyboard.press('Escape');
    await line.click();
    await page.waitForTimeout(600);
    const { start: from } = await press(page, line);
    await page.mouse.move(from.x, target.y + 90 + 110 * step, { steps: 12 });
    await page.mouse.up();
    await expect(second.locator(`.oo-pdf-textbox[data-source-text*="${words}"]`)).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(depth).toBe(step + 1);
    await page.waitForTimeout(800);
  }
  await page.keyboard.press('Escape');
  for (const left of [1, 0]) {
    await page.keyboard.press('Control+z');
    await expect.poll(depth, { timeout: 20_000, message: 'Undo takes the step back' }).toBe(left);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');
  }
  await expect.poll(order, { timeout: 20_000 }).toEqual(start);
  await expect(second.locator('.oo-pdf-textbox[data-source-text]')).toHaveCount(0);
  for (const left of [1, 2]) {
    await page.keyboard.press('Control+y');
    await expect.poll(depth, { timeout: 20_000, message: 'Redo makes the step again' }).toBe(left);
  }
  await expect(second.locator('.oo-pdf-textbox[data-source-text]')).toHaveCount(2, { timeout: 20_000 });
});
