import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { decodePng } from '../helpers/drag-composition-pixels';

type Box = { x: number; y: number; width: number; height: number };

async function basePdf(filename: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 480]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('MULTI ANNOTATION', { x: 70, y: 365, size: 22, font });
  page.drawRectangle({ x: 30, y: 35, width: 540, height: 20,
    color: rgb(0.26, 0.55, 0.36) });
  writeFileSync(filename, await pdf.save({ useObjectStreams: false }));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function createComment(page: Page, point: { x: number; y: number }, content: string) {
  await selectPdfTool(page, 'Comment');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = (await surface.boundingBox())!;
  const before = await revision(page);
  await page.mouse.click(box.x + point.x, box.y + point.y);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible();
  await textarea.fill(content);
  await textarea.blur();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(before + 2);
  // Minimize each fresh popover before placing the next marker; otherwise a
  // later textarea can cover the earlier popover's close button and the page.
  await page.getByRole('button', { name: 'Minimize comment' }).last().click({ timeout: 5_000 });
  await selectAllObjects(page);
}

async function exportPdf(page: Page, filename: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(filename);
}

async function nativeContent(filename: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(filename)),
    useWorker: false, isEvalSupported: false,
    standardFontDataUrl: path.resolve('tools/vendor/pdf-runtime/standard_fonts').replaceAll('\\', '/') + '/',
  }).promise;
  try {
    const page = await pdf.getPage(1);
    const rects = (await page.getAnnotations({ intent: 'display' }))
      .filter((annotation: any) => String(annotation.subtype).toLowerCase() === 'text')
      .map((annotation: any) => ({ id: annotation.id, rect: annotation.rect as number[] }))
      .sort((a: any, b: any) => a.rect[0] - b.rect[0]);
    const text = (await page.getTextContent()).items
      .find((item: any) => String(item.str || '').includes('MULTI ANNOTATION')) as any;
    return { rects, text: text?.transform?.slice(4, 6) as number[] | undefined };
  } finally { await pdf.destroy(); }
}

async function installGates(page: Page) {
  await page.evaluate(() => {
    const baseline = Number((window as any).__fernworkPdfSession?.revision || 0);
    const state = { commits: [] as Array<() => void>, tiles: [] as Array<() => void> };
    (window as any).__multiAnnotationGates = state;
    (window as any).__fernworkPdfDragCommitGate = () => new Promise<void>(resolve => state.commits.push(resolve));
    (window as any).__fernworkPdfTileGate = (info: { revision: number }) => {
      if (info.revision <= baseline) return;
      return new Promise<void>(resolve => state.tiles.push(resolve));
    };
  });
}

async function releaseCommitGate(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__multiAnnotationGates;
    for (const resolve of state.commits) resolve();
    (window as any).__fernworkPdfDragCommitGate = undefined;
  });
}

async function releaseTileGates(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__multiAnnotationGates;
    for (const resolve of state.tiles) resolve();
    (window as any).__fernworkPdfTileGate = undefined;
  });
}

async function installDependentGates(page: Page) {
  const baseline = await revision(page);
  await page.evaluate(baselineRevision => {
    const state = { commits: [] as Array<{ resolve: () => void; reject: (error: Error) => void }>,
      tiles: [] as Array<() => void> };
    (window as any).__dependentGates = state;
    (window as any).__fernworkPdfDragCommitGate = () => new Promise<void>((resolve, reject) =>
      state.commits.push({ resolve, reject }));
    (window as any).__fernworkPdfTileGate = (info: { revision: number }) => {
      if (info.revision <= baselineRevision) return;
      return new Promise<void>(resolve => state.tiles.push(resolve));
    };
  }, baseline);
  return baseline;
}

async function dependentCommitCount(page: Page) {
  return page.evaluate(() => (window as any).__dependentGates.commits.length as number);
}

async function settleTwoFrames(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function settledCommentGeometry(page: Page) {
  return page.evaluate(async () => {
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const sheet = document.querySelector('.oo-pdf-page-surface');
    const members = [...document.querySelectorAll('.oo-pdf-object.type-comment')];
    if (!sheet || members.length !== 2) throw new Error('Expected mounted page and two Comments');
    const sample = () => ({ page: sheet.getBoundingClientRect().toJSON(),
      members: members.map(node => node.getBoundingClientRect().toJSON()) });
    let previous = sample(), stable = 0;
    for (let index = 0; index < 90; index++) {
      await frame();
      const next = sample();
      const values = [next.page, ...next.members];
      const oldValues = [previous.page, ...previous.members];
      const shift = Math.max(...values.flatMap((box, position) =>
        ['x', 'y', 'width', 'height'].map(key => Math.abs((box as any)[key] - (oldValues[position] as any)[key]))));
      stable = shift < 0.02 ? stable + 1 : 0;
      if (stable >= 3) return next;
      previous = next;
    }
    throw new Error('Page/Comment geometry did not settle after wheel zoom');
  });
}

async function pageZoom(page: Page) {
  return page.evaluate(() => Number((document.querySelector('.oo-pdf-page-surface') as any)?.pdfPageZoom));
}

async function waitPageZoomSettled(page: Page, greaterThan: number) {
  await expect.poll(() => pageZoom(page), { timeout: 12_000 }).toBeGreaterThan(greaterThan + 0.01);
  await expect.poll(() => page.locator('.oo-pdf-page-stack').first()
    .getAttribute('data-zoom-interaction'), { timeout: 12_000 }).toBeNull();
  await settleTwoFrames(page);
}

async function startZoomCancelMonitor(page: Page) {
  await page.evaluate(() => {
    const state = { active: true, start: 0, frames: [] as Array<{
      page: DOMRect; members: DOMRect[]; group: DOMRect | null; zoom: number; transient: boolean;
      failed: boolean; activeDrafts: number }> };
    (window as any).__zoomCancelMonitor = state;
    const tick = () => {
      if (!state.active) return;
      const surface = document.querySelector('.oo-pdf-page-surface') as any;
      const stack = document.querySelector('.oo-pdf-page-stack');
      const members = [...document.querySelectorAll('.oo-pdf-object.type-comment')];
      const group = document.querySelector('.oo-pdf-multi-selection');
      if (surface && members.length === 2) state.frames.push({
        page: surface.getBoundingClientRect().toJSON(),
        members: members.map(node => node.getBoundingClientRect().toJSON()),
        group: group?.getBoundingClientRect().toJSON() || null,
        zoom: Number(surface.pdfPageZoom),
        transient: !!stack?.hasAttribute('data-zoom-interaction'),
        failed: (window as any).__fernworkPdfDebugRuntime?.engine?.lastFailedTransaction?.code
          === 'revision-conflict',
        activeDrafts: (window as any).__fernworkInteractionDraftMetrics?.().activeDrafts ?? -1,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function safeWheelPoint(page: Page) {
  return page.evaluate(() => {
    const viewport = document.querySelector('.oo-pdf-viewport');
    const rect = viewport?.getBoundingClientRect();
    if (!viewport || !rect) throw new Error('PDF viewport missing for wheel zoom');
    for (const yFraction of [0.75, 0.55, 0.35, 0.2])
      for (const xFraction of [0.35, 0.5, 0.2, 0.7]) {
        const x = rect.left + rect.width * xFraction;
        const y = rect.top + rect.height * yFraction;
        const top = document.elementFromPoint(x, y);
        if (top?.closest('.oo-pdf-viewport') && !top.closest(
          '.oo-pdf-comment-popover,.oo-pdf-inspector,.oo-pdf-selection-actions,button,textarea,input'))
          return { x, y, hit: top.tagName + '.' + String(top.className) };
      }
    throw new Error('No unobstructed real wheel hit inside PDF viewport');
  });
}

async function rejectDependentA(page: Page) {
  await page.evaluate(async () => {
    const orchestratorUrl = '/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
    const protocolUrl = '/packages/pdf-editor/src/pdf-editor/engine/protocol.js';
    const [{ PdfEngineError }, { EngineErrorCode }] = await Promise.all([
      import(orchestratorUrl), import(protocolUrl),
    ]);
    const monitor = (window as any).__zoomCancelMonitor;
    if (monitor) monitor.start = monitor.frames.length;
    (window as any).__dependentGates.commits[0].reject(new PdfEngineError(
      EngineErrorCode.REVISION_CONFLICT, 'test rejected dependent predecessor'));
  });
  await expect.poll(() => page.evaluate(() =>
    (window as any).__fernworkPdfDebugRuntime?.engine?.lastFailedTransaction?.code),
  { timeout: 20_000 }).toBe('revision-conflict');
  await settleTwoFrames(page);
}

async function resolveDependentCommit(page: Page, index: number) {
  await page.evaluate(index => (window as any).__dependentGates.commits[index].resolve(), index);
}

async function stopDependentGates(page: Page) {
  await page.evaluate(() => {
    for (const resolve of (window as any).__dependentGates.tiles) resolve();
    (window as any).__fernworkPdfTileGate = undefined;
    (window as any).__fernworkPdfDragCommitGate = undefined;
  });
}

async function dragComment(page: Page, comment: import('@playwright/test').Locator,
  delta: { x: number; y: number }, release: boolean) {
  const box = (await comment.boundingBox())!;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const owner = await page.evaluate(point => document.elementFromPoint(point.x, point.y)
    ?.closest('.oo-pdf-object.type-comment')?.getAttribute('data-annotation-id') || null, start);
  expect(owner, 'single Comment gesture uses its real visible marker').toBe(
    await comment.getAttribute('data-annotation-id'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + delta.x, start.y + delta.y, { steps: 12 });
  if (release) await page.mouse.up();
  return start;
}

async function dragText(page: Page, text: import('@playwright/test').Locator,
  delta: { x: number; y: number }, release: boolean) {
  const box = (await text.boundingBox())!;
  const start = { x: box.x + Math.min(30, box.width * 0.25), y: box.y + box.height / 2 };
  const owner = await page.evaluate(point => document.elementFromPoint(point.x, point.y)
    ?.closest('.oo-pdf-textbox')?.getAttribute('data-source-id') || null, start);
  expect(owner, 'native text gesture uses a real glyph hit').toBe(await text.getAttribute('data-source-id'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + delta.x, start.y + delta.y, { steps: 12 });
  if (release) await page.mouse.up();
  return start;
}

async function dragGroupActive(page: Page, selection: import('@playwright/test').Locator,
  delta: { x: number; y: number }) {
  const start = await realGroupDragStart(page, selection, delta.x);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + delta.x, start.y + delta.y, { steps: 12 });
  return start;
}

async function startReleaseMonitor(page: Page, ids: string[]) {
  await page.evaluate(ids => {
    const state = { frames: [] as Array<{ members: Array<{ id: string; x: number; y: number;
      transform: string; visible: boolean }>; outline: boolean }>, active: true };
    (window as any).__multiAnnotationReleaseMonitor = state;
    const tick = () => {
      if (!state.active) return;
      state.frames.push({ members: ids.map(id => {
        const node = document.querySelector(`.oo-pdf-object[data-annotation-id="${CSS.escape(id)}"]`);
        const rect = node?.getBoundingClientRect();
        const style = node ? getComputedStyle(node) : null;
        return { id, x: rect?.x ?? NaN, y: rect?.y ?? NaN,
          transform: style?.transform || '',
          visible: !!node && style?.display !== 'none' && style?.visibility !== 'hidden' };
      }), outline: !!document.querySelector('.oo-pdf-release-outline[data-preview-kind="outline"]') });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ids);
}

async function monitorFrames(page: Page) {
  return page.evaluate(() => (window as any).__multiAnnotationReleaseMonitor.frames as Array<{
    members: Array<{ id: string; x: number; y: number; transform: string; visible: boolean }>;
    outline: boolean }>);
}

function boxDelta(before: Box, after: Box) {
  return { x: after.x - before.x, y: after.y - before.y };
}

async function realGroupDragStart(page: Page, selection: import('@playwright/test').Locator,
  desiredDx: number) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const box = (await selection.boundingBox())!;
    const result = await page.evaluate(({ box, desiredDx }) => {
      const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
      const inspector = document.querySelector('.oo-pdf-inspector')?.getBoundingClientRect();
      const candidates: Array<{ x: number; y: number; owner: string }> = [];
      for (const yf of [0.5, 0.2, 0.8, 0.05, 0.95]) for (const xf of [0.5, 0.2, 0.8, 0.05, 0.95]) {
        const x = box.x + box.width * xf, y = box.y + box.height * yf;
        if (!viewport || x < viewport.left + 15 || x + desiredDx > viewport.right - 15
            || y < viewport.top + 15 || y > viewport.bottom - 40
            || (inspector && x + desiredDx >= inspector.left - 15)) continue;
        const top = document.elementFromPoint(x, y);
        if (!top || top.closest('.oo-pdf-comment-popover,.oo-pdf-inspector,.oo-pdf-selection-actions,.oo-pdf-resize,button,textarea,input')) continue;
        const owner = top.closest('.oo-pdf-multi-selection') ? 'group'
          : top.closest('.oo-pdf-object.is-selected') ? 'selected-member' : '';
        if (owner) candidates.push({ x, y, owner });
      }
      return { candidates, group: box, viewport: viewport?.toJSON(), inspector: inspector?.toJSON(),
        scrollLeft: (document.querySelector('.oo-pdf-viewport') as HTMLElement | null)?.scrollLeft };
    }, { box, desiredDx });
    if (result.candidates.length) return result.candidates[0];
    if (attempt === 0) {
      await page.locator('.oo-pdf-viewport').evaluate((node, box) => {
        const viewport = node as HTMLElement;
        const inspector = document.querySelector('.oo-pdf-inspector')?.getBoundingClientRect();
        const right = inspector?.left ?? viewport.getBoundingClientRect().right;
        viewport.scrollLeft += Math.max(80, Math.ceil(box.x + box.width - right + 100));
      }, box);
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    } else throw new Error(`No real drag hit on selected group: ${JSON.stringify(result)}`);
  }
  throw new Error('No hit-tested multi-selection start');
}

function patchDifference(before: Uint8Array, after: Uint8Array, box: Box) {
  const first = decodePng(before), second = decodePng(after);
  expect(second.width).toBe(first.width);
  expect(second.height).toBe(first.height);
  const cx = Math.round(box.x + box.width / 2), cy = Math.round(box.y + box.height / 2);
  let changed = 0, colored = 0;
  // Interior pixels exclude the selected wrapper's border and handles.
  for (let y = cy - 5; y <= cy + 5; y++) for (let x = cx - 5; x <= cx + 5; x++) {
    if (x < 0 || y < 0 || x >= first.width || y >= first.height) continue;
    const offset = (y * first.width + x) * 4;
    const change = Math.max(...[0, 1, 2].map(channel =>
      Math.abs(first.rgba[offset + channel] - second.rgba[offset + channel])));
    if (change > 35) changed++;
    if (Math.min(...[0, 1, 2].map(channel => second.rgba[offset + channel])) < 180) colored++;
  }
  return { changed, colored };
}

function commentInk(png: Uint8Array, box: Box) {
  const image = decodePng(png);
  const cx = Math.round(box.x + box.width / 2), cy = Math.round(box.y + box.height / 2);
  let yellow = 0;
  for (let y = cy - 5; y <= cy + 5; y++) for (let x = cx - 5; x <= cx + 5; x++) {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
    const offset = (y * image.width + x) * 4;
    const [r, g, b, a] = image.rgba.subarray(offset, offset + 4);
    if (a > 200 && r > 190 && g > 140 && b < 110) yellow++;
  }
  return yellow;
}

for (const selectionKind of ['annotation-only', 'mixed-native-and-annotation'] as const) {
  test(`${selectionKind} multiselection moves annotation ink live and holds release without a source flash`,
    async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => {
        (window as any).__fernworkPdfDebug = true;
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      });
      const input = testInfo.outputPath('multi-annotation-p0.pdf');
      await basePdf(input);
      await openPdfTools(page, 'document');
      await uploadPdf(page, input);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
      await selectAllObjects(page);
      // Keep the selected popovers far enough apart that neither covers the
      // other marker's ink or intercepts the real group pointer gesture.
      await createComment(page, { x: 170, y: selectionKind === 'annotation-only' ? 100 : 230 },
        'FIRST LIVE COMMENT');
      if (selectionKind === 'annotation-only')
        await createComment(page, { x: 300, y: 330 }, 'SECOND LIVE COMMENT');
      const beforePdf = testInfo.outputPath('multi-annotation-before.pdf');
      await exportPdf(page, beforePdf);
      const beforeNative = await nativeContent(beforePdf);
      const annotations = page.locator('.oo-pdf-object.type-comment');
      await expect(annotations).toHaveCount(selectionKind === 'annotation-only' ? 2 : 1);
      await page.keyboard.press('Escape');
      if (selectionKind === 'annotation-only') {
        await annotations.first().click();
        await annotations.nth(1).click({ modifiers: ['Shift'] });
      } else {
        const text = page.locator('.oo-pdf-textbox[data-source-text*="MULTI ANNOTATION"]').first();
        await text.click();
        await annotations.first().click({ modifiers: ['Shift'] });
      }
      const selection = page.locator('.oo-pdf-multi-selection');
      await expect(selection).toBeVisible();
      await expect(annotations.first()).toHaveClass(/is-selected/);
      // Keep the selected comments selected. Minimizing their popovers clears
      // the selection, so choose an actual pointer-reachable point on the
      // group/member outside popovers and the Properties inspector.
      await selection.scrollIntoViewIfNeeded({ timeout: 5_000 });
      const start = await realGroupDragStart(page, selection, 70);
      const sourceBoxes: Box[] = [];
      for (let i = 0; i < await annotations.count(); i++) sourceBoxes.push((await annotations.nth(i).boundingBox())!);
      const groupBefore = (await selection.boundingBox())!;
      const surface = page.locator('.oo-pdf-page-surface').first();
      const pageBox = (await surface.boundingBox())!;
      const beforePixels = await page.screenshot({ scale: 'css' });
      for (let i = 0; i < sourceBoxes.length; i++)
        expect(commentInk(beforePixels, sourceBoxes[i]),
          `annotation ${i} marker ink must be visible before dragging`).toBeGreaterThan(10);
      const annotationIds: string[] = [];
      for (let i = 0; i < await annotations.count(); i++) {
        const id = await annotations.nth(i).getAttribute('data-annotation-id');
        expect(id).toBeTruthy();
        annotationIds.push(id!);
      }
      const beforeMoveRevision = await revision(page);
      const intended = { x: 70, y: -22 };
      await installGates(page);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + intended.x, start.y + intended.y, { steps: 16 });
      const groupDuring = (await selection.boundingBox())!;
      const memberDuring: Box[] = [];
      for (let i = 0; i < await annotations.count(); i++) memberDuring.push((await annotations.nth(i).boundingBox())!);
      const screenshot = testInfo.outputPath(`${selectionKind}-active-drag.png`);
      const activePixels = await page.screenshot({ path: screenshot, scale: 'css' });
      const ink = sourceBoxes.map((oldBox, i) => ({
        source: patchDifference(beforePixels, activePixels, oldBox),
        target: patchDifference(beforePixels, activePixels, memberDuring[i]),
        sourceIcon: commentInk(activePixels, oldBox),
        targetIcon: commentInk(activePixels, memberDuring[i]),
      }));
      const liveReport = { selectionKind, sourceBoxes, memberDuring,
        groupBefore, groupDuring, start, intended, pageBox, ink,
        memberPaint: await annotations.first().evaluate(node => {
          const style = getComputedStyle(node);
          return { border: style.borderTop, opacity: style.opacity,
            visibility: style.visibility, children: node.children.length,
            inner: node.innerHTML.slice(0, 500) };
        }) };
      writeFileSync(testInfo.outputPath(`${selectionKind}-active-drag.json`), JSON.stringify(liveReport, null, 2));
      const groupDelta = boxDelta(groupBefore, groupDuring);
      expect(Math.abs(groupDelta.x)).toBeGreaterThan(20);
      for (let i = 0; i < sourceBoxes.length; i++) {
        const memberDelta = boxDelta(sourceBoxes[i], memberDuring[i]);
        expect(Math.abs(memberDelta.x - groupDelta.x),
          `annotation ${i} painted DOM must track group X during pointermove`).toBeLessThan(2);
        expect(Math.abs(memberDelta.y - groupDelta.y),
          `annotation ${i} painted DOM must track group Y during pointermove`).toBeLessThan(2);
        expect(ink[i].sourceIcon,
          `annotation ${i} source icon ink must vacate P0 during active move`).toBeLessThan(2);
        expect(ink[i].target.changed,
          `annotation ${i} icon ink must appear at P1, away from selection chrome`).toBeGreaterThan(10);
        expect(ink[i].targetIcon,
          `annotation ${i} target interior must contain painted icon pixels`).toBeGreaterThan(10);
      }
      await startReleaseMonitor(page, annotationIds);
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => (window as any).__multiAnnotationGates.commits.length),
        { timeout: 20_000 }).toBeGreaterThan(0);
      const heldOutline = page.locator('.oo-pdf-release-outline[data-preview-kind="outline"] '
        + '.oo-pdf-release-outline-frame');
      await expect(heldOutline, 'unsafe annotation AP may retain P0 ink with an honest P1 outline')
        .toBeVisible();
      const heldPixels = await page.screenshot({ path: testInfo.outputPath(`${selectionKind}-held-release.png`),
        scale: 'css' });
      for (let i = 0; i < sourceBoxes.length; i++) {
        expect(commentInk(heldPixels, sourceBoxes[i]),
          `annotation ${i} must not flash at P0 during commit gate`).toBeLessThan(2);
        expect(commentInk(heldPixels, memberDuring[i]),
          `annotation ${i} must paint P1 ink during commit gate`).toBeGreaterThan(10);
      }
      const commitHeldFrames = await monitorFrames(page);
      expect(commitHeldFrames.length).toBeGreaterThan(1);
      for (const frame of commitHeldFrames) for (let i = 0; i < frame.members.length; i++) {
        const expected = memberDuring[i];
        expect(Math.abs(frame.members[i].x - expected.x),
          `annotation ${i} must stay at one-delta X through release, never origin or 2d`).toBeLessThan(2);
        expect(Math.abs(frame.members[i].y - expected.y),
          `annotation ${i} must stay at one-delta Y through release, never origin or 2d`).toBeLessThan(2);
      }
      await releaseCommitGate(page);
      await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(beforeMoveRevision);
      await expect.poll(() => page.evaluate(() => (window as any).__multiAnnotationGates.tiles.length),
        { timeout: 20_000 }).toBeGreaterThan(0);
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const tileHeldFrames = await monitorFrames(page);
      writeFileSync(testInfo.outputPath(`${selectionKind}-release-frames.json`), JSON.stringify({
        commitHeldFrames, tileHeldFrames,
      }, null, 2));
      for (const frame of tileHeldFrames) for (let i = 0; i < frame.members.length; i++) {
        const expected = memberDuring[i];
        expect(Math.abs(frame.members[i].x - expected.x)).toBeLessThan(2);
        expect(Math.abs(frame.members[i].y - expected.y)).toBeLessThan(2);
      }
      await releaseTileGates(page);
      await expect(heldOutline).toHaveCount(0, { timeout: 30_000 });
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const settledPixels = await page.screenshot({
        path: testInfo.outputPath(`${selectionKind}-settled.png`), scale: 'css',
      });
      for (let i = 0; i < sourceBoxes.length; i++) {
        expect(commentInk(settledPixels, sourceBoxes[i]),
          `annotation ${i} old P0 marker absent after hold dismissal`).toBeLessThan(2);
        expect(commentInk(settledPixels, memberDuring[i]),
          `annotation ${i} P1 marker remains after native paint`).toBeGreaterThan(10);
      }
      const settledFrames = await monitorFrames(page);
      writeFileSync(testInfo.outputPath(`${selectionKind}-settled-frames.json`),
        JSON.stringify({ committedRevision: await revision(page), settledFrames }, null, 2));
      for (const frame of settledFrames) for (let i = 0; i < frame.members.length; i++) {
        expect(frame.members[i].visible, `annotation ${i} remains visibly mounted`).toBe(true);
        expect(Math.abs(frame.members[i].x - memberDuring[i].x),
          `annotation ${i} never flashes to old or double-offset X`).toBeLessThan(2);
        expect(Math.abs(frame.members[i].y - memberDuring[i].y),
          `annotation ${i} never flashes to old or double-offset Y`).toBeLessThan(2);
      }
      await page.evaluate(() => { (window as any).__multiAnnotationReleaseMonitor.active = false; });
      const afterPdf = testInfo.outputPath('multi-annotation-committed.pdf');
      await exportPdf(page, afterPdf);
      const afterNative = await nativeContent(afterPdf);
      const exportReport = { beforeNative, afterNative, groupDelta, zoom: pageBox.width / 600,
        beforeMoveRevision, committedRevision: await revision(page),
        transactionLog: await page.evaluate(() => (window as any).__fernworkPdfSession?.transactionLog || []) };
      writeFileSync(testInfo.outputPath(`${selectionKind}-native-export.json`),
        JSON.stringify(exportReport, null, 2));
      expect(afterNative.rects).toHaveLength(beforeNative.rects.length);
      const zoom = pageBox.width / 600;
      for (let i = 0; i < beforeNative.rects.length; i++) {
        const oldRect = beforeNative.rects[i].rect;
        const newRect = afterNative.rects[i].rect;
        expect(Math.abs((newRect[0] - oldRect[0]) * zoom - groupDelta.x),
          `annotation ${i} exported X matches visible group drag`).toBeLessThan(2);
        // The upper left corner: PDFium saves a note's icon at 20 or 22 pt from there (comment-icon-saved-at-changing-size).
        expect(Math.abs((newRect[3] - oldRect[3]) * zoom + groupDelta.y),
          `annotation ${i} exported Y matches visible group drag`).toBeLessThan(2);
      }
      if (selectionKind === 'mixed-native-and-annotation') {
        expect(beforeNative.text && afterNative.text).toBeTruthy();
        expect(Math.abs((afterNative.text![0] - beforeNative.text![0]) * zoom - groupDelta.x),
          'exported native text must follow the mixed group X').toBeLessThan(2);
        expect(Math.abs((afterNative.text![1] - beforeNative.text![1]) * zoom + groupDelta.y),
          'exported native text must follow the mixed group Y').toBeLessThan(2);
      }
    });
}

async function setupDependentComments(page: Page, input: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('oo-pdf-wheel-mode', 'zoom');
  });
  await basePdf(input);
  await openPdfTools(page, 'document');
  await uploadPdf(page, input);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  await createComment(page, { x: 170, y: 100 }, 'DEPENDENT FIRST');
  await createComment(page, { x: 300, y: 330 }, 'DEPENDENT SECOND');
  const comments = page.locator('.oo-pdf-object.type-comment');
  await expect(comments).toHaveCount(2);
  await page.keyboard.press('Escape');
  await comments.first().click();
  return comments;
}

for (const mode of ['reject', 'reject-after-zoom', 'reject-after-zoom-early', 'accept'] as const) {
  test(`S2 single Comment predecessor and active multi successor: ${mode}`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const input = testInfo.outputPath('dependent-comments-p0.pdf');
    const comments = await setupDependentComments(page, input);
    const beforePath = testInfo.outputPath('dependent-comments-before.pdf');
    await exportPdf(page, beforePath);
    const before = await nativeContent(beforePath);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const oldPageBox = (await surface.boundingBox())!;
    const originalBoxes = [(await comments.first().boundingBox())!, (await comments.nth(1).boundingBox())!];
    const baseline = await installDependentGates(page);
    const a = { x: 70, y: -22 }, b = { x: 35, y: 14 };
    await dragComment(page, comments.first(), a, true);
    await expect.poll(() => dependentCommitCount(page)).toBe(1);
    await expect.poll(async () => (await comments.first().boundingBox())!.x)
      .toBeGreaterThan(originalBoxes[0].x + 60);
    if (mode.startsWith('reject-after-zoom')) {
      const viewport = page.locator('.oo-pdf-viewport');
      const beforeZoom = await pageZoom(page);
      const rect = (await viewport.boundingBox())!;
      await page.mouse.move(rect.x + rect.width * 0.4, rect.y + rect.height * 0.5);
      await page.mouse.wheel(0, -180);
      await waitPageZoomSettled(page, beforeZoom);
    }
    await comments.nth(1).click({ modifiers: ['Shift'] });
    const selection = page.locator('.oo-pdf-multi-selection');
    await expect(selection).toBeVisible();
    const groupBeforeB = (await selection.boundingBox())!;
    const bStart = await dragGroupActive(page, selection, b);
    const active = (await selection.boundingBox())!;
    expect(Math.abs(active.x - originalBoxes[0].x)).toBeGreaterThan(40);
    if (mode.startsWith('reject-after-zoom')) {
      const zoomBeforeSecond = await pageZoom(page);
      const wheelPoint = await safeWheelPoint(page);
      await page.mouse.move(wheelPoint.x, wheelPoint.y, { steps: 4 });
      expect(await page.evaluate(point => document.elementFromPoint(point.x, point.y)
        ?.closest('.oo-pdf-viewport') != null, wheelPoint)).toBe(true);
      await page.mouse.wheel(0, -180);
      if (mode === 'reject-after-zoom') await waitPageZoomSettled(page, zoomBeforeSecond);
      else await expect.poll(() => page.locator('.oo-pdf-page-stack').first()
        .getAttribute('data-zoom-interaction')).toBe('active');
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts),
        'B remains an active dependent drag after the second wheel').toBeGreaterThan(0);
      await startZoomCancelMonitor(page);
    }
    if (mode === 'accept') {
      await resolveDependentCommit(page, 0);
      await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(baseline + 1);
      await settleTwoFrames(page);
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts))
        .toBeGreaterThan(0);
      await page.mouse.move(bStart.x + b.x + 5, bStart.y + b.y + 3, { steps: 4 });
      const finalPreview = (await selection.boundingBox())!;
      const pointer = { x: bStart.x + b.x + 5, y: bStart.y + b.y + 3 };
      expect(Math.abs(finalPreview.x + (bStart.x - groupBeforeB.x) - pointer.x),
        'accepted predecessor preserves B pointer X anchor').toBeLessThan(2);
      expect(Math.abs(finalPreview.y + (bStart.y - groupBeforeB.y) - pointer.y),
        'accepted predecessor preserves B pointer Y anchor').toBeLessThan(2);
      await page.mouse.up();
      await expect.poll(() => dependentCommitCount(page)).toBe(2);
      const releasePreview = (await selection.boundingBox())!;
      expect(Math.abs(releasePreview.x - finalPreview.x),
        'B visible X does not jump when its commit becomes pending').toBeLessThan(2);
      expect(Math.abs(releasePreview.y - finalPreview.y),
        'B visible Y does not jump when its commit becomes pending').toBeLessThan(2);
      await resolveDependentCommit(page, 1);
      await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(baseline + 2);
      await stopDependentGates(page);
      const afterPath = testInfo.outputPath('dependent-accepted.pdf');
      await exportPdf(page, afterPath);
      const after = await nativeContent(afterPath);
      writeFileSync(testInfo.outputPath('dependent-accepted.json'), JSON.stringify({ before, after,
        baseline, revision: await revision(page), active, groupBeforeB, finalPreview,
        releasePreview, pointer }, null, 2));
      expect(after.rects).toHaveLength(2);
      expect(Math.abs(after.rects[0].rect[0] - before.rects[0].rect[0] - 110)).toBeLessThan(2);
      expect(Math.abs(after.rects[1].rect[0] - before.rects[1].rect[0] - 40)).toBeLessThan(2);
      const zoom = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width / 600;
      expect(Math.abs((after.rects[1].rect[0] - before.rects[1].rect[0]) * zoom
        - (finalPreview.x - groupBeforeB.x)),
      'B native export X agrees with its last visible multi-selection frame').toBeLessThan(2);
      // The upper left corner, as above.
      expect(Math.abs((after.rects[1].rect[3] - before.rects[1].rect[3]) * zoom
        + (finalPreview.y - groupBeforeB.y)),
      'B native export Y agrees with its last visible multi-selection frame').toBeLessThan(2);
      return;
    }
    await rejectDependentA(page);
    if (mode === 'reject-after-zoom-early') await waitPageZoomSettled(page, 1);
    const metrics = await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics());
    expect(metrics.activeDrafts, 'dependent B must cancel synchronously with rejected A').toBe(0);
    await expect(page.locator('[data-interaction-draft="active"]')).toHaveCount(0);
    const sampled = await settledCommentGeometry(page);
    const currentPage = sampled.page;
    const ratioX = currentPage.width / oldPageBox.width, ratioY = currentPage.height / oldPageBox.height;
    const restored = sampled.members;
    writeFileSync(testInfo.outputPath(`${mode}-restore-debug.json`), JSON.stringify({
      originalBoxes, oldPageBox, currentPage, restored, ratioX, ratioY,
      ids: [await comments.first().getAttribute('data-annotation-id'),
        await comments.nth(1).getAttribute('data-annotation-id')],
      classes: [await comments.first().getAttribute('class'), await comments.nth(1).getAttribute('class')],
      metrics, before,
    }, null, 2));
    if (mode.startsWith('reject-after-zoom')) {
      const monitor = await page.evaluate(() => {
        const state = (window as any).__zoomCancelMonitor;
        state.active = false;
        return state.frames.slice(state.start).filter((frame: { failed: boolean; activeDrafts: number }) =>
          frame.failed && frame.activeDrafts === 0);
      });
      writeFileSync(testInfo.outputPath(`${mode}-rollback-frames.json`), JSON.stringify(monitor, null, 2));
      expect(monitor.length, 'rollback sampled in multiple painted frames').toBeGreaterThan(1);
      for (const [frameIndex, frame] of monitor.entries()) for (let index = 0; index < 2; index++) {
        const frameX = frame.page.x + (originalBoxes[index].x - oldPageBox.x)
          * frame.page.width / oldPageBox.width;
        const frameY = frame.page.y + (originalBoxes[index].y - oldPageBox.y)
          * frame.page.height / oldPageBox.height;
        const frameWidth = originalBoxes[index].width * frame.page.width / oldPageBox.width;
        expect(Math.abs(frame.members[index].x - frameX),
          `frame ${frameIndex} Comment ${index} restores P0 X at current visible zoom`).toBeLessThan(0.6);
        expect(Math.abs(frame.members[index].y - frameY),
          `frame ${frameIndex} Comment ${index} restores P0 Y at current visible zoom`).toBeLessThan(0.6);
        expect(Math.abs(frame.members[index].width - frameWidth),
          `frame ${frameIndex} Comment ${index} restores current zoom width`).toBeLessThan(0.6);
      }
      for (const [frameIndex, frame] of monitor.entries()) {
        expect(frame.group, `frame ${frameIndex} retains the selected group frame`).toBeTruthy();
        const union = { left: Math.min(...frame.members.map(box => box.x)),
          top: Math.min(...frame.members.map(box => box.y)),
          right: Math.max(...frame.members.map(box => box.x + box.width)),
          bottom: Math.max(...frame.members.map(box => box.y + box.height)) };
        expect(Math.abs(frame.group!.x - union.left), `frame ${frameIndex} group X matches ink union`)
          .toBeLessThan(2);
        expect(Math.abs(frame.group!.y - union.top), `frame ${frameIndex} group Y matches ink union`)
          .toBeLessThan(2);
        expect(Math.abs(frame.group!.width - (union.right - union.left)),
          `frame ${frameIndex} group width matches ink union`).toBeLessThan(2);
        expect(Math.abs(frame.group!.height - (union.bottom - union.top)),
          `frame ${frameIndex} group height matches ink union`).toBeLessThan(2);
      }
    }
    for (let index = 0; index < 2; index++) {
      const expectedX = currentPage.x + (originalBoxes[index].x - oldPageBox.x) * ratioX;
      const expectedY = currentPage.y + (originalBoxes[index].y - oldPageBox.y) * ratioY;
      expect(Math.abs(restored[index].x - expectedX), `Comment ${index} returns to P0 X`).toBeLessThan(0.6);
      expect(Math.abs(restored[index].y - expectedY), `Comment ${index} returns to P0 Y`).toBeLessThan(0.6);
      expect(Math.abs(restored[index].width - originalBoxes[index].width * ratioX),
        `Comment ${index} uses current zoom width after cancellation`).toBeLessThan(0.6);
      expect(Math.abs(restored[index].height - originalBoxes[index].height * ratioY),
        `Comment ${index} uses current zoom height after cancellation`).toBeLessThan(0.6);
    }
    const groupAfterCancel = await selection.boundingBox();
    expect(groupAfterCancel, 'cancelled multi-drag keeps its selection').toBeTruthy();
    const union = { left: Math.min(...restored.map(box => box.x)),
      top: Math.min(...restored.map(box => box.y)),
      right: Math.max(...restored.map(box => box.x + box.width)),
      bottom: Math.max(...restored.map(box => box.y + box.height)) };
    expect(Math.abs(groupAfterCancel!.x - union.left), 'selection frame follows restored members X')
      .toBeLessThan(2);
    expect(Math.abs(groupAfterCancel!.y - union.top), 'selection frame follows restored members Y')
      .toBeLessThan(2);
    await page.screenshot({ path: testInfo.outputPath(`${mode}-cancelled-before-pointerup.png`), scale: 'css' });
    await page.mouse.move(bStart.x + b.x + 18, bStart.y + b.y + 12, { steps: 5 });
    await settleTwoFrames(page);
    expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts)).toBe(0);
    await page.mouse.up();
    await settleTwoFrames(page);
    expect(await dependentCommitCount(page), 'cancelled B must not enqueue a second commit').toBe(1);
    expect(await revision(page), 'reject and cancelled successor leave revision unchanged').toBe(baseline);
    const afterPath = testInfo.outputPath('dependent-rejected.pdf');
    await exportPdf(page, afterPath);
    const after = await nativeContent(afterPath);
    writeFileSync(testInfo.outputPath(`${mode}-native.json`), JSON.stringify({ before, after,
      originalBoxes, restored, oldPageBox, currentPage, baseline, metrics }, null, 2));
    expect(after.rects.map(entry => entry.rect)).toEqual(before.rects.map(entry => entry.rect));
    await stopDependentGates(page);
    // A fresh interaction after the cancelled pointer is still usable.
    await comments.first().click();
    await dragComment(page, comments.first(), { x: 20, y: -10 }, true);
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(baseline + 1);
    const freshPath = testInfo.outputPath('dependent-fresh.pdf');
    await exportPdf(page, freshPath);
    const fresh = await nativeContent(freshPath);
    expect(Math.abs(fresh.rects[0].rect[0] - before.rects[0].rect[0] - 20 / ratioX),
      'fresh CSS-pixel drag exports its delta at the current zoom').toBeLessThan(2);
  });
}

for (const successor of ['mixed-text-and-comment', 'same-native-text'] as const) {
  test(`S2 rejected native text predecessor cancels active ${successor} successor`,
    async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => {
        (window as any).__fernworkPdfDebug = true;
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      });
      const input = testInfo.outputPath('dependent-text-p0.pdf');
      await basePdf(input);
      await openPdfTools(page, 'document');
      await uploadPdf(page, input);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      await selectAllObjects(page);
      if (successor === 'mixed-text-and-comment')
        await createComment(page, { x: 300, y: 330 }, 'DEPENDENT MIXED COMMENT');
      const beforePath = testInfo.outputPath('dependent-text-before.pdf');
      await exportPdf(page, beforePath);
      const before = await nativeContent(beforePath);
      const text = page.locator('.oo-pdf-textbox[data-source-text*="MULTI ANNOTATION"]').first();
      await expect(text).toBeVisible();
      await text.click();
      const originalTextBox = (await text.boundingBox())!;
      const baseline = await installDependentGates(page);
      await dragText(page, text, { x: 70, y: -22 }, true);
      await expect.poll(() => dependentCommitCount(page)).toBe(1);
      await expect.poll(async () => (await text.boundingBox())!.x)
        .toBeGreaterThan(originalTextBox.x + 60);
      if (successor === 'mixed-text-and-comment') {
        await page.locator('.oo-pdf-object.type-comment').first().click({ modifiers: ['Shift'] });
        const group = page.locator('.oo-pdf-multi-selection');
        await expect(group).toBeVisible();
        await dragGroupActive(page, group, { x: 35, y: 14 });
      } else {
        await dragText(page, text, { x: 35, y: 14 }, false);
        await expect(page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]'))
          .toBeVisible();
      }
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts))
        .toBeGreaterThan(0);
      await rejectDependentA(page);
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts))
        .toBe(0);
      await expect(page.locator('[data-interaction-draft="active"]')).toHaveCount(0);
      if (successor === 'same-native-text') {
        await expect(page.locator('.oo-pdf-drag-composition')).toHaveCount(0);
        await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
      }
      const restoredText = (await text.boundingBox())!;
      expect(Math.abs(restoredText.x - originalTextBox.x), 'text returns to P0 X').toBeLessThan(0.6);
      expect(Math.abs(restoredText.y - originalTextBox.y), 'text returns to P0 Y').toBeLessThan(0.6);
      await page.screenshot({ path: testInfo.outputPath(`${successor}-cancelled.png`), scale: 'css' });
      await page.mouse.move(restoredText.x + restoredText.width / 2 + 30,
        restoredText.y + restoredText.height / 2 + 20, { steps: 4 });
      await page.mouse.up();
      await settleTwoFrames(page);
      expect(await dependentCommitCount(page), 'cancelled successor adds no native commit').toBe(1);
      expect(await revision(page)).toBe(baseline);
      const afterPath = testInfo.outputPath(`${successor}-rejected.pdf`);
      await exportPdf(page, afterPath);
      const after = await nativeContent(afterPath);
      writeFileSync(testInfo.outputPath(`${successor}-native.json`), JSON.stringify({ before, after,
        originalTextBox, restoredText, baseline, revision: await revision(page),
        atomicBarrier: await page.evaluate(() => {
          const runtime = (window as any).__fernworkPdfDebugRuntime;
          const id = runtime?.pages?.[0]?.id;
          return id ? runtime.atomicGeneration?.hasBarrier(id) : null;
        }) }, null, 2));
      expect(after.text).toEqual(before.text);
      expect(after.rects.map(entry => entry.rect)).toEqual(before.rects.map(entry => entry.rect));
      await stopDependentGates(page);
      await text.click();
      await dragText(page, text, { x: 20, y: -10 }, true);
      await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(baseline + 1);
      const freshPath = testInfo.outputPath(`${successor}-fresh.pdf`);
      await exportPdf(page, freshPath);
      const fresh = await nativeContent(freshPath);
      expect(Math.abs(fresh.text![0] - before.text![0] - 20)).toBeLessThan(2);
    });
}

for (const selectionKind of ['single-comment', 'multi-comment'] as const) {
  test(`Escape restores ${selectionKind} at current zoom after wheel during active drag`,
    async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      const input = testInfo.outputPath('escape-comments-p0.pdf');
      const comments = await setupDependentComments(page, input);
      const beforePath = testInfo.outputPath('escape-comments-before.pdf');
      await exportPdf(page, beforePath);
      const before = await nativeContent(beforePath);
      const surface = page.locator('.oo-pdf-page-surface').first();
      const oldPage = (await surface.boundingBox())!;
      const originals = [(await comments.first().boundingBox())!, (await comments.nth(1).boundingBox())!];
      if (selectionKind === 'multi-comment')
        await comments.nth(1).click({ modifiers: ['Shift'] });
      const baseRevision = await revision(page);
      if (selectionKind === 'single-comment')
        await dragComment(page, comments.first(), { x: 55, y: -18 }, false);
      else await dragGroupActive(page, page.locator('.oo-pdf-multi-selection'), { x: 55, y: -18 });
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts))
        .toBeGreaterThan(0);
      const oldZoom = await pageZoom(page);
      const point = await safeWheelPoint(page);
      await page.mouse.move(point.x, point.y, { steps: 4 });
      await page.mouse.wheel(0, -180);
      await waitPageZoomSettled(page, oldZoom);
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts),
        'Comment drag remains active through wheel before Escape').toBeGreaterThan(0);
      await page.keyboard.press('Escape');
      await settleTwoFrames(page);
      expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts))
        .toBe(0);
      const sampled = await settledCommentGeometry(page);
      const ratioX = sampled.page.width / oldPage.width, ratioY = sampled.page.height / oldPage.height;
      for (let index = 0; index < 2; index++) {
        const target = sampled.members[index], original = originals[index];
        expect(Math.abs(target.x - (sampled.page.x + (original.x - oldPage.x) * ratioX)),
          `Escape Comment ${index} X at current zoom`).toBeLessThan(0.6);
        expect(Math.abs(target.y - (sampled.page.y + (original.y - oldPage.y) * ratioY)),
          `Escape Comment ${index} Y at current zoom`).toBeLessThan(0.6);
        expect(Math.abs(target.width - original.width * ratioX),
          `Escape Comment ${index} width at current zoom`).toBeLessThan(0.6);
        expect(Math.abs(target.height - original.height * ratioY),
          `Escape Comment ${index} height at current zoom`).toBeLessThan(0.6);
      }
      if (selectionKind === 'multi-comment') {
        const frame = (await page.locator('.oo-pdf-multi-selection').boundingBox())!;
        const minX = Math.min(...sampled.members.map(box => box.x));
        const minY = Math.min(...sampled.members.map(box => box.y));
        expect(Math.abs(frame.x - minX), 'Escape group frame X follows members').toBeLessThan(2);
        expect(Math.abs(frame.y - minY), 'Escape group frame Y follows members').toBeLessThan(2);
      }
      await page.screenshot({ path: testInfo.outputPath(`${selectionKind}-escape-current-zoom.png`), scale: 'css' });
      await page.mouse.up();
      expect(await revision(page), 'Escape commits no move').toBe(baseRevision);
      const afterPath = testInfo.outputPath('escape-comments-after.pdf');
      await exportPdf(page, afterPath);
      const after = await nativeContent(afterPath);
      expect(after.rects.map(entry => entry.rect)).toEqual(before.rects.map(entry => entry.rect));
      writeFileSync(testInfo.outputPath(`${selectionKind}-escape.json`), JSON.stringify({
        oldPage, originals, sampled, before, after, baseRevision, currentRevision: await revision(page),
      }, null, 2));
    });
}

test('Escape restores native image position and size at current zoom after wheel during active drag',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      localStorage.setItem('oo-pdf-wheel-mode', 'zoom');
    });
    const fixtureDir = testInfo.outputPath('native-image-fixture');
    mkdirSync(fixtureDir, { recursive: true });
    execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs',
      fixtureDir, 'image-over-raster']);
    const metadata = JSON.parse(readFileSync(path.join(fixtureDir, 'metadata.json'), 'utf8'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, metadata.cases['image-over-raster'].references.p0);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    let sheet = (await surface.boundingBox())!;
    const native = metadata.cases['image-over-raster'].sourceBounds as Box;
    const center = { x: sheet.x + (native.x + native.width / 2) * sheet.width / 460,
      y: sheet.y + (330 - native.y - native.height / 2) * sheet.height / 330 };
    const candidates = page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image');
    let mover: import('@playwright/test').Locator | null = null;
    for (let index = 0; index < await candidates.count(); index++) {
      const box = await candidates.nth(index).boundingBox();
      if (box && Math.hypot(box.x + box.width / 2 - center.x,
        box.y + box.height / 2 - center.y) < 25) { mover = candidates.nth(index); break; }
    }
    expect(mover, 'fixture mover resolved by independent native bounds').toBeTruthy();
    await mover!.click();
    sheet = (await surface.boundingBox())!;
    const original = (await mover!.boundingBox())!;
    const baseline = await revision(page);
    const start = { x: original.x + original.width * 0.3, y: original.y + original.height * 0.4 };
    expect(await page.evaluate(point => document.elementFromPoint(point.x, point.y)
      ?.closest('.oo-pdf-imagebox,.oo-pdf-native-object.type-image')?.getAttribute('data-source-id'),
    start)).toBe(await mover!.getAttribute('data-source-id'));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 50, start.y + 18, { steps: 12 });
    const oldZoom = await pageZoom(page);
    const point = await safeWheelPoint(page);
    await page.mouse.move(point.x, point.y, { steps: 4 });
    await page.mouse.wheel(0, -180);
    await waitPageZoomSettled(page, oldZoom);
    expect(await page.evaluate(() => (window as any).__fernworkInteractionDraftMetrics().activeDrafts),
      'native image drag remains active through wheel before Escape').toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await settleTwoFrames(page);
    const currentPage = (await surface.boundingBox())!;
    const current = (await mover!.boundingBox())!;
    const ratioX = currentPage.width / sheet.width, ratioY = currentPage.height / sheet.height;
    expect(Math.abs(current.x - (currentPage.x + (original.x - sheet.x) * ratioX)),
      'native image Escape restores X at current zoom').toBeLessThan(0.6);
    expect(Math.abs(current.y - (currentPage.y + (original.y - sheet.y) * ratioY)),
      'native image Escape restores Y at current zoom').toBeLessThan(0.6);
    expect(Math.abs(current.width - original.width * ratioX),
      'native image Escape restores current zoom width').toBeLessThan(0.6);
    expect(Math.abs(current.height - original.height * ratioY),
      'native image Escape restores current zoom height').toBeLessThan(0.6);
    await page.screenshot({ path: testInfo.outputPath('native-image-escape-current-zoom.png'), scale: 'css' });
    await page.mouse.up();
    expect(await revision(page), 'Escape creates no native commit').toBe(baseline);
    writeFileSync(testInfo.outputPath('native-image-escape.json'), JSON.stringify({ sheet, original,
      currentPage, current, baseline, revision: await revision(page) }, null, 2));
  });
