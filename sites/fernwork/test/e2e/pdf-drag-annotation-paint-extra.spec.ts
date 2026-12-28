// Extra acceptance probes for annotation paint ownership and held release.
// These probes cover the two annotation paint owners separately: imported
// FreeText is a DOM appearance bitmap; imported Square/Ink stay in PDFium.
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePng } from '../helpers/drag-composition-pixels';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';

type Box = { x: number; y: number; width: number; height: number };

async function fixture(filename: string, kind: 'freetext' | 'canvas' | 'plain') {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 480]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('MIXED NATIVE TARGET', { x: 55, y: 400, font, size: 20 });
  const register = (subtype: string, rect: number[], content: string,
    bbox: number[], extra: Record<string, unknown> = {}) => {
    const appearance = document.context.flateStream(content, {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bbox,
      Resources: subtype === 'FreeText' ? { Font: { F0: font.ref } } : {},
    });
    return document.context.register(document.context.obj({
      Type: 'Annot', Subtype: subtype, Rect: rect, F: 4,
      AP: { N: document.context.register(appearance) }, ...extra,
    }));
  };
  const annotations = kind === 'freetext'
    ? [register('FreeText', [100, 245, 220, 295],
      'q 1 0.2 0.55 rg 0 0 120 50 re f 0 0 0 rg BT /F0 16 Tf 8 19 Td (FREE A) Tj ET Q',
      [0, 0, 120, 50], { Contents: PDFHexString.fromText('FREE A'),
        DA: PDFString.of('/F0 16 Tf 0 0 0 rg') })]
    : kind === 'canvas' ? [
      register('Square', [85, 185, 155, 255],
        'q 0.1 0.3 0.9 rg 0 0 70 70 re f Q', [0, 0, 70, 70],
        { C: [0.1, 0.3, 0.9], IC: [0.1, 0.3, 0.9] }),
      register('Ink', [245, 180, 335, 260],
        'q 0.9 0.15 0.1 RG 7 w 8 10 m 45 68 l 82 18 l S Q', [0, 0, 90, 80],
        { C: [0.9, 0.15, 0.1], InkList: [[253, 190, 290, 248, 327, 198]] }),
    ] : [];
  page.node.set(PDFName.of('Annots'), document.context.obj(annotations));
  writeFileSync(filename, await document.save({ useObjectStreams: false }));
}

async function nativeAnnotations(filename: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(filename)),
    useWorker: false, isEvalSupported: false,
    standardFontDataUrl: path.resolve('tools/vendor/pdf-runtime/standard_fonts').replaceAll('\\', '/') + '/',
  }).promise;
  try {
    const page = await pdf.getPage(1);
    return (await page.getAnnotations({ intent: 'display' }))
      .map((annotation: any) => ({ subtype: String(annotation.subtype), rect: annotation.rect as number[] }))
      .sort((a: any, b: any) => a.rect[0] - b.rect[0]);
  } finally { await pdf.destroy(); }
}

async function exportPdf(page: Page, filename: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(filename);
}

async function openFixture(page: Page, filename: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, filename);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
  await selectAllObjects(page);
}

async function startGates(page: Page) {
  await page.evaluate(() => {
    const baseline = Number((window as any).__fernworkPdfSession?.revision || 0);
    const state = { commits: [] as Array<{ resolve: () => void; reject: (error: Error) => void }>,
      tiles: [] as Array<() => void> };
    (window as any).__annotationPaintGates = state;
    (window as any).__fernworkPdfDragCommitGate = () => new Promise<void>((resolve, reject) =>
      state.commits.push({ resolve, reject }));
    (window as any).__fernworkPdfTileGate = (info: { revision: number }) => {
      if (info.revision <= baseline) return;
      return new Promise<void>(resolve => state.tiles.push(resolve));
    };
  });
}

async function releaseCommit(page: Page, reject = false) {
  await page.evaluate(async reject => {
    const state = (window as any).__annotationPaintGates;
    let typedError: Error | undefined;
    if (reject) {
      // Inject the orchestrator's typed conflict at the real dispatch gate.
      // The normal rollback path still handles the failed native transaction.
      const orchestratorUrl = '/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
      const protocolUrl = '/packages/pdf-editor/src/pdf-editor/engine/protocol.js';
      const [{ PdfEngineError }, { EngineErrorCode }] = await Promise.all([
        import(orchestratorUrl), import(protocolUrl),
      ]);
      typedError = new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'test typed revision conflict');
    }
    for (const entry of state.commits) typedError ? entry.reject(typedError) : entry.resolve();
    (window as any).__fernworkPdfDragCommitGate = undefined;
  }, reject);
}

async function releaseTiles(page: Page) {
  await page.evaluate(() => {
    for (const resolve of (window as any).__annotationPaintGates.tiles) resolve();
    (window as any).__fernworkPdfTileGate = undefined;
  });
}

function sampleColor(png: Uint8Array, box: Box, predicate: (r: number, g: number, b: number) => boolean) {
  const decoded = decodePng(png);
  let count = 0;
  for (let y = Math.round(box.y + box.height * 0.35); y < box.y + box.height * 0.65; y++)
    for (let x = Math.round(box.x + box.width * 0.35); x < box.x + box.width * 0.65; x++) {
      if (x < 0 || y < 0 || x >= decoded.width || y >= decoded.height) continue;
      const offset = (y * decoded.width + x) * 4;
      if (decoded.rgba[offset + 3] > 200 && predicate(decoded.rgba[offset],
        decoded.rgba[offset + 1], decoded.rgba[offset + 2])) count++;
    }
  return count;
}

function sampleStroke(png: Uint8Array, box: Box, predicate: (r: number, g: number, b: number) => boolean) {
  const decoded = decodePng(png);
  let count = 0;
  // The Ink fixture is a V: both legs lie outside the central 30% sample.
  // A chromatic red predicate over the inset object bounds excludes the
  // green selection frame while covering the actual native stroke.
  for (let y = Math.round(box.y + 3); y < box.y + box.height - 3; y++)
    for (let x = Math.round(box.x + 3); x < box.x + box.width - 3; x++) {
      if (x < 0 || y < 0 || x >= decoded.width || y >= decoded.height) continue;
      const offset = (y * decoded.width + x) * 4;
      if (decoded.rgba[offset + 3] > 200 && predicate(decoded.rgba[offset],
        decoded.rgba[offset + 1], decoded.rgba[offset + 2])) count++;
    }
  return count;
}

async function startMemberMonitor(page: Page, annotationId: string) {
  await page.evaluate(id => {
    const state = { active: true, frames: [] as Array<{ x: number; y: number;
      transform: string; visible: boolean }> };
    (window as any).__freeTextReleaseMonitor = state;
    const tick = () => {
      if (!state.active) return;
      const node = document.querySelector(`.oo-pdf-object[data-annotation-id="${CSS.escape(id)}"]`);
      const rect = node?.getBoundingClientRect();
      const style = node ? getComputedStyle(node) : null;
      state.frames.push({ x: rect?.x ?? NaN, y: rect?.y ?? NaN,
        transform: style?.transform || '',
        visible: !!node && style?.display !== 'none' && style?.visibility !== 'hidden' });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, annotationId);
}

async function memberFrames(page: Page) {
  return page.evaluate(() => (window as any).__freeTextReleaseMonitor.frames as Array<{
    x: number; y: number; transform: string; visible: boolean }>);
}

for (const reject of [false, true]) {
  test(`imported FreeText bitmap keeps exact one-delta DOM paint through ${reject ? 'typed transaction rejection' : 'held'} mixed commit`,
    async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      const input = testInfo.outputPath('imported-freetext.pdf');
      await fixture(input, 'freetext');
      await openFixture(page, input);
      const member = page.locator('.oo-pdf-object.type-text').first();
      const nativeText = page.locator('.oo-pdf-textbox[data-source-text*="MIXED NATIVE TARGET"]').first();
      await expect(member).toBeVisible();
      await expect(member.locator('canvas.oo-pdf-image-preview')).toBeVisible();
      await nativeText.click();
      await member.click({ modifiers: ['Shift'] });
      const selection = page.locator('.oo-pdf-multi-selection');
      await expect(selection).toBeVisible();
      const oldMember = (await member.boundingBox())!, group = (await selection.boundingBox())!;
      const oldPixels = await page.screenshot({ scale: 'css' });
      const pageBox = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
      const beforeNative = await nativeAnnotations(input);
      const revisionBefore = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
      const move = { x: 150, y: 0 };
      const annotationId = await member.getAttribute('data-annotation-id');
      expect(annotationId).toBeTruthy();
      const start = { x: group.x + group.width * 0.5, y: group.y + group.height * 0.5 };
      await startGates(page);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + move.x, start.y + move.y, { steps: 16 });
      const movedMember = (await member.boundingBox())!;
      const delta = movedMember.x - oldMember.x;
      const activePixels = await page.screenshot({ path: testInfo.outputPath('freetext-active.png'), scale: 'css' });
      const pink = (r: number, g: number, b: number) => r > 190 && g < 130 && b > 80 && b < 210;
      expect(Math.abs(delta - move.x)).toBeLessThan(2);
      expect(sampleColor(activePixels, oldMember, pink), 'old FreeText pink AP ink must vacate P0')
        .toBeLessThan(10);
      expect(sampleColor(activePixels, movedMember, pink), 'FreeText bitmap must paint at P1')
        .toBeGreaterThan(100);
      expect(sampleColor(oldPixels, oldMember, pink)).toBeGreaterThan(100);
      await startMemberMonitor(page, annotationId!);
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => (window as any).__annotationPaintGates.commits.length))
        .toBeGreaterThan(0);
      const heldMember = (await member.boundingBox())!;
      const heldPixels = await page.screenshot({ path: testInfo.outputPath('freetext-held.png'), scale: 'css' });
      expect(Math.abs(heldMember.x - movedMember.x), 'no two-delta optimistic release jump').toBeLessThan(2);
      expect(sampleColor(heldPixels, oldMember, pink)).toBeLessThan(10);
      expect(sampleColor(heldPixels, movedMember, pink)).toBeGreaterThan(100);
      expect(sampleColor(heldPixels, { ...oldMember, x: oldMember.x + 2 * delta }, pink),
        'no second copy at origin + 2d').toBeLessThan(10);
      const commitFrames = await memberFrames(page);
      expect(commitFrames.length).toBeGreaterThan(1);
      for (const frame of commitFrames) {
        expect(Math.abs(frame.x - movedMember.x), 'all release frames show one-delta X').toBeLessThan(2);
        expect(Math.abs(frame.y - movedMember.y), 'all release frames show one-delta Y').toBeLessThan(2);
        expect(frame.visible).toBe(true);
      }
      await releaseCommit(page, reject);
      if (reject) {
        await expect.poll(() => page.evaluate(() =>
          (window as any).__fernworkPdfDebugRuntime?.engine?.lastFailedTransaction?.code),
        { timeout: 20_000 }).toBe('revision-conflict');
        await expect.poll(async () => (await member.boundingBox())!.x, { timeout: 20_000 })
          .toBeLessThan(oldMember.x + 2);
        expect(Math.abs((await member.boundingBox())!.x - oldMember.x)).toBeLessThan(2);
        expect(Math.abs((await member.boundingBox())!.y - oldMember.y)).toBeLessThan(2);
        const rolled = await page.screenshot({ path: testInfo.outputPath('freetext-rejected.png'), scale: 'css' });
        expect(sampleColor(rolled, oldMember, pink)).toBeGreaterThan(100);
        expect(sampleColor(rolled, movedMember, pink)).toBeLessThan(10);
        await releaseTiles(page);
      } else {
        await expect.poll(() => page.evaluate(() => (window as any).__annotationPaintGates.tiles.length))
          .toBeGreaterThan(0);
        const tileHeld = await page.screenshot({ path: testInfo.outputPath('freetext-tile-held.png'), scale: 'css' });
        expect(sampleColor(tileHeld, movedMember, pink)).toBeGreaterThan(100);
        for (const frame of await memberFrames(page)) {
          expect(Math.abs(frame.x - movedMember.x)).toBeLessThan(2);
          expect(Math.abs(frame.y - movedMember.y)).toBeLessThan(2);
        }
        await releaseTiles(page);
        await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
          .toBeGreaterThan(revisionBefore);
        const painted = await page.screenshot({ path: testInfo.outputPath('freetext-painted.png'), scale: 'css' });
        expect(sampleColor(painted, oldMember, pink), 'no old FreeText AP after native paint').toBeLessThan(10);
        expect(sampleColor(painted, movedMember, pink), 'FreeText AP remains at P1 after paint').toBeGreaterThan(100);
        for (const frame of await memberFrames(page)) {
          expect(Math.abs(frame.x - movedMember.x), 'no release-to-native X flash').toBeLessThan(2);
          expect(Math.abs(frame.y - movedMember.y), 'no release-to-native Y flash').toBeLessThan(2);
        }
      }
      await page.evaluate(() => { (window as any).__freeTextReleaseMonitor.active = false; });
      const exported = testInfo.outputPath('freetext-after.pdf');
      await exportPdf(page, exported);
      const afterNative = await nativeAnnotations(exported);
      expect(beforeNative).toHaveLength(1);
      expect(afterNative).toHaveLength(1);
      const nativeDx = afterNative[0].rect[0] - beforeNative[0].rect[0];
      const zoom = pageBox.width / 612;
      expect(Math.abs(nativeDx * zoom - (reject ? 0 : delta))).toBeLessThan(2);
      writeFileSync(testInfo.outputPath('freetext-native.json'), JSON.stringify({
        beforeNative, afterNative, oldMember, movedMember, heldMember, delta, nativeDx, reject,
      }, null, 2));
    });
}

async function createCanvasAnnotations(page: Page) {
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Rect');
  await page.locator('.oo-pdf-contextbar.tool-rect').getByLabel('Fill color').fill('#1a4de6');
  const rectRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.mouse.move(box.x + 85, box.y + 225);
  await page.mouse.down();
  await page.mouse.move(box.x + 155, box.y + 295, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-object.type-rect.is-live-committed')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBeGreaterThan(rectRevision);
  await expect(surface).toHaveAttribute('data-shown-revision',
    String(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))));
  await selectPdfTool(page, 'Draw');
  await page.locator('.oo-pdf-contextbar.tool-draw').getByLabel('Color', { exact: true }).fill('#e32719');
  const inkRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.mouse.move(box.x + 245, box.y + 220);
  await page.mouse.down();
  await page.mouse.move(box.x + 290, box.y + 280, { steps: 5 });
  await page.mouse.move(box.x + 335, box.y + 230, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-object.type-draw')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-object.type-draw.is-live-committed')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBeGreaterThan(inkRevision);
  await expect(surface).toHaveAttribute('data-shown-revision',
    String(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))));
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

for (const created of [false, true]) test(`${created ? 'created' : 'imported'} canvas-owned Square and Ink multi-move shows both at the pointer and nothing at the old place, until and after native paint`,
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const input = testInfo.outputPath('imported-canvas-annotations.pdf');
    await fixture(input, created ? 'plain' : 'canvas');
    await openFixture(page, input);
    if (created) await createCanvasAnnotations(page);
    const beforePdf = created ? testInfo.outputPath('created-canvas-before.pdf') : input;
    if (created) await exportPdf(page, beforePdf);
    const rect = page.locator('.oo-pdf-object.type-rect').first();
    const ink = page.locator('.oo-pdf-object.type-draw').first();
    await expect(rect).toBeVisible();
    await expect(ink).toBeVisible();
    await rect.click();
    await ink.click({ modifiers: ['Shift'] });
    const selection = page.locator('.oo-pdf-multi-selection');
    await expect(selection).toBeVisible();
    const group = (await selection.boundingBox())!;
    const canvas = page.locator('canvas.oo-pdf-page-canvas').first();
    await expect(canvas).toBeVisible();
    const oldCanvas = await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
    const oldRect = (await rect.boundingBox())!, oldInk = (await ink.boundingBox())!;
    const beforePixels = await page.screenshot({ scale: 'css' });
    const blue = (r: number, g: number, b: number) => b > r + 55 && b > g + 35;
    const red = (r: number, g: number, b: number) => r > g + 55 && r > b + 55;
    expect(sampleColor(beforePixels, oldRect, blue), 'P0 Square visible blue ink').toBeGreaterThan(100);
    expect(sampleStroke(beforePixels, oldInk, red), 'P0 Ink visible red ink').toBeGreaterThan(10);
    const start = { x: group.x + group.width / 2, y: group.y + group.height / 2 };
    const move = { x: 90, y: -25 };
    await startGates(page);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + move.x, start.y + move.y, { steps: 16 });
    const movedGroup = (await selection.boundingBox())!;
    expect(Math.abs(movedGroup.x - group.x)).toBeGreaterThan(20);
    const delta = { x: movedGroup.x - group.x, y: movedGroup.y - group.y };
    const targetRect = { ...oldRect, x: oldRect.x + delta.x, y: oldRect.y + delta.y };
    const targetInk = { ...oldInk, x: oldInk.x + delta.x, y: oldInk.y + delta.y };
    // The page's own picture stays as it is; the page without the two shapes lies over it, the shapes move above that.
    expect(await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL()), 'the canvas is not redrawn while moving').toBe(oldCanvas);
    for (const item of [rect, ink]) expect(await item.getAttribute('data-interaction-draft')).toBe('active');
    const onlyAtTarget = (pixels: Buffer, when: string) => {
      expect(sampleColor(pixels, oldRect, blue), `${when}: no Square left at its old place`).toBeLessThan(10);
      expect(sampleStroke(pixels, oldInk, red), `${when}: no Ink left at its old place`).toBeLessThan(10);
      expect(sampleColor(pixels, targetRect, blue), `${when}: the Square at its new place`).toBeGreaterThan(100);
      expect(sampleStroke(pixels, targetInk, red), `${when}: the Ink at its new place`).toBeGreaterThan(10);
    };
    await expect.poll(async () => sampleColor(await page.screenshot({ scale: 'css' }), oldRect, blue), { message: 'the page is drawn without the shapes' }).toBeLessThan(10);
    onlyAtTarget(await page.screenshot({ path: testInfo.outputPath('canvas-annotations-active.png'), scale: 'css' }), 'while moving');
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as any).__annotationPaintGates.commits.length))
      .toBeGreaterThan(0);
    const outline = page.locator('.oo-pdf-release-outline[data-preview-kind="outline"] '
      + '.oo-pdf-release-outline-frame');
    await expect(outline).toBeVisible();
    expect(await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())).toBe(oldCanvas);
    onlyAtTarget(await page.screenshot({ path: testInfo.outputPath('canvas-annotations-held.png'), scale: 'css' }), 'let go, commit on its way');
    await releaseCommit(page);
    await expect.poll(() => page.evaluate(() => (window as any).__annotationPaintGates.tiles.length))
      .toBeGreaterThan(0);
    await expect(outline).toBeVisible();
    expect(await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())).toBe(oldCanvas);
    onlyAtTarget(await page.screenshot({ scale: 'css' }), 'committed, page not painted yet');
    await releaseTiles(page);
    await expect(outline).toHaveCount(0);
    const afterPixels = await page.screenshot({ path: testInfo.outputPath('canvas-annotations-painted.png'), scale: 'css' });
    expect(sampleColor(afterPixels, oldRect, blue), 'old Square ink must be gone after paint').toBeLessThan(10);
    expect(sampleStroke(afterPixels, oldInk, red), 'old Ink ink must be gone after paint').toBeLessThan(10);
    expect(sampleColor(afterPixels, targetRect, blue), 'Square ink must paint at P1').toBeGreaterThan(100);
    expect(sampleStroke(afterPixels, targetInk, red), 'Ink ink must paint at P1').toBeGreaterThan(10);
    expect(sampleColor(afterPixels, { ...oldRect, x: oldRect.x + 2 * delta.x,
      y: oldRect.y + 2 * delta.y }, blue), 'no double-offset Square ink').toBeLessThan(10);
    expect(sampleStroke(afterPixels, { ...oldInk, x: oldInk.x + 2 * delta.x,
      y: oldInk.y + 2 * delta.y }, red), 'no double-offset Ink ink').toBeLessThan(10);
    const exported = testInfo.outputPath('canvas-annotations-after.pdf');
    await exportPdf(page, exported);
    const before = await nativeAnnotations(beforePdf), after = await nativeAnnotations(exported);
    expect(before.map(annotation => annotation.subtype)).toEqual(['Square', 'Ink']);
    expect(after.map(annotation => annotation.subtype)).toEqual(['Square', 'Ink']);
    const zoom = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width / 612;
    for (let index = 0; index < 2; index++) {
      expect(Math.abs((after[index].rect[0] - before[index].rect[0]) * zoom
        - (movedGroup.x - group.x))).toBeLessThan(2);
      expect(Math.abs((after[index].rect[1] - before[index].rect[1]) * zoom
        + (movedGroup.y - group.y))).toBeLessThan(2);
    }
    writeFileSync(testInfo.outputPath('canvas-annotation-native.json'), JSON.stringify({
      before, after, group, movedGroup, oldRect, oldInk,
    }, null, 2));
  });
