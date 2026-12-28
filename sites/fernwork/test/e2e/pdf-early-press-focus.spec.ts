// U1c part 2, review finding F2: a press on a page whose objects are not inspected yet waits and is replayed once they
// are (PDF-P3, XC-6). The replay moves the focus to the object it selects (with the focus left on Edit PDF, Delete did
// not reach the selection). It must not take the focus from where the user went meanwhile: typing in Find, then
// Backspace deleted the selected object instead of a letter.
// The page's inspection requests are held in the page until the test lets them go, so the press waits and its replay
// comes after the typing on every machine, as on a dense page whose inspection takes seconds (the generated stack
// fixture: a label "GA" over a garage and a parking area; the press goes to the parking area, a shape: native objects
// take the focus, text rows do not).
import { test, expect, type Page } from '@playwright/test';
import { gotoEditor, editorState } from './support/editor';
import { selectionFixture, SELECTION_STACK } from './support/selection-fixtures.mjs';

test.use({ trace: 'off', video: 'off' });
test.setTimeout(180_000);

async function holdInspections(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    const post = Worker.prototype.postMessage;
    w.__heldInspections = [];
    w.__holdInspections = false;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      if (w.__holdInspections && message?.type === 'inspectPage') {
        w.__heldInspections.push(() => post.call(this, message, ...rest));
        return;
      }
      return post.call(this, message, ...rest);
    };
    w.__releaseInspections = () => {
      w.__holdInspections = false;
      for (const send of w.__heldInspections.splice(0)) send();
    };
    // Replayed presses are dispatched (not trusted): when the first one came.
    window.addEventListener('pointerdown', event => {
      if (!event.isTrusted && !w.__replayedAt) w.__replayedAt = performance.now();
    }, true);
  });
}

/** Opens the page with its inspection held: drawn and open, its objects not described yet. */
async function openHeld(page: Page) {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await holdInspections(page);
  await gotoEditor(page);
  await page.evaluate(() => { (window as any).__holdInspections = true; });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(await selectionFixture());
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null;
    return !!canvas && canvas.width > 0;
  }, undefined, { timeout: 120_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(main).toBeEnabled({ timeout: 60_000 });
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
  expect(await page.evaluate(() => (window as any).__heldInspections.length), 'the page inspection is held').toBeGreaterThan(0);
}

/** A point inside the parking area only (page points of the 842 x 595 page): a shape, a focusable native object. */
async function onTheShape(page: Page) {
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const scale = box.width / 842;
  return { x: box.x + SELECTION_STACK.parking.x * scale, y: box.y + (595 - SELECTION_STACK.parking.y) * scale };
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

test('F2: a press on a shape replayed after the user went to Find keeps the focus in Find; Backspace takes a letter, not the shape', async ({ page }) => {
  await openHeld(page);
  const at = await onTheShape(page);
  await page.mouse.click(at.x, at.y);
  expect((await editorState(page)).selection, 'the press waits for the page').toBeNull();
  await page.keyboard.press('Control+f');
  const find = page.getByRole('searchbox', { name: 'Find in PDF' }).filter({ visible: true }).first();
  await expect(find).toBeFocused();
  await page.keyboard.type('Garage');
  const typedAt = await page.evaluate(() => performance.now());
  const before = await revision(page);
  await page.evaluate(() => (window as any).__releaseInspections());
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 60_000, message: 'the press is replayed' }).not.toBeNull();
  const replayedAt = await page.evaluate(() => (window as any).__replayedAt || 0);
  expect(replayedAt, 'the press came back after the typing').toBeGreaterThan(typedAt);
  await expect(find, 'the focus stays in Find').toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(find).toHaveValue('Garag');
  await page.waitForTimeout(1_000);
  expect(await revision(page), 'no object deleted').toBe(before);
  expect((await editorState(page)).selection, 'the shape stays selected').not.toBeNull();
});

test('F2: a press on a shape replayed with the focus where it was takes the focus to the shape; Delete deletes it', async ({ page }) => {
  await openHeld(page);
  const at = await onTheShape(page);
  await page.mouse.click(at.x, at.y);
  expect((await editorState(page)).selection, 'the press waits for the page').toBeNull();
  const before = await revision(page);
  await page.evaluate(() => (window as any).__releaseInspections());
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 60_000, message: 'the press is replayed' }).not.toBeNull();
  await expect(page.locator('.oo-pdf-sheet .oo-pdf-native-object.is-selected').first(), 'the shape has the focus').toBeFocused();
  await page.keyboard.press('Delete');
  await expect.poll(() => revision(page), { timeout: 30_000, message: 'Delete reaches the selected shape' }).toBeGreaterThan(before);
});
