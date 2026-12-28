// Bold on a line loads its bold face first; until that is there the change is in no queue. Saving, or working on in the next
// line, must not lose it: the file went out without the Bold, and nothing on screen said so.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  TAG, clickBarNow, deselect, faceInFile, faceOf, find, mouseClick, mouseDblclick, nativeObjects, norm, openEveryday, outFile, pointOn,
  settle,
} from './support/everyday';
import { recordToasts, shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) }); // with the bar over the selected line
test.setTimeout(240_000);
const LINE = 'Zusammengestellt';
const NEXT = 'Diese Liste';
const isBold = (names: string[]) => names.some(name => /bold/iu.test(name));

/** Every bold face of the library takes `ms` to arrive, as over a slow line. Returns how many were asked for. */
async function slowBoldFaces(page: Page, ms: number) {
  let asked = 0;
  await page.route(/\/fallback-fonts\/.*bold/iu, async route => {
    asked += 1;
    await new Promise(resolve => setTimeout(resolve, ms));
    await route.continue();
  });
  return () => asked;
}
const selectLine = async (page: Page, start: string) =>
  mouseClick(page, await pointOn(page, find(await nativeObjects(page), start), 0.5), { wait: 900 });
async function save(page: Page, name: string) {
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.keyboard.press('Control+s');
  const file = outFile(name);
  await (await download).saveAs(file);
  return file;
}

for (const typed of [false, true]) {
  test(`Bold ${typed ? 'on a line just typed into' : 'on an untouched line'}, then saved at once: the file has it`, { tag: TAG }, async ({ page }) => {
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-report');
    await selectLine(page, LINE);
    if (typed) {
      await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.5));
      await page.keyboard.press('End');
      await page.keyboard.type(' X');
      await page.keyboard.press('Escape');
      await settle(page);
    }
    const asked = await slowBoldFaces(page, 3_000);
    expect(await clickBarNow(page, 'Bold'), 'the bar has Bold').toBe(true);
    const file = await save(page, `saved-${typed ? 'typed' : 'untouched'}.pdf`);
    expect(asked(), 'the bold face was still on its way').toBeGreaterThan(0);
    expect(isBold(faceInFile(file, LINE)), 'the saved line is bold').toBe(true);
    expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
  });
}

test('Bold, then the next line is typed into while the face loads: both are in the PDF', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  await selectLine(page, LINE);
  const asked = await slowBoldFaces(page, 3_000);
  expect(await clickBarNow(page, 'Bold'), 'the bar has Bold').toBe(true);
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), NEXT), 0.5));
  await page.keyboard.press('End');
  await page.keyboard.type(' Y');
  await page.keyboard.press('Escape');
  await deselect(page);
  await expect.poll(async () => isBold(await faceOf(page, LINE)), { message: 'the first line is bold', timeout: 20_000, intervals: [500] }).toBe(true);
  await settle(page);
  expect(asked(), 'the bold face was still on its way').toBeGreaterThan(0);
  expect(norm(find(await nativeObjects(page), NEXT).text).endsWith(' Y'), 'the next line has what was typed').toBe(true);
  expect(isBold(await faceOf(page, NEXT)), 'and is not bold').toBe(false);
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});

for (const [how, act] of [
  ['the network is gone', (page: Page) => page.route(/\/fallback-fonts\//u, route => route.abort('internetdisconnected'))],
  ['the server never answers', (page: Page) => page.route(/\/fallback-fonts\//u, () => {})],
] as const) {
  // Underline makes the line a frame in the library's face; Bold needs no file any more (below).
  test(`Underline whose face never comes (${how}): the PDF can still be saved, without it, and that is said`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report');
    await selectLine(page, LINE);
    await act(page);
    expect(await clickBarNow(page, 'Underline'), 'the bar has Underline').toBe(true);
    const file = await save(page, 'saved-without.pdf');
    execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
    const faces = faceInFile(file, LINE);
    expect(faces.length, 'the line is in the file').toBeGreaterThan(0);
    expect(isBold(faces), 'as it was').toBe(false);
    await expect(page.getByText(/could not be loaded/u).first(), 'and the page says that').toBeVisible({ timeout: 10_000 });
    // Nobody is stuck with it: the next save goes out at once.
    const started = Date.now();
    await save(page, 'saved-again.pdf');
    expect(Date.now() - started, 'the second save waits for nothing').toBeLessThan(8_000);
  });
}

test('Bold with the network gone: the letters of the file are made bold, and saved', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  await selectLine(page, LINE);
  await page.route(/\/fallback-fonts\//u, route => route.abort('internetdisconnected'));
  expect(await clickBarNow(page, 'Bold'), 'the bar has Bold').toBe(true);
  expect(isBold(faceInFile(await save(page, 'saved-offline.pdf'), LINE)), 'with the Bold').toBe(true);
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});

test('Ctrl+S twice while the bold face loads: one whole file, with the Bold', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  await selectLine(page, LINE);
  const asked = await slowBoldFaces(page, 3_000);
  const files: string[] = [];
  const saving: Promise<void>[] = [];
  page.on('download', download => {
    const file = outFile(`twice-${files.length}.pdf`);
    files.push(file);
    saving.push(download.saveAs(file));
  });
  expect(await clickBarNow(page, 'Bold'), 'the bar has Bold').toBe(true);
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+s');
  await expect.poll(() => files.length, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(5_000);
  await Promise.all(saving);
  expect(asked(), 'the bold face was still on its way').toBeGreaterThan(0);
  expect(files.length, 'one file').toBe(1);
  execFileSync('qpdf', ['--check', files[0]], { stdio: 'ignore' });
  expect(isBold(faceInFile(files[0], LINE)), 'with the Bold').toBe(true);
});
