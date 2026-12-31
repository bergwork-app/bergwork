// Writing on a phone (interne Notiz phone-typing-state; Florian: beim Schreiben am Handy verdecken Tastatur und
// schwebende Leiste fast die ganze Seite). On a phone the keyboard resizes the layout
// (interactive-widget=resizes-content), so the window ends at the keyboard: a phone held sideways keeps about 71 px.
// These tests shrink the window as the keyboard does. Before: a new text typed at 10 px with transparent glyphs, the
// editor's bars and the 57 px form bar covered the field sideways, the typing card collapsed to its border.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { selectPdfTool } from './util';

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

async function textPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Kapitel 1', { x: 50, y: 780, size: 22, font });
  for (let i = 0; i < 12; i += 1) page.drawText(`Zeile ${i + 1}`, { x: 50, y: 740 - 18 * i, size: 12, font });
  writeFileSync(path, await pdf.save());
}

async function formPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const form = pdf.getForm();
  page.drawText('Vorname', { x: 50, y: 746, size: 12, font });
  form.createTextField('vorname').addToPage(page, { x: 160, y: 740, width: 330, height: 22 });
  page.drawText('Nachname', { x: 50, y: 696, size: 12, font });
  form.createTextField('nachname').addToPage(page, { x: 160, y: 690, width: 330, height: 22 });
  for (const field of form.getFields()) (field.acroField as any).setDefaultAppearance('/Helv 0 Tf 0 g');
  writeFileSync(path, await pdf.save({ updateFieldAppearances: false }));
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    } catch {}
  });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
}

// What the user sees of the focused field: its box inside the window and not under a bar (the element on top at two
// points of its line is the field or the page), its text size on screen, its text colour, Done inside the window.
const seen = (page: Page) => page.evaluate(() => {
  const field = document.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
  if (!field || !/^(INPUT|TEXTAREA)$/.test(field.tagName)) return null;
  const box = field.getBoundingClientRect();
  const style = getComputedStyle(field);
  const scale = field.offsetHeight > 0 ? box.height / field.offsetHeight : 1;
  const y = box.bottom - Math.min(box.height, parseFloat(style.fontSize) * scale) / 2;
  const onTop = [0.1, 0.5].every(f => {
    const hit = document.elementFromPoint(box.left + Math.min(box.width * f, 200), y);
    return !!hit && (hit === field || field.contains(hit) || (!!hit.closest('.oo-pdf-page-surface') && !hit.closest('.oo-pdf-phone-card')));
  });
  const done = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Done' && b.getBoundingClientRect().height > 0)
    ?.getBoundingClientRect();
  return {
    inWindow: box.top >= -1 && box.bottom <= innerHeight + 1 && box.left < innerWidth && box.right > 0,
    onTop,
    screenPx: parseFloat(style.fontSize) * scale,
    transparent: style.color === 'rgba(0, 0, 0, 0)',
    done: !!done && done.top >= 0 && done.bottom <= innerHeight + 1,
    barsHidden: [...document.querySelectorAll('.oo-pdf-topbar, .oo-pdf-toolbar')].every(b => getComputedStyle(b).display === 'none'),
  };
});

test('a new text on a phone is readable while it is typed, upright and with the phone sideways', async ({ page }, info) => {
  await page.setViewportSize({ width: 412, height: 786 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Text');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.5);
  const field = page.locator('.oo-pdf-object textarea').first();
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('Neuer Absatz');
  // The keyboard takes the lower part of the window.
  await page.setViewportSize({ width: 412, height: 420 });
  await expect.poll(() => seen(page), { timeout: 15_000 }).toMatchObject({ inWindow: true, onTop: true, transparent: false, done: true, barsHidden: true });
  expect((await seen(page))!.screenPx, 'text size on screen').toBeGreaterThanOrEqual(12);
  await expect(field).toHaveValue('Neuer Absatz');
  // Sideways with the keyboard: 71 px for the line and the typing bar.
  await page.setViewportSize({ width: 866, height: 71 });
  await expect.poll(() => seen(page), { timeout: 15_000 }).toMatchObject({ inWindow: true, onTop: true, transparent: false, done: true });
  const card = (await page.locator('.oo-pdf-phone-card.is-typing').boundingBox())!;
  expect(card.height, 'the typing bar keeps its row').toBeGreaterThanOrEqual(36);
  expect(card.height, 'the typing bar is one strip').toBeLessThanOrEqual(42);
});

// The text of a shape was typed at 7-8 px on a phone: the zoom for writing did not know its field (2026-12-24).
for (const [name, size, keyboard] of [
  ['upright', { width: 412, height: 786 }, 420], ['small', { width: 360, height: 526 }, 270], ['sideways', { width: 866, height: 308 }, 100],
] as const) {
  test(`text in a shape is readable while it is typed on a phone, and Done brings the view back: ${name}`, async ({ page }, info) => {
    await page.setViewportSize(size);
    const file = info.outputPath('text.pdf');
    await textPdf(file);
    await open(page, file);
    await page.waitForTimeout(800); // the opening fit is over
    await selectPdfTool(page, 'Rect');
    // Between the bars: the free part of the window differs with the format.
    const room = await page.evaluate(() => {
      const bars = [...document.querySelectorAll('.oo-pdf-topbar, .oo-pdf-toolbar, .oo-pdf-contextbar')].map(node => node.getBoundingClientRect()).filter(box => box.height > 0);
      const top = Math.max(...bars.filter(box => box.top < innerHeight / 3).map(box => box.bottom));
      const bottom = Math.min(...bars.filter(box => box.top >= innerHeight / 3).map(box => box.top));
      return { top, bottom };
    });
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const from = { x: sheet.x + sheet.width * 0.3, y: room.top + (room.bottom - room.top) * 0.25 };
    const to = { x: sheet.x + sheet.width * 0.7, y: room.top + (room.bottom - room.top) * 0.75 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    const shape = page.locator('.oo-pdf-object.type-rect').first();
    await expect(shape).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    await page.waitForTimeout(800); // the shape has come above its card
    const before = (await shape.boundingBox())!;
    await page.mouse.dblclick(before.x + before.width / 2, before.y + before.height / 2);
    const field = page.getByRole('textbox', { name: 'Text in the shape' });
    await expect(field).toBeFocused({ timeout: 15_000 });
    await page.setViewportSize({ width: size.width, height: keyboard });
    await page.keyboard.type('Eingang');
    await expect.poll(() => seen(page), { timeout: 15_000 }).toMatchObject({ inWindow: true, onTop: true, done: true, barsHidden: true });
    expect((await seen(page))!.screenPx, 'text size on screen').toBeGreaterThanOrEqual(12);
    await page.screenshot({ path: info.outputPath('writing.png') });
    await page.locator('.oo-pdf-phone-card.is-typing').getByRole('button', { name: 'Done', exact: true }).tap();
    await expect(field).toHaveCount(0);
    await page.setViewportSize(size);
    await expect.poll(async () => Math.abs((await shape.boundingBox())!.width - before.width), { message: 'the zoom from before', timeout: 15_000 }).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath('after.png') });
  });
}

test('a form field sideways with the keyboard stays above the form bar, the editor\'s bars step aside', async ({ page }, info) => {
  await page.setViewportSize({ width: 866, height: 308 });
  const file = info.outputPath('form.pdf');
  await formPdf(file);
  await open(page, file);
  const field = page.locator('[data-field-name=vorname]');
  await expect(field).toBeAttached({ timeout: 30_000 });
  await field.tap();
  await expect(field).toBeFocused();
  await page.keyboard.type('Max');
  await page.setViewportSize({ width: 866, height: 71 });
  await expect.poll(() => seen(page), { timeout: 15_000 }).toMatchObject({ inWindow: true, onTop: true, barsHidden: true });
  const bar = (await page.locator('.oo-pdf-form-accessory').boundingBox())!;
  const box = (await field.boundingBox())!;
  expect(box.y + box.height, 'field above the form bar').toBeLessThanOrEqual(bar.y + 1);
  expect(bar.height, 'the form bar is one strip').toBeLessThanOrEqual(42);
  // The keyboard closes: the window grows, the field stays in view.
  await page.setViewportSize({ width: 866, height: 308 });
  await expect.poll(() => seen(page), { timeout: 15_000 }).toMatchObject({ inWindow: true, onTop: true });
});

test('a line of the page being retyped sideways with the keyboard stays above the typing bar', async ({ page }, info) => {
  await page.setViewportSize({ width: 866, height: 308 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Edit PDF', exact: true }).tap();
  const line = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox[data-source-text^="Zeile 4"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' neu');
  await page.setViewportSize({ width: 866, height: 71 });
  await expect.poll(() => seen(page), { timeout: 15_000 }).toMatchObject({ inWindow: true, onTop: true, done: true, barsHidden: true });
});

// Undo brings a deleted comment back with its field focused; the bars stepped aside for it, and the next Undo and Save
// were gone (pdf-touch-drag-regression "390px comment editor …", red since 9b3a24578). A tap into the field is writing.
test('Undo that brings a comment back on a phone keeps the bars; a tap into its field starts writing', async ({ page }, info) => {
  await page.setViewportSize({ width: 412, height: 786 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Comment');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.35);
  const field = page.locator('.oo-pdf-comment-popover textarea').first();
  // A tap longer than the popover takes to open puts the focus out again (about 1 in 7, older than the typing state:
  // interne Notiz phone-new-comment-loses-focus). This test is about Undo: tap into the field.
  await expect(field).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await field.tap();
  await expect(field).toBeFocused({ timeout: 15_000 });
  const shell = page.locator('.oo-pdf-shell');
  await expect(shell).toHaveClass(/is-phone-typing/);
  await page.keyboard.type('Notiz');
  await field.blur();
  await expect(shell).not.toHaveClass(/is-phone-typing/);
  await expect(shell).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  const comment = page.locator('.oo-pdf-object.type-comment');
  await comment.first().focus();
  await page.keyboard.press('Delete');
  await expect(comment).toHaveCount(0);
  const undo = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true });
  await undo.tap();
  await expect(comment).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(800);
  await expect(undo, 'the next Undo stays in reach').toBeVisible();
  await expect(shell).not.toHaveClass(/is-phone-typing/);
  if (!await field.isVisible()) await comment.first().tap();
  await field.tap();
  await expect(field).toBeFocused();
  await expect(shell, 'a tap into the field is writing').toHaveClass(/is-phone-typing/);
});

// phone-sideways-comment-not-kept: on the Android walk a comment written with the phone held sideways was not there
// after a reload (upright it was). The same flow: Comment tool, tap, type with the keyboard open, keyboard closed,
// Minimize, Pan, reload.
for (const size of [{ name: 'upright', width: 412, height: 786, keyboard: 474 },
  { name: 'sideways', width: 866, height: 308, keyboard: 71 }, { name: 'small sideways', width: 606, height: 256, keyboard: 41 }]) {
  test(`a comment written on a phone (${size.name}) is there after a reload`, async ({ page }, info) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const file = info.outputPath('text.pdf');
    await textPdf(file);
    await open(page, file);
    await selectPdfTool(page, 'Comment');
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const viewport = (await page.locator('.oo-pdf-viewport').boundingBox())!;
    const y = Math.min(sheet.y + sheet.height * 0.3, viewport.y + viewport.height / 2);
    await page.touchscreen.tap(sheet.x + sheet.width * 0.6, Math.max(y, viewport.y + 20));
    const field = page.locator('.oo-pdf-comment-popover textarea').first();
    await expect(field).toBeFocused({ timeout: 15_000 });
    await page.setViewportSize({ width: size.width, height: size.keyboard });
    await page.keyboard.type('Notiz pruefen');
    await page.waitForTimeout(500);
    await page.setViewportSize({ width: size.width, height: size.height });
    const minimize = page.getByRole('button', { name: 'Minimize comment', exact: true });
    if (await minimize.isVisible()) await minimize.tap();
    const pan = page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Pan', exact: true });
    const deselect = page.getByRole('button', { name: 'Deselect', exact: true });
    if (await deselect.isVisible()) await deselect.tap();
    await pan.tap();
    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    await page.waitForTimeout(1_500);
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    const comment = page.locator('.oo-pdf-object.type-comment');
    await expect(comment, 'the comment after the reload').toHaveCount(1, { timeout: 30_000 });
    expect(await comment.first().evaluate(node => node.getAttribute('aria-label') || node.textContent || ''))
      .toContain('Notiz pruefen');
  });
}

// phone-done-loses-view on a slow phone: the keyboard closes long after Done, and the editor renders late. The view from
// before the writing comes back all the same (the Android walk: form 46.6 % page before, 8.1-26.1 % after Done).
const pageShare = (page: Page) => page.evaluate(() => {
  let hits = 0, all = 0;
  for (let y = 0; y < innerHeight; y += 8) for (let x = 0; x < innerWidth; x += 8) {
    all += 1;
    if (document.elementFromPoint(x, y)?.closest('.oo-pdf-page-surface')) hits += 1;
  }
  return hits / all;
});

for (const kind of ['form', 'text'] as const) {
  test(`Done on a slow phone (${kind}), the keyboard closing late, brings back the view from before`, async ({ page }, info) => {
    const size = { width: 412, height: 786 };
    await page.setViewportSize(size);
    const file = info.outputPath(`${kind}.pdf`);
    await (kind === 'form' ? formPdf : textPdf)(file);
    await open(page, file);
    if (kind === 'text') await page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Edit PDF', exact: true }).tap();
    const target = kind === 'form' ? page.locator('[data-field-name=vorname]').first()
      : page.locator('.oo-pdf-textbox[data-source-text^="Kapitel 1"]').first();
    await expect(target).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(800);
    const before = await pageShare(page);
    const top = () => page.locator('.oo-pdf-sheet').first().evaluate(node => node.getBoundingClientRect().top);
    const topBefore = await top();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    if (kind === 'form') await target.tap();
    else await target.dblclick();
    const field = kind === 'form' ? target : page.locator('.oo-pdf-textbox textarea');
    await expect(field).toBeFocused({ timeout: 15_000 });
    await page.setViewportSize({ width: size.width, height: 474 });
    await page.keyboard.type('Max');
    await page.waitForTimeout(1_500);
    await page.getByRole('button', { name: kind === 'form' ? 'Done filling in' : 'Done', exact: true }).tap();
    await page.waitForTimeout(1_500);
    await page.setViewportSize(size);
    await page.waitForTimeout(2_500);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.waitForTimeout(500);
    // A line stays selected after Done: its card covers a part of the page. The page's own place says it for both.
    const [after, topAfter] = [await pageShare(page), await top()];
    console.log(`[done-late] ${kind}: share ${before.toFixed(3)} -> ${after.toFixed(3)}, page top ${topBefore.toFixed(0)} -> ${topAfter.toFixed(0)}`);
    if (kind === 'form') expect(after, `page share after Done (before ${before.toFixed(3)})`).toBeGreaterThanOrEqual(before - 0.05);
    expect(Math.abs(topAfter - topBefore), 'the page where it was before the writing').toBeLessThan(60);
  });
}

// Filling in is one piece of writing, also over a checkbox (no keyboard there): the page jumped to the view from before
// the writing as soon as Next stood on the checkbox, and Done then brought back a view from the middle of the form.
async function longFormPdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const form = pdf.getForm();
  form.createTextField('vorname').addToPage(page, { x: 160, y: 740, width: 330, height: 22 });
  form.createCheckBox('agb').addToPage(page, { x: 160, y: 90, width: 16, height: 16 });
  form.createTextField('ort').addToPage(page, { x: 160, y: 50, width: 330, height: 22 });
  for (const name of ['vorname', 'ort']) (form.getTextField(name).acroField as any).setDefaultAppearance('/Helv 0 Tf 0 g');
  writeFileSync(path, await pdf.save({ updateFieldAppearances: false }));
}
const sheetTop = (page: Page) => page.locator('.oo-pdf-sheet').first().evaluate(node => node.getBoundingClientRect().top);

test('Next over a checkbox on a phone keeps the field in sight, Done brings back the view from before', async ({ page }, info) => {
  const size = { width: 412, height: 786 };
  await page.setViewportSize(size);
  const file = info.outputPath('long-form.pdf');
  await longFormPdf(file);
  await open(page, file);
  await page.waitForTimeout(800);
  const before = await sheetTop(page);
  const field = (name: string) => page.locator(`[data-field-name=${name}]`).first();
  const inSight = (name: string) => field(name).evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= document.querySelector('.oo-pdf-form-accessory')!.getBoundingClientRect().top;
  });
  const next = page.getByRole('button', { name: 'Next field', exact: true });
  await field('vorname').tap();
  await expect(field('vorname')).toBeFocused();
  await page.setViewportSize({ width: size.width, height: 474 });
  await page.keyboard.type('Max');
  await next.tap();
  await expect(field('agb')).toBeFocused();
  // A checkbox closes the keyboard. On a fast machine the window grows in the frame that scrolls to the box: the page area's
  // new size then put the old view back, and the box stayed below the window (always on the CI runner, never on a slow one).
  await page.setViewportSize(size);
  await page.waitForTimeout(1_000);
  expect(await inSight('agb'), 'the checkbox stays in sight').toBe(true);
  await next.tap();
  await expect(field('ort')).toBeFocused();
  await page.setViewportSize({ width: size.width, height: 474 });
  await page.waitForTimeout(1_000);
  expect(await inSight('ort'), 'the next text field is in sight').toBe(true);
  await page.getByRole('button', { name: 'Done filling in', exact: true }).tap();
  await page.setViewportSize(size);
  await page.waitForTimeout(1_500);
  expect(Math.abs(await sheetTop(page) - before), 'the page where it was before the writing').toBeLessThan(4);
});

test('a finger on the page while writing on a phone scrolls from where the page is', async ({ page }, info) => {
  const size = { width: 412, height: 786 };
  await page.setViewportSize(size);
  const file = info.outputPath('long-form.pdf');
  await longFormPdf(file);
  await open(page, file);
  await page.waitForTimeout(800);
  const field = page.locator('[data-field-name=vorname]').first();
  await field.tap();
  await expect(field).toBeFocused();
  await page.setViewportSize({ width: size.width, height: 474 });
  await page.keyboard.type('Max');
  await page.waitForTimeout(800);
  const cdp = await page.context().newCDPSession(page);
  const from = await sheetTop(page);
  const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = 0) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 40, y }] });
  await finger('touchStart', 330);
  for (let y = 320; y >= 130; y -= 10) { await finger('touchMove', y); await page.waitForTimeout(16); }
  await finger('touchEnd');
  await page.waitForTimeout(800);
  // As far as the finger moved it (200 px less the browser's touch slop), no jump to the view from before.
  const moved = from - await sheetTop(page);
  expect(moved, 'the page followed the finger').toBeGreaterThan(150);
  expect(moved, 'the page followed the finger, no more').toBeLessThan(230);
});

// The typing bar takes its low shape a moment after the keyboard has opened: until then no room is left above it.
test('the line being typed comes up when the typing bar gets low after the keyboard has opened', async ({ page }, info) => {
  await page.setViewportSize({ width: 866, height: 308 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Edit PDF', exact: true }).tap();
  const line = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox[data-source-text^="Zeile 4"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('neu ');
  const tall = await page.addStyleTag({ content: '.oo-pdf-phone-card.is-typing { min-height: 70px !important; }' });
  await page.setViewportSize({ width: 866, height: 71 });
  await page.waitForTimeout(900);
  await tall.evaluate(node => (node as HTMLStyleElement).remove());
  await expect.poll(() => seen(page), { timeout: 8_000 }).toMatchObject({ inWindow: true, onTop: true, done: true });
});

test('Save in a new text box leaves the phone editor ready for the next character', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const file = info.outputPath('entry.pdf');
  await textPdf(file);
  await page.addInitScript(() => { (window as any).showSaveFilePicker = undefined; });
  await open(page, file);
  await selectPdfTool(page, 'Text');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.5);
  const field = page.locator('.oo-pdf-object textarea');
  await expect(field).toBeFocused();
  await page.keyboard.type('First');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).tap();
  await page.keyboard.type(' draft');
  await expect(field).toHaveValue('First draft');
  await downloaded;
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('First draft');
  await field.press('Control+z');
  await expect(field).toHaveValue('First');
  await field.press('Control+y');
  await expect(field).toHaveValue('First draft');
  await field.press('Control+Enter');
  await expect(page.locator('.oo-pdf-object textarea')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession.revision)).toBeGreaterThan(1);
});

test('Save in the phone form bar keeps focus and lets Escape discard only the next entry', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const file = info.outputPath('form.pdf');
  await formPdf(file);
  await page.addInitScript(() => { (window as any).showSaveFilePicker = undefined; });
  await open(page, file);
  const field = page.locator('[data-field-name=vorname]');
  await field.tap();
  await page.keyboard.type('Alpha');
  const download = page.waitForEvent('download');
  await page.locator('.oo-pdf-form-accessory').getByRole('button', { name: 'Save PDF' }).tap();
  await download;
  await expect(field).toBeFocused();
  await page.keyboard.type('Beta');
  await expect(field).toHaveValue('AlphaBeta');
  await field.press('Escape');
  await expect(field).toHaveValue('Alpha');
});
