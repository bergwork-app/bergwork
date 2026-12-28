import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, openLayers, openPropertySection } from './util';

// Layout guard for the Properties/Layers inspector: functional specs use PDFs
// with many objects and never noticed rows stretching to fill the panel or
// hidden inputs widening it. Few objects, desktop and phone.

async function writeFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([595, 842]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('Lorem ipsum dolor sit amet, consectetur adipiscing elit.', { x: 60, y: 760, size: 12, font });
  page.drawRectangle({ x: 60, y: 600, width: 120, height: 60, color: rgb(0.2, 0.5, 0.8) });
  page.drawText('Page 1 of 50', { x: 260, y: 40, size: 9, font });
  writeFileSync(path, await document.save());
}

async function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const panel = document.querySelector('.oo-pdf-inspector');
    if (!panel) return ['no inspector'];
    const edge = panel.getBoundingClientRect().right;
    const list = panel.querySelector('.oo-pdf-layer-list');
    const problems: string[] = [];
    if (list && list.scrollWidth > list.clientWidth + 1) problems.push(`list scrollWidth ${list.scrollWidth} > ${list.clientWidth}`);
    for (const node of panel.querySelectorAll('*')) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.right > edge + 1) problems.push(`${node.tagName}.${String(node.className).slice(0, 40)} right ${Math.round(box.right)} > ${Math.round(edge)}`);
    }
    return problems.slice(0, 5);
  });
}

for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`inspector keeps compact rows and no horizontal overflow (${viewport.name})`, async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const phone = viewport.name === 'phone';
    const context = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    const fixture = testInfo.outputPath('few-objects.pdf');
    await writeFixture(fixture);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await selectAllObjects(page);
    await page.locator('.oo-pdf-textbox[data-source-text*="Lorem"]').first().click();
    const inspector = page.locator('.oo-pdf-inspector');
    await openLayers(page, 'Properties', { expandPropertySections: false });
    const row = inspector.locator('.oo-pdf-layer-item.is-active');
    await expect(row).toBeVisible();
    const expectedSections = ['Text', 'Font', 'Appearance', 'Position & size'];
    for (const label of expectedSections) {
      const trigger = row.getByRole('button', { name: label, exact: true });
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const height = await trigger.evaluate(node => node.getBoundingClientRect().height);
      expect(height).toBeGreaterThanOrEqual(phone ? 43 : 23);
      expect(height).toBeLessThanOrEqual(phone ? 46 : 32);
      await openPropertySection(row, label);
      expect(await horizontalOverflow(page)).toEqual([]);
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    }

    await openPropertySection(row, 'Font');
    const font = row.getByRole('combobox', { name: 'Font', exact: true });
    const fontFieldWidth = await font.evaluate(node => {
      const body = node.closest('.oo-ui-section-body') as HTMLElement;
      const style = getComputedStyle(body);
      const available = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { actual: node.getBoundingClientRect().width, available };
    });
    expect(Math.abs(fontFieldWidth.actual - fontFieldWidth.available)).toBeLessThanOrEqual(1);
    await font.click();
    const picker = page.getByRole('listbox', { name: 'Font' });
    await expect(picker.getByRole('searchbox', { name: 'Search fonts' })).toBeFocused();
    await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
    await expect(picker.getByRole('option', { name: /^Montserrat/ })).toBeVisible();
    const bounds = await page.evaluate(() => {
      const panel = document.querySelector('.oo-pdf-inspector')!.getBoundingClientRect();
      const picker = document.querySelector('.oo-pdf-select-popover')!.getBoundingClientRect();
      return { panel, picker, width: innerWidth, height: innerHeight };
    });
    expect(bounds.picker.left).toBeGreaterThanOrEqual(phone ? 0 : bounds.panel.left - 1);
    expect(bounds.picker.right).toBeLessThanOrEqual(phone ? bounds.width : bounds.panel.right + 1);
    expect(bounds.picker.top).toBeGreaterThanOrEqual(0);
    expect(bounds.picker.bottom).toBeLessThanOrEqual(bounds.height + 1);
    await page.keyboard.press('Escape');
    await expect(font).toBeFocused();
    expect(await horizontalOverflow(page)).toEqual([]);

    await openLayers(page, 'Layers');
    const rows = inspector.locator('.oo-pdf-layer-item');
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(2);
    const heights = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    for (const height of heights) expect(height).toBeLessThanOrEqual(64);
    expect(await horizontalOverflow(page)).toEqual([]);
    await context.close();
  });
}
