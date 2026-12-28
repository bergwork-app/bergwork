// The document menu does what Ctrl+Tab does in the desktop app. Keep the face in flight across the switch.
// B has a real step of its own to lose. Redo in A proves that the delayed change and its Undo both landed there.
import { expect, test, type Page } from '@playwright/test';
import { TAG, centre, clickBarNow, find, fixturePdf, mouseClick, nativeObjects, openEveryday, pointOn, settle } from './support/everyday';
import { recordToasts, shippedDefaults } from './support/editor';
import { rotatePage, switchDocument, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
const line = 'Zusammengestellt';
const depth = (page: Page) => page.locator('.oo-pdf-shell').getAttribute('data-history-depth').then(Number);
const opened = (page: Page) => page.evaluate(() => {
  const runtime = (window as any).__fernworkPdfDebugRuntime;
  return runtime?.ready && !runtime.retiring ? runtime.documentId as string : '';
});
const underlined = (page: Page) => page.evaluate(async prefix => {
  const { engine } = (window as any).__fernworkPdfDebugRuntime;
  const { objects } = await engine.inspectPage({ pageIndex: 0 });
  return objects.some((object: any) => String(object.text).startsWith(prefix) && object.textFrame === true);
}, line);

test('Undo while the font loads stays with the PDF where it was pressed', { tag: TAG }, async ({ page }) => {
  test.setTimeout(120_000);
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const other = await opened(page);
  const before = await depth(page);
  await rotatePage(page, 'right');
  await expect.poll(() => depth(page)).toBe(before + 1);
  await settle(page);

  await uploadPdf(page, fixturePdf('office-report'));
  await expect.poll(async () => {
    const id = await opened(page);
    return Boolean(id && id !== other);
  }, { timeout: 30_000 }).toBe(true);
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await mouseClick(page, await centre(page, edit));
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  await settle(page);
  const original = await opened(page);
  const start = await depth(page);
  let arrive = () => {}, asked = 0;
  const held = new Promise<void>(resolve => { arrive = resolve; });
  await page.route(/\/fallback-fonts\//u, async route => { asked++; await held; await route.continue(); });
  try {
    await mouseClick(page, await pointOn(page, find(await nativeObjects(page), line), 0.5), { wait: 900 });
    expect(await clickBarNow(page, 'Underline')).toBe(true);
    await expect.poll(() => asked).toBeGreaterThan(0);
    await page.keyboard.press('Control+z');
    await switchDocument(page, 'office-everyday');
    await expect.poll(() => opened(page), { timeout: 30_000 }).toBe(other);
  } finally {
    arrive();
  }
  await settle(page);
  expect(await depth(page)).toBe(before + 1);
  await switchDocument(page, 'office-report');
  await expect.poll(() => opened(page), { timeout: 30_000 }).toBe(original);
  await settle(page);
  expect(await underlined(page)).toBe(false);
  const after = await depth(page);
  expect(after).toBeGreaterThanOrEqual(start);
  await page.keyboard.press('Control+y');
  await expect.poll(() => depth(page), { timeout: 20_000 }).toBe(after + 1);
  await settle(page);
  expect(await underlined(page)).toBe(true);
  await switchDocument(page, 'office-everyday');
  await expect.poll(() => opened(page), { timeout: 30_000 }).toBe(other);
  await settle(page);
  expect(await depth(page)).toBe(before + 1);
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});
