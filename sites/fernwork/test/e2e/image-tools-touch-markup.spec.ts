import { expect, test, type Browser } from '@playwright/test';
import { chooseImageTool } from './image-tools-ui';
import { openImage, screenOf, settledView, touchDrag, touchSession, touchTap } from './image-tools-touch';

// Markup with a finger: Select moves layers, pans on empty canvas, and a double-tap on text edits it (touch
// pointer events carry no click count, so this needs its own tap counting).

const PHONE = { viewport: { width: 390, height: 664 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

async function phonePage(browser: Browser) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  return { context, page };
}

test('touch: double-tap edits text, a drag moves it, a drag beside it pans', async ({ browser }) => {
  const { context, page } = await phonePage(browser);
  await openImage(page, 2400, 1600);
  const client = await touchSession(page);
  await chooseImageTool(page, 'Text');
  await touchTap(client, await screenOf(page, { x: 1200, y: 800 }));
  const editor = page.locator('.oo-img-inline-text');
  await expect(editor).toBeVisible();
  await editor.fill('Finger');
  await editor.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-select/);

  const onText = await screenOf(page, { x: 1200, y: 820 });
  await touchTap(client, onText);
  await page.waitForTimeout(60);
  await touchTap(client, onText);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue('Finger');
  await editor.press('Escape');
  await expect(editor).toHaveCount(0);

  // A drag on the text moves the layer (one undoable step), not the view.
  const before = await settledView(page);
  await page.waitForTimeout(500);
  await touchDrag(client, onText, { x: onText.x + 30, y: onText.y + 20 });
  const afterMove = await settledView(page);
  expect(afterMove.x).toBe(before.x);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();

  // A drag on empty canvas with Select pans.
  const empty = await screenOf(page, { x: 200, y: 200 });
  await touchDrag(client, empty, { x: empty.x + 24, y: empty.y + 16 });
  const panned = await settledView(page);
  expect(panned.x).toBeCloseTo(before.x + 24, 0);
  expect(panned.y).toBeCloseTo(before.y + 16, 0);
  await context.close();
});

const panCases = [
  { event: 'pointerup', displacement: 25 },
  { event: 'pointercancel', displacement: 18 },
] as const;
for (const { event, displacement } of panCases) {
  test(`touch: a pan ending with ${event} moves by ${displacement} CSS pixels`, async ({ browser }) => {
    const { context, page } = await phonePage(browser);
    try {
      await openImage(page);
      const canvas = page.locator('.oo-img-canvas');
      const before = await settledView(page);
      const start = await screenOf(page, { x: 1200, y: 800 });
      for (const [type, dx] of [['pointerdown', 0], ['pointermove', 18], [event, 25]] as const) {
        await canvas.dispatchEvent(type, { pointerType: 'touch', pointerId: 7, isPrimary: true,
          clientX: start.x + dx, clientY: start.y, buttons: type === event ? 0 : 1 });
      }
      const after = await settledView(page);
      expect(after.x - before.x).toBeCloseTo(displacement, 0);
    } finally { await context.close(); }
  });
}
