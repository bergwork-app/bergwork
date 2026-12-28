import { expect, test, type Page } from '@playwright/test';
import { mountForTest } from './helpers';

/** The text layers of the newest written file, read back as opening it would. */
const written = (page: Page, withSize = false) => page.evaluate(async includeSize => {
  const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
  const [{ readArchive }, { decodeImageAsset }] = await Promise.all([load('/src/io/project.ts'), load('/src/io/imageImport.ts')]);
  const last = (window as any).__targetWrites.filter((write: any) => write.op === 'to').at(-1);
  if (!last) return null;
  const { document } = await readArchive(last.blob, decodeImageAsset);
  const text = document.layers.filter((layer: any) => layer.kind === 'text');
  return { name: last.name, texts: text.map((layer: any) => layer.text),
    ...(includeSize ? { size: text[0]?.runs[0]?.style.fontSize } : {}) };
}, withSize);
const state = (page: Page) => page.evaluate(() => { const { session } = (window as any).__editorForTests;
  return { texts: session.document.layers.filter((layer: any) => layer.kind === 'text').map((layer: any) => layer.text), steps: session.history.undoCount,
    unsaved: session.isModified, typing: session.history.isInTransaction, errors: (window as any).__errors }; });
const files = (page: Page) => page.evaluate(() => (window as any).__targetWrites.filter((write: any) => write.op === 'to').length);
/** Presses the shortcut and waits until the file is there and nothing is unsaved. */
async function save(page: Page, keys = 'ControlOrMeta+s') {
  const before = await files(page);
  await page.keyboard.press(keys);
  await expect.poll(() => files(page)).toBe(before + 1);
  await expect.poll(async () => (await state(page)).unsaved).toBe(false);
  expect(await state(page)).toMatchObject({ typing: false, errors: [] });
  await expect(page.getByTestId('text-input')).toHaveCount(0);
}
async function clickAt(page: Page, x: number, y: number) {
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const point = await page.evaluate(({ x, y }) => { const { session } = (window as any).__editorForTests; return session.viewport.viewPoint({ x, y }, session.document); }, { x, y });
  await page.mouse.click(pane.x + point.x, pane.y + point.y);
}
const undo = (page: Page) => page.evaluate(() => (window as any).__handle.undo());

test.beforeEach(async ({ page }) => {
  await mountForTest(page, { fileTargets: true });
  await page.evaluate(() => { (window as any).__editorForTests.session.createNewProject(800, 500, 'Plakat'); (window as any).__pickerAnswer = 'Plakat.fwimg'; });
  await page.getByTestId('tool-text').click();
  await expect(page.locator('[data-testid="text-bar"][data-engine="ready"]')).toBeVisible({ timeout: 90_000 });
});

test('Ctrl+S while typing takes the text and saves: new, changed and emptied text', async ({ page }) => {
  const { steps } = await state(page);
  await clickAt(page, 60, 200);
  await page.keyboard.type('Sonntag');
  await save(page);
  expect(await written(page)).toEqual({ name: 'Plakat.fwimg', texts: ['Sonntag'] });
  expect((await state(page)).steps).toBe(steps + 1);

  await page.getByTestId('text-thumb').dblclick();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(', 10 Uhr');
  await save(page);
  expect((await written(page))!.texts).toEqual(['Sonntag, 10 Uhr']);
  // The whole editing is one step.
  expect((await state(page)).steps).toBe(steps + 2);
  await undo(page);
  expect((await state(page)).texts).toEqual(['Sonntag']);
  await page.evaluate(() => (window as any).__handle.redo());

  await page.getByTestId('text-thumb').dblclick();
  await page.keyboard.press('Backspace');
  await save(page);
  expect((await written(page))!.texts).toEqual([]);
  expect((await state(page)).steps).toBe(steps + 3);
  await undo(page);
  expect((await state(page)).texts).toEqual(['Sonntag, 10 Uhr']);
});

test('Ctrl+Shift+S while typing asks for a name and saves there; Escape still only takes the text', async ({ page }) => {
  await clickAt(page, 60, 200);
  await page.keyboard.type('Eins');
  await page.keyboard.press('Escape');
  expect(await files(page)).toBe(0);
  expect(await state(page)).toMatchObject({ texts: ['Eins'], typing: false, unsaved: true });
  await page.getByTestId('text-thumb').dblclick();
  await page.keyboard.type('Zwei');
  await page.evaluate(() => { (window as any).__pickerAnswer = 'Kopie.fwimg'; });
  await save(page, 'ControlOrMeta+Shift+S');
  expect(await written(page)).toEqual({ name: 'Kopie.fwimg', texts: ['Zwei'] });
});

test('Ctrl+S in the middle of an accent keeps what is shown, once', async ({ page }) => {
  const { steps } = await state(page);
  await clickAt(page, 60, 200);
  await page.keyboard.type('Caf');
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 });
  await expect.poll(async () => (await state(page)).texts).toEqual(['Café']);
  await save(page);
  expect((await written(page))!.texts).toEqual(['Café']);
  expect(await state(page)).toMatchObject({ texts: ['Café'], steps: steps + 1 });
  await undo(page);
  expect((await state(page)).texts).toEqual([]);
});

test('Ctrl+S while typing in the text of a Photoshop file', async ({ page }) => {
  await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const [{ newLayer }, { makeTransform }, { Raster }] = await Promise.all([load('/src/core/document.ts'), load('/src/core/geometry.ts'), load('/src/core/raster.ts')]);
    const { session } = (window as any).__editorForTests;
    session.edit('Text', () => session.replaceDocument({ ...session.document, layers: [...session.document.layers, newLayer({ id: 'psd', name: 'Samstag', kind: 'text', text: 'Samstag',
      raster: Raster.fromPixels(70, 12, 4, new Uint8Array(70 * 12 * 4).fill(255)), transform: makeTransform({ x: 40, y: 50 }, { width: 80, height: 24 }),
      renderedTransform: makeTransform({ x: 43, y: 58 }, { width: 70, height: 12 }) })] }));
    session.selectLayer('psd');
  });
  await page.getByTestId('text-thumb').dblclick();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('!');
  await save(page);
  expect((await written(page))!.texts).toEqual(['Samstag!']);
});

test('Save from the font size field commits the pending size and text together', async ({ page }) => {
  await clickAt(page, 80, 200);
  await page.keyboard.type('Poster');
  await page.keyboard.press('ControlOrMeta+a');
  const field = page.getByTestId('font-size');
  await field.fill('51');
  await save(page);
  expect(await written(page, true)).toMatchObject({ texts: ['Poster'], size: 51 });
});
