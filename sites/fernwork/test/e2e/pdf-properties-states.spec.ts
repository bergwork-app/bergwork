import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { FIXTURES, clickZoom, openLayers, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';

// PDF-A18: the Properties panel in every state of the design (Variant A "Inspector"). Pictures go to
// PROPS_SHOTS (default test-results/properties-states) for the design review; the assertions are the contract.
const SHOTS = process.env.PROPS_SHOTS || resolve(process.cwd(), 'test-results/properties-states');

async function writeFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([720, 600]);
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const image = await document.embedPng(readFileSync(resolve(FIXTURES, 'images/img-blue.png')));
  page.drawText('Fernwork document review', { x: 62, y: 522, size: 27, font: bold, color: rgb(0.08, 0.13, 0.22) });
  page.drawText('A clean inspector keeps the document visible while details stay close at hand.', { x: 62, y: 480, size: 13, font: regular });
  page.drawText('Second line of text for the mixed selection.', { x: 62, y: 454, size: 11, font: regular });
  page.drawImage(image, { x: 62, y: 238, width: 185, height: 150 });
  page.drawRectangle({ x: 306, y: 250, width: 250, height: 126, color: rgb(0.93, 0.55, 0.18), borderColor: rgb(0.58, 0.25, 0.06), borderWidth: 3 });
  writeFileSync(path, await document.save());
}

const variants = [
  { name: 'd1440', viewport: { width: 1440, height: 900 }, phone: false },
  { name: 'p390', viewport: { width: 390, height: 844 }, phone: true },
  { name: 'p320', viewport: { width: 320, height: 640 }, phone: true },
];

async function shot(page: Page, name: string) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await page.mouse.move(2, 2);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), animations: 'disabled' });
}

for (const scheme of ['light', 'dark'] as const) for (const variant of variants) {
  if (variant.phone && scheme === 'dark' && variant.name === 'p320') continue;
  test(`properties states ${variant.name}-${scheme}`, async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ viewport: variant.viewport, colorScheme: scheme, hasTouch: variant.phone, isMobile: variant.phone });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      localStorage.removeItem('fernwork.pdf.properties.sections.v1');
    });
    const fixture = testInfo.outputPath('properties-states.pdf');
    await writeFixture(fixture);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await selectAllObjects(page);
    const tag = `${variant.name}-${scheme}`;
    const pick = async (locator: Locator) => { await locator.click(); await openLayers(page, 'Properties'); };

    await openLayers(page, 'Properties');
    await shot(page, `${tag}-00-empty`);
    const panel = page.locator('.oo-pdf-inspector');
    await expect(panel.getByText('Size', { exact: true })).toBeVisible();
    await expect(panel.getByText('Select an object on the page.')).toBeVisible();
    // The panel takes its width off the page area: at Fit width the page ends 12 px or more left of the panel (PDF-A18 review).
    if (!variant.phone) {
      await clickZoom(page, 'fit');
      await expect.poll(async () => {
        const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
        const box = await panel.boundingBox();
        return sheet && box ? box.x - (sheet.x + sheet.width) : -1;
      }).toBeGreaterThanOrEqual(12);
      // ...and the page is centred in the rest (not cut at the viewport edge).
      await expect.poll(async () => {
        const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
        const view = await page.locator('.oo-pdf-viewport').boundingBox();
        return sheet && view ? Math.abs((sheet.x + sheet.width / 2) - (view.x + view.width / 2)) : 999;
      }).toBeLessThan(6);
      await shot(page, `${tag}-00b-fit-width`);
    }

    const text = page.locator('.oo-pdf-textbox[data-source-text*="Fernwork document review"]').first();
    await pick(text);
    await shot(page, `${tag}-01-text`);
    if (process.env.PROPS_DOM) writeFileSync(resolve(SHOTS, `${tag}-dom.html`), await page.locator('.oo-pdf-inspector').first().evaluate(node => node.outerHTML));

    // Error at the field: a size the document cannot have; the message stands under the field, the old value stays.
    const width = panel.getByLabel('Width', { exact: true });
    await width.fill('0'); await width.press('Enter');
    await expect(width).toHaveAttribute('aria-invalid', 'true');
    await expect(panel.getByRole('alert').filter({ hasText: /Enter a number/u })).toBeVisible();
    await panel.getByRole('alert').filter({ hasText: /Enter a number/u }).scrollIntoViewIfNeeded();
    await shot(page, `${tag}-02-error`);
    await width.press('Escape');

    // Locked: the chip, Unlock beside it, every field disabled but readable.
    await panel.getByRole('button', { name: 'Lock layer' }).click();
    await expect(panel.getByText('Locked', { exact: true })).toBeVisible();
    await expect(panel.getByLabel('Width', { exact: true })).toBeDisabled();
    await shot(page, `${tag}-03-locked`);
    await panel.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(panel.getByLabel('Width', { exact: true })).toBeEnabled();

    await pick(page.locator('.oo-pdf-imagebox').first());
    await shot(page, `${tag}-04-image`);
    await pick(page.locator('.oo-pdf-native-object.type-path').first());
    await shot(page, `${tag}-05-path`);

    // Several objects: shared fields say Mixed where the values differ.
    await text.click();
    await page.locator('.oo-pdf-textbox[data-source-text*="Second line"]').first().click({ modifiers: ['Shift'] });
    await openLayers(page, 'Properties');
    await expect(panel.getByText('All selected', { exact: true })).toBeVisible();
    await shot(page, `${tag}-06-multi`);

    // The Layers tab keeps its list; an expanded row shows the same actions.
    await panel.getByRole('tab', { name: 'Layers' }).click();
    await expect(panel.getByRole('tab', { name: 'Layers' })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.getByRole('tree', { name: 'PDF layers' })).toBeVisible();
    await shot(page, `${tag}-07-layers`);
    if (variant.phone) {
      for (const control of [panel.getByRole('tab', { name: 'Layers' }), panel.getByRole('button', { name: 'Close layers' }).last()]) {
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      }
    }
    await context.close();
  });
}

test('the mini toolbar at the selection still shows its controls after the panel moved to the blocks', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('oo-pdf-mini-toolbar', 'on');
  });
  const fixture = testInfo.outputPath('properties-states.pdf');
  await writeFixture(fixture);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text*="Fernwork document review"]').first().click();
  await expect(page.locator('.oo-pdf-mini-toolbar')).toBeVisible();
  await shot(page, 'mini-01-text');
  await page.locator('.oo-pdf-native-object.type-path').first().click();
  await expect(page.locator('.oo-pdf-mini-toolbar')).toBeVisible();
  await shot(page, 'mini-02-path');
  await context.close();
});
