import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { collectInPage, locateProbedLine, TEXT_FIDELITY_CSS } from '../../../../packages/pdf-editor/scripts/text-fidelity-target.mjs';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

async function open(page: Page) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Hello World"]')).toBeVisible();
}

test('the fidelity probe finds its line in a fresh session and reads back the pre-edit', async ({ page, context }) => {
  await open(page);
  const probe = (await page.evaluate(collectInPage, { pages: 1 })).find(line => line.text === 'Hello World')!;
  const next = await context.newPage();
  await open(next);
  const key = await locateProbedLine(next, probe);
  expect(key).toBeTruthy();
  const line = next.locator(`[data-selection-key="${key}"]`);
  await expect(line).toHaveAttribute('data-current-text', probe.text);
  await line.dblclick();
  await expect(line.locator('textarea')).toBeFocused();
  await next.keyboard.press('End');
  await next.keyboard.type(' ed');
  await next.keyboard.press('Escape');
  await expect(line).toHaveAttribute('data-current-text', probe.text + ' ed');
  await expect(line.locator('textarea')).toHaveCount(0);
  await next.keyboard.press('Control+z');
  await expect(line).toHaveAttribute('data-current-text', probe.text);
  expect(await locateProbedLine(next, probe)).toBe(key);
});

// The matrix compares printed ink. Selection and warning UI must stay
// interactive between pictures and must not become part of the measured PDF.
test('fidelity pictures omit the tight selection tint and retain the actual ink', async ({ page }, info) => {
  const file = info.outputPath('compact.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 842]);
  ['A narrow leading', 'Middle line', 'The next line'].forEach((line, i) =>
    sheet.drawText(line, { x: 80, y: 680 - i * 12, size: 10 }));
  writeFileSync(file, await doc.save());
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await selectAllObjects(page);
  const line = page.locator('.oo-pdf-textbox[data-current-text="Middle line"]');
  await expect(line).toBeVisible();
  await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute('data-render-scale', /[0-9]/);
  const rect = (await line.boundingBox())!;
  const clip = { x: Math.floor(rect.x) - 9, y: Math.floor(rect.y) - 3,
    width: Math.ceil(rect.width) + 18, height: Math.ceil(rect.height) + 6 };
  const capture = async (name: string, style?: string) => {
    const png = await page.screenshot({ clip, path: info.outputPath(name + '.png'), animations: 'disabled', style });
    return decodePng(png).rgba;
  };
  const before = await capture('before', TEXT_FIDELITY_CSS);
  await line.click();
  await page.mouse.move(1, 1);
  await expect(line).toHaveClass(/is-tint-frame/);
  const selected = await capture('selected', TEXT_FIDELITY_CSS);
  const control = await capture('actual');
  const differences = (a: Uint8Array, b: Uint8Array) => {
    expect(a.length).toBe(b.length);
    let count = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) count++;
    }
    return count;
  };
  const ink = before.filter((value, i) => i % 4 === 0 && value < 128).length;
  const measured = differences(before, selected);
  const visible = differences(before, control);
  console.log('fidelity selection', { ink, measured, visible });
  expect(ink).toBeGreaterThan(30);
  expect(visible).toBeGreaterThan(30);
  expect(measured).toBe(0);
});

test('double clicking text under the previous line’s rotation zone edits the clicked line', async ({ page }, info) => {
  const file = info.outputPath('neighbouring-lines.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 842]);
  sheet.drawText('To', { x: 80, y: 680, size: 12 });
  sheet.drawText('Correct line here', { x: 80, y: 654, size: 12 });
  writeFileSync(file, await doc.save());
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await selectAllObjects(page);
  const first = page.locator('.oo-pdf-textbox[data-current-text="To"]');
  const next = page.locator('.oo-pdf-textbox[data-current-text="Correct line here"]');
  await first.click();
  const counters = () => page.evaluate(() => ({
    revision: (window as any).__fernworkPdfSession.revision,
    history: (window as any).__fernworkDebugLog.snapshot().pdf.history.past,
  }));
  const before = await counters();
  expect(before).toEqual({ revision: expect.any(Number), history: expect.any(Number) });
  const field = page.locator('.oo-pdf-textbox textarea');
  // With only paper behind the zone a double click has no text to open.
  await first.locator('.oo-pdf-rotate-zone.ne').dblclick();
  await expect(field).toHaveCount(0);
  expect(await counters()).toEqual(before);
  const zone = first.locator('.oo-pdf-rotate-zone.se');
  await expect(zone).toBeVisible();
  const line = (await next.boundingBox())!;
  const rect = (await zone.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = (Math.max(line.y, rect.y) + Math.min(line.y + line.height, rect.y + rect.height)) / 2;
  expect(await page.evaluate(({ x, y }) => {
    const stack = document.elementsFromPoint(x, y);
    return [stack[0].matches('.oo-pdf-rotate-zone'), stack.some(node => node.matches('[data-current-text="Correct line here"]'))];
  }, { x, y })).toEqual([true, true]);
  await page.mouse.dblclick(x, y);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Correct line here');
  expect(await counters()).toEqual(before);
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Correct line here!"]')).toBeVisible();
  await expect(first).toHaveAttribute('data-current-text', 'To');
  await expect.poll(counters).toEqual({ revision: before.revision + 1, history: before.history + 1 });
});
