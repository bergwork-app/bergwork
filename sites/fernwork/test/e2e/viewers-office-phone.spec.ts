// Documents and Sheets on phones: the document gets the screen. The ribbon starts folded to its tab row (a tap on a
// tab opens the tools, a second tap folds them), the DOCX page preview opens at a readable zoom (the text column
// fits the width instead of the whole page) and the editor fills the work area down to the bottom.
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';

test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const csv = ['id,name,price', ...Array.from({ length: 60 }, (_, i) => `${i},Item ${i},${i}.5`)].join('\n');

async function minimalDocx(paragraphs: string[]) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const body = paragraphs.map((t) => `<w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${t}</w:t></w:r></w:p>`).join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function go(page: Page, hash: string) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto(`/tools/viewers#${hash}`);
}

test('Sheets: the ribbon starts folded and a tab toggles its tools', async ({ page }) => {
  await go(page, 'table');
  await page.locator('#sheet-file').setInputFiles({ name: 'items.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.locator('.oo-sheet-cell[data-row="59"][data-col="1"]')).toHaveText('Item 59');
  const panels = page.locator('#tab-table .oo-ribbon-panels');
  await expect(panels).toBeHidden();
  // The grid gets most of the frame.
  const wrap = await page.locator('#sheet-wrap').boundingBox();
  expect(wrap!.height).toBeGreaterThan(760 * 0.5);
  const home = page.locator('#tab-table .oo-ribbon-tab[data-ribbon-target="home"]');
  await home.tap();
  await expect(panels).toBeVisible();
  await expect(page.locator('#sheet-bold')).toBeVisible();
  await home.tap();
  await expect(panels).toBeHidden();
  await page.locator('#tab-table .oo-ribbon-fold').tap();
  await expect(panels).toBeVisible();
  await expect(page.locator('#tab-table .oo-ribbon-fold')).toHaveAttribute('aria-expanded', 'true');
});

// The tab row of the sheet ribbon ran past the screen on a 390 px phone: "View" was cut off and showed to the right of
// the fold chevron. All six tabs and the chevron fit in one row now.
test('Sheets: every ribbon tab and the fold chevron fit the phone width', async ({ page }) => {
  await go(page, 'table');
  await expect(page.locator('#tab-table .oo-sheet')).toBeVisible();
  const row = page.locator('#tab-table .oo-ribbon-tabs');
  const fold = await page.locator('#tab-table .oo-ribbon-fold').boundingBox();
  const rowBox = await row.boundingBox();
  const tabs = await row.locator('.oo-ribbon-tab').evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { name: e.textContent?.trim(), left: r.left, right: r.right };
  }));
  expect(tabs.map((t) => t.name)).toEqual(['Home', 'Insert', 'Formulas', 'Data', 'Review', 'View']);
  for (const tab of tabs) expect(tab.right, `${tab.name} ends before the chevron`).toBeLessThanOrEqual(fold!.x + 0.5);
  expect(fold!.x + fold!.width, 'chevron at the right end of the row').toBeGreaterThan(rowBox!.x + rowBox!.width - 8);
  expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth), 'the row does not scroll').toBeLessThanOrEqual(1);
});
