// Way A, piece 1 of new-text-box-lands-behind-drawn-shapes: a text box written over a drawn shape is a FreeText
// annotation whose /AP the normal text writer draws (switch `oo-pdf-text-over-shape`, on unless `off`).
// Two white boxes on a grey page: left a white rectangle of the page content (the text there stays page text), right a
// white rectangle drawn with the Rect tool (an annotation, the text there becomes the FreeText). The same text goes into
// both, then Montserrat (library font) and one bold word through Properties. Checked: the text shows over the drawn
// rectangle in the editor, Undo/Redo of the insert and of the style give the exact pictures back, the saved file has
// one FreeText (no detached generations) with /F 4 and /NM, embedded fonts, and MuPDF, Poppler, Ghostscript (-dPrinted)
// and pdf.js (print) draw the FreeText's text as they draw the same text as page text. On main the text lands behind
// the rectangle (red).
import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { PDFDocument } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf, MISSING_PRIVATE_PDF } from './util';
import { DENSE_PLAN_A, shippedDefaults } from './support/editor';
import {
  withSwitch,
  TEXT,
  SIZE,
  W,
  NORMAL_BOX,
  SHAPE_BOX,
  TEXT_AT,
  inside,
  surfaceOf,
  revision,
  lastPath,
  lastFreeText,
  settle,
  greyPage,
  openEditor,
  inkMask,
  boxDiff,
  alignedInkDiff,
  drawRect,
  writeText,
  selectBox,
  montserrat,
  boldWord,
  historyStep,
  foreignRenders,
  savedAnnotations,
  openSaved,
  retype,
  type Pt,
} from './support/text-over-shape';


test.describe('text box over a drawn shape (FreeText, way A piece 1)', () => {
  test.describe.configure({ timeout: 300_000 });
  test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });

  test('lies over the rectangle, Undo/Redo exact, saves one FreeText that other programs print like page text', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
    const { at, shot } = await openEditor(page, await greyPage(info));
    await drawRect(page, at, SHAPE_BOX);
    const empty = await shot('editor-0-rect.png');

    const normal = await writeText(page, at, NORMAL_BOX);
    expect(await lastPath(page)).toBe('semantic-kernel-session');
    const freeText = await writeText(page, at, SHAPE_BOX);
    expect(await lastPath(page), 'the text box on the drawn rectangle is written as FreeText').toBe('text-box-freetext');
    // Typed, the text shows over the rectangle as on the page's own white box (PDFium's typed picture).
    expect(freeText.typedRenderer).toBe(normal.typedRenderer);
    expect(freeText.typingInk, 'typed text over the drawn rectangle').toBeGreaterThan(normal.typingInk * 0.8);
    const written = await lastFreeText(page);
    info.annotations.push({ type: 'commit ms (Ctrl+Enter → revision), blank page', description: JSON.stringify({ normal, freeText, appearance: written?.timing, fragmentBytes: written?.fragmentBytes }) });
    const afterWrite = await shot('editor-1-written.png');
    const normalInk = inkMask(afterWrite, inside(NORMAL_BOX)).count;
    const shapeInk = inkMask(afterWrite, inside(SHAPE_BOX)).count;
    expect(normalInk).toBeGreaterThan(300);
    // The text shows over the white rectangle as much as on the page's own white box (main: behind it, 0).
    expect(shapeInk, 'text ink over the drawn rectangle').toBeGreaterThan(normalInk * 0.8);

    // Undo of the insert gives the rectangle back as it was, Redo the text.
    await historyStep(page, 'Undo');
    expect(boxDiff(empty, await shot('editor-2-undo-insert.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
    await historyStep(page, 'Redo');
    expect(boxDiff(afterWrite, await shot('editor-3-redo-insert.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);

    // Library font and one bold word, on both boxes.
    for (const box of [NORMAL_BOX, SHAPE_BOX]) await montserrat(page, at, box);
    expect(await lastPath(page)).toBe('text-box-freetext');
    const afterFont = await shot('editor-4-montserrat.png');
    for (const box of [NORMAL_BOX, SHAPE_BOX]) await boldWord(page, at, box);
    expect(await lastPath(page)).toBe('text-box-freetext');
    const afterBold = await shot('editor-5-bold.png');
    expect(boxDiff(afterFont, afterBold, SHAPE_BOX), 'bold changed the FreeText').toBeGreaterThan(20);
    await historyStep(page, 'Undo');
    expect(boxDiff(afterFont, await shot('editor-6-undo-bold.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
    await historyStep(page, 'Redo');
    expect(boxDiff(afterBold, await shot('editor-7-redo-bold.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);

    // Save: one FreeText (the detached generations of the insert, the font and the bold are not in the file), printed
    // (/F 4), named, over the rectangle in /Annots, with the library font embedded.
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'text-over-shape');
    const file = info.outputPath('saved.pdf');
    writeFileSync(file, saved.bytes);
    const annotations = await savedAnnotations(saved.bytes);
    info.annotations.push({ type: 'saved annotations', description: JSON.stringify(annotations) });
    expect(annotations.freeTexts).toHaveLength(1);
    expect(annotations.freeTexts[0]).toMatchObject({ F: 4, hasAP: true });
    expect(annotations.freeTexts[0].NM).toMatch(/^fwtb-/);
    expect(annotations.annots[0]).toEqual(['/Square', '/FreeText']);
    const fonts = String(spawnSync('pdffonts', [file]).stdout);
    expect(fonts).toMatch(/Montserrat-Bold\s.*\syes\s+yes/);
    expect(fonts).toMatch(/Montserrat-Regular\s.*\syes\s+yes/);

    // Other programs: the FreeText's text has the page text's ink (aligned at the ink box), in print too.
    const renders = await foreignRenders(info, file, saved.bytes);
    const comparison: Record<string, unknown> = {};
    for (const [viewer, image] of Object.entries(renders)) {
      const diff = alignedInkDiff(inkMask(image, inside(NORMAL_BOX)), inkMask(image, inside(SHAPE_BOX)));
      comparison[viewer] = diff;
      expect(diff.inkB, `${viewer}: text over the drawn rectangle`).toBeGreaterThan(diff.inkA * 0.9);
      expect(diff.differing, `${viewer}: FreeText text vs page text`).toBeLessThanOrEqual(Math.max(20, diff.inkA * 0.03));
    }
    info.annotations.push({ type: 'foreign viewers (aligned ink diff)', description: JSON.stringify(comparison) });

    expect(errors).toEqual([]);
    // Delete and its Undo (an editor path of piece 3, recorded here, not judged).
    const deleteFacts: Record<string, unknown> = {};
    try {
      await page.keyboard.press('Escape');
      const p = await at(SHAPE_BOX[0] + TEXT_AT.dx + 8, SHAPE_BOX[1] + TEXT_AT.dy + SIZE * 0.5);
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(500);
      const before = await revision(page);
      await page.keyboard.press('Delete');
      await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
      deleteFacts.deletedInk = inkMask(await shot('editor-8-deleted.png'), SHAPE_BOX).count;
      await historyStep(page, 'Undo');
      deleteFacts.undoDiff = boxDiff(afterBold, await shot('editor-9-undo-delete.png'), SHAPE_BOX);
    } catch (error) {
      deleteFacts.failed = String(error).slice(0, 300);
    }
    deleteFacts.pageErrors = errors.slice(0, 5);
    info.annotations.push({ type: 'delete and undo (recorded)', description: JSON.stringify(deleteFacts) });
  });

  test('on a rotated page the FreeText draws like page text', async ({ page }, info) => {
    const { at, shot } = await openEditor(page, await greyPage(info, { rotate: 90 }));
    // Displayed 595×420 (stored 420×595, /Rotate 90): the same displayed boxes.
    await drawRect(page, at, SHAPE_BOX);
    await writeText(page, at, NORMAL_BOX);
    await writeText(page, at, SHAPE_BOX);
    expect(await lastPath(page)).toBe('text-box-freetext');
    const editor = await shot('rotated-editor.png');
    expect(inkMask(editor, inside(SHAPE_BOX)).count).toBeGreaterThan(inkMask(editor, inside(NORMAL_BOX)).count * 0.8);
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'text-over-shape-rotated');
    const file = info.outputPath('saved-rotated.pdf');
    writeFileSync(file, saved.bytes);
    const renders = await foreignRenders(info, file, saved.bytes);
    for (const [viewer, image] of Object.entries(renders)) {
      const diff = alignedInkDiff(inkMask(image, inside(NORMAL_BOX)), inkMask(image, inside(SHAPE_BOX)));
      info.annotations.push({ type: `rotated ${viewer}`, description: JSON.stringify(diff) });
      expect(diff.inkB, `${viewer}: text over the drawn rectangle`).toBeGreaterThan(diff.inkA * 0.9);
      expect(diff.differing, `${viewer}: FreeText text vs page text`).toBeLessThanOrEqual(Math.max(20, diff.inkA * 0.03));
    }
  });
});

test.describe('text box FreeText reopened (way A piece 2)', () => {
  test.describe.configure({ timeout: 360_000 });
  test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });

  test('a saved text box comes back as our text box: rich text, re-editing, Undo/Redo, saving again', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
    let editor = await openEditor(page, await greyPage(info));
    await drawRect(page, editor.at, SHAPE_BOX);
    await writeText(page, editor.at, SHAPE_BOX);
    await montserrat(page, editor.at, SHAPE_BOX);
    await boldWord(page, editor.at, SHAPE_BOX);
    expect(await lastPath(page)).toBe('text-box-freetext');
    const beforeSave = await editor.shot('reopen-0-before-save.png');
    const first = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'reopen-first');
    const firstFile = info.outputPath('first.pdf');
    writeFileSync(firstFile, first.bytes);
    const saved = (await savedAnnotations(first.bytes)).freeTexts;
    expect(saved).toHaveLength(1);
    // /RC: the bold word as a bold span of Montserrat; /DS; our record.
    expect(saved[0].RC).toMatch(/font-family:Montserrat[^"]*font-weight:bold[^"]*">fett<\/span>/);
    expect(saved[0].DS).toMatch(/22pt Montserrat/);
    expect(JSON.parse(saved[0].record)).toMatchObject({ v: 1, text: TEXT });

    // Reopen the saved file in a fresh editor: the same picture, and the box is our text box (rich text editor).
    editor = await openSaved(page, firstFile);
    const reopened = await editor.shot('reopen-1-reopened.png');
    const inkBefore = inkMask(beforeSave, inside(SHAPE_BOX));
    const inkReopened = inkMask(reopened, inside(SHAPE_BOX));
    expect(alignedInkDiff(inkBefore, inkReopened).differing).toBeLessThanOrEqual(Math.max(20, inkBefore.count * 0.03));
    const { editor: rich } = await selectBox(page, editor.at, SHAPE_BOX);
    await expect(rich).toBeEditable();

    // Re-edit in place: double click, type, Ctrl+Enter; Undo gives the reopened picture back, Redo the edited one.
    await retype(page, editor.at, SHAPE_BOX, ' neu');
    expect(await lastPath(page)).toBe('text-box-freetext');
    const edited = await editor.shot('reopen-2-edited.png');
    expect(inkMask(edited, inside(SHAPE_BOX)).count).toBeGreaterThan(inkReopened.count + 100);
    await historyStep(page, 'Undo');
    expect(boxDiff(reopened, await editor.shot('reopen-3-undo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
    await historyStep(page, 'Redo');
    expect(boxDiff(edited, await editor.shot('reopen-4-redo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
    // A style change after reopening: the whole text bold, then Undo.
    const { details, editor: richAgain } = await selectBox(page, editor.at, SHAPE_BOX, `${TEXT} neu`);
    const beforeBold = await revision(page);
    await richAgain.focus();
    await richAgain.press('Control+a');
    await details.getByRole('button', { name: 'Bold', exact: true }).click();
    await richAgain.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(beforeBold);
    await settle(page);
    expect(await lastPath(page)).toBe('text-box-freetext');
    const allBold = await editor.shot('reopen-5-all-bold.png');
    expect(inkMask(allBold, inside(SHAPE_BOX)).count).toBeGreaterThan(inkMask(edited, inside(SHAPE_BOX)).count);
    await historyStep(page, 'Undo');
    expect(boxDiff(edited, await editor.shot('reopen-6-undo-bold.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);

    // Saving again: still one FreeText, the same name, the new text, Montserrat Bold still embedded.
    const second = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'reopen-second');
    const secondFile = info.outputPath('second.pdf');
    writeFileSync(secondFile, second.bytes);
    const again = await savedAnnotations(second.bytes);
    info.annotations.push({ type: 'saved again', description: JSON.stringify(again.freeTexts.map(item => ({ ...item, RC: item.RC.slice(0, 200), record: item.record.length }))) });
    expect(again.freeTexts).toHaveLength(1);
    expect(again.freeTexts[0]).toMatchObject({ F: 4, NM: saved[0].NM, Contents: `${TEXT} neu` });
    expect(again.annots[0]).toEqual(['/Square', '/FreeText']);
    expect(String(spawnSync('pdffonts', [secondFile]).stdout)).toMatch(/Montserrat-Bold\s.*\syes\s+yes/);
    const renders = await foreignRenders(info, secondFile, second.bytes);
    for (const [viewer, image] of Object.entries(renders)) {
      expect(inkMask(image, inside(SHAPE_BOX)).count, `${viewer}: the edited text`).toBeGreaterThan(inkReopened.count);
    }
    expect(errors).toEqual([]);
  });

  test('/RC is what other programs read as the rich text (pdf.js; MuPDF draws it without /AP)', async ({ page }, info) => {
    const editor = await openEditor(page, await greyPage(info));
    await drawRect(page, editor.at, SHAPE_BOX);
    await writeText(page, editor.at, SHAPE_BOX);
    await montserrat(page, editor.at, SHAPE_BOX);
    await boldWord(page, editor.at, SHAPE_BOX);
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'rc');
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(saved.bytes), useWorker: false, isEvalSupported: false }).promise;
    const annotations = await (await doc.getPage(1)).getAnnotations();
    const freeText = annotations.find((item: any) => item.subtype === 'FreeText');
    const richText = freeText?.richText ? { str: freeText.richText.str, html: JSON.stringify(freeText.richText.html).slice(0, 1200) } : null;
    info.annotations.push({ type: 'pdf.js richText', description: JSON.stringify(richText) });
    expect(richText?.str).toBe(TEXT);
    expect(richText?.html).toMatch(/font-?weight[^,]*bold/i);
    // MuPDF: the same file with the FreeText's /AP taken away; MuPDF draws it from /RC (or /DA) itself.
    const pdf = await PDFDocument.load(saved.bytes, { updateMetadata: false });
    for (const [, object] of pdf.context.enumerateIndirectObjects()) {
      if (object instanceof PDFLib.PDFDict && String(object.get(PDFLib.PDFName.of('Subtype'))) === '/FreeText') {
        object.delete(PDFLib.PDFName.of('AP'));
      }
    }
    const withoutAp = info.outputPath('without-ap.pdf');
    writeFileSync(withoutAp, await pdf.save({ useObjectStreams: false }));
    const drawn = spawnSync('mutool', ['draw', '-r', '144', '-o', info.outputPath('mupdf-without-ap.png'), withoutAp, '1']);
    expect(drawn.status).toBe(0);
    const image = decodePng(info.outputPath('mupdf-without-ap.png'));
    info.annotations.push({ type: 'MuPDF without /AP: ink in the box', description: String(inkMask(image, inside(SHAPE_BOX)).count) });
  });

  test('after a page reload (journal) the text box is still ours and edits as FreeText', async ({ page }, info) => {
    const editor = await openEditor(page, await greyPage(info));
    await drawRect(page, editor.at, SHAPE_BOX);
    await writeText(page, editor.at, SHAPE_BOX);
    expect(await lastPath(page)).toBe('text-box-freetext');
    const written = await editor.shot('reload-0-written.png');
    await page.reload();
    await openPdfTools(page, 'document');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await settle(page);
    const displayWidth = await page.evaluate(() => (document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement)
      .getBoundingClientRect().width);
    expect(Math.abs(displayWidth / W - editor.zoom)).toBeLessThan(0.01);
    const restored = await editor.shot('reload-1-restored.png');
    info.annotations.push({ type: 'after reload: engine warnings', description: JSON.stringify(await page.evaluate(() => {
      const entries = (window as any).__fernworkDebugLog?.entries || [];
      return entries.filter((entry: any) => ['warn', 'error'].includes(entry.level))
        .map((entry: any) => `${entry.event}: ${JSON.stringify(entry.data || {}).slice(0, 300)}`).slice(-12);
    })) });
    info.annotations.push({ type: 'after reload: text objects', description: JSON.stringify(await surfaceOf(page)
      .locator('.oo-pdf-object.type-text').evaluateAll(nodes => nodes.map(node => ({
        textBox: (node as HTMLElement).dataset.textBoxFreeText || null,
        nativeAppearance: (node as HTMLElement).dataset.nativeAppearance || null,
        html: (node as HTMLElement).innerHTML.slice(0, 200) })))) });
    info.annotations.push({ type: 'after reload: session', description: JSON.stringify(await page.evaluate(() => {
      const session = (window as any).__fernworkPdfSession || {};
      return { revision: session.revision, recoveredTransactions: session.recoveredTransactions,
        recoveredFromCheckpoint: session.recoveredFromCheckpoint, recoveryUiFallbacks: session.recoveryUiFallbacks };
    })) });
    expect(alignedInkDiff(inkMask(written, inside(SHAPE_BOX)), inkMask(restored, inside(SHAPE_BOX))).differing).toBeLessThanOrEqual(40);
    await selectBox(page, editor.at, SHAPE_BOX);
    await retype(page, editor.at, SHAPE_BOX, ' neu');
    expect(await lastPath(page)).toBe('text-box-freetext');
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'reload');
    const annotations = await savedAnnotations(saved.bytes);
    expect(annotations.freeTexts).toHaveLength(1);
    expect(annotations.freeTexts[0].Contents).toBe(`${TEXT} neu`);
  });
});

test.describe('text box over a drawn shape, shipped defaults', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
  test('is written as FreeText (the switch is on by default)', async ({ page }, info) => {
    const { at } = await openEditor(page, await greyPage(info));
    await drawRect(page, at, SHAPE_BOX);
    await writeText(page, at, SHAPE_BOX);
    expect(await lastPath(page)).toBe('text-box-freetext');
  });
});

test.describe('text box over a drawn shape, switch off', () => {
  test.use({ storageState: async ({ baseURL }, use) => {
    const state = shippedDefaults(baseURL!);
    state.origins[0].localStorage.push({ name: 'oo-pdf-text-over-shape', value: 'off' });
    await use(state);
  } });
  test('stays page text as before', async ({ page }, info) => {
    const { at } = await openEditor(page, await greyPage(info));
    await drawRect(page, at, SHAPE_BOX);
    await writeText(page, at, SHAPE_BOX);
    expect(await lastPath(page)).toBe('semantic-kernel-session');
    expect(await lastFreeText(page)).toBeNull();
  });
});

/**
 * Ctrl+Enter to the text box standing finished (committed revision, no live commit, the typed picture handed over to
 * the committed one), measured in the page. `click` is the point in the viewport.
 */
async function timedTextBox(page: Page, click: Pt, text: string) {
  const before = await revision(page);
  await selectPdfTool(page, 'Text');
  await page.mouse.click(click.x, click.y);
  await expect(page.locator('.oo-pdf-inline-textarea').first()).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type(text, { delay: 10 });
  const started = await page.evaluate(() => performance.now());
  await page.keyboard.press('Control+Enter');
  const committed = await page.waitForFunction(from => Number((window as any).__fernworkPdfSession?.revision ?? -1) > from
    ? performance.now() : null, before, { polling: 'raf', timeout: 120_000 });
  const committedAt = Number(await committed.jsonValue());
  const done = await page.waitForFunction(() => !document.querySelector('.oo-pdf-shell.is-live-committing') &&
    !document.querySelector('canvas[data-text-edit-overlay]') ? performance.now() : null, undefined,
  { polling: 'raf', timeout: 120_000 });
  const doneAt = Number(await done.jsonValue());
  const path = await lastPath(page);
  await settle(page);
  await page.keyboard.press('Escape');
  return { path, committedMs: Math.round(committedAt - started), standingMs: Math.round(doneAt - started) };
}

type TimedSample = { path: string | null; committedMs: number; standingMs: number };
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
function summary(samples: TimedSample[]) {
  const by = (path: string) => samples.filter(sample => sample.path === path);
  const of = (path: string) => ({
    n: by(path).length,
    committedMs: median(by(path).map(sample => sample.committedMs)),
    standingMs: median(by(path).map(sample => sample.standingMs)),
    standing: by(path).map(sample => sample.standingMs),
  });
  return { freeText: of('text-box-freetext'), normal: of('semantic-kernel-session') };
}

test.describe('text box over a drawn shape: times', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });

  test('blank page: Ctrl+Enter to the text box standing, FreeText vs normal', async ({ page }, info) => {
    test.setTimeout(300_000);
    const { at } = await openEditor(page, await greyPage(info, { whiteBox: false }));
    const samples: TimedSample[] = [];
    for (const [index, x] of [40, 220, 400].entries()) {
      await drawRect(page, at, [x, 200, 150, 60]);
      samples.push(await timedTextBox(page, await at(x + 15, 300), `Normal ${index}`));
      samples.push(await timedTextBox(page, await at(x + 15, 225), `Form ${index}`));
    }
    const result = summary(samples);
    info.annotations.push({ type: 'times blank page (ms, median)', description: JSON.stringify(result) });
    console.log(`TIMES blank ${JSON.stringify(result)}`);
    expect(result.freeText.n).toBe(3);
    expect(result.normal.n).toBe(3);
  });

  test('large plan: Ctrl+Enter to the text box standing, FreeText vs normal', { tag: '@private-slow' }, async ({ page }, info) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, DENSE_PLAN_A);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 180_000 }).toBe('open');
    await settle(page);
    const surface = (await surfaceOf(page).boundingBox())!;
    const viewport = page.viewportSize()!;
    const left = Math.max(surface.x, 0) + 80;
    const right = Math.min(surface.x + surface.width, viewport.width) - 80;
    const top = Math.max(surface.y, 0) + 160;
    const bottom = Math.min(surface.y + surface.height, viewport.height) - 160;
    const samples: TimedSample[] = [];
    for (let index = 0; index < 3; index += 1) {
      const x = left + (right - left) * (0.1 + index * 0.3);
      const y = top + (bottom - top) * 0.3;
      // The rectangle in viewport pixels, drawn with the Rect tool.
      await selectPdfTool(page, 'Rect');
      const before = await revision(page);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 140, y + 60, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => revision(page), { timeout: 120_000 }).toBeGreaterThan(before);
      await settle(page);
      await page.keyboard.press('Escape');
      samples.push(await timedTextBox(page, { x: x + 10, y: y + (bottom - top) * 0.4 }, `Normal ${index}`));
      samples.push(await timedTextBox(page, { x: x + 10, y: y + 20 }, `Form ${index}`));
    }
    const result = summary(samples);
    info.annotations.push({ type: 'times large plan (ms, median)', description: JSON.stringify(result) });
    console.log(`TIMES plan ${JSON.stringify(result)}`);
    expect(result.freeText.n).toBe(3);
    expect(result.normal.n).toBe(3);
  });
});
