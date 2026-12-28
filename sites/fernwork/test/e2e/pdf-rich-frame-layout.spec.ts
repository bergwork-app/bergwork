import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chooseInspectorOption, openDetails, openPdfTools, uploadFontThroughPicker, uploadPdf, openLayers, selectAllObjects } from './util';

const text = 'FIRST LINE\nSECOND LINE';
const fontPath = join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf');
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}
async function raster(page: Page, path: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  const native = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text], { encoding: 'utf8' }));
  expect(native.matches).toHaveLength(1);
  const glyphs = native.matches[0].children.filter((child: any) => child.text.trim());
  expect(glyphs.length).toBeGreaterThan(0);
  for (const glyph of glyphs) {
    expect(glyph.fontHash).toBe(hash(readFileSync(fontPath)));
    expect(glyph.fontSize).toBeCloseTo(18, 4);
  }
  const prefix = path.replace(/\.pdf$/u, '');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return { hash: hash(readFileSync(`${prefix}.png`)), glyphs };
}

for (const sample of [
  { label: 'Align', initial: 'left', next: 'center', numeric: false },
  { label: 'Align', initial: 'left', next: 'right', numeric: false },
  { label: 'Vertical', initial: 'top', next: 'middle', numeric: false },
  { label: 'Vertical', initial: 'top', next: 'bottom', numeric: false },
  { label: 'Line height', initial: '1.2', next: '1.8', numeric: true },
]) {
  test(`rich frame ${sample.label} ${sample.next} persists native layout and exact history across fresh reopen`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const source = info.outputPath('source.pdf');
    const document = await PDFDocument.create();
    document.addPage([612, 792]).drawText('FIRST LINE', {
      x: 72, y: 640, size: 18, font: await document.embedFont(StandardFonts.Helvetica),
    });
    writeFileSync(source, await document.save({ useObjectStreams: false }));
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await selectAllObjects(page);
    await page.locator('.oo-pdf-textbox[data-source-text="FIRST LINE"]').click();
    await openLayers(page);
    const row = page.locator('.oo-pdf-layer-item.is-active');
    if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
    await uploadFontThroughPicker(row, fontPath);
    if (sample.numeric) {
      const fontPicker = row.getByRole('combobox', { name: 'Font', exact: true });
      const fontFieldWidth = await fontPicker.evaluate(node => {
        const body = node.closest('.oo-ui-section-body') as HTMLElement;
        const style = getComputedStyle(body);
        const available = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return { actual: node.getBoundingClientRect().width, available };
      });
      expect(Math.abs(fontFieldWidth.actual - fontFieldWidth.available)).toBeLessThanOrEqual(1);
    }
    let before = await revision(page);
    const geometry = page.locator('.oo-pdf-layer-details .oo-pdf-geometry-section');
    await openDetails(geometry);
    for (const [label, value] of [['Width', '240'], ['Height', '120']]) {
      before = await revision(page);
      const input = geometry.getByRole('group', { name: 'Position and size' }).getByLabel(label, { exact: true });
      await input.fill(value);
      await input.press('Enter');
      await committed(page, before);
    }
    before = await revision(page);
    const editor = page.getByRole('textbox', { name: 'Rich text', exact: true });
    await editor.fill(text);
    await editor.press('Control+Enter');
    await committed(page, before);
    const alignName = { left: 'Align text left', center: 'Center text', right: 'Align text right' } as Record<string, string>;
    const control = sample.numeric
      ? page.getByRole('textbox', { name: sample.label, exact: true })
      : page.getByRole('combobox', { name: sample.label, exact: true });
    const expectValue = async (value: string) => {
      if (sample.numeric) await expect(control).toHaveValue(value);
      else if (sample.label === 'Align') {
        await expect(page.getByRole('button', { name: alignName[value], exact: true })).toHaveAttribute('aria-pressed', 'true');
      } else await expect(control).toHaveAttribute('data-value', value);
    };
    await expectValue(sample.initial);
    const baseline = await raster(page, info.outputPath('before.pdf'));
    before = await revision(page);
    if (sample.numeric) {
      await control.fill(sample.next);
      await control.press('Enter');
    } else if (sample.label === 'Align') {
      await page.getByRole('button', { name: alignName[sample.next], exact: true }).click();
    } else await chooseInspectorOption(row, sample.label, sample.next[0].toUpperCase() + sample.next.slice(1));
    await committed(page, before);
    await expectValue(sample.next);
    const changed = await raster(page, info.outputPath('changed.pdf'));
    expect(changed.hash).not.toBe(baseline.hash);
    const beforeY = baseline.glyphs.map((glyph: any) => glyph.matrix[5]);
    const changedY = changed.glyphs.map((glyph: any) => glyph.matrix[5]);
    if (sample.label === 'Align') {
      expect(changed.glyphs[0].matrix[4]).toBeGreaterThan(baseline.glyphs[0].matrix[4] + 1);
      expect(changed.glyphs[0].matrix[5]).toBeCloseTo(baseline.glyphs[0].matrix[5], 4);
    } else if (sample.label === 'Vertical') {
      expect(changed.glyphs[0].matrix[5]).toBeLessThan(baseline.glyphs[0].matrix[5] - 1);
      expect(changed.glyphs[0].matrix[4]).toBeCloseTo(baseline.glyphs[0].matrix[4], 4);
    } else {
      expect(Math.max(...changedY)).toBeCloseTo(Math.max(...beforeY), 4);
      expect(Math.min(...changedY)).toBeLessThan(Math.min(...beforeY) - 1);
    }
    before = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await committed(page, before);
    await expectValue(sample.initial);
    expect((await raster(page, info.outputPath('undone.pdf'))).hash).toBe(baseline.hash);
    before = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await committed(page, before);
    await expectValue(sample.next);
    const redonePath = info.outputPath('redone.pdf');
    expect((await raster(page, redonePath)).hash).toBe(changed.hash);
    const freshContext = await page.context().browser()!.newContext({
      baseURL: test.info().project.use.baseURL, acceptDownloads: true,
    });
    try {
      const fresh = await freshContext.newPage();
      await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await openPdfTools(fresh, 'document');
      await uploadPdf(fresh, redonePath);
      await openLayers(fresh);
      await expect(fresh.locator('.oo-pdf-layer-row')).toHaveCount(1);
      await fresh.locator('.oo-pdf-layer-row').click();
      await openLayers(fresh);
      const freshRow = fresh.locator('.oo-pdf-layer-item.is-active');
      await expect(fresh.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(text);
      const freshControl = sample.numeric
        ? fresh.getByRole('textbox', { name: sample.label, exact: true })
        : fresh.getByRole('combobox', { name: sample.label, exact: true });
      if (sample.numeric) await expect(freshControl).toHaveValue(sample.next);
      else if (sample.label === 'Align') {
        await expect(fresh.getByRole('button', { name: alignName[sample.next], exact: true })).toHaveAttribute('aria-pressed', 'true');
      } else await expect(freshControl).toHaveAttribute('data-value', sample.next);
      const reopened = await raster(fresh, info.outputPath('fresh.pdf'));
      expect(reopened.hash).toBe(changed.hash);
      expect(reopened.glyphs).toHaveLength(changed.glyphs.length);
      reopened.glyphs.forEach((glyph: any, index: number) => {
        expect(glyph.text).toBe(changed.glyphs[index].text);
        glyph.matrix.forEach((value: number, coordinate: number) =>
          expect(value).toBeCloseTo(changed.glyphs[index].matrix[coordinate], 4));
      });
      before = await revision(fresh);
      if (sample.numeric) {
        await freshControl.fill(sample.initial);
        await freshControl.press('Enter');
      } else if (sample.label === 'Align') {
        await fresh.getByRole('button', { name: alignName[sample.initial], exact: true }).click();
      } else await chooseInspectorOption(freshRow, sample.label, sample.initial[0].toUpperCase() + sample.initial.slice(1));
      await committed(fresh, before);
      expect((await raster(fresh, info.outputPath('fresh-edited.pdf'))).hash).toBe(baseline.hash);
      before = await revision(fresh);
      await fresh.getByRole('button', { name: 'Undo', exact: true }).click();
      await committed(fresh, before);
      expect((await raster(fresh, info.outputPath('fresh-edited-undone.pdf'))).hash).toBe(changed.hash);
    } finally { await freshContext.close(); }
  });
}
