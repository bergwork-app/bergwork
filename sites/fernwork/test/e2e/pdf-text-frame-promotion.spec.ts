import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects } from './util';

test('enabling reflow alone preserves the original single line, font and exported pixels', async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    const messages: any[] = [];
    (window as any).__promotionCommands = messages;
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, transfer: any = []) {
      if (message?.payload?.commands) messages.push(structuredClone(message));
      return original.call(this, message, transfer);
    };
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').click();
  if (!await page.locator('.oo-pdf-inspector').isVisible()) {
    await openLayers(page);
  }
  await openPropertySection(page.locator('.oo-pdf-layer-item.is-active'), 'Text');
  const exportRaster = async (name: string) => {
    const path = info.outputPath(`${name}.pdf`);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    await (await download).saveAs(path);
    execFileSync('qpdf', ['--check', path]);
    const prefix = info.outputPath(name);
    execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
    return createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex');
  };
  const before = await exportRaster('before-promotion');
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.getByLabel('Wrap text in a box', { exact: true }).check();
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(revision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.getByLabel('Wrap text in a box', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Wrap text in a box', { exact: true })).toBeDisabled();
  const evidence = await page.evaluate(() => ({ commands: (window as any).__promotionCommands,
    transactions: (window as any).__fernworkPdfSession?.transactionLog }));
  writeFileSync(info.outputPath('promotion-evidence.json'), JSON.stringify(evidence, null, 2));
  const after = await exportRaster('after-promotion');
  expect(after, 'Enabling a text frame without changing dimensions or formatting must not alter the page').toBe(before);
  const effect = evidence.transactions.flatMap((entry: any) => entry.effects || [])
    .find((entry: any) => entry.action === 'text-block.replace');
  expect(effect?.textFrame?.lineCount).toBe(1);
  expect(effect?.afterBinding?.descriptor?.text).toBe('Hello World');
  expect(effect?.afterBinding?.descriptor?.fontSize).toBe(24);
});
