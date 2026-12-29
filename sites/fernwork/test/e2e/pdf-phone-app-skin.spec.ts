import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';

test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

const css = (file: string): string => readFileSync(file, 'utf8').replace(/@import\s+(?:url\()?['"](\.[^'"]+)['"]\)?[^;]*;/gu,
  (_, next) => css(resolve(dirname(file), next))).replace(/url\([^)]*\)/gu, 'none');

async function app(page: Page) {
  const ui = resolve('../../packages/ui-bergwork');
  const styles = [ui + '/src/css/index.css', ui + '/schliff/look.css', ui + '/schliff/tinte.css',
    resolve('../../apps/bergwork-pdf/web/src/bergwork-pdf.css')].map(css).join('\n');
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell.is-phone-layout').waitFor();
  await page.addStyleTag({ content: styles });
  await page.evaluate(() => { document.documentElement.dataset.look = 'schliff'; });
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText('Total: 120', { x: 180, y: 460 });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
    name: 'offer.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

test('a comment masks the underlying PDF text in both themes', async ({ page }) => {
  await app(page);
  await page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Insert', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Comment', exact: true }).tap();
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width / 2, sheet.y + sheet.height * 0.35);
  const note = page.locator('.oo-pdf-comment-popover');
  await note.locator('textarea').fill('Check the total');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      const root = document.documentElement;
      root.dataset.theme = theme;
      root.classList.remove('hc-theme-light', 'hc-theme-dark');
      root.classList.add('hc-theme-' + theme);
    }, theme);
    await expect(note).toHaveCSS('background-color', /^rgb\(\d+, \d+, \d+\)$/u);
  }
});

test('phone document tools: the active mark runs under its own label', async ({ page }) => {
  await app(page);
  await page.getByRole('button', { name: 'Document tools', exact: true }).tap();
  await page.locator('.oo-pdf-chrome-popover').getByRole('button', { name: 'Forms', exact: true }).tap();
  const active = page.locator('.oo-pdf-drawer.is-open .oo-pdf-rail .is-active');
  await expect(active).toHaveText('Forms');
  const mark = await active.evaluate(node => {
    const css = getComputedStyle(node, '::before');
    return { left: parseFloat(css.left), top: parseFloat(css.top), width: parseFloat(css.width), height: node.clientHeight };
  });
  expect(mark.left).toBeGreaterThanOrEqual(0);
  expect(mark.top).toBeGreaterThanOrEqual(mark.height);
  expect(mark.width).toBeGreaterThan(20);
});
