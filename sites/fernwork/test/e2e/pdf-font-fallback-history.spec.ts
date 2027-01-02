import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, selectAllObjects, clickInDocumentMenu } from './util';
import { glyphLine, judgeStyle, letters, mupdfGlyphs } from '../support/text-edit-measure.mjs';

// A bold serif subset that holds only the glyphs of its own two lines, in a family the editor does not know
// (generate-subset-font-fixture.py). A letter it lacks comes from the nearest bundled face; one that no bundled face has
// (NO_FACE) is refused and ends in the "Choose a font" banner.
const FIXTURE_BASE64 = resolve('test/fixtures/pdf-edit-subset-font.pdf.base64');
const HEADING = 'Quarterly report';
const sourceText = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[aria-label="PDF text: ${text}"]`);
const EDITED = 'Quarterly report für Q3';
// RUNIC LETTER FEHU. A bundled font that draws it turns the refusals below red: they all wait for the banner.
const NO_FACE = 'ᚠ';
const REFUSED = `Quarterly report ${NO_FACE} Q3`;

function pdfText(path: string) {
  return execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' });
}

async function openFixture(page: Page, fixture: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
}

async function typeBehindHeading(page: Page, text: string) {
  const heading = sourceText(page, HEADING);
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await heading.click();
  await page.keyboard.press('F2');
  const editor = page.locator('.oo-pdf-shell textarea:focus');
  await expect(editor).toHaveValue(HEADING);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
  await page.keyboard.press('Control+Enter');
}

const fontChoice = (page: Page) => page.getByRole('alert', { name: 'Font choice required' });

async function typeRefusedLetter(page: Page) {
  await typeBehindHeading(page, ` ${NO_FACE} Q3`);
  const banner = fontChoice(page);
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText(`“${NO_FACE}”`);
  return banner;
}

// Bold made with an outline, as many programs write it: the piece in the other face was measured with the outline, read back
// without it and not known again, so the heading was locked after its first change (2027-01-02).
test('a heading drawn with an outline can be changed again after letters of another face', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('outlined-subset-font.pdf');
  const pdf = await PDFDocument.load(Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  const node = pdf.getPage(0).node, contents = node.get(PDFName.of('Contents'));
  const outline = pdf.context.register(pdf.context.stream('2 Tr 2 w\n'));
  node.set(PDFName.of('Contents'), pdf.context.obj([outline, ...(contents instanceof PDFArray ? contents.asArray() : [contents!])]));
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  await openFixture(page, fixture);

  await typeBehindHeading(page, ' für Q3');
  const edited = sourceText(page, HEADING); // the frame keeps the name of the file's own text
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.waitForTimeout(3_000); // the page is read again after the change
  await expect(edited).not.toHaveClass(/is-locked/);
  await edited.click();
  await page.keyboard.press('F2');
  await expect(page.locator('.oo-pdf-shell textarea:focus')).toHaveValue(EDITED);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' 4');
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(3_000);
  await expect(edited).not.toHaveClass(/is-locked/);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'outlined-twice-edited');
  expect(pdfText(saved.path)).toContain(`${EDITED} 4`);
});

test('letters the font lacks come from the nearest face: a normal, undoable, unsaved change that looks like its line', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('pdf-edit-subset-font.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, fixture);

  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const unsaved = page.locator('.oo-pdf-doc-tab.is-active .oo-pdf-unsaved');
  await expect(undo).toBeDisabled();
  await expect(unsaved).toHaveCount(0);

  await typeBehindHeading(page, ' für Q3');
  // The change is a first-class edit: undoable and marked unsaved, without a question; a notice names the other face.
  await expect(undo).toBeEnabled({ timeout: 30_000 });
  await expect(unsaved).toHaveCount(1);
  await expect(fontChoice(page)).toHaveCount(0);
  await expect(page.getByText('This PDF holds only part of AuditSerif-Bold. New letters come from Liberation Serif.')).toBeVisible();
  await expect(page.locator('.oo-pdf-shell textarea:focus')).toHaveCount(0);

  const edited = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'font-fallback-edited');
  expect(pdfText(edited.path)).toContain(EDITED);
  // Every letter that was there keeps font and place; the new word is bold, has serifs and the width of the line's letters.
  const [before, after] = [await mupdfGlyphs(fixture, 1), await mupdfGlyphs(edited.path, 1)];
  const lineOf = (glyphs: any[]) => { const first = glyphs.find(glyph => glyph.text === 'Q'); return glyphLine(glyphs, { baseline: first.y, em: first.em }); };
  const [oldLine, newLine] = [lineOf(before), lineOf(after)];
  expect(newLine.map((glyph: any) => glyph.text).join('')).toBe(letters(EDITED));
  oldLine.forEach((glyph: any, index: number) => {
    expect(newLine[index].font, `font of letter ${index}`).toBe(glyph.font);
    expect(Math.abs(newLine[index].x - glyph.x), `place of letter ${index}`).toBeLessThan(0.05);
  });
  const typed = { oldFrom: oldLine.length, oldTo: oldLine.length, newFrom: oldLine.length, newTo: newLine.length };
  const look = await judgeStyle({ file: fixture, saved: edited.path, page: 1, glyphs: before, oldLine, newLine, edits: [typed] }) as any;
  expect(look.stil, 'typed letters are laid over the same letters of the line').toBeTruthy();
  expect(look.stil.ok && look.breite.ok, JSON.stringify(look)).toBe(true);

  // Closing must ask instead of dropping the change. (The export above is a
  // browser download, which the editor cannot confirm as saved.)
  await clickInDocumentMenu(page.locator('.oo-pdf-doc-tab.is-active').getByRole('button', { name: /^Close / }));
  const closeDialog = page.getByRole('dialog');
  await expect(closeDialog).toBeVisible();
  await closeDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(closeDialog).toBeHidden();

  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await undo.click();
  await expect(redo).toBeEnabled({ timeout: 30_000 });
  await expect(undo).toBeDisabled();
  const restored = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'font-fallback-undone');
  expect(pdfText(restored.path)).toContain(HEADING);
  expect(pdfText(restored.path)).not.toContain('für');
  const picture = (path: string) => execFileSync('pdftoppm', ['-r', '144', '-singlefile', path], { maxBuffer: 1 << 28 });
  expect(picture(restored.path).equals(picture(fixture)), 'Undo restores the picture to the bit').toBe(true);

  await redo.click();
  await expect(undo).toBeEnabled({ timeout: 30_000 });
  const redone = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'font-fallback-redone');
  expect(pdfText(redone.path)).toContain(EDITED);
  expect(picture(redone.path).equals(picture(edited.path)), 'Redo brings the same picture back').toBe(true);

  // Opened again the line is one line with its text, and Poppler reads what was typed.
  await openFixture(page, redone.path);
  await expect(sourceText(page, EDITED)).toHaveCount(1);
  expect(execFileSync('pdftotext', ['-raw', redone.path, '-'], { encoding: 'utf8' }).split('\n')).toContain(EDITED);
});

test('closing right after an edit with completed letters asks before discarding it', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('pdf-edit-subset-font.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, fixture);
  await typeBehindHeading(page, ' für Q3');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(fontChoice(page)).toHaveCount(0);

  await clickInDocumentMenu(page.locator('.oo-pdf-doc-tab.is-active').getByRole('button', { name: /^Close / }));
  await expect(page.getByRole('dialog')).toContainText('has changes that have not been saved');
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
});

// A refused edit restores the input. Losing focus again must not submit the same
// draft each time the field reopens. Count real writes, including rejected ones.
test('a restored subset draft waits for a correction or a font across focus changes', async ({ page }, info) => {
  const fixture = info.outputPath('subset.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    (window as any).subsetAttempts = 0;
    Worker.prototype.postMessage = function (message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction') (window as any).subsetAttempts++;
      post.call(this, message, transfer);
    };
  });
  await openFixture(page, fixture);
  const line = sourceText(page, HEADING);
  await line.dblclick();
  const field = line.locator('textarea');
  await expect(field).toBeFocused();
  await field.press('End');
  await page.keyboard.insertText(` ${NO_FACE}`);
  const attempts = () => page.evaluate(() => (window as any).subsetAttempts);
  const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession.revision);
  const before = await revision();
  const shell = page.locator('.oo-pdf-shell');
  const warning = page.getByRole('alert', { name: 'Font choice required' });
  await field.evaluate(node => node.addEventListener('keydown', function submitted(event) {
    if ((event as KeyboardEvent).key !== 'Enter') return;
    node.removeEventListener('keydown', submitted);
    const start = performance.now();
    const root = node.closest('.oo-pdf-shell')!;
    const observer = new MutationObserver(() => {
      if (root.getAttribute('data-live-commit-count') !== '0' ||
          !root.querySelector('[aria-label="Font choice required"]')) return;
      (window as any).fontChoiceMs = performance.now() - start;
      observer.disconnect();
    });
    observer.observe(root, { subtree: true, childList: true, attributeFilter: ['data-live-commit-count'] });
  }));
  await field.press('Control+Enter');
  await expect(warning).toBeVisible();
  await expect(field).toHaveValue(`${HEADING} ${NO_FACE}`);
  await expect(shell).toHaveAttribute('data-live-commit-count', '0');
  // One submission is at most three writes: refused, with single letters from the face that would complete the line, and all of it
  // in that face.
  const refused = await attempts();
  expect(refused).toBeLessThanOrEqual(3);
  // A second loss of focus is sufficient to recreate the cycle. Bound the
  // reproduction so even a broken build returns control to the test.
  for (let i = 0; i < 3; i++) {
    await field.focus();
    await field.blur();
    await expect(field).toHaveCount(0);
    await expect(shell).toHaveAttribute('data-live-commit-count', '0');
    await expect(warning).toBeVisible();
    await line.focus();
    await page.keyboard.press('F2');
    await expect(field).toHaveValue(`${HEADING} ${NO_FACE}`);
  }
  console.log('refusal attempts', await attempts(), 'revision delta', await revision() - before,
    'choice ms', await page.evaluate(() => (window as any).fontChoiceMs));
  await page.screenshot({ path: info.outputPath('refused.png') });
  expect.soft(await attempts(), 'no focus change submits the draft again').toBe(refused);
  expect(await revision()).toBe(before);
  await expect(warning).toBeVisible();
  await field.focus();
  await field.press('End');
  await field.press('Backspace');
  await page.keyboard.insertText('e');
  await field.press('Control+Enter');
  await expect.poll(revision).toBe(before + 1);
  await expect(line).toHaveAttribute('data-current-text', HEADING + ' e');
  await expect(warning).toHaveCount(0);
  expect(await attempts()).toBe(refused + 1);
});

test('a font offer follows the latest draft: restore original', async ({ page }, info) => {
  const file = info.outputPath('subset.pdf');
  writeFileSync(file, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, file);
  const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession.revision);
  const before = await revision();
  const warning = await typeRefusedLetter(page);
  const line = sourceText(page, HEADING);
  const field = line.locator('textarea');
  await expect(field).toHaveValue(REFUSED);
  await field.fill(HEADING);
  await field.press('Control+Enter');
  await expect(field).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  expect(await revision()).toBe(before);
  await expect(line).toHaveAttribute('data-current-text', HEADING);
});

test('two edits with completed letters right after each other: the latest text is the one in the PDF', async ({ page }, info) => {
  const file = info.outputPath('subset.pdf');
  writeFileSync(file, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await openFixture(page, file);
  await typeBehindHeading(page, ' für Q3');
  // At once again, without waiting for the first to land.
  const line = sourceText(page, HEADING);
  await line.dblclick();
  const field = line.locator('textarea');
  await expect(field).toHaveValue(EDITED);
  await field.fill(EDITED + ' now');
  await field.press('Control+Enter');
  await expect(field).toHaveCount(0);
  await expect(line).toHaveAttribute('data-current-text', EDITED + ' now');
  await expect(fontChoice(page)).toHaveCount(0);
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'latest-font-edit');
  expect(pdfText(exported.path)).toContain(EDITED + ' now');
  expect(pdfText(exported.path).split(HEADING).length - 1, 'the line, once').toBe(1);
});

for (const leave of ['blank page', 'other line', 'Escape']) {
  test(`leaving a refused draft via ${leave} keeps the offer without trapping focus`, async ({ page }, info) => {
    const file = info.outputPath('subset.pdf');
    writeFileSync(file, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
    await openFixture(page, file);
    const warning = await typeRefusedLetter(page);
    const field = sourceText(page, HEADING).locator('textarea');
    await expect(field).toHaveValue(REFUSED);
    const other = sourceText(page, 'Signed by the board');
    if (leave === 'Escape') await field.press('Escape');
    if (leave === 'blank page') {
      const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
      await page.mouse.click(sheet.x + sheet.width * 0.8, sheet.y + 250);
    }
    if (leave === 'other line') {
      const rect = (await other.boundingBox())!;
      await page.mouse.click(rect.x + rect.width - 6, rect.y + rect.height / 2);
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: info.outputPath('left.png') });
    await expect(field).toHaveCount(0, { timeout: 3000 });
    if (leave === 'other line') await expect(other).toHaveAttribute('aria-pressed', 'true');
    if (leave === 'blank page') await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(0);
    await expect(warning).toBeVisible();
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    if (leave === 'Escape') {
      // No worker request remains to reject Save once the refused field has closed.
      const result = Promise.race([
        page.waitForEvent('download').then(() => 'download'),
        page.locator('.toast-error').filter({ hasText: /font/i }).waitFor().then(() => 'blocked'),
      ]);
      await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
      expect(await result).toBe('blocked');
      await expect(warning).toBeVisible();
    }
    // Back on the line the draft is still there; corrected to letters a font has, it is written and the banner goes.
    const line = sourceText(page, HEADING);
    await line.focus();
    await page.keyboard.press('F2');
    await expect(field).toHaveValue(REFUSED);
    await field.fill(EDITED);
    await field.press('Control+Enter');
    await expect(warning).toHaveCount(0);
    await expect(page.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toBeVisible();
  });
}
