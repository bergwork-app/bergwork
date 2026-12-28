import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  FIXTURES,
  REPO_ROOT,
  openLayers,
  openPdfTools,
  openPropertySection,
  selectAllObjects,
  selectPdfTool,
  uploadPdf,
} from './util';

// Ordinary runs must not rewrite the committed round screenshots; set UPDATE_ROUND_SCREENSHOTS=1 to refresh them.
const OUTPUT = process.env.UPDATE_ROUND_SCREENSHOTS
  ? resolve(REPO_ROOT, 'interne Notiz')
  : resolve(REPO_ROOT, 'test-results/inspector-sections');

async function writeOwnerFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([720, 600]);
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const image = await document.embedPng(readFileSync(resolve(FIXTURES, 'images/img-blue.png')));
  page.drawText('Fernwork document review', { x: 62, y: 522, size: 27, font: bold, color: rgb(0.08, 0.13, 0.22) });
  page.drawText('A clean inspector keeps the document visible while details stay close at hand.', {
    x: 62, y: 480, size: 13, font: regular, color: rgb(0.16, 0.22, 0.31),
  });
  page.drawText('The type controls, appearance and geometry open only when they are needed.', {
    x: 62, y: 454, size: 13, font: regular, color: rgb(0.16, 0.22, 0.31),
  });
  page.drawImage(image, { x: 62, y: 238, width: 185, height: 150 });
  page.drawRectangle({
    x: 306, y: 250, width: 250, height: 126,
    color: rgb(0.93, 0.55, 0.18), borderColor: rgb(0.58, 0.25, 0.06), borderWidth: 3,
  });
  page.drawText('Image', { x: 124, y: 210, size: 11, font: bold, color: rgb(0.25, 0.3, 0.4) });
  page.drawText('Shape', { x: 406, y: 210, size: 11, font: bold, color: rgb(0.25, 0.3, 0.4) });
  writeFileSync(path, await document.save());
}

async function activeRow(page: Page) {
  const row = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active').first();
  await expect(row).toBeVisible();
  return row;
}

async function selectForProperties(page: Page, object: Locator) {
  await object.click();
  await openLayers(page, 'Properties', { expandPropertySections: false });
  return activeRow(page);
}

async function capture(page: Page, name: string) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await page.screenshot({ path: resolve(OUTPUT, `${name}.png`), animations: 'disabled' });
}

const variants = [
  { name: 'desktop-light', viewport: { width: 1440, height: 900 }, scheme: 'light' as const, phone: false },
  { name: 'desktop-dark', viewport: { width: 1440, height: 900 }, scheme: 'dark' as const, phone: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, scheme: 'light' as const, phone: true },
];

for (const variant of variants) {
  test(`owner inspector screenshot set: ${variant.name}`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    mkdirSync(OUTPUT, { recursive: true });
    const context = await browser.newContext({
      viewport: variant.viewport,
      colorScheme: variant.scheme,
      hasTouch: variant.phone,
      isMobile: variant.phone,
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      localStorage.removeItem('fernwork.pdf.properties.sections.v1');
    });
    const fixture = testInfo.outputPath('inspector-owner.pdf');
    await writeOwnerFixture(fixture);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);

    const surface = page.locator('.oo-pdf-page-surface').first();
    const bounds = await surface.boundingBox();
    if (!bounds) throw new Error('PDF surface has no placement bounds.');
    await selectPdfTool(page, 'Comment');
    await page.mouse.click(bounds.x + bounds.width * 0.84, bounds.y + bounds.height * 0.2);
    const commentText = page.locator('.oo-pdf-comment-popover textarea').first();
    await expect(commentText).toBeVisible();
    await commentText.fill('Looks ready for the owner review.');
    await commentText.blur();
    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);

    await selectAllObjects(page);
    const text = page.locator('.oo-pdf-textbox[data-source-text*="Fernwork document review"]').first();
    await expect(text).toBeVisible();
    let row = await selectForProperties(page, text);
    for (const section of ['Text', 'Font', 'Appearance', 'Position & size']) {
      await expect(row.getByRole('button', { name: section, exact: true })).toHaveAttribute('aria-expanded', 'true');
    }
    await capture(page, `${variant.name}-01-text-collapsed`);

    await openPropertySection(row, 'Font');
    await capture(page, `${variant.name}-02-text-font-open`);
    await row.getByRole('combobox', { name: 'Font', exact: true }).click();
    const picker = page.getByRole('listbox', { name: 'Font' });
    await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
    await expect(picker.getByRole('option', { name: /^Montserrat/ })).toBeVisible();
    await capture(page, `${variant.name}-03-text-font-picker`);
    await page.keyboard.press('Escape');

    const image = page.locator('.oo-pdf-imagebox').first();
    await expect(image).toBeVisible();
    row = await selectForProperties(page, image);
    await expect(row.getByRole('button', { name: 'Appearance', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await capture(page, `${variant.name}-04-image`);

    const shape = page.locator('.oo-pdf-native-object.type-path').first();
    await expect(shape).toBeVisible();
    row = await selectForProperties(page, shape);
    await expect(row.getByRole('button', { name: 'Appearance', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await capture(page, `${variant.name}-05-shape`);

    const comment = page.locator('.oo-pdf-object.type-comment').first();
    row = await selectForProperties(page, comment);
    await expect(row.getByRole('button', { name: 'Content', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await capture(page, `${variant.name}-06-comment`);
    await context.close();
  });
}
