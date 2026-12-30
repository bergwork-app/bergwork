import { execFileSync } from 'node:child_process';
import { PDFDict, PDFName } from 'pdf-lib';
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { emptySpot, mouseClick, mouseDblclick, openEveryday, settle, surfaceBox } from './support/everyday';
import { clickAndDownload, clickDocTab, extractPdfText, openLayers, parsePdf, selectAllObjects } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const viewport = { width: 1280, height: 800 };
const slot = (page: Page) => page.locator('.oo-pdf-viewport');
const toolbar = (page: Page) => page.locator('.oo-pdf-mini-toolbar:visible').first();
const invoice = 'recovery-skonto';
const command = (page: Page) => page.evaluate(async () => {
  const kernel = (window as any).__fernworkPdfDebugRuntime.kernel;
  return { undo: kernel.canUndo, redo: kernel.canRedo, revision: kernel.revision,
    states: (await kernel.loadRecoveryRecord())?.entries?.map((row: any) => row.status) || [] };
});

async function physicalPage(page: Page) {
  return page.evaluate(async () => {
    const { engine } = (window as any).__fernworkPdfDebugRuntime;
    const { objects } = await engine.inspectPage({ pageIndex: 0 });
    return objects.map((item: any) => [item.typeName, item.text, item.fontSize, item.matrix, item.bounds, item.fillColor]);
  });
}

async function checkFonts({ path, bytes }: { path: string; bytes: Buffer }, wordFont: boolean) {
  const pdf = await parsePdf(bytes);
  const fonts = pdf.context.enumerateIndirectObjects()
    .flatMap(([, item]) => item instanceof PDFDict ? [item.get(PDFName.of('BaseFont'))?.toString()] : [])
    .filter(Boolean).join(' ');
  expect(fonts).toContain('LiberationSans');
  expect(fonts).not.toContain('Times');
  const xml = execFileSync('pdftohtml', ['-xml', '-i', '-stdout', path], { encoding: 'utf8' });
  const faces = new Map([...xml.matchAll(/<fontspec id="(\d+)"[^>]* family="([^"]+)"/g)].map(m => [m[1], m[2]]));
  const runs = [...xml.matchAll(/<text [^>]*font="(\d+)"[^>]*>(.*?)<\/text>/g)]
    .map(m => ({ face: faces.get(m[1]), text: m[2].replace(/<[^>]*>/g, '').trim() }));
  const marked = runs.find(r => r.text.includes('Skonto'));
  expect(marked?.face).toContain(wordFont ? 'LiberationSerif' : 'LiberationSans');
  if (wordFont) expect(marked?.text).toBe('Skonto');
  expect(runs.find(r => r.text.includes('03.01.'))?.face).toContain('LiberationSans');
}

async function order(page: Page) {
  await openLayers(page, 'Layers');
  const rows = page.locator('.oo-pdf-inspector .oo-pdf-layer-item[data-layer-key]');
  await expect(rows.first()).toBeVisible();
  const result = await rows.evaluateAll(items => items.map(item => [item.getAttribute('data-layer-key'), (item as HTMLElement).innerText]));
  await page.locator('[data-pdf-layers-trigger="true"]:visible').first().click();
  await expect(page.locator('.oo-pdf-inspector')).not.toBeVisible();
  return result;
}

for (const kind of ['Times', 'glyph'] as const) {
  const wordFont = kind === 'Times';
  test((wordFont ? 'a word font' : 'a refused glyph') + ' on the second line after opening the download and switching back', async ({ page }) => {
    test.setTimeout(80_000);
    await openEveryday(page, invoice, { viewport });
    const layers = await order(page);
    const original = await physicalPage(page);
    expect(layers).toHaveLength(8);
    // Synthetic Writer invoice after a line break and an export.
    const box = await surfaceBox(page);
    await mouseDblclick(page, { x: box.x + 107, y: box.y + 340 });
    const selected = await page.evaluate(() => {
      const field = document.activeElement;
      return field instanceof HTMLTextAreaElement ? field.value.slice(field.selectionStart, field.selectionEnd) : getSelection()?.toString();
    });
    expect(selected?.trim()).toBe('Skonto');
    if (kind === 'Times') {
      const font = toolbar(page).getByRole('combobox', { name: 'Font', exact: true });
      await font.click();
      const picker = page.getByRole('listbox', { name: 'Font' });
      // Times used to fail here. A word in this embedded frame now gets the bundled twin.
      await expect(picker).toBeVisible();
      await picker.getByRole('option', { name: kind, exact: true }).click();
      await expect(font).toContainText('Liberation Serif');
    } else {
      await page.keyboard.insertText('ᚠ');
      await page.keyboard.press('Control+Enter');
      await expect.poll(async () => (await command(page)).states).toContain('rejected');
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
    }
    await settle(page);
    const copy = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'refused-' + kind);
    await checkFonts(copy, wordFont);
    // The font is inside a Form. Its outer bounds and the other page objects stay put.
    expect(await physicalPage(page)).toEqual(original);
    const saved = (await extractPdfText(copy.bytes)).replace(/\s+/gu, '');
    expect(saved).toContain('Skonto2%bis03.01.');
    expect(saved).not.toContain('ᚠ');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(copy.path);
    const tabs = page.locator('.oo-pdf-doc-tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.last()).toHaveClass(/is-active/u);
    await expect(slot(page)).toHaveAttribute('data-pdf-session-status', 'open');
    await settle(page);
    expect(await physicalPage(page)).toEqual(original);
    await clickDocTab(tabs.first());
    await expect(tabs.first()).toHaveClass(/is-active/u);
    await expect(slot(page)).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 7000 });
    await settle(page);
    const warning = page.getByRole('alert', { name: 'Restored with differences' });
    await expect(warning).toHaveCount(0);
    expect(await physicalPage(page)).toEqual(original);
    const state = await command(page);
    expect(state).toMatchObject({ undo: wordFont, redo: false, revision: wordFont ? 1 : 0 });
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ enabled: wordFont });
    await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
    expect(await order(page)).toEqual(layers);
    // Opening the download selects Pan, and switching tabs keeps that tool (b0aa8ff).
    await selectAllObjects(page);
    const sheet = await surfaceBox(page);
    await mouseDblclick(page, { x: sheet.x + 116, y: sheet.y + 150 });
    const address = page.locator('.oo-pdf-textbox textarea:focus');
    await expect(address).toHaveValue('Mühlenstraße 27');
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText('Mühlenstraße 28');
    await expect(address).toHaveValue('Mühlenstraße 28');
    await mouseClick(page, await emptySpot(page));
    await settle(page);
    await expect.poll(async () => (await command(page)).undo).toBe(true);
    const changed = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'edited-' + kind);
    expect((await extractPdfText(changed.bytes)).replace(/\s+/gu, '')).toContain('Mühlenstraße28');
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(await command(page)).toMatchObject({ undo: wordFont, redo: true });
    expect(await order(page)).toEqual(layers);
    const undone = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'undone-' + kind);
    await checkFonts(undone, wordFont);
    expect((await extractPdfText(undone.bytes)).replace(/\s+/gu, '')).toBe(saved);
    if (wordFont) {
      await page.keyboard.press('Control+z');
      await settle(page);
      expect(await command(page)).toMatchObject({ undo: false, redo: true });
      expect(await physicalPage(page)).toEqual(original);
      await checkFonts(await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'undo-word'), false);
    }
  });
}
