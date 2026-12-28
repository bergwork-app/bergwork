import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createPdfToolkit } from 'pdfstudio';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, clearToasts, extractPdfText, fixturePath, validatePdfWithExternalReaders, saveWorkspaceFromSettings } from './util';

async function holdFirstSuccessfulPdfiumOpen(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const gate = { held: 0, release: null as null | (() => void) };
    (window as any).__securityOpenGate = gate;
    window.Worker = class HeldOpenWorker extends NativeWorker {
      private heldListeners = new Map<EventListenerOrEventListenerObject, EventListener>();
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
      }
      addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
        if (type !== 'message') return super.addEventListener(type, listener, options);
        const wrapped: EventListener = event => {
          const message = (event as MessageEvent).data;
          const deliver = () => {
            if (typeof listener === 'function') listener.call(this, event);
            else listener.handleEvent(event);
          };
          if (message?.type === 'openSession' && message?.ok === true && gate.held === 0) {
            gate.held = 1;
            gate.release = deliver;
            return;
          }
          deliver();
        };
        this.heldListeners.set(listener, wrapped);
        super.addEventListener(type, wrapped, options);
      }
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
        const wrapped = this.heldListeners.get(listener);
        if (wrapped) {
          this.heldListeners.delete(listener);
          return super.removeEventListener(type, wrapped, options);
        }
        return super.removeEventListener(type, listener, options);
      }
    } as typeof Worker;
  });
}

test.describe('Security tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T1-9 AES-256 permission export requires an owner password and is valid', async ({ page }) => {
    await openPdfTools(page, 'security');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'security');
    await clearToasts(page);

    const exportButton = page.getByRole('button', { name: 'Export protected copy' });
    await expect(exportButton).toBeDisabled();
    await expect(page.getByText(/AES-256 encryption/)).toBeVisible();
    await page.getByLabel('Owner password').fill('owner-test');
    // Readers may do everything until the user switches a permission off.
    for (const label of ['Print', 'Change content and pages', 'Copy text and images', 'Add or change comments']) {
      await expect(page.getByRole('switch', { name: label })).toBeChecked();
    }
    await page.getByRole('switch', { name: 'Print' }).uncheck();
    await page.getByRole('switch', { name: 'Change content and pages' }).uncheck();
    await page.getByRole('switch', { name: 'Copy text and images' }).uncheck();
    await expect(exportButton).toBeEnabled();

    const { bytes, path, name } = await clickAndDownload(
      page,
      () => exportButton.click(),
      'sec-perms',
    );
    expect(name.toLowerCase()).toMatch(/\.pdf$/);
    const toolkit = await createPdfToolkit();
    const info = await toolkit.getInfo(bytes, { password: '' });
    expect(info.pageCount).toBe(2);
    expect(info.encrypted).toBe(true);
    expect(info.encryption?.bits).toBe(256);
    expect(info.encryption?.method).toBe('AESv3');
    expect(info.encryption?.permissions.print).toBe(false);
    expect(info.encryption?.permissions.modify).toBe(false);
    expect(info.encryption?.permissions.extract).toBe(false);
    expect(bytes.toString('latin1')).toMatch(/\/Encrypt/);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('each permission checkbox restricts only its own permission (pdfinfo)', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'security');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'security');
    const panel = page.locator('.oo-pdf-drawer').first();
    await panel.getByLabel('Owner password').fill('owner-perm');
    await panel.getByLabel('Opening password (optional)').fill('open-perm');
    await panel.getByLabel('Confirm opening password').fill('open-perm');
    const allowed = { print: 'yes', copy: 'yes', change: 'yes', addNotes: 'yes' };
    const cases: Array<[string[], Partial<typeof allowed>]> = [
      [[], {}],
      [['Print'], { print: 'no' }],
      [['Change content and pages'], { change: 'no' }],
      [['Copy text and images'], { copy: 'no' }],
      [['Add or change comments'], { addNotes: 'no' }],
      // The audit case: copy restricted, comments left allowed.
      [['Print', 'Change content and pages', 'Copy text and images'], { print: 'no', change: 'no', copy: 'no' }],
    ];
    const labels = ['Print', 'Change content and pages', 'Copy text and images', 'Add or change comments'];
    for (const [index, [checked, restricted]] of cases.entries()) {
      // A switch that is off takes the permission away.
      for (const label of labels) await panel.getByRole('switch', { name: label }).setChecked(!checked.includes(label));
      const { path } = await clickAndDownload(
        page, () => panel.getByRole('button', { name: 'Export protected copy' }).click(), `sec-permission-${index}`,
      );
      const info = spawnSync('pdfinfo', ['-upw', 'open-perm', path], { encoding: 'utf8' });
      expect(info.status, info.stderr).toBe(0);
      const encrypted = info.stdout.split('\n').find(line => line.startsWith('Encrypted:')) || '';
      const reported = Object.fromEntries([...encrypted.matchAll(/(print|copy|change|addNotes):(yes|no)/g)]
        .map(match => [match[1], match[2]]));
      expect(reported, `${checked.join(' + ') || 'no checkbox'}: ${encrypted}`).toEqual({ ...allowed, ...restricted });
    }
  });

  test('optional opening password is confirmed and required to open the export', async ({ page }) => {
    await openPdfTools(page, 'security');
    await uploadPdf(page, 'form-simple.pdf');
    await switchTab(page, 'security');
    const panel = page.locator('.oo-pdf-drawer').first();
    await panel.getByLabel('Owner password').fill('owner-secret');
    await panel.getByLabel('Opening password (optional)').fill('reader-secret');
    await panel.getByLabel('Confirm opening password').fill('different');
    const exportButton = panel.getByRole('button', { name: 'Export protected copy' });
    await expect(exportButton).toBeDisabled();
    await expect(panel.getByRole('alert')).toContainText('do not match');
    await panel.getByLabel('Confirm opening password').fill('reader-secret');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const project = await clickAndDownload(page, () => saveWorkspaceFromSettings(page), 'sec-password-project');
    expect(project.bytes.toString('utf8')).not.toContain('reader-secret');
    expect(project.bytes.toString('utf8')).not.toContain('owner-secret');
    const stored = await page.evaluate(() => JSON.stringify(Object.fromEntries(
      Array.from({ length: localStorage.length }, (_, index) => {
        const key = localStorage.key(index) || '';
        return [key, localStorage.getItem(key)];
      }),
    )));
    expect(stored).not.toContain('reader-secret');
    expect(stored).not.toContain('owner-secret');
    const { bytes, path } = await clickAndDownload(page, () => exportButton.click(), 'sec-opening-password');
    const toolkit = await createPdfToolkit();
    await expect(toolkit.getInfo(bytes, { password: '' })).rejects.toThrow();
    await expect(toolkit.getInfo(bytes, { password: 'wrong' })).rejects.toThrow();
    expect((await toolkit.getInfo(bytes, { password: 'reader-secret' })).pageCount).toBe(1);
    const unlocked = await toolkit.unlock(bytes, { password: 'reader-secret' });
    const pdf = await parsePdf(Buffer.from(unlocked));
    expect(pdf.getForm().getFields().length).toBeGreaterThan(0);
    expect(validatePdfWithExternalReaders(path, 'reader-secret').length).toBeGreaterThan(0);
  });

  test('T1-9 flatten annotations downloads a PDF', async ({ page }) => {
    await openPdfTools(page, 'security');
    await uploadPdf(page, 'form-simple.pdf');
    await switchTab(page, 'optimize');
    await clearToasts(page);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

    const { bytes, path } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Flatten', exact: true }).click(),
      'sec-flatten',
    );
    const doc = await parsePdf(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(0);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('export actions stay disabled until the native session finishes opening', async ({ page }) => {
    await holdFirstSuccessfulPdfiumOpen(page);
    await openPdfTools(page, 'optimize');
    await uploadPdf(page, 'form-simple.pdf');
    await expect.poll(() => page.evaluate(() => (window as any).__securityOpenGate.held)).toBe(1);
    await switchTab(page, 'optimize');
    await expect(page.getByRole('button', { name: 'Optimize images' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Flatten', exact: true })).toBeDisabled();
    await switchTab(page, 'security');
    await page.getByLabel('Owner password').fill('owner-test');
    await page.getByRole('switch', { name: 'Copy text and images' }).uncheck();
    await expect(page.getByRole('button', { name: 'Export protected copy' })).toBeDisabled();

    await page.evaluate(() => {
      const gate = (window as any).__securityOpenGate;
      if (typeof gate?.release !== 'function') throw new Error('The PDFium open response was not held.');
      const release = gate.release;
      gate.release = null;
      release();
    });
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(page.getByRole('button', { name: 'Export protected copy' })).toBeEnabled();
    await switchTab(page, 'optimize');
    await expect(page.getByRole('button', { name: 'Optimize images' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Flatten', exact: true })).toBeEnabled();
    const { bytes, path } = await clickAndDownload(
      page, () => page.getByRole('button', { name: 'Flatten', exact: true }).click(), 'sec-opening-flatten',
    );
    expect((await parsePdf(bytes)).getPageCount()).toBeGreaterThan(0);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('T1-9 unlock password-protected PDF without rasterizing it', async ({ page }) => {
    const encrypted = fixturePath('encrypted.pdf');

    await openPdfTools(page, 'security');
    // No need to upload a "normal" PDF first; the unlock flow takes its own file input.
    await switchTab(page, 'security');
    await clearToasts(page);

    const panel = page.locator('.oo-pdf-drawer').first();
    await panel.getByRole('radio', { name: 'Unlock' }).check();
    await panel.getByLabel('Encrypted PDF').setInputFiles(encrypted);
    await panel.getByLabel('Password', { exact: true }).fill('test123');
    const { bytes, path } = await clickAndDownload(
      page,
      () => panel.getByRole('button', { name: 'Unlock' }).click(),
      'sec-unlock',
    );
    const doc = await parsePdf(bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(await extractPdfText(bytes)).toContain('Hello World');
    expect(await (await createPdfToolkit()).isEncrypted(bytes)).toBe(false);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('prompts for a protected PDF password during normal editor import', async ({ page }) => {
    await openPdfTools(page, 'document');
    const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
    await input.setInputFiles(fixturePath('encrypted.pdf'));
    const dialog = page.getByRole('dialog', { name: 'Password required' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Password').fill('wrong');
    await dialog.getByRole('button', { name: 'Open PDF' }).click();
    await expect(dialog.getByRole('alert')).toContainText('did not unlock');
    await dialog.getByLabel('Password').fill('test123');
    await dialog.getByRole('button', { name: 'Open PDF' }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect(page.locator('.oo-pdf-doc-tab')).toContainText('encrypted.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const exported = await clickAndDownload(
      page,
      async () => {
        await page.getByRole('button', { name: /^Save PDF$/ }).click();
        await page.getByRole('button', { name: 'Save without password' }).click();
      },
      'protected-editor-import',
    );
    expect(await extractPdfText(exported.bytes)).toContain('Hello World');
    expect(await (await createPdfToolkit()).isEncrypted(exported.bytes)).toBe(false);
  });
});
