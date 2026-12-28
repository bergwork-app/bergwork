import { expect, test, type Page } from '@playwright/test';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';

// User tour of 2026-12-25 on an assembly drawing: Shift+click on the frame of several shapes marked the text of the whole window. The
// next drag was the browser's own drag of that text: ours was cancelled after its first step, and because the frame never heard of
// it, the shapes stayed lifted off the page. From then on a part of the page showed an old picture, even after undoing everything.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
async function draw(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await selectPdfTool(page, tool);
  const [a, b] = [await at(page, ...from), await at(page, ...to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
}
const box = async (page: Page, type: string) => (await page.locator(`.oo-pdf-object.type-${type}`).boundingBox())!;
const edge = (r: { x: number; y: number; width: number }) => [r.x + r.width * 0.3, r.y + 1] as const;
/** The page around the shapes, nothing selected. */
async function picture(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 400);
  await page.evaluate(() => { getSelection()?.removeAllRanges(); (document.activeElement as HTMLElement | null)?.blur?.(); });
  await waitIdle(page);
  await page.waitForTimeout(800);
  const [a, b] = [await at(page, 0.45, 0.1), await at(page, 0.95, 0.45)];
  return page.screenshot({ clip: { x: Math.round(a.x), y: Math.round(a.y), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) } });
}
function differing(a: Buffer, b: Buffer) {
  const [p, q] = [decodePng(a), decodePng(b)];
  let count = 0;
  for (let i = 0; i < p.rgba.length; i += 4) if (Math.max(...[0, 1, 2].map(c => Math.abs(p.rgba[i + c] - q.rgba[i + c]))) > 90) count += 1;
  return count;
}
async function start(page: Page) {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  const empty = await picture(page);
  await draw(page, 'Rect', [0.52, 0.12], [0.62, 0.17]);
  await draw(page, 'Ellipse', [0.75, 0.22], [0.87, 0.27]);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  await page.mouse.click(...edge(await box(page, 'rect')));
  await page.keyboard.down('Shift');
  const ellipse = await box(page, 'ellipse');
  await page.mouse.click(ellipse.x + ellipse.width / 2, ellipse.y + 1);
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(2);
  return { recorder, empty };
}

test('a Shift+click on the frame of several shapes marks no text', async ({ page }) => {
  await start(page);
  // The caret stands somewhere above, as after a number typed in a bar.
  await page.evaluate(() => getSelection()!.collapse(document.querySelector('.oo-pdf-shell')!, 0));
  const frame = (await page.locator('.oo-pdf-multi-selection').boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.click(frame.x + frame.width * 0.75, frame.y + frame.height * 0.2);
  await page.keyboard.up('Shift');
  expect(await page.evaluate(() => String(getSelection()))).toBe('');
});

test('a group is dragged although the text of the whole window is marked', async ({ page }) => {
  const { recorder } = await start(page);
  const before = { rect: await box(page, 'rect'), ellipse: await box(page, 'ellipse') };
  await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('.oo-pdf-shell')!));
  const [x, y] = edge(before.rect);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y + 90, { steps: 12 });
  await page.mouse.up();
  await waitIdle(page);
  await expect.poll(async () => (await box(page, 'rect')).y - before.rect.y).toBeGreaterThan(75);
  expect((await box(page, 'ellipse')).y - before.ellipse.y).toBeGreaterThan(75);
  expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
});

test('a drag of several shapes the browser cancels puts them back, and the page goes on showing what the file holds', async ({ page }) => {
  const { recorder, empty } = await start(page);
  const before = await box(page, 'rect');
  const [x, y] = edge(before);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 60, { steps: 8 });
  await expect(page.locator('[data-annotation-lift]')).not.toHaveCount(0);
  await page.evaluate(() => {
    const member = document.querySelector('.oo-pdf-object.type-rect')!;
    member.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true, cancelable: false }));
  });
  await expect(page.locator('[data-annotation-lift]')).toHaveCount(0);
  await page.mouse.up();
  await waitIdle(page);
  expect(Math.abs((await box(page, 'rect')).y - before.y)).toBeLessThan(1);
  // Everything undone, the page is empty again.
  await page.keyboard.press('Escape');
  for (let step = 0; step < 2; step += 1) { await page.keyboard.press('Control+z'); await waitIdle(page); }
  await expect(page.locator('.oo-pdf-object')).toHaveCount(0);
  expect(differing(empty, await picture(page))).toBeLessThan(20);
  expect(recorder.errors).toEqual([]);
});
