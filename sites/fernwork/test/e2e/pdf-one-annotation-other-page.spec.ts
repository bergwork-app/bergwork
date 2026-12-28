// One drawn object dragged to another page, alone: freshly drawn, or a pasted copy. It must arrive once, leave its old page,
// come back by Undo, and touch nothing that lies on the other page. The random runs of 2026-12-24 found the file locked
// after it ("Editing and export paused"): the change carried the object's place in the list of its old page.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openPdfTools, openToolbarPopover, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 1100 } });
test.describe.configure({ timeout: 150_000 });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

type Point = { x: number; y: number };
const GUARD = [420, 60, 520, 120];
const WORD = 'Eingang';

async function twoPages() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 420]).drawText('First page', { x: 40, y: 380, size: 14, font });
  const second = doc.addPage([612, 420]);
  second.drawText('Second page', { x: 40, y: 380, size: 14, font });
  // What lies on the other page already: it must stay exactly as it is.
  second.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Square', F: 4, P: second.ref, Rect: GUARD, C: [1, 0, 0] })));
  const file = test.info().outputPath('two-pages.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

const surface = (page: Page, index: number) => page.locator('.oo-pdf-sheet').nth(index).locator('.oo-pdf-page-surface');
async function at(page: Page, index: number, fx: number, fy: number): Promise<Point> {
  const box = (await surface(page, index).boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}
async function settle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await waitIdle(page, 60_000);
  await page.waitForTimeout(500);
}
async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await settle(page);
}

const MARKUP_ONLY = ['Text box', 'Stamp', 'Line', 'Distance'];
const FROM: [number, number] = [0.25, 0.35], TO: [number, number] = [0.45, 0.55];
async function drawn(page: Page, tool: string) {
  const choice = MARKUP_ONLY.includes(tool)
    ? (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: tool, exact: true }).click() : selectPdfTool(page, tool);
  await choice;
  if (['Comment', 'Text', 'Stamp'].includes(tool)) {
    const place = await at(page, 0, ...FROM);
    await page.mouse.move(place.x, place.y, { steps: 3 });
    await page.mouse.click(place.x, place.y);
  } else if (tool === 'Distance') {
    for (const spot of [FROM, TO]) { const place = await at(page, 0, ...spot); await page.mouse.move(place.x, place.y, { steps: 3 }); await page.mouse.click(place.x, place.y); }
  } else await drag(page, await at(page, 0, ...FROM), await at(page, 0, ...TO));
  if (['Comment', 'Text', 'Text box'].includes(tool)) {
    await page.waitForTimeout(400);
    await page.keyboard.type(WORD);
    await page.keyboard.press('Escape');
  }
  await settle(page);
}

type Kind = { tool: string; type: string; inFile: string[]; grab: [number, number]; words?: boolean };
const KINDS: Record<string, Kind> = {
  rectangle: { tool: 'Rect', type: 'rect', inFile: ['Square'], grab: [0.25, 0] },
  // pdftotext reads the letters of an annotation too: they went along.
  'rectangle with text': { tool: 'Rect', type: 'rect', inFile: ['Square', 'page text'], grab: [0.25, 0], words: true },
  ellipse: { tool: 'Ellipse', type: 'ellipse', inFile: ['Circle'], grab: [0.147, 0.147] },
  arrow: { tool: 'Arrow', type: 'arrow', inFile: ['Line'], grab: [0.5, 0.5] },
  drawing: { tool: 'Draw', type: 'draw', inFile: ['Ink'], grab: [0.5, 0.5] },
  comment: { tool: 'Comment', type: 'comment', inFile: ['Text'], grab: [0.5, 0.5] },
  'text on the page': { tool: 'Text', type: 'text', inFile: ['page text'], grab: [0.5, 0.5] },
  'text box': { tool: 'Text box', type: 'text', inFile: ['FreeText', 'page text'], grab: [0.5, 0.5] },
};

const own = (page: Page, kind: Kind, index = 0): Locator => page.locator('.oo-pdf-sheet').nth(index).locator(`.oo-pdf-object.type-${kind.type}`);
async function grabPoint(object: Locator, kind: Kind): Promise<Point> {
  const box = (await object.boundingBox())!;
  return { x: box.x + box.width * kind.grab[0], y: box.y + box.height * kind.grab[1] };
}
const status = (page: Page) => page.evaluate(() => { const s = (window as any).__fernworkPdfSession; return `${s?.status}${s?.error ? `: ${s.error}` : ''}`; });

/** The saved file: per page the subtypes of its annotations and "page text" for each time the word shows on it; the other page's own square. */
async function saved(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const file = test.info().outputPath(`${name}.pdf`);
  writeFileSync(file, bytes);
  const words = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }).split('\f');
  const doc = await PDFDocument.load(bytes);
  let guard = 'gone';
  const pages = doc.getPages().map((sheet, index) => [
    ...(sheet.node.Annots()?.asArray() || []).map(ref => doc.context.lookup(ref, PDFDict)).filter(dict => {
      const rect = dict.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
      const isGuard = index === 1 && rect.every((value, side) => Math.abs(value - GUARD[side]) < 0.01);
      if (isGuard) guard = 'there';
      return !isGuard && !dict.has(PDFName.of('Parent'));
    }).map(dict => dict.lookup(PDFName.of('Subtype'), PDFName).decodeText()),
    ...Array(words[index].split(WORD).length - 1).fill('page text'),
  ].sort());
  return { pages, guard };
}

for (const [name, kind] of Object.entries(KINDS)) {
  for (const copied of [false, true]) {
    test(`${name}${copied ? ', a pasted copy' : ''}: to the next page, Undo, Redo, back, saved`, async ({ page }) => {
      await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
      await openPdfTools(page, 'document');
      await uploadPdf(page, await twoPages());
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
      await drawn(page, kind.tool);
      if (kind.words) {
        const box = (await own(page, kind).boundingBox())!;
        await selectPdfTool(page, 'Select');
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await page.getByRole('textbox', { name: 'Text in the shape' }).waitFor();
        await page.keyboard.type(WORD);
        await page.keyboard.press('Escape');
        await settle(page);
      }
      await selectPdfTool(page, 'Select');
      const one = kind.inFile, stay = copied ? one : [], both = [...stay, ...one].sort();
      if (!(await own(page, kind).first().getAttribute('class'))!.includes('is-selected')) {
        const point = await grabPoint(own(page, kind).first(), kind);
        await page.mouse.click(point.x, point.y);
      }
      await expect(own(page, kind).first()).toHaveClass(/is-selected/);
      if (copied) {
        await own(page, kind).first().focus();
        await page.keyboard.press('Control+c');
        await page.keyboard.press('Control+v');
        await expect(own(page, kind)).toHaveCount(2);
        await settle(page);
      }
      await page.waitForTimeout(600);
      const moved = page.locator(`.oo-pdf-sheet .oo-pdf-object.type-${kind.type}.is-selected`);
      await expect(moved).toHaveCount(1);
      await drag(page, await grabPoint(moved, kind), await at(page, 1, 0.4, 0.5));
      expect(await status(page)).toBe('open');
      await expect(own(page, kind, 1).and(page.locator('.is-selected'))).toHaveCount(1);
      expect(await saved(page, 'moved')).toEqual({ pages: [stay, one], guard: 'there' });

      await page.keyboard.press('Control+z');
      await settle(page);
      expect(await status(page)).toBe('open');
      expect(await saved(page, 'undone')).toEqual({ pages: [both, []], guard: 'there' });
      await page.keyboard.press('Control+y');
      await settle(page);
      expect(await saved(page, 'redone')).toEqual({ pages: [stay, one], guard: 'there' });

      const again = own(page, kind, 1).last();
      const point = await grabPoint(again, kind);
      if (!(await again.getAttribute('class'))!.includes('is-selected')) await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(600);
      await drag(page, await grabPoint(again, kind), await at(page, 0, 0.6, 0.6));
      expect(await status(page)).toBe('open');
      expect(await saved(page, 'back')).toEqual({ pages: [both, []], guard: 'there' });
    });
  }
}

// The two steps the random runs were cut down to (Umbau, seed 150612117): no pause between writing and dragging.
test('an ellipse dragged to the next page right after its text was typed arrives with the text, the file stays open', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, await twoPages());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const kind = KINDS.ellipse;
  await selectPdfTool(page, 'Ellipse');
  const [from, to] = [await at(page, 0, ...FROM), await at(page, 0, ...TO)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await page.mouse.dblclick((from.x + to.x) / 2, (from.y + to.y) / 2);
  await page.getByRole('textbox', { name: 'Text in the shape' }).waitFor();
  await page.keyboard.type(WORD);
  const beside = await at(page, 0, 0.8, 0.8), target = await at(page, 1, 0.4, 0.5);
  await page.mouse.click(beside.x, beside.y);
  const start = await grabPoint(own(page, kind).first(), kind);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();
  await settle(page);
  expect(await status(page)).toBe('open');
  await expect(own(page, kind, 1)).toHaveCount(1);
  expect(await saved(page, 'quick')).toEqual({ pages: [[], ['Circle', 'page text']], guard: 'there' });
});

// Drawn anew by a Redo it can have another object number: a step undone before it was drawn had used some up. The move then
// named the old one, the Redo failed in the middle and the file was locked (random runs of 2026-12-25).
for (const name of ['rectangle', 'comment']) {
  test(`${name} on the next page: everything undone and redone after a discarded step, then dragged back`, async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await openPdfTools(page, 'document');
    await uploadPdf(page, await twoPages());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const depth = () => page.locator('.oo-pdf-shell').getAttribute('data-history-depth').then(Number);
    const kind = KINDS[name];
    const toNextPage = async (one: Kind, target: [number, number]) => {
      await selectPdfTool(page, 'Select');
      const object = own(page, one).first();
      if (!(await object.getAttribute('class'))!.includes('is-selected')) {
        const point = await grabPoint(object, one);
        await page.mouse.click(point.x, point.y);
      }
      await page.waitForTimeout(600);
      await drag(page, await grabPoint(object, one), await at(page, 1, ...target));
    };
    // Its Undo puts the whole document back.
    await drawn(page, 'Ellipse');
    await toNextPage(KINDS.ellipse, [0.2, 0.8]);
    await drawn(page, 'Arrow');
    const kept = (await depth()) - 1;
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(await depth()).toBe(kept);
    await drawn(page, kind.tool);
    await toNextPage(kind, [0.4, 0.5]);
    const done = { pages: [[], ['Circle', ...kind.inFile].sort()], guard: 'there' };
    expect(await saved(page, 'moved')).toEqual(done);

    const steps = await depth();
    for (let left = steps - 1; left >= 0; left -= 1) {
      await page.keyboard.press('Control+z');
      await settle(page);
      expect(await depth(), 'Undo takes one step back').toBe(left);
    }
    expect(await saved(page, 'all-undone')).toEqual({ pages: [[], []], guard: 'there' });
    for (let now = 1; now <= steps; now += 1) {
      // The button: a comment that Redo brings back opens its empty field, which takes the next Ctrl+Y for itself.
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await settle(page);
      expect(await status(page)).toBe('open');
      expect(await depth(), 'Redo makes one step again').toBe(now);
    }
    expect(await saved(page, 'all-redone')).toEqual(done);

    // The page's own square lies there as well.
    const again = own(page, kind, 1).last();
    const point = await grabPoint(again, kind);
    if (!(await again.getAttribute('class'))!.includes('is-selected')) await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(600);
    await drag(page, await grabPoint(again, kind), await at(page, 0, 0.6, 0.6));
    expect(await status(page)).toBe('open');
    expect(await saved(page, 'dragged-back')).toEqual({ pages: [kind.inFile, ['Circle']], guard: 'there' });
  });
}

// Stamps and measurements belong to their page: pulled over its edge they stay on it, whole. A line of Markup goes along.
for (const [tool, subtype, goes] of [['Stamp', 'Stamp', false], ['Line', 'Line', true], ['Distance', 'Line', false]] as const) {
  test(`${tool} pulled to the next page ${goes ? 'goes there' : 'stays on its own'}, the file stays open`, async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await openPdfTools(page, 'document');
    await uploadPdf(page, await twoPages());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await drawn(page, tool);
    expect(await saved(page, 'drawn')).toEqual({ pages: [[subtype], []], guard: 'there' });
    await selectPdfTool(page, 'Select');
    const middle: [number, number] = tool === 'Stamp' ? FROM : [(FROM[0] + TO[0]) / 2, (FROM[1] + TO[1]) / 2];
    const place = await at(page, 0, ...middle);
    await page.mouse.click(place.x, place.y);
    await page.waitForTimeout(600);
    await drag(page, place, await at(page, 1, 0.4, 0.5));
    expect(await status(page)).toBe('open');
    expect(await saved(page, 'pulled')).toEqual({ pages: goes ? [[], [subtype]] : [[subtype], []], guard: 'there' });
  });
}
