// interne Notiz appended-page-stays-out-of-sight: "Append blank page" made the new page current, the view stayed on page 1,
// and Ctrl+V went onto the page nobody saw. After every page action the current page is the one in sight, also after its Undo
// and Redo; when the current page stays the same, the view does not move.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { switchTab, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(150_000);

async function pages(file: string, count: number, word = 'Seite', size: [number, number] = [595, 842]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= count; index += 1) pdf.addPage(size).drawText(`${word} ${index}`, { x: 60, y: size[1] - 82, size: 18, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

/** The page the counter names, the page in the middle of the view, how many there are and where the view stands. */
const state = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('.oo-pdf-viewport')!, area = view.getBoundingClientRect(), middle = area.top + area.height * 0.45;
  const sheets = [...document.querySelectorAll('.oo-pdf-sheet[data-page-index]')].map(sheet => ({ index: Number(sheet.getAttribute('data-page-index')), box: sheet.getBoundingClientRect() }));
  const seen = sheets.find(({ box }) => box.top <= middle && box.bottom >= middle);
  const counter = document.querySelector<HTMLInputElement>('.oo-pdf-page-jump input, input[aria-label="Page number"]');
  return { current: Number(counter?.value), seen: seen ? seen.index + 1 : 0, count: sheets.length, top: Math.round(view.scrollTop) };
});
const command = async (page: Page, label: string) => {
  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('.oo-pdf-command-palette');
  await palette.locator('input').fill(label);
  await palette.getByRole('option', { name: label }).first().click();
};
const at = async (page: Page, count: number, step: string) => {
  await expect(page.locator('.oo-pdf-sheet'), step).toHaveCount(count, { timeout: 30_000 });
  await settle(page);
  await page.waitForTimeout(500);
  const now = await state(page);
  expect.soft(now.seen, `${step}: the current page ${now.current} is in sight`).toBe(now.current);
  return now;
};
const addDialog = async (page: Page) => {
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  await dialog.getByRole('combobox').first().selectOption('end');
  return dialog;
};

const actions: Array<{ name: string; start: number; count: number; current: number; run: (page: Page) => Promise<void> }> = [
  { name: 'append a blank page at the end', start: 1, count: 4, current: 4, run: async page => {
    await (await addDialog(page)).getByRole('button', { name: 'Append blank page' }).click();
  } },
  { name: 'insert a blank page after this one', start: 1, count: 4, current: 2, run: page => command(page, 'Insert blank page after this one') },
  { name: 'insert a blank page before this one', start: 2, count: 4, current: 2, run: page => command(page, 'Insert blank page before this one') },
  { name: 'duplicate', start: 1, count: 4, current: 2, run: page => command(page, 'Duplicate page') },
  { name: 'delete the last page', start: 3, count: 2, current: 2, run: async page => {
    await switchTab(page, 'document');
    await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  } },
  { name: 'move the page down', start: 1, count: 3, current: 2, run: async page => {
    await switchTab(page, 'document');
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Move down', exact: true }).click();
  } },
];
for (const action of actions) {
  test(`${action.name}: the current page is in sight, also after Undo and Redo`, async ({ page }, info) => {
    await openEveryday(page, await pages(info.outputPath('three.pdf'), 3), { viewport: { width: 1280, height: 800 } });
    await switchTab(page, 'document');
    await page.locator('.oo-pdf-viewport').evaluate((view, index) => {
      view.querySelector(`.oo-pdf-sheet[data-page-index="${index}"]`)!.scrollIntoView({ block: 'center' });
    }, action.start - 1);
    expect((await at(page, 3, 'before')).current).toBe(action.start);
    await action.run(page);
    expect((await at(page, action.count, action.name)).current, 'the page the action leads to').toBe(action.current);
    await page.keyboard.press('Control+z');
    await at(page, 3, 'Undo');
    await page.keyboard.press('Control+y');
    await at(page, action.count, 'Redo');
  });
}

test('a file appended at the end leaves the current page and the view alone', async ({ page }, info) => {
  await openEveryday(page, await pages(info.outputPath('three.pdf'), 3), { viewport: { width: 1280, height: 800 } });
  await switchTab(page, 'document');
  const before = await at(page, 3, 'before');
  const dialog = await addDialog(page);
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(await pages(info.outputPath('more.pdf'), 1, 'Mehr'));
  const after = await at(page, 4, 'file appended');
  expect(after.current).toBe(before.current);
  expect(after.top).toBe(before.top);
});

test('a page chosen right after Undo stays: the view does not jump back', async ({ page }, info) => {
  await openEveryday(page, await pages(info.outputPath('three.pdf'), 3), { viewport: { width: 1280, height: 800 } });
  await (await addDialog(page)).getByRole('button', { name: 'Append blank page' }).click();
  expect((await at(page, 4, 'appended')).current).toBe(4);
  const first = page.locator('.oo-pdf-thumb-label').filter({ hasText: /^1$/u }).locator('..');
  await expect(first).toBeVisible();
  await page.keyboard.press('Control+z');
  await first.click();
  expect((await at(page, 3, 'page 1 chosen right after Undo')).current).toBe(1);
});

test('a page change the file refuses: no "deleted", the reason, and only at its own document', async ({ page }, info) => {
  // More entries in the tag tree than PDFium's page commands read (1,000,000).
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 3; index += 1) pdf.addPage([595, 842]);
  const root = pdf.context.obj({ Type: 'StructTreeRoot', K: new Array(1_000_010).fill(0), ParentTree: { Nums: [] } });
  pdf.catalog.set(PDFName.of('StructTreeRoot'), pdf.context.register(root));
  pdf.catalog.set(PDFName.of('MarkInfo'), pdf.context.obj({ Marked: true }));
  const file = info.outputPath('many-tags.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, file, { viewport: { width: 1280, height: 800 } });
  await page.evaluate(() => {
    const seen = (window as any).__toasts = [] as string[];
    new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) if ((node as HTMLElement).classList?.contains('toast')) seen.push(node.textContent || ''); })
      .observe(document.body, { childList: true, subtree: true });
  });
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  const refused = page.locator('.toast').filter({ hasText: 'too many accessibility tags to change its pages' });
  await expect(refused).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
  await page.waitForTimeout(500);
  expect((await page.evaluate(() => (window as any).__toasts as string[])).filter(text => /deleted/u.test(text))).toEqual([]);
  await uploadPdf(page, await pages(info.outputPath('other.pdf'), 1));
  await expect(refused).toBeHidden();
});

// 27 December: End leaves two short pages where they are, both in the window. Page 1 stayed the current one, and what was pasted went there.
test('End and Home make the page they show the current one, also when nothing has to move', async ({ page }, info) => {
  await openEveryday(page, await pages(info.outputPath('short.pdf'), 2, 'Karte', [420, 180]), { viewport: { width: 1280, height: 900 } });
  const area = (await page.locator('.oo-pdf-viewport').boundingBox())!, sheets = page.locator('.oo-pdf-sheet[data-page-index]');
  const beside = () => page.mouse.click(area.x + 60, area.y + area.height / 2), current = async () => { await page.waitForTimeout(300); return (await state(page)).current; };
  const upright = () => sheets.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height > node.getBoundingClientRect().width));
  await beside();
  // Without a key the page nearest to the middle of the window counts.
  await page.keyboard.press('Home');
  expect(await current(), 'Home first').toBe(1);
  const { top } = await state(page);
  for (const [key, wanted] of [['End', 2], ['Home', 1], ['PageDown', 2], ['PageUp', 1], ['Control+End', 2], ['Control+Home', 1], ['End', 2]] as const) {
    await page.keyboard.press(key);
    expect(await current(), key).toBe(wanted);
  }
  expect((await state(page)).top, 'both pages were in sight all the time').toBe(top);
  await page.getByRole('button', { name: 'Rotate page right', exact: true }).click();
  await expect.poll(upright, { timeout: 30_000 }).toEqual([false, true]);
  await settle(page);
  await page.keyboard.press('Control+z');
  await expect.poll(upright, { timeout: 30_000 }).toEqual([false, false]);
  await settle(page);
  // Another way to choose a page wins at once.
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('1');
  await field.press('Enter');
  expect(await current(), 'the page number typed').toBe(1);
  await beside();
  await page.keyboard.press('End');
  expect(await current()).toBe(2);
  const ids = () => sheets.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id'))), before = await ids();
  await command(page, 'Insert blank page after this one');
  await expect(sheets).toHaveCount(3, { timeout: 30_000 });
  await settle(page);
  expect((await ids()).slice(0, 2), 'the two pages first, the new one behind them').toEqual(before);
  expect(await current(), 'the new page, behind the last one').toBe(3);
});

test('Page Down and Page Up go through short pages one by one, though all are in the window', async ({ page }, info) => {
  await openEveryday(page, await pages(info.outputPath('three-short.pdf'), 3, 'Karte', [420, 140]), { viewport: { width: 1280, height: 900 } });
  const area = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.click(area.x + 60, area.y + area.height / 2);
  await page.keyboard.press('Home');
  const { top } = await state(page), seen: number[] = [];
  for (const key of ['PageDown', 'PageDown', 'PageDown', 'PageUp', 'PageUp', 'PageUp']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    seen.push((await state(page)).current);
  }
  expect(seen).toEqual([2, 3, 3, 2, 1, 1]);
  // Without a pause between the keys.
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  await expect.poll(async () => (await state(page)).current).toBe(3);
  expect((await state(page)).top).toBe(top);
});
