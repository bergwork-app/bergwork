// A dimension with an answer is deleted, then a line of text. The Undo of the line goes back to a copy of the document; the
// answer lost its Stable ID there, and the Undo that takes the answer back was refused: every Undo before it was out of reach.
// And an answer, to a comment as well, was a step in the file only: from then on Undo took back one thing on the page and
// another in the file.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFString, type PDFRef, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { openToolbarPopover, selectDrawerTool, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), trace: 'off', video: 'off' });
test.setTimeout(180_000);
const field = (page: Page) => page.locator('.oo-pdf-comment-popover textarea');
const pin = (page: Page) => page.locator('.oo-pdf-object.type-comment').first();
const settle = async (page: Page) => { await waitIdle(page); await page.waitForTimeout(700); await waitIdle(page); };

/** What the file has, and how many steps the page and the engine can undo. */
const state = (page: Page) => page.evaluate(async () => {
  const { engine, kernel } = (window as any).__fernworkPdfDebugRuntime;
  const { annotations } = (await engine.readAnnotations({ pageIndexes: [0] })).pages[0], { objects } = await engine.inspectPage({ pageIndex: 0 });
  return {
    notes: annotations.map((item: any) => [item.subtypeName, item.entries.Contents, item.stableId, annotations.findIndex((other: any) => other.objectNumber === item.inReplyToObjectNumber)]),
    texts: objects.map((item: any) => String(item.text || '').trim()),
    pins: document.querySelectorAll('.oo-pdf-object.type-comment').length,
    steps: [Number(document.querySelector<HTMLElement>('.oo-pdf-shell')!.dataset.historyDepth), kernel.undoDepth],
  };
});

for (const kind of ['comment', 'dimension'] as const) test(`an answered ${kind} deleted before a line of text: every Undo and Redo works, also after a reload`, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  page.on('dialog', dialog => void dialog.accept());
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), sheet = pdf.addPage([600, 500]);
  ['Erste Zeile', 'Zweite Zeile'].forEach((line, at) => sheet.drawText(line, { x: 80, y: 380 - 120 * at, size: 22, font }));
  const file = info.outputPath('zeilen.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, file);
  const states = new Map<number, Awaited<ReturnType<typeof state>>>();
  const keep = async () => { await settle(page); const now = await state(page); expect(now.steps[0]).toBe(now.steps[1]); states.set(now.steps[0], now); return now; };
  await keep();

  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  if (kind === 'comment') {
    await selectPdfTool(page, 'Comment');
    await page.mouse.click(at(0.6, 0.35).x, at(0.6, 0.35).y);
    await expect(field(page).first()).toBeFocused({ timeout: 10_000 });
    await page.keyboard.type('Bitte messen');
    await page.mouse.click(at(0.5, 0.85).x, at(0.5, 0.85).y);
    await expect(field(page)).toHaveCount(0);
  } else {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Distance', exact: true }).click();
    for (const x of [0.5, 0.9]) { await page.mouse.move(at(x, 0.75).x, at(x, 0.75).y, { steps: 4 }); await page.mouse.click(at(x, 0.75).x, at(x, 0.75).y); }
    await settle(page);
    await selectPdfTool(page, 'Select');
  }
  await keep();
  await selectDrawerTool(page, 'Comments');
  const item = page.locator('.oo-pdf-drawer').getByRole('list', { name: 'Comments' }).getByRole('listitem').first();
  await item.getByRole('button', { name: 'Reply', exact: true }).click();
  await item.getByRole('textbox', { name: 'Reply' }).fill('Gemessen');
  await item.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(item.getByRole('list', { name: 'Replies' })).toContainText('Gemessen', { timeout: 20_000 });
  expect((await keep()).notes, 'the answer is a step of its own, on the page and in the file').toHaveLength(2);
  await item.getByRole('combobox', { name: 'Review status' }).selectOption('Accepted');
  await expect(item.getByRole('combobox', { name: 'Review status' })).toHaveValue('Accepted', { timeout: 20_000 });
  expect((await keep()).notes, 'and so is its status').toHaveLength(3);

  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  if (kind === 'comment') {
    await pin(page).click({ button: 'right' }); // a click opens its field, and Delete would be about the text in there
    await page.getByRole('menuitem', { name: /^Delete/u }).first().click();
    await expect(pin(page)).toHaveCount(0);
  } else {
    await page.mouse.click(at(0.6, 0.75).x, at(0.6, 0.75).y);
    await expect(page.getByRole('toolbar', { name: 'Distance measurement' })).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Delete');
  }
  expect((await keep()).notes).toHaveLength(0);
  await page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile"]').click();
  await page.waitForTimeout(600);
  await page.keyboard.press('Delete');
  const end = (await keep()).steps[0];
  expect(states.get(end)!.texts).not.toContain('Zweite Zeile');

  const go = async (key: string, to: number) => {
    for (let at = (await state(page)).steps[0]; at !== to;) {
      await page.keyboard.press(key);
      await settle(page);
      at += key === 'Control+z' ? -1 : 1;
      await expect(page.locator('.oo-pdf-history-blocked'), `${key} to step ${at} of ${end}`).toHaveCount(0);
      const now = await state(page), then = states.get(at);
      expect(now.steps, `${key}: both histories`).toEqual([at, at]);
      if (then) expect(now, `${key}: step ${at} of ${end}`).toEqual(then);
    }
  };
  await go('Control+z', 0);
  await go('Control+y', end);
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await settle(page);
  await page.locator('.oo-pdf-sheet').first().click({ position: { x: 20, y: 200 } });
  await page.keyboard.press('Escape');
  await go('Control+z', 0);
  expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});

test('delete a single reply from Comments and undo it without touching its siblings', async ({ page }, info) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([600, 500]);
  const note = (text: string, parent?: PDFRef) => {
    const ref = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [50, 50, 70, 70],
      Contents: PDFString.of(text), ...(parent ? { IRT: parent } : {}) }));
    sheet.node.addAnnot(ref);
    return ref;
  };
  const root = note('Agenda');
  note('Morning', root);
  note('Evening', root);
  const file = info.outputPath('agenda.pdf');
  writeFileSync(file, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, file);
  await selectDrawerTool(page, 'Comments');
  const replies = page.getByRole('list', { name: 'Replies' });
  await expect(replies).toContainText('Morning');
  const remove = replies.getByRole('listitem').filter({ hasText: 'Morning' }).getByRole('button', { name: 'Delete reply' });
  await expect(remove).toBeVisible({ timeout: 2000 });
  await remove.click();
  await expect(replies).not.toContainText('Morning');
  await expect(replies).toContainText('Evening');
  await expect.poll(async () => (await state(page)).notes.length).toBe(2);
  await page.keyboard.press('Control+z');
  await expect(replies).toContainText('Morning');
  expect((await state(page)).notes).toHaveLength(3);
});
