// U3a review 3 (interne Notiz u3a-review-3-style-while-typing): B, I, U, S pressed in the mini toolbar while typing.
// S-1: an original Base-14 line (one text on its page, the PDFium Base-14 rich capability: the bar shows it as a frame)
// with nothing typed yet formats like marked characters, as the range editor does; typed text is refused with a line
// worded for a line. S-4: a press refused after the text was marked puts the caret back. S-5: the whole-text step on an
// old autofit frame undoes to the frame as it was (the frame editor's Undo base). Shipped defaults, real mouse.
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  PAGE_H, PAGE_W, barState, clickBar, faceOf, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, pointOn,
  settle, snap, surfaceBox, toScreen,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const CELL = 'Summe Los 7';
const isBold = (names: string[]) => names.some(n => /bold|black|heavy/i.test(n));
const styleTrace = (page: Page, step: string) => page.evaluate(name => ((window as any).__fernworkStyleTrace || [])
  .filter((s: any) => s.step === name).map((s: any) => String(s.label || s.key || '')), step);
const caret = (page: Page) => page.evaluate(() => {
  const area = document.activeElement as HTMLTextAreaElement | null;
  return area instanceof HTMLTextAreaElement ? { start: area.selectionStart, end: area.selectionEnd, length: area.value.length } : null;
});

/** One Helvetica line alone on an A4 page: PDFium proves it a Base-14 original (verified-base14-rich-v1). */
async function base14Cell(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([PAGE_W, PAGE_H]);
  page.drawText(CELL, { x: 72, y: 700, size: 16, font: await document.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function editCellAtEnd(page: Page) {
  const at = async () => pointOn(page, find(await nativeObjects(page), CELL), 0.5);
  await mouseClick(page, await at(), { wait: 800 });
  const variant = await page.evaluate(() => document.querySelector('.oo-pdf-mini-toolbar [data-text-variant]')?.getAttribute('data-text-variant') || '');
  await mouseDblclick(page, await at());
  await page.keyboard.press('End');
  await page.waitForTimeout(300);
  return variant;
}

test('S-1: Bold while typing on an original Base-14 line, nothing typed yet: the line turns bold, nothing is refused', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  const file = info.outputPath('base14-cell.pdf');
  await base14Cell(file);
  await openEveryday(page, file);
  const facesBefore = await faceOf(page, CELL);
  const variant = await editCellAtEnd(page);
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  const pressAt = Date.now();
  const pressed = await clickBar(page, 'Bold', { wait: 1500 });
  await settle(page);
  await snap(page, 's1-after-bold');
  const refusals = await styleTrace(page, 'typing-style-refused');
  const notices = recorder.toasts.filter(t => t.at >= pressAt).map(t => `${t.type}: ${t.text}`);
  await mouseClick(page, await toScreen(page, 300, 120), { wait: 1500 });
  await settle(page);
  const faces = await faceOf(page, CELL);
  const text = find(await nativeObjects(page), CELL.slice(0, 5)).text.trim();
  const errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
  const result = { variant, facesBefore, pressed, refusals, notices, faces, text, errors };
  note('s1', result);
  expect({ variant, before: isBold(facesBefore), pressed, refusals, notices, bold: isBold(faces), text, errors }, JSON.stringify(result))
    .toEqual({ variant: 'frame', before: false, pressed: true, refusals: [], notices: [], bold: true, text: CELL, errors: [] });
});

test('S-1: Bold after typing on an original Base-14 line: refused with a line for a line, the typed text stays', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  const file = info.outputPath('base14-cell-typed.pdf');
  await base14Cell(file);
  await openEveryday(page, file);
  await editCellAtEnd(page);
  await page.keyboard.type(' Q');
  await page.waitForTimeout(300);
  const pressAt = Date.now();
  const pressed = await clickBar(page, 'Bold', { wait: 1200 });
  const notices = recorder.toasts.filter(t => t.at >= pressAt).map(t => t.text);
  const after = await caret(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1200);
  await settle(page);
  const text = find(await nativeObjects(page), CELL.slice(0, 5)).text.trim();
  const errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
  const result = { pressed, notices, after, text, errors };
  note('s1-typed', result);
  expect(pressed, 'the bar is there while typing').toBe(true);
  expect(notices.some(t => /^Bold does not work on this text while typing: press Escape, then Bold\./.test(t)) &&
    !notices.some(t => /text frame/.test(t)), `a line for a line: ${JSON.stringify(notices)}`).toBe(true);
  expect(after && after.start === after.end, `nothing marked after the refusal: ${JSON.stringify(after)}`).toBe(true);
  expect({ text, errors }, JSON.stringify(result)).toEqual({ text: `${CELL} Q`, errors: [] });
});

// The range bar refusing B after the press marked the text (a race in the app: the line becomes a frame within the
// two frames) is forced here: from the press's marking on, the bar's Bold buttons are disabled.
test('S-4: a style press refused after the text was marked puts the caret back; the next key does not replace the text', async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const line = 'Neubau Lagerhalle';
  const at = async (fx: number) => pointOn(page, find(await nativeObjects(page), line), fx);
  await mouseClick(page, await at(0.3), { wait: 700 });
  await mouseDblclick(page, await at(0.3));
  await page.keyboard.press('End');
  await page.keyboard.type(' QQ');
  await page.waitForTimeout(300);
  const before = await caret(page);
  await page.evaluate(() => {
    const off = () => document.querySelectorAll<HTMLButtonElement>('.oo-pdf-mini-toolbar button[aria-label="Bold"]').forEach(button => {
      button.disabled = true;
      button.title = 'Bold is not available for this text.';
    });
    const arm = (event: Event) => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      const area = event.target;
      if (area.selectionEnd - area.selectionStart < area.value.length) return;
      window.removeEventListener('select', arm, true);
      off();
      new MutationObserver(off).observe(document.body, { childList: true, subtree: true });
    };
    window.addEventListener('select', arm, true);
  });
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  const pressAt = Date.now();
  const pressed = await clickBar(page, 'Bold', { wait: 1200 });
  const refusals = await styleTrace(page, 'typing-style-refused');
  const notices = recorder.toasts.filter(t => t.at >= pressAt).map(t => t.text);
  const after = await caret(page);
  await page.keyboard.type('Z');
  await page.waitForTimeout(300);
  await mouseClick(page, await toScreen(page, 300, 120), { wait: 1500 });
  await settle(page);
  const all = (await nativeObjects(page)).map(o => o.text.replace(/\s+/g, ' ').trim());
  const text = all.find(t => t.includes('QQ') || t === 'Z') || '';
  const result = { before, pressed, refusals, notices, after, text };
  note('s4', result);
  expect({ pressed, refused: refusals.includes('Bold') }, JSON.stringify(result)).toEqual({ pressed: true, refused: true });
  expect(after, `the caret where it was: ${JSON.stringify(result)}`).toEqual(before);
  expect(text.startsWith(line) && text.endsWith('QQZ'), `the next key typed at the caret: ${JSON.stringify(result)}`).toBe(true);
});

const LEGACY_W = 612;
const LEGACY_H = 792;
async function exported(page: Page, path: string) {
  const b64 = await page.evaluate(async () => {
    const bytes = new Uint8Array((await (window as any).__fernworkPdfDebugRuntime.engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  writeFileSync(path, Buffer.from(b64, 'base64'));
  const report = JSON.parse(execFileSync(process.execPath, ['test/helpers/inspect-target-font-provenance.mjs', path,
    'LEGACY LARGE\nsmall legacy'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  const prefix = path.replace(/\.pdf$/u, '');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return {
    children: (report.matches?.[0]?.children || []).filter((child: any) => String(child.text).trim())
      .map((child: any) => ({ text: child.text, fontSize: child.fontSize, color: child.color, matrix: child.matrix })),
    raster: createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex'),
  };
}
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

for (const moved of [false, true]) test(`S-5: the bar's size on an old autofit frame${moved ? ' moved before (a confirmed edit)' : ''}, then Undo: the frame as it was (sizes, picture)`, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  const file = info.outputPath('legacy-autofit.pdf');
  execFileSync(process.execPath, ['test/helpers/create-legacy-autofit-rich-fixture.mjs', file, '16.5'], { encoding: 'utf8' });
  await openEveryday(page, file);
  const at = async () => {
    const b = find(await nativeObjects(page), 'LEGACY').bounds;
    const box = await surfaceBox(page);
    return { x: box.x + (b.left + (b.right - b.left) * 0.3) * box.width / LEGACY_W,
      y: box.y + (LEGACY_H - (b.top + b.bottom) / 2) * box.height / LEGACY_H };
  };
  if (moved) {
    // Moved by the keyboard first: the frame's Undo base is then that confirmed edit, still an autofit frame.
    await mouseClick(page, await at(), { wait: 900 });
    const start = await revision(page);
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(start);
    await settle(page);
    await mouseClick(page, await toScreen(page, 20, 20), { wait: 900 });
  }
  const baseline = await exported(page, info.outputPath('baseline.pdf'));
  await mouseClick(page, await at(), { wait: 900 });
  const bar = await barState(page);
  const field = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()
    .locator('input[aria-label="Size"], input[aria-label="Rich text size"]').first();
  const fieldBox = await field.boundingBox({ timeout: 3000 });
  expect(fieldBox, `the bar's size field: ${JSON.stringify(bar)}`).toBeTruthy();
  const before = await revision(page);
  await mouseClick(page, { x: fieldBox!.x + fieldBox!.width / 2, y: fieldBox!.y + fieldBox!.height / 2 }, { wait: 0 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('14');
  await page.keyboard.press('Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  const changed = await exported(page, info.outputPath('changed.pdf'));
  const undoAt = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(undoAt);
  await settle(page);
  await snap(page, 's5-after-undo');
  const undone = await exported(page, info.outputPath('undone.pdf'));
  const errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
  note('s5', { bar: bar?.size, baseline: baseline.children.map((c: any) => c.fontSize), changed: changed.children.map((c: any) => c.fontSize),
    undone: undone.children.map((c: any) => c.fontSize), rasters: [baseline.raster, changed.raster, undone.raster].map(r => r.slice(0, 10)), errors });
  expect(errors, 'no error notice').toEqual([]);
  expect(changed.raster, 'the size changed the frame').not.toBe(baseline.raster);
  expect(undone.children, 'Undo: the frame\'s runs as they were').toEqual(baseline.children);
  expect(undone.raster, 'Undo: the page as it was').toBe(baseline.raster);
});
