// A draft made with 0.1.2 and not saved, opened with this version (found 2026-12-26 at the update to 0.1.3): a text box in Montserrat
// refused every further letter, "Your text was not applied", and the PDF was not saved any more. 0.1.2 named all five fallback fonts in
// the draft, this version loads those a text needs. The draft: "Entwurf", its font, " alt" typed on, a rectangle.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { openSavedDraft, restored } from './support/saved-draft';
import * as textBox from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 120_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const { plain, at, bar, boxes, choose, content, drag, listen, pickFont, saved, settle, type } = textBox;
const BOX = textBox.BOX;

async function openDraft(page: Page) {
  const fine = await listen(page);
  await openSavedDraft(page, 'pdf-draft-0.1.2-text-box.json');
  await selectPdfTool(page, 'Select');
  await expect(boxes(page)).toHaveCount(1);
  return fine;
}

test('written on, saved and opened again', async ({ page }, info) => {
  const fine = await openDraft(page);
  await type(page, ' neu');
  await fine();
  const once = await saved(page, info, 'written-on');
  expect(once.text).toContain('Entwurf alt neu');
  expect(once.fonts).toMatch(/Montserrat\S*\s.*\syes\s+yes/u);
  await openPdf(page, once.file);
  await selectPdfTool(page, 'Select');
  await type(page, '!');
  await fine();
  const twice = await saved(page, info, 'opened-again');
  expect(twice.text).toContain('Entwurf alt neu!');
  expect(twice.fonts).toMatch(/Montserrat/u);
});

test('saved without a change', async ({ page }, info) => {
  const fine = await openDraft(page);
  const file = await saved(page, info, 'as-it-was');
  expect(file.text).toContain('Entwurf alt');
  expect(file.fonts).toMatch(/Montserrat\S*\s.*\syes\s+yes/u);
  await fine();
});

const CHANGES: Record<string, { act: (page: Page) => Promise<void>; text?: string; times?: number; font?: RegExp }> = {
  'another font': { act: async page => { await choose(page); await pickFont(page, 'Open Sans'); }, font: /OpenSans/u },
  'a standard font': { act: async page => { await choose(page); await pickFont(page, 'Times'); }, font: /Times/u },
  size: { act: async page => { await choose(page); const field = bar(page).getByRole('textbox', { name: 'Rich text size', exact: true }); await field.fill('24'); await field.press('Enter'); } },
  bold: { act: async page => { await choose(page); await page.waitForTimeout(3_000); await page.keyboard.press('Control+b'); }, font: /Montserrat-Bold/u },
  moved: { act: async page => { await choose(page); await page.keyboard.press('Escape'); await drag(page, await at(page, ...BOX), 40, 60); } },
  'made wider': { act: async page => {
    await choose(page);
    const grip = (await boxes(page).locator('.oo-pdf-resize.se').first().boundingBox())!;
    await drag(page, [grip.x + grip.width / 2, grip.y + grip.height / 2], 60, 20);
  } },
  'copied and pasted': { act: async page => { await choose(page); await page.keyboard.press('Control+c'); await page.waitForTimeout(800); await page.keyboard.press('Control+v'); }, times: 2 },
  duplicated: { act: async page => { await choose(page); await page.keyboard.press('Control+d'); }, times: 2 },
  'in a group and moved': { act: async page => {
    await choose(page);
    await page.keyboard.down('Shift');
    await page.mouse.click(...await at(page, 80.5, 225));
    await page.keyboard.up('Shift');
    await page.keyboard.press('Control+g');
    await settle(page);
    await drag(page, await at(page, ...BOX), 30, 40);
  } },
  deleted: { act: async page => { await choose(page); await page.keyboard.press('Delete'); }, times: 0 },
};
for (const [name, { act, times = 1, font = /Montserrat/u }] of Object.entries(CHANGES)) {
  test(`${name}, undone and done again, then written on`, async ({ page }, info) => {
    const fine = await openDraft(page);
    const before = await content(page);
    await act(page);
    const after = await content(page);
    await page.screenshot({ path: info.outputPath('changed.png') });
    await fine();
    expect(after, 'it changed the document').not.toEqual(before);
    const file = await saved(page, info, 'changed');
    expect(file.text.split('Entwurf alt').length - 1, file.text).toBe(times);
    if (times) expect(file.fonts).toMatch(font);
    const steps = name.startsWith('in a group') ? 2 : 1;
    for (let step = 0; step < steps; step++) { await page.keyboard.press('Control+z'); await settle(page); }
    expect(plain(await content(page)), 'undone').toEqual(plain(before));
    for (let step = 0; step < steps; step++) { await page.keyboard.press('Control+y'); await settle(page); }
    expect(plain(await content(page)), 'done again').toEqual(plain(after));
    for (let step = 0; step < steps; step++) { await page.keyboard.press('Control+z'); await settle(page); }
    await page.keyboard.press('Escape');
    await type(page, ' neu');
    await fine();
    expect((await saved(page, info, 'written-on')).text).toContain('Entwurf alt neu');
  });
}

test('Undo goes back through the steps of the older version, Redo forth again', async ({ page }, info) => {
  const fine = await openDraft(page);
  const states = [await content(page)];
  for (let step = 0; step < 4; step++) { await page.keyboard.press('Control+z'); states.push(await content(page)); await fine(); }
  const texts = states.map(state => state.map((item: any) => item.text).filter((text: string) => text?.startsWith('Entwurf')).join());
  expect(texts).toEqual(['Entwurf alt', 'Entwurf alt', 'Entwurf', 'Entwurf', '']);
  for (let step = 3; step >= 0; step--) { await page.keyboard.press('Control+y'); expect(plain(await content(page)), `step ${step + 1}`).toEqual(plain(states[step])); }
  await type(page, ' neu');
  await fine();
  const file = await saved(page, info, 'after-redo');
  expect(file.text).toContain('Entwurf alt neu');
  expect(file.fonts).toMatch(/Montserrat/u);
});

// The same list gets longer than what a restart loads when letters of another script were typed and taken out again.
for (const [script, letters, face] of [['Arabic', 'مرحبا', /Naskh/u], ['Chinese', '你好', /NotoSansSC/u]] as const) {
  for (const stays of [false, true]) test(`this version: ${script} letters ${stays ? 'that stay' : 'typed and taken out'}, reloaded, written on`, async ({ page }, info) => {
    const fine = await listen(page);
    const plan = await PDFDocument.create(), path = info.outputPath('plan.pdf');
    plan.addPage([textBox.W, textBox.H]);
    writeFileSync(path, await plan.save());
    await gotoEditor(page);
    await openPdf(page, path);
    await textBox.writeBox(page, 'Entwurf', 'Montserrat');
    await type(page, ` ${letters}`, 175);
    if (!stays) {
      await page.mouse.dblclick(...await at(page, 175, 150), { delay: 25 });
      await page.keyboard.press('Control+End');
      for (let count = 0; count <= letters.length; count++) await page.keyboard.press('Backspace');
      await page.keyboard.press('Escape');
      await settle(page);
    }
    await fine();
    const before = await content(page);
    await page.screenshot({ path: info.outputPath('before.png') });
    await page.waitForTimeout(3_000);
    await page.reload();
    await restored(page);
    await selectPdfTool(page, 'Select');
    expect(await content(page), 'there again').toEqual(before);
    await page.screenshot({ path: info.outputPath('after.png') });
    await type(page, ' neu', 175);
    await fine();
    const file = await saved(page, info, 'written-on');
    expect(file.text).toContain('neu');
    expect(file.fonts).toMatch(/Montserrat/u);
    if (stays) { expect(file.fonts).toMatch(face); expect(file.text.normalize('NFKC')).toContain(letters); } else expect(file.text).toContain('Entwurf neu');
  });
}
