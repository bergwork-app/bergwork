// PDF-F22 (the rest): on a phone, the dense map of dense plan B (71 886 objects) shows the "1,000 of 71,886 page objects …
// Load more editable objects" banner. It sat behind the island bar: only fragments showed, its button lay under Undo. The banner
// belongs to the job dock under the top bars, like every other running job and notice. Here, at 390 and 320 px: the whole banner
// lies inside the window, no bar lies over any part of it, nothing covers any of its points, and its button takes a tap; also
// with a tool whose options bar floats at the bottom of the phone screen.
import { expect, test, type Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { deviceOptions, gotoEditor, openPdf, DENSE_PLAN_B } from './support/editor';
import { selectPdfTool, MISSING_PRIVATE_PDF } from './util';

test.use({ trace: 'off', video: 'off' });

const BARS = '.oo-pdf-topbar, .oo-pdf-toolbar, .oo-pdf-contextbar, .oo-pdf-mobile-actionbar, .oo-pdf-island';

/** Where the banner and its button are, which bars overlap it, and which of a grid of its points something else covers. */
async function bannerGeometry(page: Page) {
  return page.evaluate((barSelector) => {
    const banner = [...document.querySelectorAll<HTMLElement>('.oo-pdf-progressive-inspection')]
      .find(node => node.getBoundingClientRect().width > 0);
    if (!banner) return null;
    const box = banner.getBoundingClientRect();
    const button = [...banner.querySelectorAll('button')].find(node => /Load more/.test(node.textContent || '')) || null;
    const name = (node: Element | null) => node ? `${node.tagName.toLowerCase()}.${String(node.className || '').trim().split(/\s+/).slice(0, 3).join('.')}` : 'none';
    const samples = (rect: DOMRect, own: Element, cols: number, rows: number) => {
      const covered: string[] = [];
      let total = 0;
      for (let col = 0; col < cols; col += 1) {
        for (let row = 0; row < rows; row += 1) {
          const x = rect.left + 3 + (rect.width - 6) * (cols === 1 ? 0.5 : col / (cols - 1));
          const y = rect.top + 3 + (rect.height - 6) * (rows === 1 ? 0.5 : row / (rows - 1));
          total += 1;
          const hit = document.elementFromPoint(x, y);
          if (!hit || !own.contains(hit)) covered.push(`${Math.round(x)},${Math.round(y)}:${name(hit)}`);
        }
      }
      return { total, covered };
    };
    const bars = [...document.querySelectorAll(barSelector)].map(node => ({ node, rect: node.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    const overlaps = bars.map(({ node, rect }) => {
      const w = Math.min(box.right, rect.right) - Math.max(box.left, rect.left);
      const h = Math.min(box.bottom, rect.bottom) - Math.max(box.top, rect.top);
      return { bar: name(node), area: Math.round(Math.max(0, w) * Math.max(0, h)) };
    }).filter(entry => entry.area > 0);
    const round = (rect: DOMRect) => ({ x: Math.round(rect.left), y: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom) });
    const dock = banner.closest('.oo-pdf-job-dock');
    return {
      vw: innerWidth,
      vh: innerHeight,
      scrollWidth: (document.scrollingElement as HTMLElement).scrollWidth,
      inDock: Boolean(dock),
      dock: dock ? round(dock.getBoundingClientRect()) : null,
      box: round(box),
      button: button ? round(button.getBoundingClientRect()) : null,
      bars: bars.map(({ node, rect }) => ({ bar: name(node), ...round(rect) })),
      overlaps,
      banner: samples(box, banner, 9, 5),
      buttonPoints: button ? samples(button.getBoundingClientRect(), button, 5, 3) : null,
      text: (banner.textContent || '').replace(/\s+/g, ' ').trim(),
    };
  }, BARS);
}

const SIZES = [
  { name: '390 px (iPhone 13)', file: '390', options: deviceOptions('phone') },
  { name: '320 px', file: '320', options: { ...deviceOptions('phone'), viewport: { width: 320, height: 568 }, screen: { width: 320, height: 568 } } },
];

for (const size of SIZES) {
  test.describe(`phone ${size.name}`, () => {
    test.use(size.options);

    test(`the dense map's object banner is whole, under the bars, uncovered, and Load more takes a tap (PDF-F22)`, { tag: '@private-slow' }, async ({ page }, testInfo) => {
      test.skip(!existsSync(DENSE_PLAN_B), MISSING_PRIVATE_PDF);
      test.setTimeout(300_000);
      await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await gotoEditor(page);
      await openPdf(page, DENSE_PLAN_B, { timeout: 180_000 });
      const field = page.getByLabel('Page number', { exact: true }).first();
      await field.fill('2');
      await field.press('Enter');
      const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
      await expect(edit).toBeEnabled({ timeout: 120_000 });
      if (await edit.getAttribute('aria-pressed') !== 'true') await edit.tap();
      const banner = page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first();
      await expect(banner, 'the dense map is inspected in batches').toBeVisible({ timeout: 120_000 });
      await expect(banner).toContainText(/1,000 of 71,886 page objects/u);
      // Let the dock settle under the bars (it follows their size).
      await page.waitForTimeout(500);
      const before = (await bannerGeometry(page))!;
      writeFileSync(testInfo.outputPath(`banner-${size.file}.json`), JSON.stringify(before, null, 2));
      await page.screenshot({ path: testInfo.outputPath(`banner-${size.file}.png`) });
      const text = JSON.stringify({ ...before, bars: undefined, text: undefined });
      expect(before.inDock, `in the job dock (${text})`).toBe(true);
      expect(before.box.x, `left edge inside the window (${text})`).toBeGreaterThanOrEqual(0);
      expect(before.box.right, `right edge inside the window (${text})`).toBeLessThanOrEqual(before.vw);
      expect(before.box.y, `top edge inside the window (${text})`).toBeGreaterThanOrEqual(0);
      expect(before.box.bottom, `bottom edge inside the window (${text})`).toBeLessThanOrEqual(before.vh);
      expect(before.scrollWidth, `the window does not scroll sideways (${text})`).toBeLessThanOrEqual(before.vw);
      expect(before.overlaps, `no bar lies over the banner (${text})`).toEqual([]);
      expect(before.banner.covered, `no point of the banner is covered (${text})`).toEqual([]);
      expect(before.button, `the banner has Load more (${text})`).not.toBeNull();
      expect(before.buttonPoints!.covered, `no point of Load more is covered (${text})`).toEqual([]);

      await banner.getByRole('button', { name: 'Load more editable objects' }).tap();
      await expect(page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first(),
        'the tap loads the next batch').toContainText(/2,000 of 71,886 page objects/u, { timeout: 120_000 });
      const after = (await bannerGeometry(page))!;
      writeFileSync(testInfo.outputPath(`banner-${size.file}-after.json`), JSON.stringify(after, null, 2));
      await page.screenshot({ path: testInfo.outputPath(`banner-${size.file}-after.png`) });
      expect(after.overlaps, `after Load more no bar lies over the banner (${JSON.stringify(after.overlaps)})`).toEqual([]);
      expect(after.banner.covered, `after Load more no point of the banner is covered (${JSON.stringify(after.banner.covered)})`).toEqual([]);

      // A tool with options: on a phone its bar floats at the bottom, above the canvas tools. The window then grows, as when the
      // phone's address bar folds away on scrolling, and the dock is placed again. The banner stays under the top bar (before,
      // the dock took the options bar for a top bar and moved below it, behind the bottom islands and off the screen).
      await selectPdfTool(page, 'Rect');
      await expect(page.locator('.oo-pdf-contextbar').filter({ visible: true }).first(), 'the tool options bar is shown').toBeVisible();
      await expect(page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first(), 'the banner stays with a tool').toBeVisible();
      await page.setViewportSize({ width: before.vw, height: before.vh + 56 });
      await page.waitForTimeout(500);
      const tool = (await bannerGeometry(page))!;
      writeFileSync(testInfo.outputPath(`banner-${size.file}-tool.json`), JSON.stringify(tool, null, 2));
      await page.screenshot({ path: testInfo.outputPath(`banner-${size.file}-tool.png`) });
      const toolText = JSON.stringify({ ...tool, text: undefined });
      expect(tool.box.y, `with a tool: top edge inside the window (${toolText})`).toBeGreaterThanOrEqual(0);
      expect(tool.box.bottom, `with a tool: bottom edge inside the window (${toolText})`).toBeLessThanOrEqual(tool.vh);
      expect(tool.box.y, `with a tool: still under the top bar (${toolText})`).toBe(before.box.y);
      expect(tool.overlaps, `with a tool: no bar lies over the banner (${toolText})`).toEqual([]);
      expect(tool.banner.covered, `with a tool: no point of the banner is covered (${toolText})`).toEqual([]);
      expect(tool.buttonPoints!.covered, `with a tool: no point of Load more is covered (${toolText})`).toEqual([]);

      // Load more again, a few seconds after the first batch (here with the tool, after the window changed). Before, the edit
      // worker used that quiet moment to warm the map's content regeneration check up, one phase of which held it for minutes;
      // the next batch, queued behind, timed out after 45 s: "More editable page objects could not be loaded." (4 of 4 in this
      // order, 1 of 20 already on the first Load more.)
      await banner.getByRole('button', { name: 'Load more editable objects' }).tap();
      await expect(banner, 'the tap loads the next batch with a tool').toContainText(/3,000 of 71,886 page objects/u, { timeout: 60_000 });
      await expect(page.locator('.toast').filter({ hasText: 'could not be loaded' })).toHaveCount(0);
      const timeouts = await page.evaluate(() => ((globalThis as any).__fernworkDebugLog?.entries || [])
        .filter((entry: any) => entry.event === 'engine.timeout')
        .map((entry: any) => JSON.stringify(entry.data).slice(0, 200)));
      expect(timeouts, 'no engine request timed out on the map').toEqual([]);

      const loaded = await banner.textContent();
      await banner.getByRole('button', { name: 'Close object notice' }).tap();
      await expect(banner).toBeHidden();
      await edit.tap();
      await expect(banner, 'Edit PDF brings back the same count').toHaveText(loaded!);
      await expect(banner.getByRole('button', { name: 'Load more editable objects' })).toBeVisible();
    });
  });
}
