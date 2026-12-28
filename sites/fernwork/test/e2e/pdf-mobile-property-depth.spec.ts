import { expect, type Locator, type Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects, redoFromChrome } from './util';

const viewports = [
  { name: '320x568', width: 320, height: 568 },
  { name: '390x844', width: 390, height: 844 },
  { name: '667x375', width: 667, height: 375 },
] as const;
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}
function expectPaintedFace(path: string, expectedFace: string) {
  const evidence = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, 'Hello World'], { encoding: 'utf8' }));
  const targets = evidence.topLevelTexts.filter((item: any) => item.text.replace(/\s/gu, '') === 'HelloWorld');
  expect(targets.length + evidence.matches.length, 'one exact physically painted target').toBe(1);
  const glyphs = targets.length ? targets : evidence.matches[0].children.filter((item: any) => item.text.trim());
  expect(glyphs.length).toBeGreaterThan(0);
  for (const glyph of glyphs) expect(glyph.baseFont).toBe(expectedFace);
}
async function touchExport(page: Page, prefix: string) {
  return clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.tap();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).tap();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).tap();
    }
  }, prefix);
}

async function expectReachable(
  page: Page,
  control: Locator,
  hitTarget: Locator = control,
  avoidCanvasChrome = true,
): Promise<void> {
  // Center within every scrollable ancestor. Merely being inside the viewport
  // is insufficient when the short-layout Layers header is sticky.
  await hitTarget.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await expect(control).toBeVisible();
  await expect(control).toBeInViewport();
  await expect(hitTarget).toBeInViewport();

  const result = await hitTarget.evaluate(targetElement => {
    const box = targetElement.getBoundingClientRect();
    const centerX = box.left + box.width / 2;
    const centerY = box.top + box.height / 2;
    const topElement = document.elementFromPoint(centerX, centerY);
    // The floating top bar and canvas toolbar overlay the page area.
    const topbar = document.querySelector('.oo-pdf-topbar')?.getBoundingClientRect();
    const toolbar = document.querySelector('.oo-pdf-toolbar.is-floating')?.getBoundingClientRect();
    return {
      box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      centerHitsTarget: Boolean(
        topElement && targetElement.contains(topElement),
      ),
      topbarBottom: topbar?.bottom ?? null,
      toolbarTop: toolbar?.top ?? null,
    };
  });

  expect(result).not.toBeNull();
  expect(result!.box.left).toBeGreaterThanOrEqual(0);
  expect(result!.box.right).toBeLessThanOrEqual(result!.viewport.width + 1);
  expect(result!.box.top).toBeGreaterThanOrEqual(0);
  expect(result!.box.bottom).toBeLessThanOrEqual(result!.viewport.height + 1);
  expect(result!.centerHitsTarget).toBe(true);
  if (avoidCanvasChrome && result!.toolbarTop !== null) {
    expect(result!.box.bottom).toBeLessThanOrEqual(result!.toolbarTop + 1);
  }
  if (avoidCanvasChrome && result!.topbarBottom !== null) {
    expect(result!.box.top).toBeGreaterThanOrEqual(result!.topbarBottom - 1);
  }
}

for (const viewport of viewports) {
  test(`lower text properties remain reachable at ${viewport.name}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12000 });

    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-textbox[data-source-text="Hello World"]')).toHaveCount(1);
    await openLayers(page);
    const inspector = page.locator('.oo-pdf-inspector');
    await expect(inspector).toBeVisible();
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
    await inspector.locator('.oo-pdf-layer-row').click();

    const details = inspector.locator('.oo-pdf-layer-details');
    await openPropertySection(details, 'Text');
    await openPropertySection(details, 'Font');
    await openPropertySection(details, 'Appearance');
    await expect(details.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('Hello World');
    const scrollContainers = page.locator('.oo-pdf-inspector, .oo-pdf-inspector .oo-pdf-layer-list');
    await scrollContainers.evaluateAll(elements => elements.forEach(element => { element.scrollTop = 0; }));
    const initialScrollTops = await scrollContainers.evaluateAll(elements =>
      elements.map(element => ({ className: element.className, scrollTop: element.scrollTop })),
    );

    const bold = details.getByRole('checkbox', { name: 'Bold', exact: true });
    const italic = details.getByRole('checkbox', { name: 'Italic', exact: true });
    const boldTarget = bold;
    const italicTarget = italic;
    await expectReachable(page, bold, boldTarget);
    await expectReachable(page, italic, italicTarget);
    await expect(boldTarget).toBeInViewport();
    for (const target of [boldTarget, italicTarget]) {
      const box = await target.boundingBox();
      expect(box).toBeTruthy();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: testInfo.outputPath(`mobile-properties-${viewport.name}-bold-italic.png`) });

    const size = details.getByLabel('Size', { exact: true });
    const color = details.getByLabel('Color', { exact: true });
    await expectReachable(page, size, size.locator('..'));
    await expectReachable(page, color, color.locator('..'));
    await page.screenshot({ path: testInfo.outputPath(`mobile-properties-${viewport.name}-size-color.png`) });

    // The slider's label also shows the value ("Opacity 100%"); its accessible name is "Opacity".
    const opacity = details.getByRole('slider', { name: 'Opacity', exact: true });
    await expectReachable(page, opacity, opacity.locator('..'));
    await page.screenshot({ path: testInfo.outputPath(`mobile-properties-${viewport.name}-opacity.png`) });
    const fontPicker = details.getByRole('combobox', { name: 'Font', exact: true });
    await expectReachable(page, fontPicker);
    await fontPicker.click();
    const upload = page.getByRole('listbox', { name: 'Font' }).getByRole('button', { name: 'Upload font file…', exact: true });
    // The phone picker is intentionally a viewport-bottom sheet above the
    // document, so it may cover (rather than sit above) the canvas toolbar.
    await expectReachable(page, upload, upload.locator('..'), false);
    await page.screenshot({ path: testInfo.outputPath(`mobile-properties-${viewport.name}-opacity-upload.png`) });

    for (const [name, control] of [
      ['size', size],
      ['color', color],
      ['opacity', opacity],
      ['font picker', fontPicker],
      ['upload action', upload],
    ] as const) {
      // A field's touch target is its frame (the native input sits inside the frame's border).
      const target = control.locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " oo-ui-input ") or contains(concat(" ", normalize-space(@class), " "), " oo-ui-color ")][1]');
      const box = await ((await target.count()) ? target : control).boundingBox();
      expect(box, `${name} has screen bounds`).toBeTruthy();
      expect(box!.height, `${name} is a 44px touch target`).toBeGreaterThanOrEqual(44);
    }
    const finalScrollTops = await scrollContainers.evaluateAll(elements =>
      elements.map(element => ({ className: element.className, scrollTop: element.scrollTop })),
    );
    expect(finalScrollTops.some((entry, index) => entry.scrollTop > (initialScrollTops[index]?.scrollTop ?? 0))).toBe(true);

    // Scrolling back up must restore a real hit target rather than leaving the
    // control underneath the floating top bar or canvas toolbar.
    await page.keyboard.press('Escape');
    await expect(fontPicker).toHaveAttribute('aria-expanded', 'false');
    await expectReachable(page, bold, boldTarget);
  });
}

test.describe('short-landscape touch property history', () => {
  test.use({ viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true });
  test('touch formatting keeps the selected layer and native face through Undo and Redo', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document'); await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    await openLayers(page);
    const inspector = page.locator('.oo-pdf-inspector');
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
    const row = inspector.locator('.oo-pdf-layer-row'); await row.tap();
    const key = await row.locator('..').getAttribute('data-layer-key'); expect(key).toBeTruthy();
    const stableItem = inspector.locator(`.oo-pdf-layer-item[data-layer-key="${key}"]`);
    const stableRow = stableItem.locator('.oo-pdf-layer-row'); const details = stableItem.locator('.oo-pdf-layer-details');
    await openPropertySection(details, 'Font');
    const bold = details.getByRole('checkbox', { name: 'Bold', exact: true }); await expectReachable(page, bold, bold);
    const before = await revision(page); await bold.tap(); await committed(page, before);
    await expect(stableRow).toHaveAttribute('aria-pressed', 'true'); await expect(bold).toBeChecked();
    const selectedText = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'); await expect(selectedText).toHaveClass(/is-selected/);
    const boldPdf = await touchExport(page, 'touch-landscape-bold');
    expectPaintedFace(boldPdf.path, 'Helvetica-Bold');
    const undoRevision = await revision(page);
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).tap(); await committed(page, undoRevision);
    await expect(stableItem).toHaveClass(/is-active/); await expect(details).toBeVisible(); await expect(bold).not.toBeChecked(); await expect(selectedText).toHaveClass(/is-selected/);
    const undonePdf = await touchExport(page, 'touch-landscape-bold-undone');
    expectPaintedFace(undonePdf.path, 'Helvetica');
    const redoRevision = await revision(page);
    await redoFromChrome(page, { tap: true }); await committed(page, redoRevision);
    await expect(stableItem).toHaveClass(/is-active/); await expect(details).toBeVisible(); await expect(bold).toBeChecked(); await expect(selectedText).toHaveClass(/is-selected/);
    const redonePdf = await touchExport(page, 'touch-landscape-bold-redone');
    expectPaintedFace(redonePdf.path, 'Helvetica-Bold');
  });
});
