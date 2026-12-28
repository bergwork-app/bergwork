import { test, expect, Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  PDFDocument,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFOperator,
  LineCapStyle,
  LineJoinStyle,
  closePath,
  degrees,
  lineTo,
  moveTo,
  rgb,
  setFillingRgbColor,
  setLineJoin,
  setLineWidth,
  setStrokingCmykColor,
  stroke,
} from 'pdf-lib';
import { availableCommand, clickAndDownload, openPdfTools, pathBar, pathMenuItem, parsePdf, resetAppState, uploadPdf, validatePdfWithExternalReaders, validatePdfWithQpdfWasm, selectAllObjects, setSelectableType, clickDocTab } from './util';

async function createStrokeCompoundFixture(path: string) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.setRotation(degrees(90));
  sheet.drawSvgPath(
    'M 0 0 L 72 0 L 72 42 L 0 42 Z M 155 8 C 182 -18 218 68 250 12 L 286 48',
    {
      x: 118,
      y: 620,
      scale: 1.25,
      rotate: degrees(17),
      borderColor: rgb(0.08, 0.3, 0.78),
      borderWidth: 3.5,
      borderDashArray: [9, 4, 2, 4],
      borderDashPhase: 3,
      borderLineCap: LineCapStyle.Round,
    },
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function createEvenOddHoleFixture(path: string) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.pushOperators(
    setFillingRgbColor(0.18, 0.62, 0.34),
    moveTo(90, 650),
    lineTo(310, 650),
    lineTo(310, 430),
    lineTo(90, 430),
    closePath(),
    moveTo(145, 595),
    lineTo(145, 485),
    lineTo(255, 485),
    lineTo(255, 595),
    closePath(),
    PDFOperator.of('f*' as any),
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function createDegenerateAxisFixture(path: string) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.drawSvgPath('M 0 0 L 80 0 M 145 0 L 235 0', {
    x: 120,
    y: 560,
    borderColor: rgb(0.68, 0.16, 0.2),
    borderWidth: 5,
  });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function createRawStateCompoundFixture(path: string, split = false, movedDetachedStart = false) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.pushOperators(
    setLineWidth(20),
    setLineJoin(LineJoinStyle.Miter),
    PDFOperator.of('M' as any, [PDFNumber.of(1)]),
    setStrokingCmykColor(0, 1, 1, 0),
    moveTo(80, 560),
    lineTo(220, 560),
    lineTo(170, 646),
    ...(split ? [stroke()] : []),
    moveTo(movedDetachedStart ? 311 : 310, 560),
    lineTo(450, 560),
    lineTo(400, 646),
    stroke(),
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function createPageWideRawStateFixture(path: string, movedOtherPath = false) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.pushOperators(
    setLineWidth(20),
    setLineJoin(LineJoinStyle.Miter),
    PDFOperator.of('M' as any, [PDFNumber.of(1)]),
    setStrokingCmykColor(0, 1, 1, 0),
    moveTo(80, 560),
    lineTo(220, 560),
    lineTo(170, 646),
    moveTo(310, 560),
    lineTo(450, 560),
    lineTo(400, 646),
    stroke(),
    setLineWidth(4),
    PDFOperator.of('RG' as any, [PDFNumber.of(0.1), PDFNumber.of(0.2), PDFNumber.of(0.8)]),
    moveTo(movedOtherPath ? 101 : 100, 300),
    lineTo(movedOtherPath ? 301 : 300, 300),
    stroke(),
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

function mutoolShow(path: string, objectPath: string) {
  const result = spawnSync('mutool', ['show', path, objectPath], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout;
}

// /Contents may be one stream or an array of streams (PDFium writes an array).
// For an array, `mutool show pages/1/Contents` prints only the references, so
// every element is shown separately (mutool path indexes are 1-based).
function decodedPageContent(path: string) {
  const contents = mutoolShow(path, 'pages/1/Contents');
  const references = contents.trim().match(/^\[([^\]]*)\]$/u);
  if (!references) return contents.match(/\bstream\r?\n([\s\S]*?)\r?\nendstream\b/u)?.[1] ?? contents;
  const count = [...references[1].matchAll(/\d+\s+\d+\s+R/gu)].length;
  expect(count, 'page content array must reference at least one stream').toBeGreaterThan(0);
  return Array.from({ length: count }, (_, index) => {
    const shown = mutoolShow(path, `pages/1/Contents/${index + 1}`);
    const body = shown.match(/\bstream\r?\n([\s\S]*?)\r?\nendstream\b/u);
    return body ? body[1] : shown;
  }).join('\n');
}

// A graphics scope can cover both paints. Compare the effective stroke state
// at each paint against the independently authored page, including its CTM.
function strokeStates(path: string) {
  const trace = execFileSync('mutool', ['draw', '-q', '-F', 'trace', '-o', '-', path, '1'], { encoding: 'utf8' });
  return Array.from(trace.matchAll(/<stroke_path\b([^>]*)>/gu), match => match[1].trim());
}

async function checkDetachedStrokes(path: string, expected: string, content: string) {
  const states = strokeStates(path);
  expect(states).toHaveLength(2);
  expect(states).toEqual(strokeStates(expected));
  // This fixture has no non-default extended state. Reject any override,
  // including ones a device trace might omit, e.g. a soft mask or overprint.
  const pdf = await parsePdf(readFileSync(path));
  const resources = pdf.getPage(0).node.Resources()?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  for (const [, name] of content.matchAll(/\/(\S+)\s+gs\b/gu)) {
    const dict = resources?.lookup(PDFName.of(name), PDFDict);
    expect(dict).toBeDefined();
    expect(Object.fromEntries(dict!.entries().map(([key, value]) => [key.decodeText(), value.toString()])))
      .toEqual({ CA: '1', ca: '1', BM: '/Normal' });
  }
  console.log('[detached strokes]', JSON.stringify(states));

  // Keep the correct setup tokens, but reset only the second paint's miter.
  const paints = Array.from(content.matchAll(/\bS\b/gu));
  expect(paints).toHaveLength(2);
  const second = paints[1].index!;
  const broken = content.slice(0, second) + '10 M ' + content.slice(second);
  pdf.getPage(0).node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(broken)));
  const control = test.info().outputPath('wrong-second-miter.pdf');
  writeFileSync(control, await pdf.save());
  const changed = strokeStates(control);
  expect(changed).toHaveLength(2);
  expect(changed[0]).toEqual(states[0]);
  expect(changed[1]).not.toEqual(states[1]);

  for (const dpi of ['72', '144']) {
    for (const reader of ['mutool', 'pdftoppm']) {
      const pixels = (input: string, label: string) => {
        const out = test.info().outputPath(`${reader}-${dpi}-${label}`);
        if (reader === 'mutool') execFileSync(reader, ['draw', '-q', '-F', 'ppm', '-r', dpi, '-o', out + '.ppm', input, '1']);
        else execFileSync(reader, ['-singlefile', '-r', dpi, input, out]);
        return readFileSync(out + '.ppm');
      };
      expect(pixels(path, 'actual').equals(pixels(expected, 'expected')), `${reader} at ${dpi} dpi`).toBe(true);
    }
  }
}

function renderFirstPage(path: string, prefix: string) {
  const result = spawnSync('pdftoppm', ['-png', '-r', '200', '-f', '1', '-singlefile', path, prefix], {
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return `${prefix}.png`;
}

async function openPathFixture(page: Page, fixture: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await setSelectableType(page, 'Paths', true);
  await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]').first())
    .toBeVisible({ timeout: 30_000 });
}

async function openIsolationEditor(page: Page) {
  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await path.focus();
  await page.getByRole('button', { name: 'Edit path points' }).click();
  const editor = page.getByRole('dialog', { name: 'Path isolation editor' });
  await expect(editor).toBeVisible();
  return editor;
}

function numericJson(value: string | null): number[] {
  return JSON.parse(value || '[]').map(Number);
}

test.describe('native PDF subpath detachment', () => {
  test('detaches the selected second dashed/CTM subpath at 90°, undoes/redoes, exports and reopens', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('stroke-compound-90.pdf');
    await createStrokeCompoundFixture(fixture);
    await openPathFixture(page, fixture);

    const originalPaths = page.locator('.oo-pdf-native-object[data-object-type="path"]');
    await expect(originalPaths).toHaveCount(1);
    const original = originalPaths.first();
    const sourceDash = numericJson(await original.getAttribute('data-path-dash'));
    const sourceMatrix = JSON.parse(await original.getAttribute('data-object-matrix') || '{}');
    expect(sourceDash).toEqual([9, 4, 2, 4]);
    expect(Number(await original.getAttribute('data-path-dash-phase'))).toBeCloseTo(3, 3);
    expect(Number(await original.getAttribute('data-path-line-cap'))).toBe(LineCapStyle.Round);
    expect(Number(await original.getAttribute('data-path-stroke-width'))).toBeCloseTo(3.5, 3);
    expect(Math.abs(Number(sourceMatrix.b)) + Math.abs(Number(sourceMatrix.c))).toBeGreaterThan(0.1);

    const editor = await openIsolationEditor(page);
    const subpathStarts = editor.getByRole('button', { name: /^Subpath start/ });
    await expect(subpathStarts).toHaveCount(2);
    // Acceptance invariant: detachment follows the selected subpath rather
    // than silently taking the first MoveTo group.
    await subpathStarts.nth(1).focus();
    const selectedPointStyle = await subpathStarts.nth(1).getAttribute('style');
    await subpathStarts.nth(1).press('ArrowRight');
    await expect.poll(() => subpathStarts.nth(1).getAttribute('style')).not.toBe(selectedPointStyle);
    const detachSecond = await pathMenuItem(page, 'Detach subpath 2');
    await expect(detachSecond).toBeEnabled();
    const revisionBefore = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await detachSecond.click();
    await expect(editor).toHaveCount(0);
    await expect.poll(
      () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 },
    ).toBe(revisionBefore + 1);

    const splitPaths = page.locator('.oo-pdf-native-object[data-object-type="path"]');
    await expect(splitPaths).toHaveCount(2);
    const splitState = await splitPaths.evaluateAll(nodes => nodes.map(node => ({
      dash: JSON.parse((node as HTMLElement).dataset.pathDash || '[]').map(Number),
      phase: Number((node as HTMLElement).dataset.pathDashPhase),
      cap: Number((node as HTMLElement).dataset.pathLineCap),
      join: Number((node as HTMLElement).dataset.pathLineJoin),
      width: Number((node as HTMLElement).dataset.pathStrokeWidth),
      matrix: JSON.parse((node as HTMLElement).dataset.objectMatrix || '{}'),
    })));
    for (const state of splitState) {
      expect(state.dash).toEqual(sourceDash);
      expect(state.phase).toBeCloseTo(3, 3);
      expect(state.cap).toBe(LineCapStyle.Round);
      expect(state.width).toBeCloseTo(3.5, 3);
      for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
        expect(Number(state.matrix[key])).toBeCloseTo(Number(sourceMatrix[key]), 3);
      }
    }
    const detachEffect = await page.evaluate(() => {
      const entries = (window as any).__fernworkPdfSession?.transactionLog || [];
      return entries.flatMap((entry: any) => entry.effects || [])
        .find((effect: any) => effect.action === 'path.detach-subpath');
    });
    expect(detachEffect).toMatchObject({
      detachedSubpathIndex: 1,
      removedObjectCount: 1,
      insertedObjectCount: 2,
      graphicsStatePolicy: 'opaque-stroke-only-full-state-copy',
    });

    let revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
      timeout: 30_000,
    }).toBe(revision + 1);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(1);

    revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
      timeout: 30_000,
    }).toBe(revision + 1);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(2);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'detached-subpath',
    );
    expect((await parsePdf(exported.bytes)).getPage(0).getRotation().angle).toBe(90);
    expect((await validatePdfWithQpdfWasm(exported.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    const reopenedPaths = page.locator('.oo-pdf-native-object[data-object-type="path"]');
    await expect(reopenedPaths).toHaveCount(2, { timeout: 30_000 });
    for (let index = 0; index < 2; index += 1) {
      expect(numericJson(await reopenedPaths.nth(index).getAttribute('data-path-dash'))).toEqual(sourceDash);
      await reopenedPaths.nth(index).focus();
      await expect(reopenedPaths.nth(index)).toHaveAttribute('aria-pressed', 'true');
    }
  });

  test('blocks an even-odd fill-hole compound path with an explicit safety explanation', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('even-odd-hole.pdf');
    await createEvenOddHoleFixture(fixture);
    await openPathFixture(page, fixture);
    const editor = await openIsolationEditor(page);
    const subpathStarts = editor.getByRole('button', { name: /^Subpath start/ });
    await expect(subpathStarts).toHaveCount(2);
    await subpathStarts.nth(1).focus();
    const blocked = await pathMenuItem(page, 'Detach subpath 2');
    await expect(blocked).toBeDisabled();
    await expect(page.getByRole('menu', { name: 'More path actions' }).getByRole('note')).toContainText(
      /containment, overlap, or an even-odd hole/i,
    );
    const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await blocked.click({ force: true });
    expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(revision);
  });

  test('keeps horizontal degenerate-axis subpaths editable and selectable', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('horizontal-subpaths.pdf');
    await createDegenerateAxisFixture(fixture);
    await openPathFixture(page, fixture);
    const editor = await openIsolationEditor(page);
    const starts = editor.getByRole('button', { name: /^Subpath start/ });
    await expect(starts).toHaveCount(2);
    const styles = await editor.locator('.oo-pdf-path-point').evaluateAll(nodes =>
      nodes.map(node => (node as HTMLElement).getAttribute('style') || ''),
    );
    expect(styles.every(style => !/NaN|Infinity/.test(style))).toBe(true);
    await starts.nth(1).focus();
    await expect(await pathMenuItem(page, 'Detach subpath 2')).toBeEnabled();
  });

  test('preserves raw miter and CMYK state through detach, detached-anchor edit, export and reopen', async ({ page }, testInfo) => {
    test.skip(!availableCommand('mutool', ['-v']), 'MuPDF mutool is not installed on this host.');
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('raw-state-compound.pdf');
    const expected = testInfo.outputPath('raw-state-expected.pdf');
    await createRawStateCompoundFixture(fixture);
    await createRawStateCompoundFixture(expected, true, true);
    await openPathFixture(page, fixture);

    let editor = await openIsolationEditor(page);
    const starts = editor.getByRole('button', { name: /^Subpath start/ });
    await expect(starts).toHaveCount(2);
    await starts.nth(1).focus();
    await (await pathMenuItem(page, 'Detach subpath 2')).click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(2);

    const detached = page.locator('.oo-pdf-native-object[data-object-type="path"][aria-pressed="true"]');
    await expect(detached).toHaveCount(1);
    await page.getByRole('button', { name: 'Edit path points' }).click();
    editor = page.getByRole('dialog', { name: 'Path isolation editor' });
    await expect(editor).toBeVisible();
    const detachedStart = editor.getByRole('button', { name: /^Subpath start/ }).first();
    await detachedStart.focus();
    await detachedStart.press('ArrowRight');
    const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await pathBar(page).getByRole('button', { name: 'Apply path' }).click();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
      timeout: 30_000,
    }).toBe(revision + 1);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'raw-state-detached-edited',
    );
    const content = decodedPageContent(exported.path);
    await checkDetachedStrokes(exported.path, expected, content);
    expect(content).not.toContain('FWPathState_');
    expect((await validatePdfWithQpdfWasm(exported.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);

    const actualPng = renderFirstPage(exported.path, testInfo.outputPath('raw-state-actual'));
    const expectedPng = renderFirstPage(expected, testInfo.outputPath('raw-state-reference'));
    expect(readFileSync(actualPng).equals(readFileSync(expectedPng))).toBe(true);

    for (let index = 0; index < 2; index += 1) {
      const undoRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
        timeout: 30_000,
      }).toBe(undoRevision + 1);
    }
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(1);
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'raw-state-detach-undo',
    );
    const undoneContent = decodedPageContent(undone.path);
    expect(undoneContent).toMatch(/\b1\s+M\b/);
    expect(undoneContent).toMatch(/\b0\s+1\s+1\s+0\s+K\b/);
    const undonePng = renderFirstPage(undone.path, testInfo.outputPath('raw-state-undone'));
    const sourcePng = renderFirstPage(fixture, testInfo.outputPath('raw-state-source'));
    expect(readFileSync(undonePng).equals(readFileSync(sourcePng))).toBe(true);

    for (let index = 0; index < 2; index += 1) {
      const redoRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
      await page.getByRole('button', { name: 'Redo' }).click();
      await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
        timeout: 30_000,
      }).toBe(redoRevision + 1);
    }
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(2);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(2, { timeout: 30_000 });
  });

  test('preserves an untouched exotic path when another page object triggers GenerateContent', async ({ page }, testInfo) => {
    test.skip(!availableCommand('mutool', ['-v']), 'MuPDF mutool is not installed on this host.');
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('page-wide-state-source.pdf');
    const expected = testInfo.outputPath('page-wide-state-expected.pdf');
    await createPageWideRawStateFixture(fixture);
    await createPageWideRawStateFixture(expected, true);
    await openPathFixture(page, fixture);
    const paths = page.locator('.oo-pdf-native-object[data-object-type="path"]');
    await expect(paths).toHaveCount(2);
    const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await paths.nth(1).focus();
    await paths.nth(1).press('ArrowRight');
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)), {
      timeout: 30_000,
    }).toBe(revision + 1);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'page-wide-path-state',
    );
    const content = decodedPageContent(exported.path);
    expect(content).toMatch(/\b1\s+M\b/);
    expect(content).toMatch(/\b0\s+1\s+1\s+0\s+K\b/);
    expect(content).not.toContain('FWPathState_');
    const actualPng = renderFirstPage(exported.path, testInfo.outputPath('page-wide-state-actual'));
    const expectedPng = renderFirstPage(expected, testInfo.outputPath('page-wide-state-reference'));
    expect(readFileSync(actualPng).equals(readFileSync(expectedPng))).toBe(true);
  });
});
