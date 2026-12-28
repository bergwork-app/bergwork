import { test, expect, Page, TestInfo } from '@playwright/test';
import { mupdfGlyphs } from '../support/text-edit-measure.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, externalPdf, missingExternalPdf, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';
import { type1SubsetPdf, type3PerGlyphPdf } from '../helpers/create-type1-subset-fixture.mjs';

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
const hasTool = (command: string) => spawnSync(command, ['-v'], { encoding: 'utf8' }).error === undefined;
const TRACEMONKEY = externalPdf('FERNWORK_TRACEMONKEY_PDF', 'external-pdfjs-tracemonkey.pdf');
const ARXIV = externalPdf('FERNWORK_ARXIV_ATTENTION_PDF', 'external-arxiv-1706.03762v7.pdf');
const TYPE3_BOOKLET = privatePdf('type3-booklet');

type Word = { text: string; xMin: number; yMin: number; xMax: number; yMax: number };

function words(path: string, pageNumber = 1): Word[] {
  const xml = execFileSync('pdftotext', ['-bbox', '-f', String(pageNumber), '-l', String(pageNumber), path, '-'],
    { encoding: 'utf8' });
  return [...xml.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .map(match => ({ text: match[5].replace(/&amp;/g, '&'), xMin: +match[1], yMin: +match[2], xMax: +match[3], yMax: +match[4] }));
}

// Origin of the first character of `word` in MuPDF's structured text; robust
// for rotated per-glyph runs that pdftotext splits into odd words.
function charOrigin(path: string, word: string, pageNumber = 1) {
  const stext = execFileSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', path, String(pageNumber)], { encoding: 'utf8' });
  // MuPDF writes the same attributes in different orders across versions
  // (for example c/quad/x/y instead of x/y/quad/c). Parse each char tag by
  // attribute name so a valid exported baseline cannot disappear from this
  // geometry oracle merely because the local tool was updated.
  const chars = [...stext.matchAll(/<char\b([^>]*)\/?\s*>/g)].map(match => {
    const attributes = new Map([...match[1].matchAll(/\b([A-Za-z]+)="([^"]*)"/g)]
      .map(attribute => [attribute[1], attribute[2]]));
    return { x: Number(attributes.get('x')), y: Number(attributes.get('y')),
      c: attributes.get('c') || '' };
  }).filter(char => Number.isFinite(char.x) && Number.isFinite(char.y));
  const index = chars.map(char => char.c.length === 1 ? char.c : '\u0000').join('').indexOf(word);
  return index >= 0 ? { x: chars[index].x, y: chars[index].y } : null;
}

function renderPage(path: string, pageNumber = 1) {
  return execFileSync('mutool', ['draw', '-q', '-r', '72', '-F', 'pgm', '-o', '-', path, String(pageNumber)]);
}

async function exportPdf(page: Page, name: string, testInfo: TestInfo) {
  // Real multi-page documents can take longer than clickAndDownload's 30 s.
  const download = page.waitForEvent('download', { timeout: 180_000 });
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const path = testInfo.outputPath(`${name}.pdf`);
  await (await download).saveAs(path);
  return path;
}

// openRealPdf with room for large real documents on a loaded machine.
async function openRealPdf(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    await new Promise<void>(done => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = request.onerror = request.onblocked = () => done();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function retypeLine(page: Page, sourceText: string, replacement: string, { commit = true } = {}) {
  const before = await revision(page);
  const box = page.locator(`.oo-pdf-textbox[data-source-text="${sourceText}"]`).first();
  await box.scrollIntoViewIfNeeded();
  await box.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  // By key, as a person does: a selection set by script is no input to the editor, and its first picture then still marks
  // the double-clicked word.
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(replacement);
  if (!commit) return before;
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  return before;
}

async function undo(page: Page) {
  const before = await revision(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || '')).toBe('open');
}

test.describe('existing-text editing fidelity', () => {
  test.skip(!hasTool('pdftotext') || !hasTool('mutool'), 'pdftotext and mutool are required for external verification');

  test('a TeX line whose subset has no space glyph keeps its word gaps, and Undo restores it exactly', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('tex-no-space.pdf');
    writeFileSync(fixture, await type1SubsetPdf({ line: ['ABC', -250, 'DEF', -250, 'GHI'], glyphs: 'ABCDEFGHI' }));
    await openRealPdf(page, fixture);
    const original = await exportPdf(page, 'tex-no-space-original', testInfo);

    await retypeLine(page, 'ABC DEF GHI', 'CBA DEF GHI');
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    const edited = await exportPdf(page, 'tex-no-space-edited', testInfo);
    const line = words(edited);
    expect(line.map(word => word.text)).toEqual(['CBA', 'DEF', 'GHI']);
    // 250/1000 em at 24 pt: the source's own TJ word offset.
    for (let index = 1; index < line.length; index += 1) {
      expect(line[index].xMin - line[index - 1].xMax).toBeGreaterThan(4);
    }
    expect(line[0].xMin).toBeCloseTo(40, 0);

    await undo(page);
    const undone = await exportPdf(page, 'tex-no-space-undone', testInfo);
    expect(words(undone).map(word => word.text)).toEqual(['ABC', 'DEF', 'GHI']);
    expect(renderPage(undone).equals(renderPage(original))).toBe(true);
    const content = execFileSync('mutool', ['show', '-b', undone, 'pages/1/Contents'], { encoding: 'latin1' });
    expect(content).toContain('(ABC)-250(DEF)-250(GHI)');
  });

  test('tracemonkey: retyping the pdfeTeX title keeps word spacing; Undo restores rendering', async ({ page }, testInfo) => {
    test.skip(!existsSync(TRACEMONKEY), missingExternalPdf(TRACEMONKEY));
    test.setTimeout(300_000);
    await openRealPdf(page, TRACEMONKEY);
    const title = 'Trace-based Just-in-Time Type Specialization for Dynamic';
    await retypeLine(page, title, 'Tracing-based Just-in-Time Type Specialization for Dynamic');
    const edited = await exportPdf(page, 'tracemonkey-edited', testInfo);
    const firstLine = execFileSync('pdftotext', ['-f', '1', '-l', '1', edited, '-'], { encoding: 'utf8' }).split('\n')[0];
    expect(firstLine).toBe('Tracing-based Just-in-Time Type Specialization for Dynamic');
    await undo(page);
    const undone = await exportPdf(page, 'tracemonkey-undone', testInfo);
    expect(execFileSync('pdftotext', ['-f', '1', '-l', '1', undone, '-'], { encoding: 'utf8' }).split('\n')[0]).toBe(title);
    expect(renderPage(undone).equals(renderPage(TRACEMONKEY))).toBe(true);
  });

  test('a letter no font has: the edit asks for a font instead of dropping it', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('type1-missing-glyph.pdf');
    writeFileSync(fixture, await type1SubsetPdf({ line: ['ABCD'], glyphs: 'ABCD', encoding: 'winansi' }));
    await openRealPdf(page, fixture);
    const before = await revision(page);
    // RUNIC LETTER FEHU: a bundled font that draws it turns this red.
    await retypeLine(page, 'ABCD', 'ᚠBCD', { commit: false });
    await page.keyboard.press('Control+Enter');
    const prompt = page.getByRole('alert', { name: 'Font choice required' });
    await expect(prompt).toBeVisible({ timeout: 30_000 });
    await expect(prompt).toContainText('no glyph for “ᚠ”');
    expect(await revision(page)).toBe(before);
    // The persistent prompt is still there a while later (not a toast).
    await page.waitForTimeout(6_000);
    await expect(prompt).toBeVisible();
  });

  test('a Type 1 subset without the typed glyph: the letter is completed, painted and read', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('type1-missing-glyph.pdf');
    writeFileSync(fixture, await type1SubsetPdf({ line: ['ABCD'], glyphs: 'ABCD', encoding: 'winansi' }));
    await openRealPdf(page, fixture);
    await retypeLine(page, 'ABCD', 'ÜBCD');
    await expect(page.getByRole('alert', { name: 'Font choice required' })).toHaveCount(0);
    const edited = await exportPdf(page, 'type1-completed', testInfo);
    expect(words(edited).map(word => word.text).join('')).toBe('ÜBCD');
    const glyphs = (await mupdfGlyphs(edited, 1)).filter((glyph: any) => /[ÜBCD]/u.test(glyph.text));
    expect(glyphs.map((glyph: any) => glyph.text).join('')).toBe('ÜBCD');
    expect(glyphs[0].gid, 'a real glyph, not the box of a missing one').not.toMatch(/^(0|\.notdef)$/u);
    // Painted: the place of the letter holds ink.
    const [ue] = glyphs; const scale = 4;
    const box = [['-x', ue.x], ['-y', ue.y - ue.size * 0.75], ['-W', ue.adv * ue.em], ['-H', ue.size * 0.75]]
      .flatMap(([name, value]) => [String(name), String(Math.round(Number(value) * scale))]);
    const pixels = execFileSync('pdftoppm', ['-gray', '-r', String(72 * scale), '-singlefile', ...box, edited]);
    expect(pixels.subarray(20).filter(value => value < 128).length).toBeGreaterThan(100);
  });

  test('arXiv: an umlaut missing from the Type 1 subset is never exported invisibly', async ({ page }, testInfo) => {
    test.skip(!existsSync(ARXIV), missingExternalPdf(ARXIV));
    test.setTimeout(300_000);
    await openRealPdf(page, ARXIV);
    const source = 'less time to train. Our model achieves 28.4 BLEU on the WMT 2014 English-';
    await retypeLine(page, source, 'weniger Zeit für Übung. Our model achieves 28.4 BLEU on the WMT 2014 English-', { commit: false });
    const before = await revision(page);
    await page.keyboard.press('Control+Enter');
    const prompt = page.getByRole('alert', { name: 'Font choice required' });
    await expect.poll(async () => (await revision(page)) > before || await prompt.isVisible(), { timeout: 60_000 }).toBe(true);
    if (await prompt.isVisible()) return;
    // Automatic substitution: the Ü must be painted by a font that has it.
    const edited = await exportPdf(page, 'arxiv-umlaut', testInfo);
    const stext = execFileSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', edited, '1'], { encoding: 'utf8' });
    const fontOfU = [...stext.matchAll(/<font name="([^"]+)"[^>]*>([\s\S]*?)<\/font>/g)]
      .find(match => /c="(?:Ü|&#xdc;|&#220;)"/i.test(match[2]))?.[1];
    expect(fontOfU).toBeTruthy();
    expect(fontOfU).not.toMatch(/NimbusRomNo9L/);
  });

  test('retyping a rotated per-glyph heading keeps it on its baseline', async ({ page }, testInfo) => {
    test.skip(!existsSync(TYPE3_BOOKLET), MISSING_PRIVATE_PDF);
    test.setTimeout(300_000);
    await openRealPdf(page, TYPE3_BOOKLET);
    const heading = page.locator(`.oo-pdf-textbox[data-source-text="${privateText('type3-booklet', 'heading')}"]`).first();
    await heading.click();
    const handle = page.locator('.oo-pdf-rotate-handle:visible').first();
    const hb = (await handle.boundingBox())!;
    const bb = (await heading.boundingBox())!;
    const cx = bb.x + bb.width / 2;
    const cy = bb.y + bb.height / 2;
    const hx = hb.x + hb.width / 2;
    const hy = hb.y + hb.height / 2;
    const radius = Math.hypot(hx - cx, hy - cy);
    const start = Math.atan2(hy - cy, hx - cx);
    let before = await revision(page);
    await page.mouse.move(hx, hy);
    await page.mouse.down();
    for (let step = 1; step <= 10; step += 1) {
      const angle = start + (8 * Math.PI / 180) * step / 10;
      await page.mouse.move(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
    }
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    await page.mouse.click(150, 700);
    const rotated = await exportPdf(page, 'Type 3 booklet-rotated', testInfo);
    const anchor = charOrigin(rotated, 'Hinweis')!;
    expect(anchor).toBeTruthy();

    before = await revision(page);
    await heading.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    await page.mouse.click(150, 700);
    const retyped = await exportPdf(page, 'Type 3 booklet-retyped', testInfo);
    const moved = charOrigin(retyped, 'Hinweis')!;
    expect(moved).toBeTruthy();
    // The line stays where the rotated line started (it used to jump ~27 pt up).
    expect(Math.abs(moved.x - anchor.x)).toBeLessThan(2.5);
    expect(Math.abs(moved.y - anchor.y)).toBeLessThan(2.5);
    expect(execFileSync('pdftotext', [retyped, '-'], { encoding: 'utf8' }).replace(/\s+/g, '')).toContain('HinweiszumGebrauch!');
  });

  test('a Chrome-style per-glyph line retyped in its look-alike font stays on its baseline and editable', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    // One Type 3 object per glyph and separate blank objects for the spaces:
    // those stay on the page, and an exactly placed replacement frame used to
    // fail its own validation there ("Editing is paused ...").
    const fixture = testInfo.outputPath('type3-per-glyph.pdf');
    writeFileSync(fixture, await type3PerGlyphPdf({ text: 'ABC DEF GHI' }));
    await openRealPdf(page, fixture);
    const before = await revision(page);
    const box = page.locator('.oo-pdf-textbox[data-source-text="ABC DEF GHI"]');
    await box.dblclick();
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
    await page.keyboard.press('End');
    await page.keyboard.type(' ABC');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    await page.mouse.click(40, 700);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkLastLivePdfUiTransitionError?.message || '')).toBe('');
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    await expect(box).toHaveCount(1);
    const edited = await exportPdf(page, 'type3-per-glyph-edited', testInfo);
    const origin = charOrigin(edited, 'ABC')!;
    expect(origin).toBeTruthy();
    // Source baseline: x 40, y 200 on a 300 pt page (MuPDF y from the top).
    expect(origin.x).toBeCloseTo(40, 0);
    expect(Math.abs(origin.y - 100)).toBeLessThan(0.75);
    expect(execFileSync('pdftotext', [edited, '-'], { encoding: 'utf8' }).replace(/\s+/g, '')).toContain('ABCDEFGHIABC');
  });

  async function twoColumnFixture(path: string) {
    const doc = await PDFDocument.create();
    const pdfPage = doc.addPage([612, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const left = 'The quick brown fox jumps over the lazy dog';
    const width = font.widthOfTextAtSize(left, 10);
    pdfPage.drawText(left, { x: 40, y: 300, size: 10, font });
    // A column gap PDF.js keeps as two separate lines.
    pdfPage.drawText('Right column', { x: 40 + width + 14, y: 300, size: 10, font });
    pdfPage.drawText('A line that has room to grow', { x: 40, y: 200, size: 10, font });
    writeFileSync(path, await doc.save());
    return { rightEdge: 40 + width, rightColumn: 40 + width + 14 };
  }

  test('a line that grows into the next column warns inline and can be fitted to its original width', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('two-columns.pdf');
    const geometry = await twoColumnFixture(fixture);
    await openRealPdf(page, fixture);
    const warning = page.locator('.oo-pdf-text-overflow-warning');

    // Room to grow: no warning, natural width.
    await retypeLine(page, 'A line that has room to grow', 'A line that has room to grow a lot more', { commit: false });
    await expect(warning).toHaveCount(0);
    // Leave the editor unchanged (Escape keeps the typed text).
    await page.keyboard.press('Control+A');
    await page.keyboard.type('A line that has room to grow');
    await page.keyboard.press('Escape');

    // "Keep" leaves the natural width (the user's explicit choice).
    const line = 'The quick brown fox jumps over the lazy dog';
    await retypeLine(page, line, `${line} again`, { commit: false });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('into neighbouring content');
    await warning.getByRole('button', { name: 'Keep' }).click();
    await expect(warning).toHaveCount(0);
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
    let before = await revision(page);
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    const natural = await exportPdf(page, 'two-columns-kept', testInfo);
    expect(words(natural).find(word => word.text === 'again')!.xMax).toBeGreaterThan(geometry.rightEdge + 20);
    await undo(page);

    // "Fit to original width" condenses the committed line to its old right edge.
    await retypeLine(page, line, `${line} again`, { commit: false });
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: 'Fit to original width' }).click();
    await expect(warning).toContainText('Will be condensed');
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
    before = await revision(page);
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    await expect(warning).toHaveCount(0);
    const fitted = await exportPdf(page, 'two-columns-fitted', testInfo);
    const row = words(fitted).filter(word => Math.abs(word.yMax - words(fitted)[0].yMax) < 1);
    const again = row.find(word => word.text === 'again')!;
    expect(again).toBeTruthy();
    // Ends at the original (painted) right edge, well before the next column.
    expect(again.xMax).toBeLessThanOrEqual(geometry.rightEdge + 2);
    expect(again.xMax).toBeLessThan(geometry.rightColumn - 10);
    expect(row.find(word => word.text === 'Right')!.xMin).toBeCloseTo(geometry.rightColumn, 0);
    expect(execFileSync('pdftotext', [fitted, '-'], { encoding: 'utf8' })).toContain('lazy dog again');
  });

  test('double-clicking a visible line to edit it does not scroll the page', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('scroll.pdf');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let index = 0; index < 3; index += 1) {
      const pdfPage = doc.addPage([612, 792]);
      pdfPage.drawText(`Page ${index + 1} top line`, { x: 72, y: 720, size: 12, font });
      pdfPage.drawText(`Page ${index + 1} lower line`, { x: 72, y: 420, size: 12, font });
    }
    writeFileSync(fixture, await doc.save());
    await openRealPdf(page, fixture);
    const viewport = page.locator('.oo-pdf-viewport');
    const box = page.locator('.oo-pdf-textbox[data-source-text="Page 1 lower line"]');
    await expect(box).toBeInViewport();
    const scrollBefore = await viewport.evaluate(node => node.scrollTop);
    await box.dblclick();
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
    await page.waitForTimeout(500);
    expect(await viewport.evaluate(node => node.scrollTop)).toBe(scrollBefore);
  });
});
