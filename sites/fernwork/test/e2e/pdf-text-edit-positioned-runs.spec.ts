import { test, expect, Locator, Page, TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, privateText } from './util';

// What you see while editing is what you get: a line whose glyphs are placed
// by TJ offsets, kerning or a run of spaces keeps every unchanged glyph where
// it was after the commit, and the inline editor paints exactly that layout.

import { pdfVariants } from './support/regression-fixtures';

async function positionedFixture(path: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F0: font.ref } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream([
    // Label and value in one text object, the value column set by a TJ gap.
    'BT /F0 10 Tf 1 0 0 1 40 760 Tm [(Reg.-Bez.:) -2500 (Neuhausen)] TJ ET',
    // The same with a run of spaces (PDFium reports it as one wide space).
    'BT /F0 10 Tf 1 0 0 1 40 740 Tm (Landkreis:          Beispiel) Tj ET',
    // Pair kerning.
    'BT /F0 12 Tf 1 0 0 1 40 700 Tm [(W) 80 (ave) -40 (rly T) 70 (ype)] TJ ET',
    // Small print.
    'BT /F0 5 Tf 1 0 0 1 40 680 Tm (Kleine Tabellenschrift in 5 pt) Tj ET',
  ].join('\n'))));
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

async function openFixture(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

// Since 727933d3e PDFium draws the line being edited; only the DOM editor paints the positioned layout this spec reads
// (data-positioned-text, .oo-pdf-positioned-text). The three preview-equals-commit tests pin it, as other specs do;
// the column and kerning checks of the commit hold for both. An oracle on PDFium's picture belongs to U4/U5.
async function pinDomEditor(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-pdf-text-edit-renderer', 'dom'); } catch {} });
}

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

async function exportPdf(page: Page, name: string, testInfo: TestInfo) {
  const download = page.waitForEvent('download', { timeout: 180_000 });
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const path = testInfo.outputPath(`${name}.pdf`);
  await (await download).saveAs(path);
  return path;
}

type Origin = { text: string, x: number, y: number };

// PDFium glyph origins (PDF user space) of the one run whose non-space
// characters spell `text`.
function nativeOrigins(path: string, text: string): Origin[] {
  const result = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-native-text-characters.mjs', path, text], { encoding: 'utf8' }));
  return result.characters.map((character: any) => ({ text: character.value, x: character.origin[0], y: character.origin[1] }));
}

// Glyph origins the inline editor paints, converted to PDF user space.
async function previewOrigins(page: Page, pageHeight: number): Promise<Origin[]> {
  return page.evaluate((height) => {
    const svg = document.querySelector('.oo-pdf-textbox .oo-pdf-positioned-text') as SVGSVGElement | null;
    const surface = svg?.closest('.oo-pdf-page-surface') as HTMLElement | null;
    if (!svg || !surface) return [];
    const surfaceBox = surface.getBoundingClientRect();
    const zoom = surfaceBox.width / 595;
    const svgBox = svg.getBoundingClientRect();
    return [...svg.querySelectorAll('text')].map(node => ({
      text: node.textContent || '',
      x: (svgBox.left + Number(node.getAttribute('x')) - surfaceBox.left) / zoom,
      y: height - (svgBox.top + Number(node.getAttribute('y')) - surfaceBox.top) / zoom,
    })).filter(glyph => glyph.text.trim());
  }, pageHeight);
}

async function startEditing(page: Page, sourceText: string) {
  // data-current-text is the line as it is now (after earlier edits).
  const box = page.locator(`.oo-pdf-textbox[data-current-text="${sourceText}"]`).first();
  await box.scrollIntoViewIfNeeded();
  await box.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  return editor;
}

// The positioned editor paints the draft itself; read its glyphs if it does,
// so the commit assertions below run (and fail meaningfully) either way.
async function positionedPreview(page: Page, editor: Locator, pageHeight = 842) {
  const positioned = await expect(editor).toHaveAttribute('data-positioned-text', 'true', { timeout: 15_000 })
    .then(() => true, () => false);
  return { positioned, glyphs: positioned ? await previewOrigins(page, pageHeight) : [] };
}

async function undo(page: Page) {
  const before = await revision(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
}

async function commit(page: Page) {
  const before = await revision(page);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
}

function expectSameOrigins(actual: Origin[], expected: Origin[], tolerance: number, label: string) {
  expect(actual.map(glyph => glyph.text).join(''), label).toBe(expected.map(glyph => glyph.text).join(''));
  actual.forEach((glyph, index) => {
    expect(Math.abs(glyph.x - expected[index].x), `${label}: x of "${glyph.text}" #${index}`).toBeLessThan(tolerance);
    expect(Math.abs(glyph.y - expected[index].y), `${label}: y of "${glyph.text}" #${index}`).toBeLessThan(tolerance);
  });
}

test.describe('positioned text runs: preview equals commit', () => {
  test('a value column after a TJ gap stays put, and the editor shows the commit', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('positioned.pdf');
    await positionedFixture(fixture);
    const original = nativeOrigins(fixture, 'Reg.-Bez.:Neuhausen');
    await pinDomEditor(page);
    await openFixture(page, fixture);
    const sourceText = await page.locator('.oo-pdf-textbox[data-source-text^="Reg.-Bez."]').first().getAttribute('data-source-text');
    const editor = await startEditing(page, sourceText!);
    await page.keyboard.press('End');
    await page.keyboard.type(' (BW)');
    const preview = await positionedPreview(page, editor);
    await commit(page);
    const committed = nativeOrigins(await exportPdf(page, 'tj-gap-edited', testInfo), 'Reg.-Bez.:Neuhausen(BW)');
    // Unchanged glyphs keep their origins, value column included.
    expectSameOrigins(committed.slice(0, original.length), original, 0.01, 'committed vs original');
    // "(BW)" follows the value naturally, not the collapsed label.
    expect(committed[original.length].x).toBeGreaterThan(original.at(-1)!.x + 5);
    // The editor painted the positioned layout itself, and it is the commit.
    expect(preview.positioned).toBe(true);
    expectSameOrigins(preview.glyphs, committed, 0.05, 'preview vs committed');

    // Editing the edited line again keeps the column, and Undo restores both steps.
    const again = await startEditing(page, 'Reg.-Bez.: Neuhausen (BW)');
    await page.keyboard.press('Home');
    await page.keyboard.type('X');
    const secondPreview = await positionedPreview(page, again);
    await commit(page);
    const second = nativeOrigins(await exportPdf(page, 'tj-gap-edited-twice', testInfo), 'XReg.-Bez.:Neuhausen(BW)');
    expectSameOrigins(second.slice(11), committed.slice(10), 0.01, 'value column after re-edit');
    expect(secondPreview.positioned).toBe(true);
    expectSameOrigins(secondPreview.glyphs, second, 0.05, 'second preview vs committed');
    await undo(page);
    await undo(page);
    expectSameOrigins(nativeOrigins(await exportPdf(page, 'tj-gap-undone', testInfo), 'Reg.-Bez.:Neuhausen'),
      original, 0.01, 'after Undo');
  });

  test('a run of spaces keeps its width; a longer label leaves the value column in place', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('positioned.pdf');
    await positionedFixture(fixture);
    const original = nativeOrigins(fixture, 'Landkreis:Beispiel');
    await pinDomEditor(page);
    await openFixture(page, fixture);
    const sourceText = await page.locator('.oo-pdf-textbox[data-source-text^="Landkreis:"]').first().getAttribute('data-source-text');
    const editor = await startEditing(page, sourceText!);
    // Caret after "Landkreis" (before the colon): insert two letters.
    await editor.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(9, 9));
    await page.keyboard.type('XY');
    const preview = await positionedPreview(page, editor);
    await commit(page);
    const committed = nativeOrigins(await exportPdf(page, 'spaces-edited', testInfo), 'LandkreisXY:Beispiel');
    // Prefix and value column unchanged; the gap absorbed the two letters.
    expectSameOrigins(committed.slice(0, 9), original.slice(0, 9), 0.01, 'label prefix');
    expectSameOrigins(committed.slice(-8), original.slice(-8), 0.01, 'value column');
    expect(preview.positioned).toBe(true);
    expectSameOrigins(preview.glyphs, committed, 0.05, 'preview vs committed');
  });

  test('pair kerning survives an edit elsewhere in the line', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('positioned.pdf');
    await positionedFixture(fixture);
    const original = nativeOrigins(fixture, 'WaverlyType');
    await pinDomEditor(page);
    await openFixture(page, fixture);
    const editor = await startEditing(page, 'Waverly Type');
    await page.keyboard.press('End');
    await page.keyboard.type('s');
    const preview = await positionedPreview(page, editor);
    await commit(page);
    const committed = nativeOrigins(await exportPdf(page, 'kerning-edited', testInfo), 'WaverlyTypes');
    expectSameOrigins(committed.slice(0, original.length), original, 0.01, 'kerned glyphs');
    expect(preview.positioned).toBe(true);
    expectSameOrigins(preview.glyphs, committed, 0.05, 'preview vs committed');
  });

  test('small print is edited at its own size', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('positioned.pdf');
    await positionedFixture(fixture);
    await openFixture(page, fixture);
    const box = page.locator('.oo-pdf-textbox[data-source-text="Kleine Tabellenschrift in 5 pt"]').first();
    await box.scrollIntoViewIfNeeded();
    const zoom = await page.locator('.oo-pdf-page-surface').first().evaluate(node => node.getBoundingClientRect().width / 595);
    // Below 8 px on screen: the old 8 px floor made the text grow while editing.
    expect(5 * zoom).toBeLessThan(8);
    const before = await box.evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
    expect(before).toBeCloseTo(5 * zoom, 1);
    const editor = await startEditing(page, 'Kleine Tabellenschrift in 5 pt');
    // Starting the edit zooms in around the small print (11 px on screen). Until that zoom settles the page is only
    // scaled by a CSS transform and the editor's font size still belongs to the old zoom (5 px at 220 % under load).
    // Wait for the settled zoom; an editor that keeps a size of its own still fails.
    await expect.poll(async () => {
      const editingZoom = await page.locator('.oo-pdf-page-surface').first().evaluate(node => node.getBoundingClientRect().width / 595);
      const size = await editor.evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
      return size - 5 * editingZoom;
    }, { message: 'the editor\'s font size is 5 pt at the page zoom', timeout: 10_000 }).toBeCloseTo(0, 1);
  });

  for (const variant of pdfVariants('site-plan')) {
    test(`plan label keeps its column and matches the preview${variant.suffix}`, async ({ page }, testInfo) => {
      test.setTimeout(300_000);
      const fixture = await variant.open(page, testInfo);
      const packed = variant.generated ? 'Room:Amber' : privateText('site-plan', 'districtPacked');
      const original = nativeOrigins(fixture, packed);
      if (variant.generated) expect(original[5].x - original[4].x).toBeGreaterThan(30);
      await pinDomEditor(page);
      await openFixture(page, fixture);
      const source = variant.generated ? 'Room: Amber' : privateText('site-plan', 'district');
      const editor = await startEditing(page, source);
      await page.keyboard.press('End');
      await page.keyboard.type(' (BW)');
      const preview = await positionedPreview(page, editor);
      await commit(page);
      const committed = nativeOrigins(await exportPdf(page, 'site-plan-edited', testInfo), `${packed}(BW)`);
      expectSameOrigins(committed.slice(0, original.length), original, 0.01, 'committed vs original');
      expect(preview.positioned).toBe(true);
      expectSameOrigins(preview.glyphs, committed, 0.05, 'preview vs committed');
    });
  }
});
