// interne Notiz page-lost-after-window-or-turn: after a change of the window, or of a page's turn, a sensible part of the
// page is in sight. The user's own push and zoom stay as they are.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { rotatePage } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(120_000);

async function threePages(file: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= 3; index += 1) pdf.addPage([595, 842]).drawText(`Seite ${index}`, { x: 60, y: 760, size: 18, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

/** How much of the free area (or of the page, where it is smaller) shows a page, and what lies in its middle. */
const sight = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('.oo-pdf-viewport')!, area = view.getBoundingClientRect();
  let best = { share: 0, page: -1 };
  for (const sheet of document.querySelectorAll('.oo-pdf-sheet[data-page-index]')) {
    const box = sheet.getBoundingClientRect();
    const w = Math.min(box.right, area.left + view.clientWidth) - Math.max(box.left, area.left), h = Math.min(box.bottom, area.bottom) - Math.max(box.top, area.top);
    if (w <= 0 || h <= 0) continue;
    const share = Math.min(w / Math.min(box.width, view.clientWidth), h / Math.min(box.height, view.clientHeight));
    if (share > best.share) best = { share, page: Number(sheet.getAttribute('data-page-index')) };
  }
  return best;
});
const scroll = (page: Page) => page.locator('.oo-pdf-viewport').evaluate(node => [Math.round(node.scrollLeft), Math.round(node.scrollTop)]);

test('the page stays in sight while the window gets narrow and wide again', async ({ page }, info) => {
  const file = info.outputPath('three.pdf');
  await threePages(file);
  await openEveryday(page, file);
  expect((await sight(page)).share).toBeGreaterThan(0.6);
  for (const [width, height] of [[412, 786], [1400, 1200], [900, 1200], [900, 700], [1400, 1200], [620, 500]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(700);
    const now = await sight(page);
    expect(now.share, `${width} × ${height}`).toBeGreaterThan(0.5);
    expect(now.page, `${width} × ${height}: the same page`).toBe(0);
  }
});

test('on the desktop a page pushed aside and a zoom of one\'s own stay, a change of the window brings the page back', async ({ page }, info) => {
  const file = info.outputPath('three.pdf');
  await threePages(file);
  await openEveryday(page, file);
  const view = page.locator('.oo-pdf-viewport');
  await page.mouse.move(700, 600);
  // Pushed almost out to the right with the wheel.
  for (let step = 0; step < 12; step += 1) { await page.mouse.wheel(-75, 0); await page.waitForTimeout(30); }
  await page.waitForTimeout(300);
  const pushed = await scroll(page);
  expect((await sight(page)).share, 'pushed aside').toBeLessThan(0.3);
  await page.waitForTimeout(2_500);
  expect(await scroll(page), 'nothing brings it back by itself').toEqual(pushed);
  await page.setViewportSize({ width: 1300, height: 1100 });
  await expect.poll(async () => (await sight(page)).share, { message: 'the window changed: back in sight' }).toBeGreaterThan(0.3);

  // Zoomed in at a corner of the page: the zoom and the place stay.
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await page.mouse.move(Math.max(300, sheet.x + 40), Math.max(200, sheet.y + 40));
  await page.keyboard.down('Control');
  for (let step = 0; step < 4; step += 1) { await page.mouse.wheel(0, -120); await page.waitForTimeout(60); }
  await page.keyboard.up('Control');
  await page.waitForTimeout(900);
  const zoomed = await scroll(page), level = await page.locator('.oo-pdf-zoom-level').first().textContent();
  await page.waitForTimeout(2_500);
  expect(await scroll(page)).toEqual(zoomed);
  expect(await page.locator('.oo-pdf-zoom-level').first().textContent()).toBe(level);
  expect(await view.evaluate(node => node.scrollLeft > 0)).toBe(true);
});

test.describe('on a phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  // The view from before a turn was dropped after two frames; a busy phone had not drawn the turned page by then
  // (pdf-touch-drag-regression "touch-resizes rotated image …", now and then red since 21 December).
  for (const slow of [1, 8]) {
    test(`a page turned four times stays in sight${slow > 1 ? ', on a slow phone' : ''}`, async ({ page }, info) => {
      const file = info.outputPath('three.pdf');
      await threePages(file);
      await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
      await page.goto('/tools/pdf-tools#document');
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      await settle(page);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
      for (let turn = 1; turn <= 4; turn += 1) {
        const before = await page.locator('.oo-pdf-sheet').first().evaluate(node => node.clientWidth > node.clientHeight);
        await rotatePage(page, 'right');
        await expect.poll(() => page.locator('.oo-pdf-sheet').first().evaluate(node => node.clientWidth > node.clientHeight), { timeout: 30_000 }).toBe(!before);
        await page.waitForTimeout(1_200);
        const now = await sight(page);
        expect(now.share, `turn ${turn}`).toBeGreaterThan(0.3);
        expect(now.page, `turn ${turn}: the same page`).toBe(0);
      }
    });
  }

  // The red runs of pdf-touch-drag-regression "touch-resizes rotated image …": a page shown whole before the turn had the
  // right zoom after it and lay half a window aside (221, 612 instead of 26, 211). Here the zoom is made to land there.
  test('a page shown whole is whole and in the middle after a turn, also when the zoom lands beside it', async ({ page }, info) => {
    const file = info.outputPath('wide.pdf');
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 480]).drawText('Quer', { x: 60, y: 400, size: 18, font: await pdf.embedFont(StandardFonts.Helvetica) });
    writeFileSync(file, await pdf.save({ useObjectStreams: false }));
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await page.goto('/tools/pdf-tools#document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await settle(page);
    await page.evaluate(() => {
      const view = document.querySelector('.oo-pdf-viewport')!, zoom = () => document.querySelector('.oo-pdf-zoom-level')!.textContent;
      const sheet = () => (document.querySelector('.oo-pdf-sheet') as HTMLElement).offsetHeight;
      const start = zoom();
      let tall = 0;
      const look = () => {
        // The turned page in its new zoom for the first time: aside, as in the red runs.
        if (zoom() !== start && sheet() > 400 && sheet() !== tall) { tall = sheet(); view.scrollLeft -= 195; view.scrollTop -= 401; (window as any).__aside = true; return; }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await rotatePage(page, 'right');
    await expect.poll(() => page.evaluate(() => (window as any).__aside === true), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(1_000);
    const place = await page.evaluate(() => {
      const area = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect(), box = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
      return { left: box.left - area.left, right: area.right - box.right, top: box.top - area.top, bottom: area.bottom - box.bottom };
    });
    expect(Math.abs(place.left - place.right), 'in the middle across').toBeLessThan(12);
    expect(Math.min(place.top, place.bottom), 'whole').toBeGreaterThanOrEqual(0);
  });
});
