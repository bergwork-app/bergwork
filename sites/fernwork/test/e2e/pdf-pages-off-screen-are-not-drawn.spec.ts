// The pages kept ready above and below the window cost ~160 ms with every key typed into the page on screen, and Save waited
// for it (2026-12-23): the browser drew each of their pictures anew. Off the screen they stay ready but hidden; a page that
// comes into the window is there at once, never an empty sheet.
import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { openPdfTools, uploadPdf } from './util';

const FIXTURE = fileURLToPath(new URL('../fixtures/big.pdf', import.meta.url)); // many pages
/** The page pictures that are ready: whether each touches the window, and whether it is drawn. */
const pictures = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLCanvasElement>('.oo-pdf-page-canvas')].map(canvas => {
    const box = canvas.getBoundingClientRect();
    return { inView: box.bottom > view.top && box.top < view.bottom, far: box.top > view.bottom + view.height || box.bottom < view.top - view.height,
      drawn: getComputedStyle(canvas).visibility === 'visible' };
  });
});

test('pages far off the screen are not drawn, and are back when they come into the window', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, FIXTURE);
  await expect.poll(async () => (await pictures(page)).filter(item => item.far).length, { timeout: 30_000,
    message: 'pages are kept ready off the screen' }).toBeGreaterThan(0);
  await expect.poll(async () => (await pictures(page)).filter(item => item.far && item.drawn).length).toBe(0);
  for (const step of [900, 2_000, 300, 0]) {
    await page.evaluate(async top => {
      document.querySelector('.oo-pdf-viewport')!.scrollTop = top;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, step);
    const now = await pictures(page);
    expect(now.filter(item => item.inView && !item.drawn), `two frames after scrolling to ${step}`).toEqual([]);
  }
});
