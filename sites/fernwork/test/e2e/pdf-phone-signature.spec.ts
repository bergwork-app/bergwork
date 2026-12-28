// A signature on the small phone, drawn with the finger and carried through to the saved file, upright and sideways
// (interne Notiz phone-compact-rest: nobody had checked more than that one can be placed). Real touches through CDP.
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { selectPdfTool } from './util';

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

type Point = { x: number; y: number };
const touch = (session: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
  session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
async function stroke(session: CDPSession, points: Point[]) {
  await touch(session, 'touchStart', [points[0]]);
  for (const point of points.slice(1)) await touch(session, 'touchMove', [point]);
  await touch(session, 'touchEnd', []);
}

/** Dark pixels of the first page of a file, as another program draws it, above the line of text at the bottom. */
function inkAboveText(file: string) {
  const picture = file.replace(/\.pdf$/u, '');
  execFileSync('pdftoppm', ['-png', '-r', '72', '-singlefile', file, picture]);
  const image = decodePng(readFileSync(`${picture}.png`));
  const ink = { count: 0, left: Infinity, right: 0, top: Infinity, bottom: 0 };
  for (let y = 0; y < 780; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (image.rgba[(y * image.width + x) * 4] > 128) continue;
    ink.count += 1;
    ink.left = Math.min(ink.left, x); ink.right = Math.max(ink.right, x);
    ink.top = Math.min(ink.top, y); ink.bottom = Math.max(ink.bottom, y);
  }
  return ink;
}

async function save(page: Page, file: string) {
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).filter({ visible: true }).first().tap();
  await (await download).saveAs(file);
  return inkAboveText(file);
}

for (const [name, size] of [['upright', { width: 360, height: 526 }], ['sideways', { width: 606, height: 256 }]] as const) {
  test(`a signature drawn on the small phone ${name} is in the saved PDF, where it was put`, async ({ page }, info) => {
    await page.setViewportSize(size);
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]).drawText('Vertrag', { x: 50, y: 24, size: 20, font: await pdf.embedFont(StandardFonts.Helvetica) });
    const source = info.outputPath('contract.pdf');
    writeFileSync(source, await pdf.save());
    await page.addInitScript(() => {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    });
    await page.goto('/tools/pdf-tools#document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(source);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    const session = await page.context().newCDPSession(page);

    await selectPdfTool(page, 'Visual signature');
    await page.screenshot({ path: info.outputPath('1-bar.png') });
    // Reached without knowing that the bar scrolls: "Draw" is inside the window.
    const draw = page.getByRole('button', { name: 'Draw', exact: true }).filter({ visible: true }).last();
    await expect(draw, '"Draw" is seen without scrolling the bar').toBeInViewport({ ratio: 0.9 });
    await draw.tap();
    const dialog = page.getByRole('dialog', { name: 'Draw signature' });
    await expect(dialog).toBeVisible();
    await expect(dialog, 'the whole dialog is in the window').toBeInViewport({ ratio: 0.99 });
    const pad = (await dialog.locator('canvas').boundingBox())!;
    expect(pad.height, 'room to write').toBeGreaterThanOrEqual(84);
    const wave = Array.from({ length: 24 }, (_, i) => ({ x: pad.x + pad.width * (0.15 + 0.7 * i / 23), y: pad.y + pad.height * (0.5 + 0.3 * Math.sin(i * 0.9)) }));
    await stroke(session, wave);
    await page.screenshot({ path: info.outputPath('2-drawn.png') });
    const insert = dialog.getByRole('button', { name: 'Insert', exact: true });
    await expect(insert).toBeInViewport({ ratio: 0.99 });
    await insert.tap();
    await expect(dialog).toHaveCount(0);

    const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const spot = { x: sheet.x + sheet.width * 0.35, y: Math.min(sheet.y + sheet.height * 0.4, view.y + view.height * 0.5) };
    // Room to put it: the middle of the window is page, no bar lies there.
    expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.oo-pdf-page-surface')), spot), 'the page is free where the signature goes').toBe(true);
    await page.screenshot({ path: info.outputPath('2-inserted.png') });
    await page.touchscreen.tap(spot.x, spot.y);
    const signature = page.locator('.oo-pdf-object.type-signature, .oo-pdf-object.type-image').first();
    await expect(signature).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: info.outputPath('3-placed.png') });
    const first = await save(page, info.outputPath('placed.pdf'));
    expect(first.count, 'ink of the signature in the file').toBeGreaterThan(60);

    // Moved with the finger, saved again: it is where it was let go.
    const box = (await signature.boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const zoom = sheet.width / 595;
    await stroke(session, Array.from({ length: 12 }, (_, i) => ({ x: from.x + 40 * i / 11, y: from.y + 24 * i / 11 })));
    await expect.poll(async () => Math.round((await signature.boundingBox())!.x - box.x), { timeout: 15_000 }).toBeGreaterThan(25);
    await page.screenshot({ path: info.outputPath('4-moved.png') });
    const moved = (await signature.boundingBox())!;
    const second = await save(page, info.outputPath('moved.pdf'));
    expect(Math.abs((second.left - first.left) - (moved.x - box.x) / zoom), 'moved across in the file').toBeLessThan(4);
    expect(Math.abs((second.top - first.top) - (moved.y - box.y) / zoom), 'moved down in the file').toBeLessThan(4);
  });
}
