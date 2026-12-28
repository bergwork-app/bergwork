import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openPdfTools, switchTab, uploadPdf, selectAllObjects, rotatePage } from './util';

// A document operation queued behind a text edit that the worker rejects
// (here: no font has the typed letter and it needs a font choice; a
// bundled font that draws RUNIC LETTER FEHU turns these red) must
// not fail with that edit's error. The edit keeps its own persistent font
// prompt; the operation runs on the unchanged document. A later Save must
// still fail closed because exporting bytes without that committed edit would
// silently lose the user's change.
const FIXTURE_BASE64 = resolve('test/fixtures/pdf-edit-subset-font.pdf.base64');
const HEADING = 'Quarterly report';

async function openFixture(page: Page, path: string) {
  // Hold the text edit's transaction in flight long enough to queue the
  // document operation behind it, without faking the worker's answer.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__holdNextPdfTransactionMs) {
        const delay = (window as any).__holdNextPdfTransactionMs;
        (window as any).__holdNextPdfTransactionMs = 0;
        (window as any).__heldPdfTransaction = true;
        window.setTimeout(() => post.call(this, message, transfer), delay);
        return;
      }
      post.call(this, message, transfer);
    };
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
}

async function commitMissingGlyphEditHeld(page: Page) {
  const heading = page.locator(`.oo-pdf-textbox[aria-label="PDF text: ${HEADING}"]`);
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await heading.click();
  await page.keyboard.press('F2');
  const editor = page.locator('.oo-pdf-shell textarea:focus');
  await expect(editor).toHaveValue(HEADING);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' ᚠ Q3');
  await page.evaluate(() => { (window as any).__holdNextPdfTransactionMs = 2500; });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__heldPdfTransaction === true)).toBe(true);
}

async function expectSaveBlockedByRejectedEdit(page: Page) {
  let downloaded = false;
  page.once('download', () => { downloaded = true; });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await expect(page.locator('.toast-error')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toBeVisible();
  await page.waitForTimeout(750);
  expect(downloaded).toBe(false);
}

test('a watermark queued behind a rejected text edit applies and keeps the edit\'s own font prompt', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = testInfo.outputPath('pdf-edit-subset-font.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, fixture);
  await commitMissingGlyphEditHeld(page);

  await switchTab(page, 'watermark');
  const panel = page.locator('.oo-pdf-drawer-panel');
  await panel.locator('input[placeholder="Draft"]').fill('QUEUEDMARK');
  await page.getByRole('button', { name: 'Add watermark' }).click();

  // The text edit is refused on its own: the persistent font prompt names it.
  const banner = page.getByRole('alert', { name: 'Font choice required' });
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText('“ᚠ”');

  // The watermark is not blamed for the font and is applied.
  await expect(panel).toContainText(/Applied to 1 of 1 page/u, { timeout: 60_000 });
  await expect(panel).not.toContainText(/Add watermark failed/u);
  await expect(panel).not.toContainText(/font/iu);

  await expectSaveBlockedByRejectedEdit(page);
  expect(errors).toEqual([]);
});

test('a page rotation waiting for a rejected text edit rotates instead of failing with its font error', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = testInfo.outputPath('pdf-edit-subset-font.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, fixture);
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await commitMissingGlyphEditHeld(page);

  // Page organize drains the edit queue before it changes the page.
  await rotatePage(page, 'right');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
    .toBe(before + 1);
  // The edit's own font prompt stays; no rotation failure repeats its error.
  await expect(page.getByRole('alert', { name: 'Font choice required' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.toast').filter({ hasText: /glyph|font/iu })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fernworkLastTextCommitError?.code || ''))
    .not.toBe('queued-predecessor-rejected');

  await expectSaveBlockedByRejectedEdit(page);
  expect(errors).toEqual([]);
});
