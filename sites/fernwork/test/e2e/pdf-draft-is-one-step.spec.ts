// A comment is typed while the face for a line's Underline is still loading; it arrives between two letters. The comment's text
// then had two entries in the history for one change in the file: Undo stopped one step before the start ("Undo did not
// work"), Redo one before the end, and the steps in between took back one thing on screen and another in the file. Found on
// the live site, 25 December 2026, where the faces take longer than in the tests.
import { expect, test, type Page } from '@playwright/test';
import { TAG, barState, clickBarNow, deselect, find, mouseClick, nativeObjects, openEveryday, pointOn, settle } from './support/everyday';
import { recordToasts, shippedDefaults } from './support/editor';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(150_000);
const LINE = 'Zusammengestellt';
const field = (page: Page) => page.locator('.oo-pdf-comment-popover textarea');
const depth = (page: Page) => page.evaluate(() => Number(document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth || 0));

/** What the file has: the line underlined (then a frame in the library's face) and the comments with their text. */
async function inFile(page: Page) {
  return page.evaluate(async line => {
    const { engine } = (window as any).__fernworkPdfDebugRuntime;
    const { objects } = await engine.inspectPage({ pageIndex: 0 });
    const { pages } = await engine.readAnnotations({ pageIndexes: [0] });
    return { underlined: objects.some((item: any) => String(item.text).startsWith(line) && item.textFrame === true),
      comments: pages[0].annotations.filter((item: any) => item.subtypeName === 'text')
        .map((item: any) => String(item.entries?.Contents ?? '').replace(/^\((.*)\)$/su, '$1')) };
  }, LINE);
}
/** What the editor shows for the line: its bar has Underline pressed or not. */
async function underlineShown(page: Page) {
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.5), { wait: 900 });
  const pressed = (await barState(page))?.pressed.Underline;
  await deselect(page);
  await settle(page);
  return pressed;
}
const onScreen = (page: Page) => page.locator('.oo-pdf-object.type-comment').count();

// `after`: letters typed after the face arrived.
for (const after of ['eu', '']) test(`a comment typed while a font loads is one step${after ? '' : ', also when the font comes after its last letter'}`, { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  let arrive = () => {}, asked = 0; // held from before the line is touched: it may be asked for ahead of the click
  const arrived = new Promise<void>(resolve => { arrive = resolve; });
  await page.route(/\/fallback-fonts\//u, async route => { asked += 1; await arrived; await route.continue(); });
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.5), { wait: 900 });
  const start = await depth(page);
  expect(await clickBarNow(page, 'Underline'), 'the bar has Underline').toBe(true);
  await expect.poll(() => asked, { message: 'the face is on its way' }).toBeGreaterThan(0);

  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(sheet.x + sheet.width * 0.9, sheet.y + sheet.height * 0.5);
  await expect(field(page).first()).toBeFocused({ timeout: 10_000 });
  await page.keyboard.type('n');
  await expect.poll(() => depth(page), { message: 'the comment and its text' }).toBe(start + 2);
  arrive();
  await expect.poll(() => depth(page), { message: 'the Underline landed while the comment is typed', timeout: 20_000 }).toBe(start + 3);
  if (after) await page.keyboard.type(after);
  await page.mouse.click(sheet.x + sheet.width * 0.04, sheet.y + sheet.height * 0.7);
  await expect(field(page)).toHaveCount(0);
  await settle(page);
  expect(await depth(page), 'comment, Underline, text').toBe(start + 3);

  const text = `n${after}`;
  const steps = [{ underlined: false, comments: [] }, { underlined: false, comments: [''] }, { underlined: true, comments: [''] }, { underlined: true, comments: [text] }];
  expect(await inFile(page)).toEqual(steps[3]);
  for (const [key, order] of [['Control+z', [2, 1, 0]], ['Control+y', [1, 2, 3]], ['Control+z', [2, 1, 0]]] as const) for (const at of order) {
    await page.keyboard.press(key);
    await settle(page);
    expect(await inFile(page), `${key}: the file at step ${at}`).toEqual(steps[at]);
    expect(await onScreen(page), `${key}: the pin at step ${at}`).toBe(steps[at].comments.length);
    expect(await depth(page)).toBe(start + at);
    expect(await underlineShown(page), `${key}: Underline on screen at step ${at}`).toBe(steps[at].underlined);
  }
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});
