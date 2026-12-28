import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, rotatePage, selectAllObjects, uploadPdf } from './util';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { gateNextCommit } from './support/everyday';

// Undo with nothing selected shows what it changed and selects that at most. It compared places on the screen: when the
// view moved meanwhile (the page turned back, a scroll), everything had "changed" and the first object of the document was
// selected, a logo on page 1 after an Undo on page 2 (a user's round on the live site, 2026-12-24). Delete would have
// taken the logo.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.setTimeout(180_000);

const sheet = (page: Page, number: number) => page.locator(`.oo-pdf-sheet[data-page-index="${number - 1}"]`);
const line = (page: Page) => sheet(page, 3).locator('.oo-pdf-textbox[data-source-text="Line two on page 3"]');

async function openReport(page: Page, info: TestInfo) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 4; number += 1) {
    const at = doc.addPage([595, 842]);
    at.drawRectangle({ x: 60, y: 730, width: 90, height: 60, color: rgb(0.2, 0.3, 0.7) });
    ['one', 'two', 'three'].forEach((word, index) => at.drawText(`Line ${word} on page ${number}`, { x: 60, y: 640 - index * 60, size: 16, font }));
  }
  const file = info.outputPath('report.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  await sheet(page, 3).scrollIntoViewIfNeeded();
  await expect(line(page)).toBeVisible({ timeout: 30_000 });
  await idle(page);
}
async function idle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await waitIdle(page, 60_000);
  await page.waitForTimeout(800);
}
async function moveLine(page: Page) {
  const box = (await line(page).boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(from.x, from.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 25, { steps: 8 });
  await page.mouse.up();
  await idle(page);
}
/** The page of every selected object, and the pages of which something is in view. */
const state = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
  const number = (node: Element | null) => Number(node?.closest('.oo-pdf-sheet')?.getAttribute('data-page-index')) + 1;
  return {
    selected: [...document.querySelectorAll('.oo-pdf-sheet [data-selection-key].is-selected')].map(node => ({
      page: number(node), text: node.getAttribute('data-source-text') || node.getAttribute('data-object-type') || node.className })),
    inView: [...document.querySelectorAll('.oo-pdf-sheet')].filter(node => {
      const box = node.getBoundingClientRect();
      return box.bottom > view.top + 60 && box.top < view.bottom - 60;
    }).map(number),
  };
});

test('a line moved on page 3, the page turned, Undo twice: page 3 stays in view, at most the line is selected', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await openReport(page, info);
  await moveLine(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await rotatePage(page, 'right');
  await idle(page);
  const seen: ({ step: string } & Awaited<ReturnType<typeof state>>)[] = [];
  for (const step of ['the turn', 'the move']) {
    await page.keyboard.press('Control+z');
    await idle(page);
    seen.push({ step, ...await state(page) });
  }
  await page.screenshot({ path: info.outputPath('undone.png') });
  console.log('UNDO', JSON.stringify(seen));
  for (const { step, selected, inView } of seen) {
    expect(selected.filter(each => each.page !== 3), `after undoing ${step} nothing on another page is selected`).toEqual([]);
    expect(inView, `after undoing ${step} page 3 is in view`).toContain(3);
  }
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});

for (const direction of ['z', 'y'] as const) test(`scrolled to page 1 while ${direction === 'z' ? 'Undo' : 'Redo'} still runs: nothing there is selected, the change comes into view`, async ({ page }, info) => {
  await openReport(page, info);
  await moveLine(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  if (direction === 'y') { await page.keyboard.press('Control+z'); await idle(page); await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); }
  expect((await state(page)).selected, 'nothing is selected').toEqual([]);
  const gate = await gateNextCommit(page);
  await page.keyboard.press(`Control+${direction}`);
  await expect.poll(() => gate.held(), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.locator('.oo-pdf-viewport').evaluate(node => { node.scrollTop = 0; });
  await page.waitForTimeout(600);
  await gate.open();
  await idle(page);
  const now = await state(page);
  await page.screenshot({ path: info.outputPath('scrolled.png') });
  console.log('UNDO', JSON.stringify(now));
  expect(now.selected.filter(each => each.page !== 3), 'nothing on another page is selected').toEqual([]);
  expect(now.inView, 'the changed page is in view').toContain(3);
});
