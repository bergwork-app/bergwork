// Final run 2026-12-26: after a turn the editor held the turned page in the middle for 2.5 s. A page chosen in the Pages panel within that time jumped
// back, and Rotate page, Delete page, Duplicate and Move took the turned page instead: a deleted page the user never chose.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { closeToolsDrawer, openPdfTools, switchTab, uploadPdf } from './util';

test.setTimeout(90_000);

async function open(page: Page, info: TestInfo, size: [number, number] = [400, 500]) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), path = info.outputPath('pages.pdf');
  for (let number = 1; number <= 6; number += 1) pdf.addPage(size).drawText(`Sheet number ${number}`, { x: 60, y: size[1] - 80, size: 28, font });
  writeFileSync(path, await pdf.save());
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await switchTab(page, 'document');
  return path;
}
const thumb = (page: Page, number: number) => page.locator('.oo-pdf-thumb-label').filter({ hasText: new RegExp(`^${number}$`) }).locator('..');
const counter = (page: Page) => page.locator('.oo-pdf-page-pill input').first();
/** The pages in their order: id and whether it lies on its side. */
const pages = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet')].map(sheet => {
  const box = sheet.getBoundingClientRect();
  return { id: sheet.dataset.pageId!, wide: box.width > box.height };
}));
async function turned(page: Page, name = 'Rotate all right') {
  await page.getByRole('button', { name, exact: true }).first().click();
  await expect.poll(async () => (await pages(page))[0].wide, { timeout: 30_000 }).toBe(true);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-applying-edits/);
}

const ACTIONS: Record<string, (before: Awaited<ReturnType<typeof pages>>, after: Awaited<ReturnType<typeof pages>>) => number> = {
  'Delete page': (before, after) => before.findIndex(one => !after.some(other => other.id === one.id)),
  Duplicate: (before, after) => after.findIndex(one => !before.some(other => other.id === one.id)) - 1,
  'Move down': (before, after) => before.findIndex((one, index) => after[index].id !== one.id),
  'Rotate page right': (before, after) => after.findIndex((one, index) => one.wide !== before[index].wide),
};
for (const [action, hit] of Object.entries(ACTIONS)) for (const pause of [0, 1000]) {
  test(`${action} takes the page chosen ${pause ? 'a second' : 'right'} after a turn`, async ({ page }, info) => {
    await open(page, info);
    await turned(page);
    await page.waitForTimeout(pause);
    await thumb(page, 3).click();
    if (action.startsWith('Rotate')) await closeToolsDrawer(page);
    await page.waitForTimeout(pause);
    await expect(counter(page)).toHaveValue('3');
    const before = await pages(page);
    await page.getByRole('button', { name: action, exact: true }).first().click();
    await expect.poll(async () => hit(before, await pages(page)), { timeout: 15_000 }).toBeGreaterThanOrEqual(0);
    expect(hit(before, await pages(page)) + 1).toBe(3);
  });
}

const CHOOSE: Record<string, (page: Page) => Promise<unknown>> = {
  'a thumbnail': page => thumb(page, 3).click(),
  'the page number': async page => { await counter(page).fill('3'); await counter(page).press('Enter'); },
  'a match': async page => { await page.keyboard.press('Control+f'); await page.keyboard.type('number 3'); },
};
for (const [name, choose] of Object.entries(CHOOSE)) for (const [held, hold] of Object.entries({
  'one page was turned': async (page: Page) => { await thumb(page, 1).click(); await turned(page, 'Rotate page right'); },
  'the page was fitted': async (page: Page) => { await page.keyboard.press('Shift+1'); await page.waitForTimeout(150); },
})) {
  test(`${name} stays chosen right after ${held}`, async ({ page }, info) => {
    await open(page, info);
    await hold(page);
    await choose(page);
    await expect(counter(page)).toHaveValue('3', { timeout: 10_000 });
    // Longer than anything holds a view.
    await page.waitForTimeout(3_000);
    await expect(counter(page)).toHaveValue('3');
    await expect(page.locator('.oo-pdf-sheet[data-page-index="2"]')).toBeInViewport({ ratio: 0.5 });
  });
}

test('a page chosen while the file opened again is still placed stays chosen', async ({ page }, info) => {
  const path = await open(page, info);
  await thumb(page, 6).click();
  await page.waitForTimeout(800);
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  await thumb(page, 2).click();
  await page.waitForTimeout(1_500);
  await expect(counter(page)).toHaveValue('2');
});

test('two pages deleted in quick succession are the two that were chosen', async ({ page }, info) => {
  await open(page, info);
  const before = (await pages(page)).map(one => one.id);
  await thumb(page, 5).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await thumb(page, 3).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(4, { timeout: 15_000 });
  const after = (await pages(page)).map(one => one.id);
  expect(before.map((id, index) => (after.includes(id) ? 0 : index + 1)).filter(Boolean)).toEqual([3, 5]);
});

// The next page chosen in the same moment as the action, on a slow computer before the action has finished.
const RESULT: Record<string, number> = { 'Delete page': 5, Duplicate: 7, 'Move down': 6, 'Rotate page right': 6 };
for (const [action, place] of Object.entries(RESULT)) {
  test(`a page chosen while ${action} still runs stays chosen, at its new place`, async ({ page }, info) => {
    await open(page, info);
    const chosen = (await pages(page))[5].id;
    await thumb(page, 2).click();
    await expect(counter(page)).toHaveValue('2');
    await page.evaluate(name => {
      [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => (one.getAttribute('aria-label') || one.textContent?.trim()) === name)!.click();
      [...document.querySelectorAll<HTMLElement>('.oo-pdf-thumb-label')].find(one => one.textContent === '6')!.parentElement!.click();
    }, action);
    await expect.poll(async () => (await pages(page)).findIndex(one => one.id === chosen) + 1).toBe(place);
    if (action.startsWith('Rotate')) await expect.poll(async () => (await pages(page))[1].wide).toBe(true);
    // Longer than anything holds a view.
    await page.waitForTimeout(3_000);
    await expect(counter(page)).toHaveValue(String(place));
    await expect(page.locator(`.oo-pdf-sheet[data-page-id="${chosen}"]`)).toBeInViewport({ ratio: 0.5 });
  });
}

// React schedules non-urgent renders through a MessageChannel. Let the page command's frames run first,
// as on a busy machine. The thumbnail click still lands immediately. No editor or worker result is mocked.
test('Duplicate keeps the last choice when the new page list renders late', async ({ page }, info) => {
  await page.addInitScript(() => {
    const held: MessagePort[] = [];
    let hold = false;
    window.MessageChannel = class extends MessageChannel {
      constructor() {
        super();
        this.port1.addEventListener('message', event => {
          if (!hold || event.data !== null) return;
          event.stopImmediatePropagation();
          held.push(this.port2);
        });
      }
    };
    Object.assign(window, {
      holdRender: () => { hold = true; },
      resumeRender: () => {
        hold = false;
        for (const port of held) port.postMessage(null);
      },
    });
  });
  await open(page, info);
  const chosen = (await pages(page))[5].id;
  await thumb(page, 2).click();
  await expect(counter(page)).toHaveValue('2');
  const beforeRender = await page.getByRole('button', { name: 'Duplicate', exact: true }).first().evaluate(async button => {
    (window as any).holdRender();
    try {
      (button as HTMLButtonElement).click();
      document.querySelectorAll<HTMLElement>('.oo-pdf-thumb')[5].click();
      // The command yields to a frame, then showPagesAfterChange runs in the next one.
      const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
      await frame();
      await frame();
      await frame();
      return document.querySelectorAll('.oo-pdf-sheet').length;
    } finally {
      (window as any).resumeRender();
    }
  });
  expect(beforeRender).toBe(6);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(7);
  await expect(counter(page)).toHaveValue('7');
  await expect(page.locator(`.oo-pdf-sheet[data-page-id="${chosen}"]`)).toBeInViewport({ ratio: 0.5 });
});

/** Deletes what is chosen now: the numbers the deleted pages had. */
async function deleteChosen(page: Page, count = 1) {
  await switchTab(page, 'document');
  const before = await pages(page);
  await page.getByRole('button', { name: /^Delete (\d+ )?pages?$/ }).first().click();
  await expect.poll(async () => (await pages(page)).length, { timeout: 15_000 }).toBe(before.length - count);
  const after = await pages(page);
  return before.flatMap((one, index) => (after.some(other => other.id === one.id) ? [] : [index + 1]));
}

test('Delete page after a turn takes the page of a bookmark', async ({ page }, info) => {
  await open(page, info);
  await thumb(page, 4).click();
  await expect(counter(page)).toHaveValue('4');
  await switchTab(page, 'outline');
  await page.locator('#bookmark-title').fill('Fourth sheet');
  await page.locator('#bookmark-add').click();
  await switchTab(page, 'document');
  await thumb(page, 1).click();
  await turned(page);
  await switchTab(page, 'outline');
  await page.getByRole('button', { name: 'Fourth sheet', exact: true }).click();
  expect(await deleteChosen(page)).toEqual([4]);
});

for (const [key, start, chosen] of [['Control+End', 1, 6], ['Control+Home', 6, 1]] as const) {
  test(`Delete page after a turn takes the page ${key} went to`, async ({ page }, info) => {
    await open(page, info);
    await thumb(page, start).click();
    await turned(page);
    await page.locator('.oo-pdf-viewport').focus();
    await page.keyboard.press(key);
    await expect(counter(page)).toHaveValue(String(chosen));
    expect(await deleteChosen(page)).toEqual([chosen]);
  });
}

for (const [name, click, chosen] of [
  ['Shift', ['Shift'], [3, 4, 5]], ['Ctrl', ['ControlOrMeta'], [3, 5]],
] as Array<[string, Array<'Shift' | 'ControlOrMeta'>, number[]]>) {
  test(`Delete pages right after a turn takes the thumbnails marked with a ${name} click`, async ({ page }, info) => {
    await open(page, info);
    await turned(page);
    await thumb(page, 3).click();
    await thumb(page, 5).click({ modifiers: click });
    expect(await deleteChosen(page, chosen.length)).toEqual(chosen);
  });
}

test('a page chosen while a blank page or a file comes in stays chosen', async ({ page }, info) => {
  const path = await open(page, info);
  await thumb(page, 1).click();
  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('.oo-pdf-command-palette');
  await palette.locator('input').fill('Insert blank page after this one');
  await expect(palette.getByRole('option').first()).toContainText('Insert blank page after this one');
  const chosen = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('.oo-pdf-command-palette [role="option"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    // The palette closes first and runs its command in the next frame.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    [...document.querySelectorAll<HTMLElement>('.oo-pdf-thumb-label')].find(one => one.textContent === '5')!.parentElement!.click();
    return document.querySelectorAll<HTMLElement>('.oo-pdf-sheet')[4].dataset.pageId;
  });
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(7, { timeout: 15_000 });
  await page.waitForTimeout(1_000);
  // The fifth page when it was clicked: the page may have come in just before or just after it.
  const place = (await pages(page)).findIndex(one => one.id === chosen) + 1;
  await expect(counter(page)).toHaveValue(String(place));
  expect(await deleteChosen(page)).toEqual([place]);

  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  await dialog.getByRole('combobox').first().selectOption('after');
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(path);
  await thumb(page, 2).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(12, { timeout: 30_000 });
  await page.waitForTimeout(1_000);
  await expect(counter(page)).toHaveValue('2');
  expect(await deleteChosen(page)).toEqual([2]);
});

for (const key of ['PageDown', 'PageUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft']) {
  test(`${key} right after a turn: Delete takes the page the panel marks`, async ({ page }, info) => {
    await open(page, info);
    await thumb(page, 3).click();
    await turned(page);
    await page.keyboard.press(key);
    const right = await counter(page).inputValue();
    // The key moves the marking, or it does nothing; the marked page is the one that goes, now and once every hold is over.
    await page.waitForTimeout(700);
    const marked = Number(await counter(page).inputValue());
    info.annotations.push({ type: 'marked', description: `${key}: ${right}, then ${marked}` });
    await expect(page.locator('.oo-pdf-thumb.is-active').first()).toContainText(String(marked));
    await page.keyboard.press('Escape');
    expect(await deleteChosen(page)).toEqual([marked]);
  });
}

test('turned, on with the arrow in the Pages panel, and the Delete key at once: the page marked goes', async ({ page }, info) => {
  await open(page, info);
  await thumb(page, 2).click();
  await page.getByRole('button', { name: 'Rotate page right', exact: true }).first().click();
  await expect.poll(async () => (await pages(page))[1].wide, { timeout: 30_000 }).toBe(true);
  await thumb(page, 3).click();
  await page.keyboard.press('ArrowRight');
  const before = await pages(page), marked = Number(await counter(page).inputValue());
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await pages(page)).length, { timeout: 15_000 }).toBe(5);
  const after = await pages(page);
  info.annotations.push({ type: 'marked', description: String(marked) });
  expect(before.findIndex(one => !after.some(other => other.id === one.id)) + 1).toBe(marked);
});

// The new order was on screen one frame before the current page had its new number: Delete in that frame took the neighbour
// (pdf-organize-rotate-after-structure.spec.ts met it on a busy computer, 2026-12-27).
for (const [move, chosen] of [['Move up', 3], ['Move down', 3]] as const) test(`${move} and Delete page as soon as the new order shows: the page moved goes`, async ({ page }, info) => {
  await open(page, info);
  await thumb(page, chosen).click();
  await expect(counter(page)).toHaveValue(String(chosen));
  const before = await pages(page), wanted = before[chosen - 1].id;
  await page.evaluate(() => {
    const order = () => [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet')].map(sheet => sheet.dataset.pageId).join();
    const first = order(), button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => (one.getAttribute('aria-label') || one.textContent?.trim()) === 'Delete page')!;
    const press = () => { if (button.disabled) requestAnimationFrame(press); else button.click(); };
    const observer = new MutationObserver(() => { if (order() === first) return; observer.disconnect(); press(); });
    observer.observe(document.querySelector('.oo-pdf-viewport')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-page-id', 'data-page-index'] });
  });
  await page.getByRole('button', { name: move, exact: true }).click();
  await expect.poll(async () => (await pages(page)).length, { timeout: 15_000 }).toBe(before.length - 1);
  const left = (await pages(page)).map(one => one.id);
  expect(before.map(one => one.id).filter(id => !left.includes(id)), 'the page deleted').toEqual([wanted]);
});
