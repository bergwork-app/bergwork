import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { TAG, clickBar, clickProperties, deselect, find, mouseClick, mouseDblclick, nativeObjects, norm, openEveryday, openProperties, pointOn, settle } from './support/everyday';
import { rotatePage } from './util';

// Undo and Redo work or say why not, by key and by button. These were the places where they ended without a word: a change
// still on its way to the PDF (the buttons were off for that moment, a click was lost), the session not ready yet, pages
// being turned, and the text field of Properties while a change was being applied.

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);
const START = 'Projektleitung';

// The next change reaches the worker only after `ms`: the window in which a quick hand presses Ctrl+Z.
async function holdChanges(page: Page) {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, transfer: any = []) {
      const ms = message?.type === 'applyTransaction' ? (window as any).__holdNextMs || 0 : 0;
      if (!ms) { post.call(this, message, transfer); return; }
      (window as any).__holdNextMs = 0; (window as any).__held = true;
      window.setTimeout(() => { (window as any).__held = false; post.call(this, message, transfer); }, ms);
    };
  });
}
const text = async (page: Page) => norm(find(await nativeObjects(page), START).text);
const button = (page: Page, name: 'Undo' | 'Redo') => page.locator(`.oo-pdf-shell button[aria-label="${name}"]`).filter({ visible: true }).first();
async function type(page: Page, typed: string) {
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), START), 0.3));
  await page.keyboard.press('End');
  await page.keyboard.type(typed);
  await page.waitForTimeout(300);
}
const press = { key: { Undo: (page: Page) => page.keyboard.press('Control+z'), Redo: (page: Page) => page.keyboard.press('Control+y') },
  // The button looks off while the change is applied; the press counts all the same.
  button: { Undo: (page: Page) => button(page, 'Undo').click({ force: true }), Redo: (page: Page) => button(page, 'Redo').click({ force: true }) } };

for (const by of ['key', 'button'] as const) {
  test(`${by}: Undo and Redo pressed while a change is still being applied follow it`, { tag: TAG }, async ({ page }) => {
    await holdChanges(page);
    await openEveryday(page, 'office-report');
    const original = await text(page);
    await type(page, 'abc');
    await page.evaluate(() => { (window as any).__holdNextMs = 1500; });
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => page.evaluate(() => (window as any).__held)).toBe(true);
    await page.keyboard.press('Escape');
    await press[by].Undo(page);
    await expect.poll(() => page.evaluate(() => (window as any).__held)).toBe(false);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
    await settle(page);
    expect(await text(page), 'the change came and was taken back').toBe(original);
    await expect(button(page, 'Redo')).toBeEnabled();
    // And the other way round: Redo while the Undo is on its way.
    await press[by].Redo(page);
    await settle(page);
    expect(await text(page)).toBe(`${original}abc`);
    await page.evaluate(() => { (window as any).__holdNextMs = 1500; });
    await press[by].Undo(page);
    await expect.poll(() => page.evaluate(() => (window as any).__held)).toBe(true);
    await press[by].Redo(page);
    await expect.poll(() => page.evaluate(() => (window as any).__held)).toBe(false);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
    await settle(page);
    expect(await text(page), 'taken back and brought again').toBe(`${original}abc`);
  });

  for (const opens of [true, false]) {
    test(`${by}: Undo while the session is not ready ${opens ? 'waits for it' : 'says so when it never is'}`, { tag: TAG }, async ({ page }) => {
      await openEveryday(page, 'office-report');
      const original = await text(page);
      await type(page, 'abc');
      await deselect(page);
      await settle(page);
      await page.evaluate(opens => {
        const runtime = (window as any).__fernworkPdfDebugRuntime;
        runtime.ready = false;
        runtime.readyPromise = new Promise(resolve => setTimeout(() => { runtime.ready = true; resolve(opens); }, 1200));
      }, opens);
      await press[by].Undo(page);
      if (opens) await expect.poll(() => text(page), { timeout: 30_000, message: 'the step follows' }).toBe(original);
      else {
        await expect(page.locator('.toast').filter({ hasText: 'Undo was not done' })).toBeVisible({ timeout: 10_000 });
        expect(await text(page), 'and nothing changed').toBe(`${original}abc`);
      }
    });
  }

  test(`${by}: Undo right after Rotate page takes the turn back`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report');
    const turned = () => page.evaluate(async () => Number((await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 })).rotation || 0));
    const before = await turned();
    await rotatePage(page, 'right');
    await press[by].Undo(page);
    await page.waitForTimeout(500);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
    await settle(page);
    expect(await turned()).toBe(before);
    await expect(button(page, 'Redo')).toBeEnabled();
  });
}

test('the text field of Properties: Undo while a change of the frame is being applied follows it', { tag: TAG }, async ({ page }) => {
  await holdChanges(page);
  await openEveryday(page, 'office-report');
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), START), 0.3), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1200 }), 'the bar has Underline').toBe(true);
  await settle(page);
  await openProperties(page);
  const field = page.locator('.oo-pdf-layer-details:visible').locator('textarea[aria-label="Rich text"], textarea[aria-label="Text"]').first();
  const depth = () => page.locator('.oo-pdf-shell').getAttribute('data-history-depth').then(Number);
  const before = await depth();
  await page.evaluate(() => { (window as any).__holdNextMs = 1500; });
  expect(await clickProperties(page, 'Bold'), 'Properties has Bold').toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).__held)).toBe(true);
  await field.focus();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
  await settle(page);
  expect(await depth(), 'Bold came and was taken back').toBe(before);
});

test('with nothing to take back the button is off and the key changes nothing', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  await expect(button(page, 'Undo')).toBeDisabled();
  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
  const before = await revision();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(800);
  expect(await revision()).toBe(before);
  await expect(page.locator('.toast-error')).toHaveCount(0);
});
