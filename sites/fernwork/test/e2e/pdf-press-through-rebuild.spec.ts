import { expect, test, type Page } from '@playwright/test';
import { faceOf, find, gateNextCommit, mouseClick, note, openEveryday, openProperties, pointOn } from './support/everyday';
import { nativeObjects } from './support/office-drag';
import { settle } from './support/text-over-shape';

// Underline turns a line of the PDF into a text frame, and Properties then show the frame's fields. A Bold held down in that
// moment went down on the line's button and up on the frame's: the browser made no click, nothing said so (2026-12-24, 6 of
// 45 presses on a slow machine). A press counts, once, whatever is drawn meanwhile (interaction/press-through-rebuild.js).
const START = 'Zusammengestellt';
const FRAME_FIELDS = '.oo-pdf-inspector input[type="color"][aria-label="Rich text color"]';
const control = (page: Page, label: string) => page.locator('.oo-pdf-inspector').filter({ visible: true }).first()
  .locator(`[aria-label="${label}"]`).filter({ visible: true }).first();
const middle = async (page: Page, label: string) => {
  const box = (await control(page, label).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function lineWithProperties(page: Page) {
  await openEveryday(page, 'office-report');
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), START), 0.5), { wait: 900 });
  await openProperties(page);
  await settle(page);
  await page.evaluate(() => {
    const clicks: unknown[] = ((window as any).__boldClicks = []);
    window.addEventListener('click', event => {
      const name = (event.target as Element)?.closest?.('button')?.getAttribute('aria-label');
      if (name === 'Bold') clicks.push(event.isTrusted ? 'browser' : 'net');
    }, true);
  });
}
const applied = (page: Page) => page.evaluate(() => ((window as any).__fernworkStyleTrace || []).filter((each: any) => /^applied/.test(each.step)).length);
const isBold = async (page: Page) => (await faceOf(page, START)).some(name => /bold/i.test(name));

for (const hold of ['mouse', 'finger'] as const) test(`Bold held down (${hold}) while Underline turns the line into a frame: one click, the line is bold`, async ({ page }) => {
  await lineWithProperties(page);
  const bold = await middle(page, 'Bold'), underline = await middle(page, 'Underline');
  const before = await applied(page);
  const gate = await gateNextCommit(page);
  await page.mouse.click(underline.x, underline.y);
  await expect.poll(() => gate.held(), { timeout: 15_000 }).toBeGreaterThan(0);
  const cdp = await page.context().newCDPSession(page);
  if (hold === 'mouse') { await page.mouse.move(bold.x, bold.y); await page.mouse.down(); }
  else await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [bold] });
  await gate.open();
  await expect.poll(() => applied(page), { timeout: 15_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(300);
  if (hold === 'mouse') await page.mouse.up();
  else await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator(FRAME_FIELDS), 'the row shows the frame\'s fields once the press is over').toHaveCount(1, { timeout: 10_000 });
  await expect.poll(() => isBold(page), { timeout: 20_000, intervals: [500] }).toBe(true);
  await settle(page);
  const clicks = await page.evaluate(() => (window as any).__boldClicks);
  note('clicks', clicks);
  expect(clicks, 'one press, one click').toHaveLength(1);
  expect(await isBold(page), 'and it stays bold').toBe(true);
});

test('Bold held down while Ctrl+Z turns the frame back into a line: one click, the line is bold', async ({ page }) => {
  await lineWithProperties(page);
  await control(page, 'Underline').click();
  await expect(page.locator(FRAME_FIELDS)).toHaveCount(1, { timeout: 20_000 });
  await settle(page);
  const bold = await middle(page, 'Bold');
  await page.mouse.move(bold.x, bold.y);
  await page.keyboard.press('ControlOrMeta+z');
  await page.mouse.down();
  await expect(page.locator(FRAME_FIELDS)).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(100);
  const now = await middle(page, 'Bold');
  note('where', { bold, now });
  // The line's button stands elsewhere: the hand follows it, as one who sees it does.
  await page.mouse.move(now.x, now.y);
  await page.mouse.up();
  await expect.poll(() => isBold(page), { timeout: 20_000, intervals: [500] }).toBe(true);
  await settle(page);
  const clicks = await page.evaluate(() => (window as any).__boldClicks);
  note('clicks', clicks);
  expect(clicks).toEqual(['net']);
  expect(await isBold(page)).toBe(true);
});

test('Underline pressed from the keyboard keeps its focus when the frame\'s fields come', async ({ page }) => {
  await lineWithProperties(page);
  await control(page, 'Underline').focus();
  await page.keyboard.press('Space');
  await expect(page.locator(FRAME_FIELDS)).toHaveCount(1, { timeout: 20_000 });
  await settle(page);
  await expect(control(page, 'Underline')).toBeFocused();
  await expect(control(page, 'Underline')).toHaveAttribute('aria-pressed', 'true');
});
