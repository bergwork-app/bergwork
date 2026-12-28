// PDF-D1 (Florian, 2026-12-18): a text frame dragged narrower wraps its text and grows downwards with it, instead of the lines
// running out of it at the bottom. One step: Undo gives width and height back. Wider again, it does not get lower.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1300, height: 1000 } });
test.setTimeout(150_000);

const TEXT = 'High school diploma or equivalent required for all positions';
const PAGE = { width: 595, height: 500 };
const surface = (page: Page) => page.locator('.oo-pdf-page-surface').first();
const scaleOf = async (page: Page) => (await surface(page).boundingBox())!.width / PAGE.width;
const depth = (page: Page) => page.locator('.oo-pdf-shell').getAttribute('data-history-depth').then(Number);

async function open(page: Page, withLine: boolean) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
  });
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([PAGE.width, PAGE.height]);
  if (withLine) sheet.drawText(TEXT, { x: 80, y: 400, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
  const file = test.info().outputPath('frame.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}
async function settle(page: Page) { await waitIdle(page, 30_000); await page.waitForTimeout(500); }

/** Where the letters are on the page, in screen points; frames and handles are not in the picture. */
async function ink(page: Page) {
  const clip = (await surface(page).boundingBox())!;
  const png = decodePng(await page.screenshot({ clip, animations: 'disabled', caret: 'hide',
    style: '.oo-pdf-textbox, .oo-pdf-object, .oo-pdf-native-object, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, .oo-pdf-resize { opacity: 0 !important; }' }));
  const xs: number[] = [], ys: number[] = [];
  for (let y = 4; y < png.height - 4; y += 1) for (let x = 4; x < png.width - 4; x += 1) {
    const at = (y * png.width + x) * 4;
    if (png.rgba[at] + png.rgba[at + 1] + png.rgba[at + 2] < 330) { xs.push(x); ys.push(y); }
  }
  return { left: clip.x + Math.min(...xs), top: clip.y + Math.min(...ys), right: clip.x + Math.max(...xs), bottom: clip.y + Math.max(...ys) };
}
const inside = async (page: Page, frame: Locator, what: string) => expect.poll(async () => {
  const box = (await frame.boundingBox())!, letters = await ink(page);
  return letters.left >= box.x - 3 && letters.top >= box.y - 3 && letters.right <= box.x + box.width + 3 &&
    letters.bottom <= box.y + box.height + 3 ? 'inside' : JSON.stringify({ box, letters });
}, { timeout: 15_000, message: `${what}: all letters are in the frame` }).toBe('inside');

async function dragRightEdge(page: Page, frame: Locator, points: number) {
  const handle = (await frame.locator('.oo-pdf-resize.se').boundingBox())!, scale = await scaleOf(page);
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + points * scale, from.y, { steps: 14 });
  await page.mouse.up();
  await settle(page);
}
async function savedText(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const file = test.info().outputPath(`${name}.pdf`);
  writeFileSync(file, bytes);
  return execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ').trim();
}

const KINDS: Record<string, (page: Page) => Promise<Locator>> = {
  'a line of the file': async page => {
    await open(page, true);
    await selectPdfTool(page, 'Select');
    const line = page.locator('.oo-pdf-textbox[data-source-id]').first();
    await line.click();
    return line;
  },
  'a new text': async page => {
    await open(page, false);
    return written(page);
  },
  'a new text on a drawn shape': async page => {
    await open(page, false);
    const box = (await surface(page).boundingBox())!, scale = await scaleOf(page);
    await selectPdfTool(page, 'Rect');
    await page.mouse.move(box.x + 60 * scale, box.y + 60 * scale);
    await page.mouse.down();
    await page.mouse.move(box.x + 560 * scale, box.y + 420 * scale, { steps: 8 });
    await page.mouse.up();
    await settle(page);
    return written(page);
  },
};
async function written(page: Page) {
  const box = (await surface(page).boundingBox())!, scale = await scaleOf(page);
  await selectPdfTool(page, 'Text');
  await page.mouse.click(box.x + 80 * scale, box.y + 110 * scale);
  await page.keyboard.type(TEXT);
  await page.keyboard.press('Escape');
  await settle(page);
  await selectPdfTool(page, 'Select');
  const text = page.locator('.oo-pdf-object.type-text').last();
  if (!(await text.getAttribute('class'))!.includes('is-selected')) await text.click();
  return text;
}

for (const [name, make] of Object.entries(KINDS)) {
  test(`${name} dragged narrower grows with its lines; Undo, Redo, wider again, saved`, async ({ page }) => {
    const onShape = name.endsWith('shape');
    const frame = await make(page);
    await expect(frame).toHaveClass(/is-selected/);
    await page.waitForTimeout(600);
    const start = (await frame.boundingBox())!, scale = await scaleOf(page), steps = await depth(page);
    const same = (box: typeof start, wanted: typeof start, what: string) => {
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(box[side] - wanted[side]), `${what}, ${side}: ${box[side]} is ${wanted[side]}`).toBeLessThan(2);
    };
    await dragRightEdge(page, frame, 130 - start.width / scale);
    const narrow = (await frame.boundingBox())!;
    expect(Math.abs(narrow.width - 130 * scale), 'as wide as it was dragged').toBeLessThan(3);
    expect(Math.abs(narrow.y - start.y), 'its top stays').toBeLessThan(2);
    expect(narrow.height).toBeGreaterThan(start.height * 1.8);
    if (!onShape) await inside(page, frame, 'narrower');
    expect(await depth(page), 'one step').toBe(steps + 1);
    expect(await savedText(page, 'narrow'), 'every letter is in the file').toBe(TEXT);

    await page.keyboard.press('Control+z');
    await settle(page);
    same((await frame.boundingBox())!, start, 'Undo');
    await page.keyboard.press('Control+y');
    await settle(page);
    same((await frame.boundingBox())!, narrow, 'Redo');
    if (!onShape) await inside(page, frame, 'Redo');

    if (!(await frame.getAttribute('class'))!.includes('is-selected')) await frame.click();
    await page.waitForTimeout(600);
    await dragRightEdge(page, frame, 120);
    const wider = (await frame.boundingBox())!;
    expect(Math.abs(wider.width - 250 * scale)).toBeLessThan(4);
    expect(Math.abs(wider.height - narrow.height), 'wider again it is as high as before').toBeLessThan(2);
    expect(await savedText(page, 'wider')).toBe(TEXT);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  });
}

test('at the bottom of the page it grows to the edge, its handles stay in reach', async ({ page }) => {
  await open(page, false);
  const box = (await surface(page).boundingBox())!, scale = await scaleOf(page);
  await selectPdfTool(page, 'Text');
  await page.mouse.click(box.x + 80 * scale, box.y + 455 * scale);
  await page.keyboard.type(TEXT);
  await page.keyboard.press('Escape');
  await settle(page);
  await selectPdfTool(page, 'Select');
  const text = page.locator('.oo-pdf-object.type-text').last();
  if (!(await text.getAttribute('class'))!.includes('is-selected')) await text.click();
  await page.waitForTimeout(600);
  await dragRightEdge(page, text, 110 - (await text.boundingBox())!.width / scale);
  const grown = (await text.boundingBox())!;
  expect(Math.abs(grown.y + grown.height - box.y - box.height), 'down to the edge of the page').toBeLessThan(3);
  // Below the edge no program shows the last lines. The corner can still be dragged: wide again they are all back.
  await dragRightEdge(page, text, 390);
  expect(Math.abs((await text.boundingBox())!.width - 500 * scale)).toBeLessThan(4);
  expect(await savedText(page, 'edge')).toBe(TEXT);
});

for (const [name, second] of [['a line of the file', false], ['a line of the file', true], ['a new text', false], ['a new text', true]] as const) {
  test(`${name}${second ? ', narrowed a second time' : ''}: let go, the frame has its height at once and its grips do not jump`, async ({ page }) => {
    const frame = await KINDS[name](page);
    await expect(frame).toHaveClass(/is-selected/);
    await page.waitForTimeout(600);
    const scale = await scaleOf(page);
    // From the second time on a frame takes another way (live-source-coalescer.js).
    if (second) {
      await dragRightEdge(page, frame, 260 - (await frame.boundingBox())!.width / scale);
      await page.waitForTimeout(600);
    }
    const handle = (await frame.locator('.oo-pdf-resize.se').boundingBox())!;
    const width = (await frame.boundingBox())!.width / scale;
    const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + (130 - width) * scale, from.y, { steps: 14 });
    await page.evaluate(() => {
      const seen: number[] = (window as any).__bottoms = [];
      addEventListener('pointerup', () => {
        const until = performance.now() + 4000;
        const look = () => {
          const node = document.querySelector('.oo-pdf-textbox.is-selected, .oo-pdf-object.type-text.is-selected');
          if (node) seen.push(node.getBoundingClientRect().bottom);
          if (performance.now() < until) requestAnimationFrame(look);
        };
        requestAnimationFrame(() => requestAnimationFrame(look));
      }, { capture: true, once: true });
    });
    await page.mouse.up();
    await page.waitForTimeout(4300);
    const bottoms: number[] = await page.evaluate(() => (window as any).__bottoms);
    expect(bottoms.length).toBeGreaterThan(10);
    const span = Math.max(...bottoms) - Math.min(...bottoms);
    console.log(`TEMPO ${name}${second ? ' (zweites Mal)' : ''}: lower edge moves ${span.toFixed(1)} px after letting go, ${bottoms.length} pictures`);
    expect(span, 'the lower edge stays where it is after letting go').toBeLessThan(4);
    expect(bottoms.at(-1)! - from.y, 'and it did grow').toBeGreaterThan(20);
  });
}
