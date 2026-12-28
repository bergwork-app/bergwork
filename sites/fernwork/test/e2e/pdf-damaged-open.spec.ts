import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openPdfTools, externalPdf, missingExternalPdf } from './util';

// Writers such as pdfTeX put the page tree, catalog and xref at the end of the
// file, so a truncated download keeps its page objects but loses every way to
// reach them. PDF.js, qpdf and PDFium all refuse such a file ("This PDF
// appears damaged or incomplete") although the pages themselves are intact.
function pageTreeLastPdf(pageCount: number) {
  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageNumbers: number[] = [];
  const pagesNumber = 3 * pageCount + 2;
  for (let index = 1; index <= pageCount; index += 1) {
    const content = `BT /F1 36 Tf 60 400 Td (Recovered page ${index}) Tj ET`;
    const contentNumber = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    pageNumbers.push(add(`<< /Type /Page /Parent ${pagesNumber} 0 R /MediaBox [0 0 500 500] ` +
      `/Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contentNumber} 0 R >>`));
    add(`<< /Producer (page tree last) /Filler (${'x'.repeat(40)}) >>`);
  }
  add(`<< /Type /Pages /Kids [${pageNumbers.map(number => `${number} 0 R`).join(' ')}] /Count ${pageCount} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesNumber} 0 R >>`);
  let body = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  let truncateAt = 0;
  objects.forEach((object, index) => {
    if (index + 1 === pagesNumber) truncateAt = Buffer.byteLength(body, 'latin1');
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const complete = Buffer.from(body, 'latin1');
  // Cut in the middle of the page tree object, like an interrupted download.
  return { complete, truncated: complete.subarray(0, truncateAt + 20) };
}

async function openRaw(page: Page, path: string) {
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
}

test.describe('Damaged PDFs', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
        sessionStorage.clear();
        // The storage notice would cover the empty workspace's error card.
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      } catch {}
    });
  });

  test('a truncated PDF opens its surviving pages behind a persistent warning', { tag: '@critical' }, async ({ page }) => {
    test.setTimeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-damaged-'));
    const { complete, truncated } = pageTreeLastPdf(5);
    const path = join(dir, 'truncated.pdf');
    writeFileSync(path, truncated);
    writeFileSync(join(dir, 'complete.pdf'), complete);
    // The fixture really is unreadable for other engines.
    expect(spawnSync('pdfinfo', [path], { encoding: 'utf8' }).status).not.toBe(0);
    expect(spawnSync('pdfinfo', [join(dir, 'complete.pdf')], { encoding: 'utf8' }).status).toBe(0);

    await openPdfTools(page, 'document');
    await openRaw(page, path);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(5);
    const banner = page.getByRole('alert', { name: 'Damaged PDF recovered' });
    await expect(banner).toContainText('5 pages could be recovered');
    await expect(banner).toContainText('Check every page before relying on this copy');
    await page.waitForTimeout(6_000);
    await expect(banner).toBeVisible();

    const exported = await (async () => {
      const pending = page.waitForEvent('download', { timeout: 60_000 });
      await page.getByRole('button', { name: /^Save PDF$/ }).click();
      const download = await pending;
      const target = join(dir, 'recovered-export.pdf');
      await download.saveAs(target);
      return target;
    })();
    const text = spawnSync('pdftotext', [exported, '-'], { encoding: 'utf8' });
    expect(text.status, text.stderr).toBe(0);
    for (let index = 1; index <= 5; index += 1) expect(text.stdout).toContain(`Recovered page ${index}`);
    expect(text.stdout.indexOf('Recovered page 1')).toBeLessThan(text.stdout.indexOf('Recovered page 5'));

    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toBeHidden();
  });

  test('empty and non-PDF files keep a clear, persistent error', async ({ page }) => {
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-damaged-'));
    const empty = join(dir, 'empty.pdf');
    const notPdf = join(dir, 'not-a-pdf.pdf');
    writeFileSync(empty, Buffer.alloc(0));
    writeFileSync(notPdf, 'This is plain text that was renamed to .pdf by mistake.\n');
    await openPdfTools(page, 'document');

    const error = page.getByRole('alert', { name: 'PDF could not be opened' });
    await openRaw(page, empty);
    await expect(error).toContainText(/empty/i, { timeout: 30_000 });
    await page.waitForTimeout(6_000);
    await expect(error).toBeVisible();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);

    await openRaw(page, notPdf);
    await expect(error).toContainText('not a PDF', { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
    await error.getByRole('button', { name: 'Dismiss' }).click();
    await expect(error).toBeHidden();
  });

  // pdfjs/issue15590.pdf: the catalog's /Pages is a JavaScript action. PDF.js
  // shows a made-up blank page that PDFium, qpdf and pdf-lib cannot address,
  // so rotation, stamps and Save failed one by one.
  test('a PDF without any page object opens as a real blank page', async ({ page }) => {
    test.setTimeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-damaged-'));
    const path = join(dir, 'pages-is-action.pdf');
    writeFileSync(path, '%PDF-1.7\n\ntrailer\n<<\n/Root 1 0 R\n>>\n\n1 0 obj\n<<\n/Type /Catalog\n/Pages 2 0 R\n'
      + '/OpenAction 2 0 R\n>>\nendobj\n\n2 0 obj\n<<\n/S /JavaScript\n/JS(app.alert(1);)\n>>\nendobj\n\n%%EOF\n');
    expect(spawnSync('qpdf', ['--check', path], { encoding: 'utf8' }).status).not.toBe(0);

    await openPdfTools(page, 'document');
    await openRaw(page, path);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1);
    const banner = page.getByRole('alert', { name: 'Damaged PDF recovered' });
    await expect(banner).toContainText('It has no readable page, so it opens as a blank page.');

    const pending = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('button', { name: /^Save PDF$/ }).click();
    const target = join(dir, 'blank-export.pdf');
    await (await pending).saveAs(target);
    const check = spawnSync('qpdf', ['--check', target], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
    expect(spawnSync('pdfinfo', [target], { encoding: 'utf8' }).stdout).toMatch(/Pages:\s+1\b/);
  });

  test('a page tree that only contains itself is refused with the calm damaged message', async ({ page }) => {
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-damaged-'));
    const path = join(dir, 'circular.pdf');
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [2 0 R] /Count 1 >>'];
    let body = '%PDF-1.7\n';
    const offsets: number[] = [];
    objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
    const xref = body.length;
    body += `xref\n0 3\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
    body += `trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    writeFileSync(path, body);
    await openPdfTools(page, 'document');
    await openRaw(page, path);
    const error = page.getByRole('alert', { name: 'PDF could not be opened' });
    await expect(error).toContainText('This PDF appears damaged or incomplete', { timeout: 30_000 });
    await expect(error).not.toContainText('circular');
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
  });

  test('truncated arXiv paper recovers its 15 pages', async ({ page }) => {
    const truncated = externalPdf('FERNWORK_TRUNCATED_ARXIV_PDF', 'external-arxiv-1706.03762v7-cut60.pdf');
    test.skip(!existsSync(truncated), missingExternalPdf(truncated));
    test.setTimeout(120_000);
    expect(readFileSync(truncated).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    await openPdfTools(page, 'document');
    await openRaw(page, truncated);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 90_000 });
    await expect(page.getByRole('alert', { name: 'Damaged PDF recovered' })).toContainText('15 pages could be recovered');
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(15);
  });
});
