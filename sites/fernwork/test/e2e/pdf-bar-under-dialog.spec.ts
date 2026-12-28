import { expect, test, type Locator } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gotoEditor, openPdf, planFixture, shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';

// Dress rehearsal on Windows, 2026-12-25, window 800 px wide: the bar of a selected shape lay over the question whether to save, file name
// included, and in the title bar "unsaved changes" ran into the button beside it.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 800, height: 620 } });

/** What lies over the dialog at a grid of places in it, "" where the dialog itself is on top. */
const over = (dialog: Locator) => dialog.evaluate(node => {
  const r = node.getBoundingClientRect(), found = new Set<string>();
  for (let i = 1; i < 24; i += 1) for (let j = 1; j < 14; j += 1) {
    const top = document.elementFromPoint(r.x + r.width * i / 24, r.y + r.height * j / 14);
    if (top && !node.contains(top)) found.add(String(top.closest('[class]')?.className));
  }
  return [...found];
});

test('the bar of a selected shape does not lie over a question', async ({ page }, info) => {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await selectPdfTool(page, 'Rect');
  await page.mouse.move(280, 330);
  await page.mouse.down();
  await page.mouse.move(520, 420, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
  // Taken by its left edge, as in the rehearsal: nothing else of the plan lies there.
  await page.keyboard.press('Escape');
  await page.mouse.click(281, 372);
  await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(1);
  const bar = page.locator('.oo-pdf-mini-toolbar');
  await expect(bar).toBeVisible();
  // Asked without a press in the page, as by the window's own button: a press would put the bar away.
  await page.locator('button.oo-pdf-doc-close[aria-label^="Close "]').first().evaluate(node => (node as HTMLElement).click());
  const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: info.outputPath('frage.png') });
  await expect(bar).toHaveCount(1);
  await expect(bar).toBeHidden();
  expect(await over(dialog)).toEqual([]);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate(node => (node as HTMLElement).click());
  await expect(dialog).toHaveCount(0);
  await expect(bar).toBeVisible();
});

const UI = path.resolve('../../packages/ui-bergwork'), APP = path.resolve('../../apps/bergwork-pdf/web/src/bergwork-pdf.css');
const css = (file: string): string => readFileSync(file, 'utf8').replace(/@import\s+(?:url\()?['"](\.[^'"]+)['"]\)?[^;]*;/gu,
  (_, next) => css(path.resolve(path.dirname(file), next))).replace(/url\([^)]*\)/gu, 'none');
const ACTIONS = `<button class="bw-enterprise-button">Für Firmen</button><button class="bw-titlebar-button">i</button><button class="bw-titlebar-button">D</button>
  <div class="bw-titlebar-window">${'<button class="bw-titlebar-button">x</button>'.repeat(3)}</div>`;

for (const width of [700, 800, 1010, 1200]) {
  test(`berg:work PDF, ${width} px: the title bar's parts stand beside each other, its question over every bar`, async ({ page }, info) => {
    test.skip(!existsSync(APP), 'apps/bergwork-pdf is not in this checkout');
    await page.setViewportSize({ width, height: 400 });
    const styles = [`${UI}/src/css/index.css`, `${UI}/schliff/look.css`, `${UI}/schliff/tinte.css`, `${UI}/schliff/enterprise/enterprise-button.css`, APP].map(css).join('\n');
    await page.setContent(`<!doctype html><html data-look="schliff" class="hc-theme-light" data-theme="light"><head><style>${styles}</style></head><body><div id="root"><div class="bw-window">
      <header class="bw-titlebar"><div class="bw-titlebar-brand"><span class="bw-titlebar-mark"></span><span class="bw-wordmark">berg:work</span><span class="bw-titlebar-product">PDF</span></div>
      <div class="bw-titlebar-document"><span class="bw-titlebar-name">Lageplan Ahornweg.pdf</span><span class="bw-titlebar-unsaved" role="img" aria-label="Ungespeicherte Änderungen"><span>Ungespeicherte Änderungen</span></span></div>
      <div class="bw-titlebar-actions">${ACTIONS}</div></header></div></div>
      <div style="position:fixed;z-index:100100;left:200px;top:120px;width:400px;height:200px;background:#c00"></div>
      <div class="bw-dialog-backdrop"><form class="bw-dialog" role="dialog"><h2 class="bw-dialog-title">Änderungen speichern?</h2><div class="bw-dialog-body">„Lageplan Ahornweg.pdf“ hat ungespeicherte Änderungen.</div></form></div></body></html>`);
    await page.screenshot({ path: info.outputPath(`titel-${width}.png`) });
    const place = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const [brand, name, unsaved, firm] = [await place('.bw-titlebar-product'), await place('.bw-titlebar-name'), await place('.bw-titlebar-unsaved'), await place('.bw-enterprise-button')];
    expect(name.x, 'the name after the product').toBeGreaterThan(brand.x + brand.width);
    expect(unsaved.x, 'the hint after the name').toBeGreaterThanOrEqual(name.x + name.width);
    expect(unsaved.x + unsaved.width, 'the hint ends before the next button').toBeLessThanOrEqual(firm.x);
    expect(unsaved.width, 'the hint can be seen').toBeGreaterThan(5);
    expect(await page.locator('.bw-titlebar-name').evaluate(node => node.scrollWidth - node.clientWidth), 'the name is whole').toBeLessThanOrEqual(1);
    expect(await over(page.getByRole('dialog'))).toEqual([]);
  });
}
