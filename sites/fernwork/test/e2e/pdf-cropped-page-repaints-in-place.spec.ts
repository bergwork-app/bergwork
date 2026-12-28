// A page cut to a part of its sheet (a CropBox that does not begin at 0/0, as scans and cropped plans have): after a change
// the page is painted again where the change is. It was painted again beside it, off by the cut margin: only a quarter of a new
// ellipse was on the screen, the file was right (random runs of 2026-12-25, a scan; one step).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1200, height: 900 } });
test.setTimeout(120_000);

const PAGE = { width: 540, height: 380 }, MARGIN = { left: 80, bottom: 60 };

async function open(page: Page) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([700, 500]);
  sheet.setCropBox(MARGIN.left, MARGIN.bottom, PAGE.width, PAGE.height);
  // On the visible page: 60 from the left, 40 from the top, 100 x 50.
  sheet.drawRectangle({ x: MARGIN.left + 60, y: MARGIN.bottom + PAGE.height - 90, width: 100, height: 50, color: rgb(1, 0, 0) });
  const file = test.info().outputPath('cropped.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}

const surface = (page: Page) => page.locator('.oo-pdf-page-surface').first();
const scaleOf = async (page: Page) => (await surface(page).boundingBox())!.width / PAGE.width;
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const box = (await surface(page).boundingBox())!, scale = await scaleOf(page);
  await page.keyboard.down('Alt'); // no snapping
  await page.mouse.move(box.x + from[0] * scale, box.y + from[1] * scale);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0] * scale, box.y + to[1] * scale, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await waitIdle(page, 30_000);
}
/** Where the page itself shows the colour, without frames and handles: left, top, right, bottom in points of the visible page. */
async function painted(page: Page, colour: 'red' | 'dark') {
  const clip = (await surface(page).boundingBox())!, scale = await scaleOf(page);
  const png = decodePng(await page.screenshot({ clip, animations: 'disabled', caret: 'hide',
    style: '.oo-pdf-textbox, .oo-pdf-object, .oo-pdf-native-object, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, .oo-pdf-resize { opacity: 0 !important; }' }));
  const xs: number[] = [], ys: number[] = [];
  // The edge of the page itself is not part of the picture.
  for (let y = 4; y < png.height - 4; y += 1) for (let x = 4; x < png.width - 4; x += 1) {
    const at = (y * png.width + x) * 4, [r, g, b] = [png.rgba[at], png.rgba[at + 1], png.rgba[at + 2]];
    if (colour === 'red' ? r > 200 && g < 90 && b < 90 : r < 110 && g < 110 && b < 110) { xs.push(x); ys.push(y); }
  }
  return xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1].map(value => value / scale) : [];
}
const shows = (page: Page, colour: 'red' | 'dark', wanted: number[], what: string) => expect.poll(async () => {
  const box = await painted(page, colour);
  return box.length === 4 && box.every((value, side) => Math.abs(value - wanted[side]) <= 3) ? 'as wanted' : box.map(Math.round).join(' ');
}, { timeout: 15_000, message: `${what}: ${wanted.join(' ')}` }).toBe('as wanted');

test('a new ellipse and one moved on are whole on the screen', async ({ page }) => {
  await open(page);
  await selectPdfTool(page, 'Ellipse');
  await drag(page, [200, 150], [320, 210]);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  await shows(page, 'dark', [200, 150, 320, 210], 'drawn');
  // Taken at the left end of its line.
  await drag(page, [200, 180], [300, 260]);
  await page.keyboard.press('Escape');
  await shows(page, 'dark', [300, 230, 420, 290], 'moved');
  await page.keyboard.press('Control+z');
  await shows(page, 'dark', [200, 150, 320, 210], 'Undo');
});

test('a filled rectangle of the page moved twice leaves nothing at its old places', async ({ page }) => {
  await open(page);
  await shows(page, 'red', [60, 40, 160, 90], 'opened');
  await selectPdfTool(page, 'Select');
  await drag(page, [110, 65], [260, 165]);
  await page.keyboard.press('Escape');
  await shows(page, 'red', [210, 140, 310, 190], 'moved once');
  await drag(page, [260, 165], [400, 285]);
  await page.keyboard.press('Escape');
  await shows(page, 'red', [350, 260, 450, 310], 'moved twice');
  await page.keyboard.press('Control+z');
  await shows(page, 'red', [210, 140, 310, 190], 'Undo');
});
