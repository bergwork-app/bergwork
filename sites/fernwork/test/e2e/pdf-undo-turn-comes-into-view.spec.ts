// Undo and Redo of a page turn show the page they turn. After scrolling on, Ctrl+Z turned page 1 back unseen: the view stayed on the page
// looked at, while the Undo of a text or a page insertion goes to its place (click test 2026-12-26).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1280, height: 860 } });

/** Of a page: how much of the window's height it covers, and whether it lies on its side. */
const sheet = (page: Page, index: number) => page.evaluate(at => {
  const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect(), box = document.querySelector(`.oo-pdf-sheet[data-page-index="${at}"]`)!.getBoundingClientRect();
  return { seen: Math.max(0, Math.min(view.bottom, box.bottom) - Math.max(view.top, box.top)) / view.height, lies: box.width > box.height };
}, index);

test('Undo and Redo of a page turn go to the page, wherever the view was scrolled to', async ({ page }, info) => {
  const recorder = await recordToasts(page), pdf = await PDFDocument.create(), file = info.outputPath('four-pages.pdf');
  for (let number = 1; number <= 4; number += 1) pdf.addPage([595, 842]).drawText(`Page ${number}`, { x: 60, y: 760, size: 24 });
  writeFileSync(file, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, file);
  await page.getByRole('button', { name: 'Rotate page right', exact: true }).first().click();
  await expect.poll(async () => (await sheet(page, 0)).lies).toBe(true);
  await waitIdle(page);
  const scrollOn = async () => {
    await page.mouse.move(640, 500);
    await expect.poll(async () => { await page.mouse.wheel(0, 500); return (await sheet(page, 3)).seen; }, { timeout: 20_000 }).toBeGreaterThan(0.5);
    expect((await sheet(page, 0)).seen).toBe(0);
  };
  for (const [keys, lies] of [['Control+z', false], ['Control+Shift+z', true]] as const) {
    await scrollOn();
    await page.keyboard.press(keys);
    await expect.poll(async () => (await sheet(page, 0)).lies).toBe(lies);
    await expect.poll(async () => (await sheet(page, 0)).seen, { message: `${keys} shows the page it turned` }).toBeGreaterThan(0.4);
    await waitIdle(page);
    await page.waitForTimeout(3000); // whatever still holds an older view lets go
    expect((await sheet(page, 0)).seen, `${keys}: the page stays in view`).toBeGreaterThan(0.4);
  }
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
