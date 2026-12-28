import { test, expect, Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chooseFont, openPdfTools, uploadFontThroughPicker, uploadPdf, selectAllObjects, openLayers, layerAction } from './util';

const fontDirectory = join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
// A click, fill or file chooser that never finds its element waits as long as the test (240 s, which is what 4 of 39
// runs on loaded machines on 2026-11-13 used up, TODO Inbox) and the report only says "Test timeout". Every action
// and waitForEvent here is quick on a quiet machine (15-17 s for the whole test), so one that takes 30 s fails there,
// names the step, and the state of the editor at that moment is attached.
test.use({ actionTimeout: 30_000 });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus || page.isClosed()) return;
  const state = await page.evaluate(() => ({
    session: (window as any).__fernworkPdfSession,
    error: (window as any).__fernworkLastLivePdfError,
    transition: (window as any).__fernworkLastLivePdfUiTransitionError,
    busy: document.querySelectorAll('[aria-busy="true"]').length,
    dialogs: [...document.querySelectorAll('[role="dialog"], .toast')].map(node => (node.textContent || '').trim().slice(0, 120)),
    focus: (document.activeElement as HTMLElement | null)?.outerHTML.slice(0, 160),
  })).catch(error => ({ unreadable: String(error) }));
  await info.attach('state-at-failure', { contentType: 'application/json', body: JSON.stringify(state, null, 2) });
});
async function nextRevision(page: Page, before: number) {
  try {
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
    await expect(page.locator('.oo-rich-text-inspector[aria-busy="true"]')).toHaveCount(0);
  } catch (error) {
    await test.info().attach('native-failure', { contentType: 'application/json', body: JSON.stringify(await page.evaluate(() => ({
      session: (window as any).__fernworkPdfSession,
      error: (window as any).__fernworkLastLivePdfError,
      transition: (window as any).__fernworkLastLivePdfUiTransitionError,
    })), null, 2) });
    throw error;
  }
}
async function assertEditable(page: Page) {
  const state = await page.evaluate(() => ({
    session: (window as any).__fernworkPdfSession,
    nativeError: (window as any).__fernworkLastLivePdfError,
    transition: (window as any).__fernworkLastLivePdfUiTransitionError,
    recovery: (window as any).__fernworkPdfRecovery,
  }));
  await test.info().attach('rich-committed-state', { contentType: 'application/json', body: JSON.stringify(state, null, 2) });
  await expect(page.getByText('Editing is paused because the recovery state could not be updated.', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
}
async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  await (await download).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  return path;
}
async function selectText(page: Page, content: string) {
  await selectAllObjects(page);
  // Source metadata is read only; all selection/editing itself uses actual UI.
  const source = page.locator(`.oo-pdf-textbox[data-source-text*="${content}"]`).first();
  await expect(source).toBeVisible({ timeout: 30_000 });
  await source.click();
  await openLayers(page, 'Properties');
  const layer = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await layer.locator('.oo-pdf-layer-details').isVisible()) await layer.locator('.oo-pdf-layer-row').click();
  return layer;
}
async function range(page: Page, start: number, end: number) {
  const text = page.getByRole('textbox', { name: 'Rich text', exact: true });
  await text.focus();
  await text.press('Control+Home');
  for (let index = 0; index < start; index += 1) await text.press('ArrowRight');
  for (let index = start; index < end; index += 1) await text.press('Shift+ArrowRight');
  return text;
}
function nativeRuns(path: string, text: string) {
  const result = JSON.parse(execFileSync(process.execPath, ['test/helpers/inspect-target-font-provenance.mjs', path, text], { encoding: 'utf8' }));
  expect(result.matches).toHaveLength(1);
  return result.matches[0].children.filter((child: any) => child.text.trim());
}
function raster(path: string, prefix: string) {
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return hash(readFileSync(`${prefix}.png`));
}

test('real mixed character formatting survives exact undo, redo and two fresh PDF edits', { tag: '@critical' }, async ({ page }, info) => {
  test.setTimeout(240_000);
  const sourcePath = info.outputPath('source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  sheet.drawText('MIXED STYLE TEXT', { x: 72, y: 640, size: 18, font: await document.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(sourcePath, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, sourcePath);
  const layer = await selectText(page, 'MIXED STYLE TEXT');
  await uploadFontThroughPicker(layer, join(fontDirectory, 'LiberationSans-Regular.ttf'));
  let before = await revision(page);
  await expect(page.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue('MIXED STYLE TEXT');
  const baselinePath = await save(page, info.outputPath('baseline.pdf'));
  const baselineRaster = raster(baselinePath, info.outputPath('baseline'));
  const regularHash = hash(readFileSync(join(fontDirectory, 'LiberationSans-Regular.ttf')));
  const boldHash = hash(readFileSync(join(fontDirectory, 'LiberationSans-Bold.ttf')));
  await range(page, 0, 5);
  await uploadFontThroughPicker(layer, join(fontDirectory, 'LiberationSans-Bold.ttf'), { preserveSelection: true });
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled();
  await range(page, 0, 5);
  before = await revision(page);
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Rich text size', { exact: true }).fill('28');
  await page.getByLabel('Rich text size', { exact: true }).press('Enter');
  await page.getByLabel('Rich text color', { exact: true }).fill('#cc2200');
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Enter');
  await nextRevision(page, before);
  const styledPath = await save(page, info.outputPath('styled.pdf'));
  const styledRaster = raster(styledPath, info.outputPath('styled'));
  expect(styledRaster).not.toBe(baselineRaster);
  const native = nativeRuns(styledPath, 'MIXED STYLE TEXT');
  expect(native.map((child: any) => child.text).join('').replace(/\s+/gu, '')).toBe('MIXEDSTYLETEXT');
  for (const [index, child] of native.entries()) {
    expect(child.fontHash).toBe(index < 5 ? boldHash : regularHash);
    expect(child.fontSize).toBeCloseTo(index < 5 ? 28 : 18, 4);
    expect(child.color).toEqual(index < 5 ? [204, 34, 0, 255] : [0, 0, 0, 255]);
  }
  // Whole-frame opacity is an absolute rewrite of every rich run. It must not
  // multiply the enclosing Form alpha or flatten the independently styled runs.
  before = await revision(page);
  const opacity = layer.getByLabel('Opacity', { exact: true });
  await opacity.fill('0.4');
  await opacity.press('Tab');
  await nextRevision(page, before);
  const translucentPath = await save(page, info.outputPath('translucent-rich.pdf'));
  const translucent = nativeRuns(translucentPath, 'MIXED STYLE TEXT');
  expect(translucent.map((child: any) => child.text).join('').replace(/\s+/gu, '')).toBe('MIXEDSTYLETEXT');
  expect(translucent).toHaveLength(native.length);
  for (const [index, child] of translucent.entries()) {
    expect(child.fontHash).toBe(index < 5 ? boldHash : regularHash);
    expect(child.fontSize).toBeCloseTo(index < 5 ? 28 : 18, 4);
    expect(child.color).toEqual(index < 5 ? [204, 34, 0, 102] : [0, 0, 0, 102]);
  }
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await nextRevision(page, before);
  const restoredOpacityPath = await save(page, info.outputPath('restored-rich-opacity.pdf'));
  expect(raster(restoredOpacityPath, info.outputPath('restored-rich-opacity'))).toBe(styledRaster);
  await assertEditable(page);
  before = await revision(page);
  const committedEditor = page.getByRole('textbox', { name: 'Rich text', exact: true });
  await committedEditor.focus();
  await committedEditor.press('Control+z');
  await nextRevision(page, before);
  const undonePath = await save(page, info.outputPath('undone.pdf'));
  expect(raster(undonePath, info.outputPath('undone'))).toBe(baselineRaster);
  await selectText(page, 'MIXED STYLE TEXT');
  await expect(page.getByRole('textbox', { name: 'Rich text', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  before = await revision(page);
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Shift+z');
  await nextRevision(page, before);
  const redonePath = await save(page, info.outputPath('redone.pdf'));
  expect(raster(redonePath, info.outputPath('redone'))).toBe(styledRaster);
  // A fresh browser context has no session/upload resources. Recover only PDF bytes.
  const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, redonePath);
    await selectText(fresh, 'MIXED STYLE TEXT');
    await expect(fresh.locator('.oo-pdf-layer-item')).toHaveCount(1);
    await openLayers(fresh, 'Properties');
    await expect(fresh.getByRole('textbox', { name: 'Rich text', exact: true })).toBeVisible();
    await range(fresh, 0, 5);
    await expect(fresh.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(fresh.getByLabel('Rich text size', { exact: true })).toHaveValue('28');
    await expect(fresh.getByLabel('Rich text color', { exact: true })).toHaveValue('#cc2200');
    const editor = await range(fresh, 6, 11);
    before = await revision(fresh);
    await editor.pressSequentially('FRESH');
    // Export itself must flush the focused draft; no explicit commit here.
    const secondPath = await save(fresh, info.outputPath('second-edit.pdf'));
    await nextRevision(fresh, before);
    const second = nativeRuns(secondPath, 'MIXED FRESH TEXT');
    expect(second.map((child: any) => child.text).join('').replace(/\s+/gu, '')).toBe('MIXEDFRESHTEXT');
    for (const [index, child] of second.entries()) {
      expect(child.fontHash).toBe(index < 5 ? boldHash : regularHash);
      expect(child.fontSize).toBeCloseTo(index < 5 ? 28 : 18, 4);
      expect(child.color).toEqual(index < 5 ? [204, 34, 0, 255] : [0, 0, 0, 255]);
    }
    await expect(fresh.locator('.oo-pdf-layer-item.is-active')).not.toContainText('This PDF content is not uniquely matched to one reorderable object');
    await expect(fresh.locator('.oo-pdf-layer-item')).toHaveCount(1);
    for (const width of [390, 320]) {
      await fresh.setViewportSize({ width, height: 844 });
      // On phones a page selection shows Properties as a one-row sheet; open it.
      const peek = fresh.locator('.oo-pdf-sheet-peek-title');
      if (await peek.isVisible()) await peek.click();
      await expect(fresh.locator('.oo-pdf-inspector')).not.toHaveClass(/is-sheet-peek/);
      const toolbar = fresh.getByRole('toolbar', { name: 'Character formatting' });
      await toolbar.scrollIntoViewIfNeeded();
      const controls = toolbar.locator('input:not([type="file"]):not([hidden]), select, button:not([hidden])');
      for (let index = 0; index < await controls.count(); index += 1) {
        // A field's touch target is its frame (the native input sits inside the frame's border).
        const box = await controls.nth(index).evaluate(node => {
          const target = node.closest('.oo-ui-input, .oo-ui-color') || node;
          const { x, width, height } = target.getBoundingClientRect();
          return { x, width, height };
        });
        expect(box).toBeTruthy();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      await fresh.screenshot({ path: info.outputPath(`rich-inspector-${width}.png`), fullPage: true });
      await fresh.getByRole('textbox', { name: 'Rich text', exact: true }).scrollIntoViewIfNeeded();
      await fresh.screenshot({ path: info.outputPath(`rich-text-entry-${width}.png`), fullPage: true });
    }
  } finally { await context.close(); }
});

test('a font imported from a reopened PDF can be selected on another existing rich frame', async ({ page }, info) => {
  test.setTimeout(120_000);
  const sourcePath = info.outputPath('reuse-source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText('FONT DONOR', { x: 72, y: 650, size: 18, font });
  sheet.drawText('FONT RECEIVER', { x: 72, y: 550, size: 18, font });
  writeFileSync(sourcePath, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, sourcePath);
  let layer = await selectText(page, 'FONT DONOR');
  await uploadFontThroughPicker(layer, join(fontDirectory, 'LiberationSans-Regular.ttf'));
  let before = await revision(page);
  layer = await selectText(page, 'FONT RECEIVER');
  await uploadFontThroughPicker(layer, join(process.cwd(), 'tools/vendor/pdf-tools/fallback-fonts/NotoSans-Regular.ttf'));
  const original = await save(page, info.outputPath('reuse-reopen.pdf'));
  const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, acceptDownloads: true });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, original);
    layer = await selectText(fresh, 'FONT DONOR');
    before = await revision(fresh);
    await layer.getByRole('button', { name: 'Import embedded frame font for reuse', exact: true }).click();
    await expect(layer.getByText('This exact font file is available to other rich text in this PDF.', { exact: false })).toBeVisible();
    expect(await revision(fresh)).toBe(before);
    layer = await selectText(fresh, 'FONT RECEIVER');
    const family = layer.getByRole('combobox', { name: 'Font', exact: true });
    await expect(family).toHaveAttribute('data-value', 'Noto Sans');
    await chooseFont(layer, 'Liberation Sans');
    const exported = await save(fresh, info.outputPath('reused-font.pdf'));
    const donorHash = hash(readFileSync(join(fontDirectory, 'LiberationSans-Regular.ttf')));
    for (const child of nativeRuns(exported, 'FONT RECEIVER')) expect(child.fontHash).toBe(donorHash);
    for (const child of nativeRuns(exported, 'FONT DONOR')) expect(child.fontHash).toBe(donorHash);
  } finally { await context.close(); }
});

test('duplicating a verified rich frame preserves two distinct editable native frames after export and reopen', async ({ page }, info) => {
  test.setTimeout(120_000);
  const sourcePath = info.outputPath('duplicate-rich-source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  sheet.drawText('RICH DUPLICATE TARGET', {
    x: 72, y: 640, size: 18, font: await document.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0),
  });
  writeFileSync(sourcePath, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, sourcePath);
  const layer = await selectText(page, 'RICH DUPLICATE TARGET');
  await uploadFontThroughPicker(layer, join(fontDirectory, 'LiberationSans-Regular.ttf'));
  let before = await revision(page);
  await expect(page.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue('RICH DUPLICATE TARGET');
  before = await revision(page);
  await layerAction(layer, 'Duplicate');
  await nextRevision(page, before);
  const exported = await save(page, info.outputPath('duplicate-rich.pdf'));
  const provenance = JSON.parse(execFileSync(process.execPath, [
    'test/helpers/inspect-target-font-provenance.mjs', exported, 'RICH DUPLICATE TARGET',
  ], { encoding: 'utf8' }));
  expect(provenance.matches).toHaveLength(2);

  const context = await page.context().browser()!.newContext({
    baseURL: new URL(page.url()).origin, acceptDownloads: true, viewport: { width: 1440, height: 900 },
  });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, exported);
    await openLayers(fresh, 'Layers');
    const rows = fresh.locator('.oo-pdf-layer-item').filter({ hasText: 'RICH DUPLICATE TARGET' });
    await expect(rows).toHaveCount(2);
    // Before the native page inspection arrives the rows carry provisional
    // PDF.js run identities; the inspection replaces them by the verified
    // native frame identities. Clicking a row by a provisional key races that
    // replacement (the key vanishes and the click waits forever), so wait
    // until both copies are listed as distinct native frames.
    await expect.poll(async () => (await rows.evaluateAll(elements =>
      elements.map(element => element.getAttribute('data-layer-key') || '')))
      .filter(key => key.includes(':txt:native:')).length, { timeout: 30_000 }).toBe(2);
    const rowForKey = (key: string) => fresh.locator(
      `.oo-pdf-layer-item[data-layer-key="${key.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`,
    );
    // Initial PDF.js text identities can be replaced by their verified native
    // frame identities when first selected. Capture each key only after its
    // Rich editor is mounted, then rediscover the remaining current row.
    const verifiedLayerKeys: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      // Layers lists every object; choosing a row selects it and shows it on Properties.
      await openLayers(fresh, 'Layers');
      await expect(rows).toHaveCount(2);
      const currentKeys = (await rows.evaluateAll(elements =>
        elements.map(element => element.getAttribute('data-layer-key'))))
        .filter((key): key is string => Boolean(key));
      expect(new Set(currentKeys).size).toBe(2);
      const candidateKey = currentKeys.find(key => !verifiedLayerKeys.includes(key));
      expect(candidateKey).toBeTruthy();
      await rowForKey(candidateKey!).locator('.oo-pdf-layer-row').click();
      await openLayers(fresh, 'Properties');
      const activeRow = fresh.locator('.oo-pdf-layer-item.is-active')
        .filter({ hasText: 'RICH DUPLICATE TARGET' });
      await expect(activeRow.getByRole('textbox', { name: 'Rich text', exact: true }))
        .toHaveValue('RICH DUPLICATE TARGET');
      const verifiedKey = await activeRow.getAttribute('data-layer-key');
      expect(verifiedKey).toBeTruthy();
      expect(verifiedLayerKeys).not.toContain(verifiedKey);
      verifiedLayerKeys.push(verifiedKey!);
    }
    expect(new Set(verifiedLayerKeys).size).toBe(2);
    // Two editable-looking rows are insufficient: editing one imported copy
    // must not mutate its sibling or lose the frame's exact native font.
    const duplicateRow = rowForKey(verifiedLayerKeys[1]);
    if (!await duplicateRow.locator('.oo-pdf-layer-details').isVisible()) {
      await duplicateRow.locator('.oo-pdf-layer-row').click();
    }
    const duplicateEditor = duplicateRow.getByRole('textbox', { name: 'Rich text', exact: true });
    before = await revision(fresh);
    await duplicateEditor.fill('INDEPENDENT COPY');
    await duplicateEditor.press('Control+Enter');
    await nextRevision(fresh, before);
    const editedCopy = await save(fresh, info.outputPath('duplicate-rich-edited.pdf'));
    const originalRuns = nativeRuns(editedCopy, 'RICH DUPLICATE TARGET');
    const copiedRuns = nativeRuns(editedCopy, 'INDEPENDENT COPY');
    const exactFontHash = hash(readFileSync(join(fontDirectory, 'LiberationSans-Regular.ttf')));
    for (const child of [...originalRuns, ...copiedRuns]) {
      expect(child.fontHash).toBe(exactFontHash);
      expect(child.fontSize).toBeCloseTo(18, 4);
    }
    before = await revision(fresh);
    await fresh.getByRole('button', { name: 'Undo', exact: true }).click();
    await nextRevision(fresh, before);
    const restored = await save(fresh, info.outputPath('duplicate-rich-restored.pdf'));
    const restoredProvenance = JSON.parse(execFileSync(process.execPath, [
      'test/helpers/inspect-target-font-provenance.mjs', restored, 'RICH DUPLICATE TARGET',
    ], { encoding: 'utf8' }));
    expect(restoredProvenance.matches).toHaveLength(2);
  } finally { await context.close(); }
});
