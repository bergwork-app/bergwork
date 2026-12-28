import { test, expect, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearToasts, clickAndDownload, fixturePath, openPdfTools, switchTab, uploadPdf, closeToolsDrawer } from './util';

// Owner-password ("permissions only") PDFs open without a password. The editor
// decrypts them on open, so every pdf-lib step (inspection, stamps, metadata,
// bookmarks, Save) works on readable bytes, and says calmly that saved copies
// carry no restrictions.

function ownerOnlyPdf(dir: string, name: string, cryptArgs: string[]) {
  const output = join(dir, name);
  execFileSync('qpdf', [
    '--allow-weak-crypto', '--encrypt', '', 'owner-secret', ...cryptArgs, '--print=none', '--modify=none', '--',
    fixturePath('text-basic.pdf'), output,
  ]);
  // Encrypted, but it opens without a password.
  expect(spawnSync('qpdf', ['--is-encrypted', output]).status).toBe(0);
  expect(spawnSync('qpdf', ['--requires-password', output]).status).toBe(3);
  return output;
}

async function openSession(page: Page, path: string, panel: string) {
  await openPdfTools(page, panel);
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

function pdfInfoTitle(path: string) {
  return /^Title:\s*(.*)$/mu.exec(execFileSync('pdfinfo', [path], { encoding: 'utf8' }))?.[1]?.trim();
}

test.describe('Protected PDFs', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
  });

  test('an owner-password PDF opens decrypted: watermark, metadata and Save work, and the notice says so', { tag: '@critical' }, async ({ page }) => {
    test.setTimeout(180_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-protected-'));
    const source = ownerOnlyPdf(dir, 'owner-only-aes256.pdf', ['256']);
    await openSession(page, source, 'watermark');
    await expect(page.getByRole('dialog', { name: 'Password required' })).toHaveCount(0);

    // The edits first: before decrypt-on-open the watermark was refused and the title was written as plain text
    // into the encrypted file.
    await switchTab(page, 'watermark');
    const before = await revision(page);
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill('ENTWURF');
    await page.getByRole('button', { name: 'Add watermark', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 90_000 }).toBe(before + 1);

    await switchTab(page, 'metadata');
    await clearToasts(page);
    await expect(page.getByLabel('Title')).toHaveValue('Basic text fixture');
    await page.getByLabel('Title').fill('Unlocked title Ärger');

    const output = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'owner-only');
    // An unprotected copy with readable strings, not plain text written into an encrypted file.
    expect(spawnSync('qpdf', ['--is-encrypted', output.path]).status).toBe(2);
    expect(spawnSync('qpdf', ['--check', output.path]).status).toBe(0);
    expect(pdfInfoTitle(output.path)).toBe('Unlocked title Ärger');
    const text = execFileSync('pdftotext', [output.path, '-'], { encoding: 'utf8' });
    expect(text).toContain('ENTWURF');

    const notice = page.getByRole('status', { name: 'PDF protection removed' });
    await expect(notice).toContainText('This PDF had usage restrictions');
    await expect(notice).toContainText('restricted printing, changing content');
    await expect(notice).toContainText('Save writes it without these restrictions');
    await switchTab(page, 'security');
    await expect(page.locator('.oo-pdf-drawer-panel')).toContainText('came with usage restrictions');
    await closeToolsDrawer(page);
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toBeHidden();
  });

  test('an RC4 owner-password PDF keeps its metadata readable after Save', async ({ page }) => {
    test.setTimeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-protected-'));
    const source = ownerOnlyPdf(dir, 'owner-only-rc4.pdf', ['128', '--use-aes=n']);
    await openSession(page, source, 'metadata');
    await switchTab(page, 'metadata');
    await clearToasts(page);
    await page.getByLabel('Author').fill('Records office');
    const output = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'owner-only-rc4');
    expect(spawnSync('qpdf', ['--is-encrypted', output.path]).status).toBe(2);
    const info = execFileSync('pdfinfo', [output.path], { encoding: 'utf8' });
    expect(info).toMatch(/^Author:\s*Records office$/mu);
    // The title was not edited and keeps the original's value.
    expect(info).toMatch(/^Title:\s*Basic text fixture$/mu);
    await expect(page.getByRole('status', { name: 'PDF protection removed' })).toBeVisible();
  });

  test('a PDF with a user password says that saved copies have no password', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('encrypted.pdf'));
    const passwordDialog = page.getByRole('dialog', { name: 'Password required' });
    await passwordDialog.getByLabel('Password').fill('test123');
    await passwordDialog.getByRole('button', { name: 'Open PDF' }).click();
    await expect(page.getByRole('status', { name: 'PDF protection removed' }))
      .toContainText('Saved copies have no password', { timeout: 30_000 });
  });
});

// PDF.js refuses some files PDFium and qpdf read. The editor repairs them with
// qpdf (or rebuilds the page tree) and opens the repaired copy.
test.describe('PDFs that PDF.js refuses', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
  });

  test('a page stored as a stream object opens from a rebuilt page tree', async ({ page }) => {
    test.setTimeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-dialect-'));
    const path = join(dir, 'page-is-stream.pdf');
    const content = 'BT /F1 16 Tf 10 60 Td (Page dictionary is a stream) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 4 0 R '
        + '/Resources << /Font << /F1 5 0 R >> >> /Length 0 >>\nstream\n\nendstream',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let body = '%PDF-1.5\n';
    const offsets: number[] = [];
    objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
    const xref = body.length;
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    writeFileSync(path, body, 'latin1');

    await openPdfTools(page, 'document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1);
    await expect(page.getByRole('alert', { name: 'Damaged PDF recovered' })).toContainText('1 page could be recovered');
    const output = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-is-stream');
    expect(execFileSync('pdftotext', [output.path, '-'], { encoding: 'utf8' })).toContain('Page dictionary is a stream');
  });

  test('pdf.js bug1978317 (corpus fixture) opens after a qpdf rewrite with a quiet notice', async ({ page }) => {
    const fixture = process.env.FERNWORK_PDF_CORPUS_BUG1978317
      || join(homedir(), 'Workspace/bergwork-pdf-corpus/pdfjs/bug1978317.pdf');
    test.skip(!existsSync(fixture), 'corpus fixture missing');
    test.setTimeout(180_000);
    await openPdfTools(page, 'document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixture);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByRole('status', { name: 'PDF repaired' })).toContainText('rebuilt when it was opened');
    await expect(page.getByRole('alert', { name: 'Damaged PDF recovered' })).toHaveCount(0);
  });
});

test.describe('Password choices', () => {
  test.setTimeout(180_000);
  async function prompt(page: Page) {
    await openPdfTools(page, 'document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('encrypted.pdf'));
    const dialog = page.getByRole('dialog', { name: 'Password required' });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('the password input receives the first keystroke', async ({ page }) => {
    const dialog = await prompt(page);
    const field = dialog.getByLabel('Password');
    await expect(field).toBeFocused();
    await page.keyboard.type('wrong');
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.type('test123');
    await expect(field).toHaveValue('test123');
  });

  for (const width of [1000, 390]) test('ask before writing an unprotected file at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(width => {
      localStorage.setItem('oo-theme', width === 390 ? 'dark' : 'light');
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    }, width);
    const dialog = await prompt(page);
    await page.screenshot({ path: info.outputPath('opening.png') });
    await expect(dialog).toContainText('Saved copies have no password');
    await dialog.getByLabel('Password').fill('test123');
    await dialog.getByRole('button', { name: 'Open PDF' }).click();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await switchTab(page, 'document');
    const notice = page.getByRole('status', { name: 'PDF protection removed' });
    await expect(notice).toBeVisible();
    await page.screenshot({ path: info.outputPath('notice.png') });
    await expect.poll(() => notice.evaluate(n => {
      const r = n.getBoundingClientRect();
      return [r.left + 5, r.right - 5].every(x => n.contains(document.elementFromPoint(x, r.top + r.height / 2)));
    })).toBe(true);
    await notice.getByRole('button', { name: 'Dismiss' }).click({ timeout: 5000 });
    const downloads: string[] = [];
    page.on('download', item => downloads.push(item.suggestedFilename()));
    const choice = page.getByRole('dialog', { name: 'Save protected PDF' });
    await page.keyboard.press('Control+s');
    await expect(choice).toBeVisible();
    await page.screenshot({ path: info.outputPath('choice.png') });
    await choice.getByRole('button', { name: 'Cancel' }).click();
    await expect(choice).toBeHidden();
    expect(downloads).toEqual([]);
    await page.keyboard.press('Control+s');
    const first = page.waitForEvent('download');
    await choice.getByRole('button', { name: 'Save without password' }).click();
    await first;
    const second = page.waitForEvent('download');
    await page.keyboard.press('Control+s');
    await second;
    expect(downloads).toHaveLength(2);
  });

  test('protect opens Security and the next Save asks again before exporting cleartext', async ({ page }) => {
    const dialog = await prompt(page);
    await dialog.getByLabel('Password').fill('test123');
    await dialog.getByRole('button', { name: 'Open PDF' }).click();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const downloads: string[] = [];
    page.on('download', item => downloads.push(item.suggestedFilename()));
    await page.keyboard.press('Control+s');
    await page.getByRole('button', { name: 'Protect with password' }).click({ timeout: 5000 });
    const protect = page.getByRole('button', { name: 'Export protected copy' });
    await expect(protect).toBeVisible();
    await closeToolsDrawer(page);
    await page.keyboard.press('Control+s');
    const choice = page.getByRole('dialog', { name: 'Save protected PDF' });
    await expect(choice).toBeVisible();
    expect(downloads).toEqual([]);
    const first = page.waitForEvent('download');
    await choice.getByRole('button', { name: 'Save without password' }).click();
    await first;
    const second = page.waitForEvent('download');
    await page.keyboard.press('Control+s');
    await second;
    expect(downloads).toHaveLength(2);
  });
});
