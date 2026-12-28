// Underline, at once a double-click into the line (before Underline has landed), Ctrl+B, End, type, Escape: the line
// keeps its underline and the typed text, the bold word (when Ctrl+B reached the editor) stays bold, and no error
// notice. Session U2c bundle 2, finding 1 (interne Notiz underline-lost-after-quick-bold-and-typing). On main the
// late step dropped the other one's style (bold word without underline, or underline without bold), and 2 of 8 runs
// lost Underline and the typed text with "PDF recovery resource bytes are unavailable". Shipped defaults, real mouse.
import { expect, test, type Page } from '@playwright/test';
import {
  barControl, barState, deselect, faceOf, find, gateNextCommit, mouseClick, mouseDblclick, nativeObjects, norm, note, openEveryday, pointOn, settle, snap, TAG,
} from './support/everyday';
import { recordToasts, shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

for (const start of ['Ort und Zeit', 'Teilnehmer']) {
  test(`U, at once double-click, Ctrl+B, type, Escape keeps the underline (${start})`, { tag: TAG }, async ({ page }) => {
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-everyday');
    const line = find(await nativeObjects(page), start);
    const p = await pointOn(page, line, 0.5);
    await mouseClick(page, p, { wait: 900 });
    const before = await revision(page);
    const u = await barControl(page, 'Underline').boundingBox({ timeout: 3000 });
    expect(u, 'the bar shows Underline').toBeTruthy();
    await page.mouse.move(u!.x + u!.width / 2, u!.y + u!.height / 2, { steps: 4 });
    await page.mouse.click(u!.x + u!.width / 2, u!.y + u!.height / 2, { delay: 40 });
    // At once, while Underline is still on its way: double-click into the line, Ctrl+B, End, type, Escape.
    await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.dblclick(p.x, p.y, { delay: 40 });
    const landedBeforeBold = await revision(page) > before;
    await page.keyboard.press('Control+b');
    await page.waitForTimeout(2500);
    await page.keyboard.press('End');
    await page.keyboard.type(' F1', { delay: 60 });
    await page.waitForTimeout(600);
    await snap(page, 'typed');
    await page.keyboard.press('Escape');
    await settle(page);
    await deselect(page);
    const after = find(await nativeObjects(page), start);
    const faces = await faceOf(page, start);
    await mouseClick(page, await pointOn(page, after, 0.5), { wait: 900 });
    const bar = await barState(page);
    const notices = recorder.toasts.map(t => `${t.type}: ${t.text}`);
    note('result', { landedBeforeBold, text: norm(after.text), faces, pressed: bar?.pressed, notices });
    expect(norm(after.text).endsWith('F1'), `the typed text stays: "${after.text}"`).toBe(true);
    expect(bar?.pressed.Underline, `the underline survives Bold and typing (faces ${faces})`).toBe(true);
    expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
  });
}

// The rest of the finding (tippschritt, 07.12.): the double click's second press began on the line's inline paint while
// U's prediction re-rendered the line, and that render replaced the span under the press. When the render came while the
// browser was still delivering the press, it sent neither the click nor the double click: the editor did not open, Ctrl+B
// did nothing, End and Space scrolled the page away ("Clipped area is either empty" in Fund 1) and the typed letters went
// to type-to-edit (cloud, traced build: 4 of 22 Fund 1 runs). That moment cannot be hit on purpose; here the second press
// is held across the prediction's render, and the press must land on the text box itself, which the render keeps (on main
// it landed on the span, which the render removed), and open the editor.
test('the double click whose second press spans U\'s re-render opens the editor', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const start = 'Teilnehmer';
  const line = find(await nativeObjects(page), start);
  const p = await pointOn(page, line, 0.5);
  await mouseClick(page, p, { wait: 900 });
  const sourceId = await page.evaluate(({ x, y }) => (document.elementsFromPoint(x, y)
    .find(node => node.matches('.oo-pdf-textbox')) as HTMLElement | undefined)?.dataset.sourceId || '', p);
  expect(sourceId, 'the line is a text box under the pointer').not.toBe('');
  await page.evaluate(id => {
    const w = window as any;
    w.__presses = [];
    window.addEventListener('pointerdown', event => {
      const box = document.querySelector(`.oo-pdf-textbox[data-source-id="${CSS.escape(id)}"]`);
      w.__presses.push({ target: event.target, edited: Boolean(box?.classList.contains('is-edited')) });
    }, true);
  }, sourceId);
  const u = await barControl(page, 'Underline').boundingBox({ timeout: 3000 });
  expect(u, 'the bar shows Underline').toBeTruthy();
  await page.mouse.move(u!.x + u!.width / 2, u!.y + u!.height / 2, { steps: 4 });
  await page.mouse.click(u!.x + u!.width / 2, u!.y + u!.height / 2, { delay: 40 });
  // At once the double click; its second press is held until U's prediction has rendered the line.
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.down({ clickCount: 2 });
  await page.waitForFunction(id => document.querySelector(`.oo-pdf-textbox[data-source-id="${CSS.escape(id)}"]`)
    ?.classList.contains('is-edited'), sourceId, { timeout: 5000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const press = await page.evaluate(() => {
    const last = (window as any).__presses.at(-1);
    return { edited: last?.edited, target: String(last?.target?.className || ''), connected: Boolean(last?.target?.isConnected) };
  });
  await page.mouse.up({ clickCount: 2 });
  note('press', press);
  expect(press.edited, 'the second press came before U\'s prediction rendered').toBe(false);
  expect(press, 'the press lands on the text box, which the render keeps, not on a paint layer it replaces')
    .toMatchObject({ target: expect.stringContaining('oo-pdf-textbox'), connected: true });
  await expect(page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"] textarea`), 'the double click opens the editor')
    .toBeVisible({ timeout: 2000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' F1', { delay: 60 });
  await page.waitForTimeout(600);
  await snap(page, 'dblclick-during-render-typed');
  await page.keyboard.press('Escape');
  await settle(page);
  await deselect(page);
  const after = find(await nativeObjects(page), start);
  await mouseClick(page, await pointOn(page, after, 0.5), { wait: 900 });
  const bar = await barState(page);
  note('result', { text: norm(after.text), pressed: bar?.pressed, notices: recorder.toasts.map(t => `${t.type}: ${t.text}`) });
  expect(norm(after.text), 'the typed text is at the end of the line').toBe(`${norm(line.text)} F1`);
  expect(bar?.pressed.Underline, 'the underline stays').toBe(true);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

// tippschritt2 (PC, 10.12.): Ctrl+B on the double-clicked word closes the editor for the Bold commit and reopens it, with
// the word marked again, once the commit has landed. Keys pressed in between went to the page: End scrolled it, the typed
// letters were lost or opened type-to-edit, and the reopened editor marked the word again, so the next letters replaced
// it ("Ort und Zeit:  F1, Dienstag", "Ort und Zeit: 1, …"; PC night run 07.12. under load: 9 of 60). Here the Bold commit
// is held at the worker's gate while End and " F1" are typed: they must land at the end of the line once the editor is back.
test('keys typed while Ctrl+B\'s commit is applied land in the reopened editor', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const start = 'Ort und Zeit';
  const line = find(await nativeObjects(page), start);
  const p = await pointOn(page, line, 0.5);
  await mouseClick(page, p, { wait: 900 });
  const before = await revision(page);
  const u = await barControl(page, 'Underline').boundingBox({ timeout: 3000 });
  expect(u, 'the bar shows Underline').toBeTruthy();
  await page.mouse.click(u!.x + u!.width / 2, u!.y + u!.height / 2, { delay: 40 });
  await expect.poll(() => revision(page), { message: 'Underline lands', timeout: 15_000 }).toBeGreaterThan(before);
  await settle(page);
  await mouseDblclick(page, p, { wait: 600 });
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor, 'the double click opens the editor').toBeVisible();
  const marked = await editor.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd));
  expect(marked.trim(), 'the double click marks a word').not.toBe('');
  const gate = await gateNextCommit(page);
  await page.keyboard.press('Control+b');
  await expect(editor, 'Ctrl+B closes the editor for its commit').toHaveCount(0, { timeout: 5000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' F1', { delay: 60 });
  await snap(page, 'keys-in-bold-gap-typed');
  expect(await gate.open(), 'the gate held Bold\'s commit').toBeGreaterThan(0);
  await expect(editor, 'the editor comes back after Bold landed').toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(800);
  await snap(page, 'keys-in-bold-gap-reopened');
  await page.keyboard.press('Escape');
  await settle(page);
  await deselect(page);
  const after = find(await nativeObjects(page), start);
  const faces = await faceOf(page, start);
  await mouseClick(page, await pointOn(page, after, 0.5), { wait: 900 });
  const bar = await barState(page);
  note('result', { marked, text: norm(after.text), faces, pressed: bar?.pressed, notices: recorder.toasts.map(t => `${t.type}: ${t.text}`) });
  expect(norm(after.text), 'the typed text is at the end of the line, the word kept').toBe(`${norm(line.text)} F1`);
  expect(faces.some(face => /bold/i.test(face)), `the marked word is bold (${faces})`).toBe(true);
  expect(bar?.pressed.Underline, 'the underline stays').toBe(true);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});
