import { expect, test } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { find, mouseDblclick, nativeObjects, openEveryday, pointOn, settle, toScreen } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

for (const phone of [false, true]) test('a double click on the second line after Enter, save and reopen selects that word' + (phone ? ' at 390 px' : ''), async ({ page }, info) => {
  if (phone) await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseDblclick(page, await pointOn(page, line));
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Skonto 2 %');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  const output = info.outputPath('two-lines.pdf');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  await (await download).saveAs(output);
  await openEveryday(page, output, phone ? { viewport: { width: 390, height: 800 } } : {});
  expect.soft(await page.locator('.toast:visible').filter({ hasText: /Download started|Edited text uses/ }).allTextContents()).toEqual([]);
  // Aim at the ink in the PDF, independently of the editor's hit area.
  const ink = await page.evaluate(async () => {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 });
    return objects.find((o: any) => o.textFrame && o.text.includes('Skonto')).paintedPageBounds;
  });
  const point = await toScreen(page, ink.left + 10, ink.bottom + 2);
  await page.mouse.move(point.x, point.y);
  const hover = page.locator('.oo-pdf-textbox:hover .oo-pdf-text-overflow-hit-surface polygon');
  await expect(hover).toBeVisible();
  await page.screenshot({ path: info.outputPath('hover.png') });
  expect.soft(await hover.evaluate(node => getComputedStyle(node).stroke)).not.toBe('rgba(0, 0, 0, 0)');
  await page.mouse.dblclick(point.x, point.y);
  const field = page.locator('.oo-pdf-textbox textarea');
  await expect(field).toBeVisible();
  await expect.poll(() => field.evaluate((n: HTMLTextAreaElement) => n.value.slice(n.selectionStart, n.selectionEnd))).toBe('Skonto');
  // An embedded font without a browser preview gives one notice clear of both text and grips. The font itself is read in the background from the
  // start of the writing: once it is there the notice goes, and Bold can be pressed.
  const notice = page.locator('.oo-pdf-textbox [role="status"]').filter({ hasText: 'embedded font' });
  const editor = (await field.boundingBox())!, below = editor.y + editor.height, width = page.viewportSize()!.width;
  const clearOrLoaded = () => expect.poll(async () => {
    const lines = await notice.evaluateAll(nodes => nodes.flatMap(node => [...node.getClientRects()].map(({ left, right, top }) => ({ left, right, top }))));
    if (!lines.length) return await page.getByRole('button', { name: 'Bold', exact: true }).first().isEnabled() ? 'loaded' : 'neither a notice nor the font';
    return lines.length === 1 && lines[0].left >= 0 && lines[0].right <= width && lines[0].top > below ? 'clear' : JSON.stringify({ lines, below, width });
  }).toMatch(/^(?:clear|loaded)$/u);
  await clearOrLoaded();

  // A word gets the bundled twin. Selecting the whole frame still uses the real standard face.
  const font = page.getByRole('combobox', { name: 'Font', exact: true }).first();
  const standard = page.getByRole('option', { name: /^(Times|Helvetica|Courier)$/ });
  await expect(font).toBeInViewport();
  await page.screenshot({ path: info.outputPath('editor.png') });
  const bounds = (await font.boundingBox())!;
  // One physical press on the arrow. A locator would retry a press if the bar moved.
  await page.mouse.click(bounds.x + bounds.width - 14, bounds.y + bounds.height / 2);
  await page.screenshot({ path: info.outputPath('choice.png') });
  await clearOrLoaded();
  await expect(page.getByRole('listbox', { name: 'Font', exact: true })).toBeVisible();
  if (phone) {
    await page.keyboard.press('Escape');
    await clearOrLoaded();
    await page.locator('.oo-pdf-phone-card.is-typing').getByRole('button', { name: 'Done' }).click();
    await expect(field).toHaveCount(0);
    await expect(page.locator('.oo-pdf-shell.is-phone-typing')).toHaveCount(0);
    return;
  }
  await expect(standard).toHaveCount(3);
  await page.getByRole('option', { name: 'Times', exact: true }).click();
  await settle(page);
  await expect(font).toContainText('Liberation Serif');
  await expect.poll(() => field.evaluate((n: HTMLTextAreaElement) => n.value.slice(n.selectionStart, n.selectionEnd))).toBe('Skonto');
  await field.press('Control+a');
  await font.click();
  await expect(standard).toHaveCount(3);
  await page.getByRole('option', { name: 'Times', exact: true }).click();
  await settle(page);
  await expect(font).toContainText('Times');
  await expect(page.locator('.toast-error')).toHaveCount(0);
});
