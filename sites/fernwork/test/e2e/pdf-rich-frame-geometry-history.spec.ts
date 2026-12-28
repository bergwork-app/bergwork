import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openDetails, openPdfTools, uploadPdf, openLayers, selectAllObjects } from './util';
import { busyWithin, gateNextCommit } from './support/everyday';

const TEXT = 'MIXED FRAME TEXT';
const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-rich-text-inspector[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByText('Editing is paused because the recovery state could not be updated.', { exact:false })).toHaveCount(0);
}

async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name:/^Save PDF$/ }).click();
  await (await download).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  return path;
}

function inspect(path: string) {
  return JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-base14-rich-text.mjs', path, TEXT], { encoding:'utf8' }));
}

async function selectFrame(page: Page) {
  await selectAllObjects(page);
  const handle = page.locator(`.oo-pdf-textbox[data-source-text="${TEXT}"], .oo-pdf-textbox[data-current-text="${TEXT}"]`).first();
  await expect(handle).toBeVisible({ timeout:30_000 });
  // Snapshot-backed history can preserve the active selection while replacing
  // the native page surface. Do not synthesize a redundant hit through that
  // transient surface when the intended frame is already selected.
  if (await handle.getAttribute('aria-pressed') !== 'true') await handle.click();
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active');
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await expect(row.getByRole('textbox', { name:'Rich text', exact:true })).toHaveValue(TEXT);
  return row;
}

async function selectRange(page: Page, start: number, end: number) {
  const textarea = page.getByRole('textbox', { name:'Rich text', exact:true });
  await textarea.focus();
  await textarea.press('Control+Home');
  for (let index = 0; index < start; index += 1) await textarea.press('ArrowRight');
  for (let index = start; index < end; index += 1) await textarea.press('Shift+ArrowRight');
  await expect(textarea).toHaveJSProperty('selectionStart', start);
  await expect(textarea).toHaveJSProperty('selectionEnd', end);
}

function expectRunsAndMatrices(actual: any, expectedMatrices?: number[][]) {
  expect(actual.text).toBe(TEXT);
  expect(actual.runs).toEqual([
    expect.objectContaining({ text:'MIXED', baseFont:'Helvetica-BoldOblique', fontSize:28, color:'#c02030ff' }),
    expect.objectContaining({ text:' FRAME TEXT', baseFont:'Helvetica', fontSize:18, color:'#000000ff' }),
  ]);
  expect(actual.glyphs.map((glyph: any) => glyph.text).join('')).toBe(TEXT);
  if (expectedMatrices) actual.glyphs.forEach((glyph: any, index: number) =>
    glyph.matrix.forEach((value: number, component: number) =>
      expect(value, `glyph ${index} matrix ${component}`).toBeCloseTo(expectedMatrices[index][component], 4)));
}

function expectLinearGlyphMatrices(actual: any, expectedMatrices: number[][]) {
  actual.glyphs.forEach((glyph: any, index: number) =>
    glyph.matrix.slice(0, 4).forEach((value: number, component: number) =>
      expect(value, `glyph ${index} linear matrix ${component}`).toBeCloseTo(expectedMatrices[index][component], 4)));
}

test('mixed character styles survive rotated frame geometry, page rotation, history and cold reopen', async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const source = info.outputPath('mixed-frame-source.pdf');
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([612, 792]);
  sheet.drawText(TEXT, { x:72, y:640, size:18, font:await pdf.embedFont(StandardFonts.Helvetica), color:rgb(0,0,0) });
  writeFileSync(source, await pdf.save({ useObjectStreams:false }));
  await openPdfTools(page, 'document'); await uploadPdf(page, source); await selectFrame(page);

  await selectRange(page, 0, 5);
  await page.getByRole('button', { name:'Bold', exact:true }).click();
  await page.getByRole('button', { name:'Italic', exact:true }).click();
  await page.getByLabel('Rich text size', { exact:true }).fill('28');
  await page.getByLabel('Rich text size', { exact:true }).press('Enter');
  await page.getByLabel('Rich text color', { exact:true }).fill('#c02030');
  let before = await revision(page);
  await page.getByRole('textbox', { name:'Rich text', exact:true }).press('Control+Enter');
  await committed(page, before);

  const section = page.locator('.oo-pdf-geometry-section');
  await openDetails(section);
  const geometry = section.getByRole('group', { name:'Position and size' });
  before = await revision(page);
  await geometry.getByLabel('Angle (°)', { exact:true }).fill('30');
  await geometry.getByLabel('Angle (°)', { exact:true }).press('Enter');
  await committed(page, before);
  const rotated = inspect(await save(page, info.outputPath('mixed-frame-rotated.pdf')));
  expectRunsAndMatrices(rotated);
  const matrices = rotated.glyphs.map((glyph: any) => glyph.matrix);

  const width = geometry.getByLabel('Width', { exact:true }), height = geometry.getByLabel('Height', { exact:true });
  const originalWidth = Number(await width.inputValue()), originalHeight = Number(await height.inputValue());
  const wantedWidth = originalWidth + 40;
  const wantedHeight = originalHeight + 20;
  before = await revision(page); await width.fill(String(wantedWidth)); await width.press('Enter'); await committed(page, before);
  before = await revision(page); await height.fill(String(wantedHeight)); await height.press('Enter'); await committed(page, before);
  expect(Number(await width.inputValue())).toBeCloseTo(wantedWidth, 2);
  expect(Number(await height.inputValue())).toBeCloseTo(wantedHeight, 2);

  const resized = inspect(await save(page, info.outputPath('mixed-frame-resized.pdf')));
  expectRunsAndMatrices(resized);
  expectLinearGlyphMatrices(resized, matrices);
  expect(resized.glyphs.some((glyph: any, index: number) =>
    Math.abs(glyph.matrix[4] - matrices[index][4]) > 1e-3 ||
    Math.abs(glyph.matrix[5] - matrices[index][5]) > 1e-3),
  'wider frame should exercise genuine reflow rather than a no-op geometry path').toBe(true);
  const resizedMatrices = resized.glyphs.map((glyph: any) => glyph.matrix);

  for (let index = 0; index < 2; index += 1) {
    before = await revision(page); await page.getByRole('button', { name:'Undo', exact:true }).click(); await committed(page, before);
  }
  expectRunsAndMatrices(inspect(await save(page, info.outputPath('mixed-frame-geometry-undone.pdf'))), matrices);
  await selectFrame(page);
  const undoneSection = page.locator('.oo-pdf-geometry-section');
  await openDetails(undoneSection);
  const undoneGeometry = undoneSection.getByRole('group', { name:'Position and size' });
  expect(Number(await undoneGeometry.getByLabel('Width', { exact:true }).inputValue())).toBeCloseTo(originalWidth, 2);
  expect(Number(await undoneGeometry.getByLabel('Height', { exact:true }).inputValue())).toBeCloseTo(originalHeight, 2);
  for (let index = 0; index < 2; index += 1) {
    before = await revision(page); await page.getByRole('button', { name:'Redo', exact:true }).click(); await committed(page, before);
  }
  expectRunsAndMatrices(inspect(await save(page, info.outputPath('mixed-frame-geometry-redone.pdf'))), resizedMatrices);
  await selectFrame(page);
  const redoneSection = page.locator('.oo-pdf-geometry-section');
  await openDetails(redoneSection);
  const redoneGeometry = redoneSection.getByRole('group', { name:'Position and size' });
  expect(Number(await redoneGeometry.getByLabel('Width', { exact:true }).inputValue())).toBeCloseTo(wantedWidth, 2);
  expect(Number(await redoneGeometry.getByLabel('Height', { exact:true }).inputValue())).toBeCloseTo(wantedHeight, 2);

  before = await revision(page);
  await page.getByRole('button', { name:'Rotate page right', exact:true }).click();
  await committed(page, before);
  const transformed = inspect(await save(page, info.outputPath('mixed-frame-transformed.pdf')));
  expectRunsAndMatrices(transformed, resizedMatrices);

  before = await revision(page); await page.getByRole('button', { name:'Undo', exact:true }).click(); await committed(page, before);
  expectRunsAndMatrices(inspect(await save(page, info.outputPath('mixed-frame-undo.pdf'))), resizedMatrices);
  before = await revision(page); await page.getByRole('button', { name:'Redo', exact:true }).click(); await committed(page, before);
  const redonePath = await save(page, info.outputPath('mixed-frame-redo.pdf'));
  expectRunsAndMatrices(inspect(redonePath), resizedMatrices);

  const context = await browser.newContext({ baseURL:new URL(page.url()).origin, acceptDownloads:true });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document'); await uploadPdf(fresh, redonePath); await selectFrame(fresh);
    await selectRange(fresh, 0, 5);
    await expect(fresh.getByRole('button', { name:'Bold', exact:true })).toHaveAttribute('aria-pressed', 'true');
    await expect(fresh.getByRole('button', { name:'Italic', exact:true })).toHaveAttribute('aria-pressed', 'true');
    await expect(fresh.getByLabel('Rich text size', { exact:true })).toHaveValue('28');
    await expect(fresh.getByLabel('Rich text color', { exact:true })).toHaveValue('#c02030');
    await selectRange(fresh, 6, TEXT.length);
    await expect(fresh.getByRole('button', { name:'Bold', exact:true })).toHaveAttribute('aria-pressed', 'false');
    await expect(fresh.getByRole('button', { name:'Italic', exact:true })).toHaveAttribute('aria-pressed', 'false');
    await expect(fresh.getByLabel('Rich text size', { exact:true })).toHaveValue('18');
    await expect(fresh.getByLabel('Rich text color', { exact:true })).toHaveValue('#000000');
    const freshSection = fresh.locator('.oo-pdf-geometry-section');
    await openDetails(freshSection);
    const freshGeometry = freshSection.getByRole('group', { name:'Position and size' });
    expect(Number(await freshGeometry.getByLabel('Width', { exact:true }).inputValue())).toBeCloseTo(wantedWidth, 2);
    expect(Number(await freshGeometry.getByLabel('Height', { exact:true }).inputValue())).toBeCloseTo(wantedHeight, 2);
    expectRunsAndMatrices(inspect(await save(fresh, info.outputPath('mixed-frame-cold.pdf'))), resizedMatrices);
  } finally { await context.close(); }
});

// BW-UI-5: Properties waits while a change lands (about a second). The frame's size field was disabled in that time,
// so a size typed into it was lost (18 pt stayed), and of two presses on disabled buttons only the last was kept (Keep
// proportions pressed twice ended toggled once). Now every input of that second is taken in the order made, once: the
// size and Italic run after the change that was landing, each its own step; Keep proportions is pressed twice.
test('inputs into Properties while a change of the frame lands are applied after it, in order, once', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const source = info.outputPath('frame-inputs-while-busy.pdf');
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([612, 792]);
  sheet.drawText(TEXT, { x:72, y:640, size:18, font:await pdf.embedFont(StandardFonts.Helvetica), color:rgb(0,0,0) });
  writeFileSync(source, await pdf.save({ useObjectStreams:false }));
  await openPdfTools(page, 'document'); await uploadPdf(page, source); await selectFrame(page);
  const panel = page.locator('.oo-pdf-inspector');
  const x = panel.getByRole('textbox', { name:'X', exact:true }).first();
  const size = page.getByLabel('Rich text size', { exact:true });
  const italic = page.getByRole('button', { name:'Italic', exact:true }).first();
  const keep = panel.getByRole('checkbox', { name:'Keep proportions' }).first();
  await expect(size).toHaveValue('18');
  await expect(italic).toHaveAttribute('aria-pressed', 'false');
  const keepBefore = await keep.getAttribute('aria-checked');
  const x0 = Number(await x.inputValue());
  const before = await revision(page);
  const gate = await gateNextCommit(page);
  await x.fill(String(x0 + 10)); await x.press('Enter');
  expect(await busyWithin(page, 3000), 'the move is landing').not.toBe('');
  await expect(panel, 'Properties waits for the move').toHaveAttribute('data-native-busy', 'true');
  // A person, a moment later: clicks into the size field and types, presses Italic, then Keep proportions twice.
  await page.waitForTimeout(300);
  const click = async (locator: typeof size) => {
    await locator.scrollIntoViewIfNeeded();
    const box = (await locator.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(80);
  };
  await click(size);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('28');
  await page.keyboard.press('Enter');
  await click(italic);
  await click(keep);
  await click(keep);
  expect(await gate.open(), 'the gate held the move').toBe(1);
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 3);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout:30_000 });
  await expect(size).toHaveValue('28');
  await expect(italic).toHaveAttribute('aria-pressed', 'true');
  await expect(keep, 'pressed twice: as before').toHaveAttribute('aria-checked', keepBefore!);
  expect(Number(await x.inputValue())).toBeCloseTo(x0 + 10, 1);
  await page.waitForTimeout(1500);
  expect(await revision(page), 'each input is applied once').toBe(before + 3);
  const undo = page.getByRole('button', { name:'Undo', exact:true });
  await undo.click();
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 4);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout:30_000 });
  await expect(italic, 'Undo takes back the last style only').toHaveAttribute('aria-pressed', 'false');
  await expect(size).toHaveValue('28');
  expect(Number(await x.inputValue())).toBeCloseTo(x0 + 10, 1);
});

// frame-text-in-properties-blocked-during-commit: the frame's "Rich text" field was disabled while a change of the
// frame landed (about a second); a click there did not take the focus and the typed text went to the page, lost. Now
// the field takes the text; it is applied after the change that was landing, on the frame as that change left it,
// once, as one Undo step of its own.
async function typeIntoFrameTextWhileLanding(page: Page, info: { outputPath: (name: string) => string }, name: string,
  startChange: (panel: ReturnType<Page['locator']>) => Promise<void>) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const source = info.outputPath(name);
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([612, 792]);
  sheet.drawText(TEXT, { x:72, y:640, size:18, font:await pdf.embedFont(StandardFonts.Helvetica), color:rgb(0,0,0) });
  writeFileSync(source, await pdf.save({ useObjectStreams:false }));
  await openPdfTools(page, 'document'); await uploadPdf(page, source); await selectFrame(page);
  const panel = page.locator('.oo-pdf-inspector');
  const field = panel.getByRole('textbox', { name:'Rich text', exact:true });
  await expect(field).toHaveValue(TEXT);
  const before = await revision(page);
  const gate = await gateNextCommit(page);
  await startChange(panel);
  expect(await busyWithin(page, 3000), 'the change is landing').not.toBe('');
  await expect(panel, 'Properties waits for the change').toHaveAttribute('data-native-busy', 'true');
  // A person, a moment later: clicks into the text box, goes to the end, types, and leaves the box with Tab.
  await page.waitForTimeout(300);
  await field.scrollIntoViewIfNeeded();
  const box = (await field.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' MORE');
  await expect(field, 'the typed text shows while the change lands').toHaveValue(`${TEXT} MORE`);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(200);
  expect(await gate.open(), 'the gate held the change').toBe(1);
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 2);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout:30_000 });
  await expect(field).toHaveValue(`${TEXT} MORE`);
  await page.waitForTimeout(1500);
  expect(await revision(page), 'the text is applied once').toBe(before + 2);
  return { panel, field, before };
}

test('text typed into the frame\'s text box while a move lands is applied after it, once, one Undo step', async ({ page }, info) => {
  test.setTimeout(120_000);
  let x0 = 0;
  const { panel, field, before } = await typeIntoFrameTextWhileLanding(page, info, 'frame-text-while-move.pdf', async panel => {
    const x = panel.getByRole('textbox', { name:'X', exact:true }).first();
    x0 = Number(await x.inputValue());
    await x.fill(String(x0 + 10)); await x.press('Enter');
  });
  const x = panel.getByRole('textbox', { name:'X', exact:true }).first();
  expect(Number(await x.inputValue()), 'the move landed too').toBeCloseTo(x0 + 10, 1);
  await expect(page.locator(`.oo-pdf-textbox[data-current-text="${TEXT} MORE"]`).first()).toBeAttached({ timeout:10_000 });
  await page.getByRole('button', { name:'Undo', exact:true }).click();
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 3);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout:30_000 });
  await expect(field, 'Undo takes back the typed text as one step').toHaveValue(TEXT);
  expect(Number(await x.inputValue()), 'and keeps the move').toBeCloseTo(x0 + 10, 1);
});

test('text typed into the frame\'s text box while Italic lands is applied on the italic text, one Undo step', async ({ page }, info) => {
  test.setTimeout(120_000);
  const italic = page.locator('.oo-pdf-inspector').getByRole('button', { name:'Italic', exact:true }).first();
  const { field, before } = await typeIntoFrameTextWhileLanding(page, info, 'frame-text-while-italic.pdf', async () => {
    await expect(italic).toHaveAttribute('aria-pressed', 'false');
    await italic.click();
  });
  // The typed characters take the style of the text they were typed into, as the landed change left it.
  await field.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await expect(italic, 'the whole text, typed part too, is italic').toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name:'Undo', exact:true }).click();
  await expect.poll(() => revision(page), { timeout:30_000 }).toBe(before + 3);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout:30_000 });
  await expect(field, 'Undo takes back the typed text as one step').toHaveValue(TEXT);
  await expect(italic, 'and keeps Italic').toHaveAttribute('aria-pressed', 'true');
});
