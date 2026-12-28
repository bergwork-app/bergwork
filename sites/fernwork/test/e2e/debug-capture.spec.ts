import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { REPO_ROOT, selectAllObjects, uploadPdf } from './util';

const REPORT_ROOT = process.env.FERNWORK_REPORT_DIR || join(REPO_ROOT, 'test', 'reports');

async function openWithDebug(page: Page, debug: '1' | '0', sessionId: string) {
  await page.addInitScript(id => {
    try {
      localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      sessionStorage.setItem('fernwork.debug.session', id);
    } catch { /* storage unavailable */ }
  }, sessionId);
  await page.goto(`/tools/pdf-tools?debug=${debug}#document`);
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
}

test.describe('debug report capture', () => {
  const sessionId = `e2e-debug-capture-${Date.now()}`;
  const sessionDir = join(REPORT_ROOT, sessionId);

  test.afterAll(() => {
    rmSync(sessionDir, { recursive: true, force: true });
  });

  test('is inert outside debug mode', async ({ page }) => {
    await openWithDebug(page, '0', `${sessionId}-off`);
    await expect(page.locator('[data-debug-badge]')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Shift+KeyB');
    await expect(page.locator('[data-debug-report-dialog]')).toHaveCount(0);
    // The ring buffer still records events for automated checks.
    const events = await page.evaluate(() => (window as any).__fernworkDebugLog?.entries?.length ?? -1);
    expect(events).toBeGreaterThanOrEqual(0);
  });

  test('hotkey writes a report folder with note, log and state', async ({ page }) => {
    test.setTimeout(90_000);
    await openWithDebug(page, '1', sessionId);
    await expect(page.locator('[data-debug-badge]')).toBeVisible();
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await selectAllObjects(page);
    const textbox = page.locator('.oo-pdf-textbox').first();
    await expect(textbox).toBeVisible();
    await textbox.click();

    await page.keyboard.press('ControlOrMeta+Shift+KeyB');
    const dialog = page.locator('[data-debug-report-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Report description').fill('Selection box looks wrong');
    await dialog.getByLabel('Report description').press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.toast').filter({ hasText: 'Report saved' })).toBeVisible({ timeout: 10_000 });

    expect(existsSync(join(sessionDir, 'index.md'))).toBe(true);
    const folders = readdirSync(sessionDir).filter(name => /^\d+-/.test(name));
    expect(folders).toEqual(['01-selection-box-looks-wrong']);
    const folder = join(sessionDir, folders[0]);
    const note = readFileSync(join(folder, 'note.md'), 'utf8');
    expect(note).toContain('kind: bug');
    expect(note).toContain('# Bug: Selection box looks wrong');
    expect(note).toContain('PDF: text-basic.pdf');
    expect(note).toContain('- Tool: select');
    expect(note).toContain('<- report captured');

    const events = readFileSync(join(folder, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const names = new Set(events.map(entry => entry.event));
    for (const name of ['ui.document', 'ui.tool', 'ui.selection', 'ui.click', 'engine.response', 'report.captured']) {
      expect(names, `missing ${name}`).toContain(name);
    }
    expect(events.some(entry => entry.event === 'ui.click' && entry.data?.label === 'Edit PDF')).toBe(true);
    expect(note).toContain('ui.click `{"label":"Edit PDF"');
    expect(note).not.toMatch(/engine\.response `\{"type":"render/);
    expect(existsSync(join(folder, 'screenshot.png')), 'plain Save takes no screenshot').toBe(false);
    const state = JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8'));
    expect(state.pdf.document.name).toBe('text-basic.pdf');
    expect(state.pdf.tool).toBe('select');
    expect(state.pdf.selection?.type).toBe('text');
    expect(state.pdf.selectedObjectBoxes.length).toBeGreaterThan(0);
    expect(state.sessionId).toBe(sessionId);

    // "Save + screenshot" asks the server to capture exactly this window's area.
    let posted: any = null;
    await page.route('**/__debug/report', async route => {
      posted = JSON.parse(route.request().postData() || '{}');
      // No real screen capture from tests.
      await route.continue({ postData: JSON.stringify({ ...posted, captureScreen: false }) });
    });
    await page.keyboard.press('ControlOrMeta+Shift+KeyB');
    await dialog.getByLabel('Report description').fill('With screenshot');
    await dialog.getByRole('button', { name: 'Save + screenshot' }).click();
    await expect.poll(() => posted).not.toBeNull();
    expect(posted.captureScreen).toBe(true);
    const size = await page.evaluate(() => ({ width: window.outerWidth, height: window.outerHeight }));
    expect(posted.screenshotRegion).toMatchObject(size);
    await expect.poll(() => readdirSync(sessionDir).filter(name => /^\d+-/.test(name)).length).toBe(2);
  });

  test('keeps the recent log across a reload in debug mode', async ({ page }) => {
    await openWithDebug(page, '1', `${sessionId}-reload`);
    await page.locator('body').press('Escape');
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
    const events = await page.evaluate(() => (window as any).__fernworkDebugLog.entries.map((entry: any) => entry.event));
    const reloadAt = events.indexOf('debug.page-loaded');
    expect(reloadAt).toBeGreaterThan(0);
    expect(events.slice(0, reloadAt)).toContain('ui.key');
  });
});
