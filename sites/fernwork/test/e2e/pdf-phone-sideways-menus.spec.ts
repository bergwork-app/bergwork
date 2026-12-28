// A phone held sideways: the menus of both bars had room for two or three rows between the bars, and nothing said that there
// were more; a damaged PDF was announced twice and its notice lay over most of the page (inventory of 2026-12-24).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

async function open(page: Page, path: string, { damaged = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 3; p += 1) pdf.addPage([595, 842]).drawText(`Seite ${p}`, { x: 60, y: 700, size: 24, font });
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
  // Cut in its second half: the page tree is gone, the pages are found again.
  writeFileSync(path, damaged ? bytes.subarray(0, bytes.lastIndexOf('xref\n0 ')) : bytes);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

const menu = (page: Page) => page.locator('.oo-pdf-chrome-popover').filter({ visible: true }).first();
/** The entries of the open menu a finger can hit: whole in the menu, nothing over them, and their size. */
const entries = (page: Page) => menu(page).evaluate(node => {
  const frame = node.getBoundingClientRect();
  const items = [...node.querySelectorAll('button')].map(button => button.getBoundingClientRect());
  const buttons = [...node.querySelectorAll('button')];
  return {
    inWindow: frame.left >= 0 && frame.top >= 0 && frame.right <= innerWidth && frame.bottom <= innerHeight,
    all: items.length,
    seen: items.filter((box, i) => box.top >= frame.top && box.bottom <= frame.bottom &&
      buttons[i].contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))).length,
    lowest: Math.min(...items.map(box => box.height)),
    more: node.scrollHeight > node.clientHeight + 1,
    // The shade at the lower edge that the end of the list covers (looked at in the pictures).
    cue: getComputedStyle(node).backgroundAttachment.includes('local'),
  };
});

for (const [name, size, rows] of [['', { width: 866, height: 308 }, 8], [' (small)', { width: 606, height: 256 }, 6]] as const) {
  test(`the menus of a phone held sideways show most of their entries and say when there are more${name}`, async ({ page }, info) => {
    await page.setViewportSize(size);
    await open(page, info.outputPath('menus.pdf'));
    for (const [button, bar] of [['Document tools', '.oo-pdf-topbar'], ['More document actions', '.oo-pdf-topbar'], ['Markup', '.oo-pdf-toolbar'], ['Insert', '.oo-pdf-toolbar']]) {
      await page.locator(bar).getByRole('button', { name: button, exact: true }).tap();
      await expect(menu(page)).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${button.replace(/ /gu, '-')}.png`) });
      const found = await entries(page);
      expect(found, button).toMatchObject({ inWindow: true, cue: true });
      expect(found.seen, `${button}: entries in sight of ${found.all}`).toBeGreaterThanOrEqual(Math.min(rows, found.all));
      expect(found.lowest, `${button}: height of an entry`).toBeGreaterThanOrEqual(44);
      // The last one is reached by scrolling the menu.
      const last = menu(page).getByRole('button').last();
      await last.scrollIntoViewIfNeeded();
      await menu(page).evaluate(node => { node.scrollTop = node.scrollHeight; });
      await page.screenshot({ path: info.outputPath(`${button.replace(/ /gu, '-')}-end.png`) });
      await expect(last).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
    }
  });
}

test('a damaged PDF on a phone: one notice, a single line sideways, and Dismiss works', async ({ page }, info) => {
  await page.setViewportSize({ width: 606, height: 256 });
  await open(page, info.outputPath('damaged.pdf'), { damaged: true });
  const notice = page.locator('.oo-pdf-session-notice.is-about-file');
  await expect(notice).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('notice.png') });
  expect((await notice.boundingBox())!.height, 'one line').toBeLessThanOrEqual(58);
  await notice.getByRole('button', { name: 'Dismiss' }).tap();
  await expect(notice).toHaveCount(0);
});
