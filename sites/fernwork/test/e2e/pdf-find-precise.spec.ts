import { test, expect, Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, fixturePath, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';

const AH77_PDF = privatePdf('guideline');
const TYPE3_BOOKLET_PDF = privatePdf('type3-booklet');

const PAGE_WIDTH = 420;
const PAGE_HEIGHT = 595;
const FONT_SIZE = 10.4;
const LINE = 'hat heute für die Feuerwehrenfeier Karten gedruckt, die auf die Berei-';

async function makeSearchPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  for (let index = 0; index < 12; index += 1) {
    const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.drawText(`Seite ${index + 1}`, { x: 45, y: 560, size: FONT_SIZE, font });
    if (index === 2) {
      // One long line: the hit must cover "Feuerwehren" only.
      page.drawText(LINE, { x: 45, y: 400, size: FONT_SIZE, font });
      page.drawText('tung der Tische sowie die Auswahl der Lieder.', { x: 45, y: 388, size: FONT_SIZE, font });
    }
    if (index === 6) {
      // A hyphenated occurrence split over two lines.
      page.drawText('Pläne und Listen der Fe-', { x: 45, y: 300, size: FONT_SIZE, font });
      page.drawText('uerwehrenfeier und über Helfer', { x: 45, y: 288, size: FONT_SIZE, font });
      page.drawText('Das städtische Meßtischblatt mit GRÜSSEN', { x: 45, y: 200, size: FONT_SIZE, font });
    }
    if (index === 10) page.drawText('Die Feuerwehren als Gäste', { x: 45, y: 250, size: FONT_SIZE, font });
  }
  writeFileSync(path, await pdf.save());
  return { font };
}

async function openFind(page: Page) {
  await page.keyboard.press('Control+f');
  const search = page.getByRole('searchbox', { name: 'Find in PDF' });
  await expect(search).toBeFocused();
  return search;
}

async function pageZoom(page: Page) {
  const surface = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  if (!surface) throw new Error('No page surface.');
  return surface.width / PAGE_WIDTH;
}

/** The zoom the chrome shows: its zoom button is named by the percentage ("125%"). */
async function displayedZoom(page: Page) {
  const label = await page.getByRole('button', { name: /^\d+%$/ }).filter({ visible: true }).first().textContent();
  return Number.parseFloat(label || '100') / 100;
}

test.describe('Find in PDF', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  // Click test 2026-12-26: the second Ctrl+F appended to the last search ("GeschäftsstelleVorstand", no matches).
  test('the last search is chosen when the field opens again, so typing replaces it', async ({ page }, info) => {
    const file = info.outputPath('find-again.pdf');
    await makeSearchPdf(file);
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const search = await openFind(page);
    await page.keyboard.type('Tische');
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await openFind(page);
    await expect(search).toHaveValue('Tische');
    await page.keyboard.type('Lieder');
    await expect(search).toHaveValue('Lieder');
    // Again in the open field, from the page, and with the magnifier.
    await page.keyboard.press('Control+f');
    await page.keyboard.type('Listen');
    await expect(search).toHaveValue('Listen');
    await search.evaluate((field: HTMLElement) => field.blur());
    await openFind(page);
    await page.keyboard.type('Karten');
    await expect(search).toHaveValue('Karten');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Find in PDF', exact: true }).click();
    await expect(search).toBeFocused();
    await page.keyboard.type('Pläne');
    await expect(search).toHaveValue('Pläne');
  });

  test('highlights only the matched characters, counts k/N and navigates with Enter', { tag: '@critical' }, async ({ page }, testInfo) => {
    const path = testInfo.outputPath('find-precise.pdf');
    const { font } = await makeSearchPdf(path);
    await openPdfTools(page, 'document');
    await uploadPdf(page, path);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const search = await openFind(page);
    const count = page.locator('.oo-pdf-search-count');

    await search.fill('FEUERWEHREN');
    await expect(count).toHaveText('1/3', { timeout: 30_000 });
    const hit = page.locator('.oo-pdf-search-hit.is-active');
    await expect(hit).toHaveCount(1);
    await expect(hit).toBeInViewport();
    const zoom = await pageZoom(page);
    const box = await hit.boundingBox();
    const surface = await hit.locator('xpath=ancestor::*[contains(@class,"oo-pdf-page-surface")]').boundingBox();
    if (!box || !surface) throw new Error('Search hit is not visible.');
    const expectedX = (45 + font.widthOfTextAtSize('hat heute für die ', FONT_SIZE)) * zoom;
    const expectedWidth = font.widthOfTextAtSize('Feuerwehren', FONT_SIZE) * zoom;
    expect(Math.abs(box.x - surface.x - expectedX)).toBeLessThan(2.5);
    expect(Math.abs(box.width - expectedWidth)).toBeLessThan(2.5);
    expect(box.width).toBeLessThan(font.widthOfTextAtSize(LINE, FONT_SIZE) * zoom / 4);
    expect(box.height).toBeLessThan(FONT_SIZE * 1.6 * zoom);

    // Enter / Shift+Enter walk the hits and wrap around.
    await search.press('Enter');
    await expect(count).toHaveText('2/3');
    // The hyphenated hit is highlighted on both of its lines.
    await expect(page.locator('.oo-pdf-search-hit-part.is-active')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-search-hit.is-active')).toBeInViewport();
    await search.press('Enter');
    await expect(count).toHaveText('3/3');
    await search.press('Enter');
    await expect(count).toHaveText('1/3');
    await search.press('Shift+Enter');
    await expect(count).toHaveText('3/3');

    // Case-insensitive, umlaut- and sharp-s-safe.
    await search.fill('MESSTISCHBLATT');
    await expect(count).toHaveText('1/1');
    await search.fill('städtische meßtischblatt');
    await expect(count).toHaveText('1/1');
    await search.fill('grüssen');
    await expect(count).toHaveText('1/1');
    await search.fill('stadtische');
    await expect(count).toHaveText('No matches');
    await search.fill('');
    await expect(count).toHaveText('');
  });

  test('long real document: exact hits, growing count and responsive typing', async ({ page }) => {
    test.skip(!existsSync(AH77_PDF), MISSING_PRIVATE_PDF);
    test.setTimeout(300_000);
    await openPdfTools(page, 'document');
    await uploadPdf(page, AH77_PDF);
    const search = await openFind(page);
    const count = page.locator('.oo-pdf-search-count');
    await search.fill(privateText('guideline', 'word'));
    // The first hits show before all 286 pages are indexed.
    await expect(count).toHaveText(/^1\/\d+$/u, { timeout: 120_000 });
    await expect(count).toHaveText('1/136', { timeout: 240_000 });
    await expect(count).not.toHaveClass(/is-searching/u);
    const hits = page.locator('.oo-pdf-search-hit, .oo-pdf-search-hit-part');
    await expect(hits.first()).toBeVisible();
    const zoom = await displayedZoom(page);
    for (const rect of await hits.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))) {
      // A word, never the 317 pt wide justified line it sits in.
      expect(rect.width).toBeLessThan(80 * zoom);
      expect(rect.height).toBeLessThan(16 * zoom);
    }
    await search.press('Enter');
    await expect(count).toHaveText('2/136');
    await search.press('Shift+Enter');
    await search.press('Shift+Enter');
    await expect(count).toHaveText('136/136');
    await expect(page.locator('.oo-pdf-search-hit.is-active')).toBeInViewport({ timeout: 30_000 });
  });

  test('per-glyph Chrome/Skia PDF finds a phrase as one highlight', async ({ page }) => {
    test.skip(!existsSync(TYPE3_BOOKLET_PDF), MISSING_PRIVATE_PDF);
    test.setTimeout(180_000);
    await openPdfTools(page, 'document');
    await uploadPdf(page, TYPE3_BOOKLET_PDF);
    const search = await openFind(page);
    await search.fill(privateText('type3-booklet', 'phrase'));
    const count = page.locator('.oo-pdf-search-count');
    await expect(count).toHaveText(/^1\/\d+$/u, { timeout: 120_000 });
    await expect(count).not.toHaveClass(/is-searching/u, { timeout: 120_000 });
    const hit = page.locator('.oo-pdf-search-hit.is-active');
    await expect(hit).toHaveCount(1);
    await expect(page.locator('.oo-pdf-search-hit-part.is-active')).toHaveCount(0);
    const box = await hit.boundingBox();
    const zoom = await displayedZoom(page);
    // The phrase in the 18 pt title: one box, about the phrase wide.
    expect(box!.width).toBeGreaterThan(90 * zoom);
    expect(box!.width).toBeLessThan(170 * zoom);
    expect(box!.height).toBeLessThan(30 * zoom);
  });
});
