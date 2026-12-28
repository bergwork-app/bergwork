import { test, expect, type Page } from '@playwright/test';

// The Office editors (Word, Sheets, Slides) and the Documents and PowerPoint viewers were removed on 2026-11-13
// (docs/office/STATUS.md). Old addresses lead to a working tool (sites/fernwork/_redirects, applied by serve.py too;
// old #hashes by tools/js/viewers/legacy-hashes.js), and nothing in the shell offers the removed tools any more.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
});

const activeTab = (page: Page) => page.locator('.tab-content.active');

test('old Office and viewer pages redirect to a working tool', { tag: '@critical' }, async ({ page }) => {
  const cases: [string, RegExp, string][] = [
    ['/tools/word', /\/tools\/converters#documents$/, '#tab-documents'],
    ['/tools/word.html', /\/tools\/converters#documents$/, '#tab-documents'],
    ['/tools/sheets', /\/tools\/viewers#table$/, '#tab-table .oo-sheet'],
    ['/tools/office#sheets', /\/tools\/viewers#table$/, '#tab-table .oo-sheet'],
    ['/tools/docx-viewer', /\/tools\/docx-to-pdf$/, 'main'],
    ['/tools/odt-viewer.html', /\/tools\/odt-to-pdf$/, 'main'],
    ['/tools/rtf-viewer', /\/tools\/rtf-to-pdf$/, 'main'],
  ];
  for (const [from, to, visible] of cases) {
    const response = await page.goto(from);
    expect(response?.status(), from).toBe(200);
    await expect(page, from).toHaveURL(to);
    await expect(page.locator(visible).first(), from).toBeVisible();
  }
});

test('Word and PowerPoint links on Viewers open the viewers with a note, never a blank tab', async ({ page }) => {
  for (const from of ['/tools/slides', '/tools/pptx-viewer', '/tools/viewers#docx', '/tools/viewers#pptx', '/tools/office']) {
    await page.goto(from);
    await expect(page, from).toHaveURL(/\/tools\/viewers#markdown$/);
    await expect(activeTab(page), from).toHaveCount(1);
    await expect(activeTab(page), from).toHaveAttribute('id', 'tab-markdown');
    if (from !== '/tools/office') {
      const note = page.locator('.toast', { hasText: 'Word and PowerPoint files no longer open in Viewers' });
      await expect(note, from).toBeVisible();
      await expect(note.getByRole('button', { name: 'Convert documents' })).toBeVisible();
    }
  }
  // Same page, only the hash changes (no reload): the old hash is still turned away, with the note.
  await page.goto('/tools/viewers#docx');
  await expect(page).toHaveURL(/\/tools\/viewers#markdown$/);
  await page.locator('.toast').getByRole('button', { name: 'Convert documents' }).first().click();
  await expect(page).toHaveURL(/\/tools\/converters#documents$/);
});

test('search, catalog and Recent no longer offer Office, Documents or PowerPoint', async ({ page }) => {
  // A Recent entry stored before the removal must not break the shell.
  await page.addInitScript(() => {
    localStorage.setItem('fw:recent', JSON.stringify([{ leaf: 'viewer-documents', t: Date.now() }, { leaf: 'word', t: Date.now() }, { leaf: 'viewer-table', t: Date.now() }]));
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#tool-map [data-cat="office"]')).toHaveCount(0);
  await expect(page.locator('#tool-map [data-leaf="viewer-documents"], #tool-map [data-leaf="viewer-pptx"]')).toHaveCount(0);
  await expect(page.locator('#tool-map [data-leaf="viewer-table"]')).toHaveCount(1);
  await page.keyboard.press('Control+k');
  const bar = page.getByRole('dialog', { name: 'Search tools' });
  await expect(bar).toBeVisible();
  for (const q of ['word', 'docx', 'powerpoint', 'pptx', 'slides']) {
    await bar.locator('input').fill(q);
    const names = await bar.locator('.fw-cmd__item .fw-cmd__name').allTextContents();
    for (const name of names) expect(name, `search "${q}"`).not.toMatch(/^(Word|Slides|Sheets|Document Viewer|PowerPoint Viewer|DOCX Viewer|ODT Viewer|RTF Viewer|PPTX Viewer)$/);
  }
  await bar.locator('input').fill('excel');
  await expect(bar.locator('.fw-cmd__item .fw-cmd__name', { hasText: 'Table Viewer' }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a Word or PowerPoint file picked on the home page is offered a conversion, not a removed viewer', async ({ page }) => {
  await page.goto('/');
  const input = page.locator('input[type=file]').first();
  await input.setInputFiles({ name: 'letter.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK\u0003\u0004') });
  const veil = page.locator('.fw-veil');
  await expect(veil.locator('.fw-veil__action').first()).toHaveAttribute('data-leaf', 'docx-to-pdf');
  await expect(veil.locator('[data-leaf="viewer-documents"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await input.setInputFiles({ name: 'deck.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: Buffer.from('PK\u0003\u0004') });
  await expect(veil.locator('.fw-veil__action').first()).toBeVisible();
  await expect(veil.locator('[data-leaf="viewer-pptx"]')).toHaveCount(0);
});
