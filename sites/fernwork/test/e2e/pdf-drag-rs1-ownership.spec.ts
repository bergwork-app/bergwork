import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertCompositionPngMatches, decodePng } from '../helpers/drag-composition-pixels';
import { installNativeQueueProvenance, readNativeQueueProvenance } from
  '../helpers/pdf-native-queue-provenance';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// A, B and C move the same ordinary native text. A separate native image edit
// creates the foreign pending page commit that refuses C's B/S/U takeover.
const artifacts = workerArtifacts('drag-rs1');
const outline = '.oo-pdf-release-outline';
const native = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
type Rect = { x: number; y: number; width: number; height: number };
let fixture: any;

test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath,
    ['test/helpers/create-drag-composition-fixture.mjs', artifacts, 'same-key-foreign-edit']);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'))
    .cases['same-key-foreign-edit'];
});

async function openCase(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture.references.p0);
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  const text = surface.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  await expect(text).toBeVisible();
  return { surface, text };
}

async function installGates(page: Page) {
  await page.evaluate(() => {
    const base = Number((window as any).__fernworkPdfSession?.revision || 0);
    const state = { base, commits: [] as any[], tiles: [] as any[], atomic: [] as any[] };
    (window as any).__rs1Gates = state;
    (window as any).__fernworkPdfDragCommitGate = (info: any) =>
      new Promise<void>((resolve, reject) => state.commits.push({ info, resolve, reject,
        settled: false, at: performance.now() }));
    (window as any).__fernworkPdfTileGate = (info: any) => {
      if (info.revision <= base) return;
      return new Promise<void>(resolve => state.tiles.push({ info, resolve,
        settled: false, at: performance.now() }));
    };
    const controller = (window as any).__fernworkPdfDebugRuntime?.atomicGeneration;
    if (!controller) throw new Error('Missing atomic controller diagnostic');
    const pending = controller.commitPending.bind(controller);
    controller.commitPending = (info: any) => {
      state.atomic.push({ event: 'commitPending', info, at: performance.now() });
      return pending(info);
    };
    for (const method of ['enterGesture', 'registerHold'] as const) {
      const original = controller[method].bind(controller);
      controller[method] = (info: any) => {
        state.atomic.push({ event: method, info, at: performance.now() });
        return original(info);
      };
    }
    const canShow = controller.canShowComposition.bind(controller);
    controller.canShowComposition = (info: any) => {
      const allowed = canShow(info);
      state.atomic.push({ event: 'canShowComposition', info, allowed,
        at: performance.now() });
      return allowed;
    };
  });
}

const revision = (page: Page) => page.evaluate(() =>
  Number((window as any).__fernworkPdfSession?.revision || 0));
const gateCount = (page: Page, key: 'commits' | 'tiles') => page.evaluate(key =>
  (window as any).__rs1Gates[key].filter((entry: any) => !entry.settled).length, key);

async function releaseCommit(page: Page, index: number, reject = false,
  expectedSourceId?: string) {
  await page.evaluate(async ({ index, reject, expectedSourceId }) => {
    const entry = (window as any).__rs1Gates.commits[index];
    if (!entry || entry.settled) throw new Error(`Commit gate ${index} missing/settled`);
    if (expectedSourceId) {
      const applied = (window as any).__fernworkPdfNativeQueueProvenance?.events?.find(
        (event: any) => event.event === 'engine:apply' &&
          event.transactionId === entry.info.transactionId);
      if (!applied?.commands?.some((command: any) =>
        command.semanticSourceId === expectedSourceId)) {
        throw new Error(`Commit gate ${index} transaction ${entry.info.transactionId} ` +
          `does not target semantic source ${expectedSourceId}`);
      }
    }
    entry.settled = true;
    if (reject) {
      const orchestratorUrl = '/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
      const protocolUrl = '/packages/pdf-editor/src/pdf-editor/engine/protocol.js';
      const [{ PdfEngineError }, { EngineErrorCode }] = await Promise.all([
        import(orchestratorUrl), import(protocolUrl),
      ]);
      entry.reject(new PdfEngineError(EngineErrorCode.REVISION_CONFLICT,
        `RS1 test rejected commit ${index}`));
    } else entry.resolve();
  }, { index, reject, expectedSourceId });
}

async function releaseTiles(page: Page) {
  await page.evaluate(() => {
    (window as any).__fernworkPdfTileGate = undefined;
    for (const entry of (window as any).__rs1Gates.tiles) if (!entry.settled) {
      entry.settled = true; entry.resolve();
    }
  });
}

async function releaseTilesForRevision(page: Page, revision: number) {
  await page.evaluate(revision => {
    for (const entry of (window as any).__rs1Gates.tiles) {
      if (!entry.settled && entry.info.revision === revision) {
        entry.settled = true; entry.resolve();
      }
    }
  }, revision);
}

async function allowRemainingCommits(page: Page) {
  await page.evaluate(() => {
    (window as any).__fernworkPdfDragCommitGate = undefined;
    for (const entry of (window as any).__rs1Gates.commits) if (!entry.settled) {
      entry.settled = true; entry.resolve();
    }
  });
}

async function selectText(page: Page, text: Locator) {
  const sourceId = await text.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  const pressed = await text.getAttribute('aria-pressed');
  if (pressed !== 'true') await text.click({ position: { x: (await text.boundingBox())!.width * 0.8,
    y: (await text.boundingBox())!.height * 0.5 } });
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(500); // selected-object hit-cycle window
  return sourceId!;
}

async function drag(page: Page, target: Locator, dx: number, dy: number, drop = true) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width * 0.8, y = box!.y + box!.height * 0.5;
  const hitId = await page.evaluate(({ x, y }) =>
    (document.elementFromPoint(x, y)?.closest('[data-source-id]') as HTMLElement | null)
      ?.dataset.sourceId || '', { x, y });
  expect(hitId, 'real pointer must hit the selected native target')
    .toBe(await target.getAttribute('data-source-id'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  if (drop) await page.mouse.up();
}

function yellowInk(png: Buffer, pdfRect: Rect) {
  const decoded = decodePng(png), sx = decoded.width / 460, sy = decoded.height / 330;
  let pixels = 0;
  const left = Math.max(0, Math.ceil(pdfRect.x * sx + 5));
  const top = Math.max(0, Math.ceil((330 - pdfRect.y - pdfRect.height) * sy + 5));
  const right = Math.min(decoded.width, Math.floor((pdfRect.x + pdfRect.width) * sx - 5));
  const bottom = Math.min(decoded.height, Math.floor((330 - pdfRect.y) * sy - 5));
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = (y * decoded.width + x) * 4;
    if (decoded.rgba[i] > 190 && decoded.rgba[i + 1] > 170 &&
        decoded.rgba[i + 2] < 120) pixels++;
  }
  return pixels;
}

function orangeInk(png: Buffer, pdfRect: Rect) {
  const decoded = decodePng(png), sx = decoded.width / 460, sy = decoded.height / 330;
  let pixels = 0;
  const left = Math.max(0, Math.ceil(pdfRect.x * sx));
  const top = Math.max(0, Math.ceil((330 - pdfRect.y - pdfRect.height) * sy));
  const right = Math.min(decoded.width, Math.floor((pdfRect.x + pdfRect.width) * sx));
  const bottom = Math.min(decoded.height, Math.floor((330 - pdfRect.y) * sy));
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = (y * decoded.width + x) * 4;
    const r = decoded.rgba[i], g = decoded.rgba[i + 1], b = decoded.rgba[i + 2];
    if (r > g + 25 && r > b + 55 && g > 75) pixels++;
  }
  return pixels;
}

async function snapshot(page: Page, surface: Locator, name: string) {
  const result = await page.evaluate(() => {
    const visible = (node: Element) => {
      const rect = node.getBoundingClientRect(), css = getComputedStyle(node);
      return css.display !== 'none' && css.visibility !== 'hidden' &&
        rect.width > 0 && rect.height > 0 && css.clipPath !== 'inset(0px 0px 0px 100%)';
    };
    return {
      revision: Number((window as any).__fernworkPdfSession?.revision || 0),
      shownRevision: document.querySelector('.oo-pdf-page-surface')
        ?.getAttribute('data-shown-revision'),
      preview: (window as any).__fernworkPdfDragPreview,
      status: [...document.querySelectorAll('.oo-pdf-drag-preview-status[role="status"]')]
        .filter(visible).map(node => node.textContent?.trim()),
      nativeDestinations: [...document.querySelectorAll(
        '.oo-pdf-drag-composition-window.is-destination')].map(node => ({
          geometry: getComputedStyle(node).display !== 'none' &&
            node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0,
          rect: node.getBoundingClientRect().toJSON(),
          css: { display: getComputedStyle(node).display,
            visibility: getComputedStyle(node).visibility,
            clipPath: getComputedStyle(node).clipPath },
        })),
      compositions: [...document.querySelectorAll('.oo-pdf-drag-composition')]
        .map(root => {
          const sprite = root.querySelector('.oo-pdf-drag-composition-layer.is-sprite');
          const clip = root.querySelector('clipPath rect:nth-of-type(2)');
          return { spriteVisible: !!sprite && getComputedStyle(sprite).visibility !== 'hidden',
            destinationClip: { width: Number(clip?.getAttribute('width') || 0),
              height: Number(clip?.getAttribute('height') || 0) } };
        }),
      textInk: [...document.querySelectorAll(
        '.oo-pdf-textbox .oo-pdf-text-inline, .oo-pdf-textbox .oo-pdf-text-snapshot')]
        .filter(node => node.textContent?.includes('MOVE TEXT'))
        .map(node => ({ visible: visible(node), rect: node.getBoundingClientRect().toJSON() })),
      sourceCovers: [...document.querySelectorAll('.oo-pdf-text-cover')]
        .map(node => ({ visible: visible(node), rect: node.getBoundingClientRect().toJSON() })),
      outlines: [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
        .map(node => ({ rect: node.getBoundingClientRect().toJSON(),
          visible: visible(node) })),
      atomic: (window as any).__rs1Gates.atomic,
      queue: (window as any).__fernworkPdfNativeQueueProvenance?.events || [],
      commits: (window as any).__rs1Gates.commits.map((entry: any) => ({
        info: entry.info, settled: entry.settled })),
      tiles: (window as any).__rs1Gates.tiles.map((entry: any) => ({
        info: entry.info, settled: entry.settled })),
    };
  });
  writeFileSync(path.join(artifacts, `${name}.json`), JSON.stringify(result, null, 2));
  // The error toast and overlap hit-cycle hint float over the PDF page. Keep
  // their DOM/status assertions above, but exclude only this application
  // chrome from the page-ink pixel capture.
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'rs1-capture-chrome';
    style.textContent = '.toast-container,.oo-pdf-hit-cycle-hint{visibility:hidden!important}';
    document.head.appendChild(style);
  });
  let png: Buffer;
  try {
    png = await surface.screenshot({ animations: 'disabled' });
  } finally {
    await page.evaluate(() => document.getElementById('rs1-capture-chrome')?.remove());
  }
  writeFileSync(path.join(artifacts, `${name}.png`), png);
  return { ...result, png };
}

async function assertExportMatches(page: Page, phase: 'p1' | 'p3' | 'p4' | 'p5' | 'p6', name: string) {
  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `rs1-${name}`);
  const actualPrefix = path.join(artifacts, `${name}-exported`);
  const expectedPrefix = path.join(artifacts, `${name}-expected`);
  for (const [input, output] of [[exported.path, actualPrefix],
    [fixture.references[phase], expectedPrefix]]) {
    execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
      input, output]);
  }
  const movement = fixture.movements[phase].text;
  const result = assertCompositionPngMatches({
    actual: `${actualPrefix}.png`, expected: `${expectedPrefix}.png`,
    page: { width: 460, height: 330 },
    regions: [
      { name: 'source', bounds: { x: 58, y: 137, width: 165, height: 42 } },
      { name: 'target', bounds: { x: 58 + movement.x, y: 137 + movement.y,
        width: 165, height: 42 } },
      { name: 'foreign-image', bounds: { x: 348, y: 229, width: 90, height: 58 } },
    ],
  });
  writeFileSync(path.join(artifacts, `${name}-export-oracle.json`),
    JSON.stringify(result, null, 2));
}

async function prepareParkedC(page: Page, tag: string) {
    const { surface, text } = await openCase(page);
    const sourceId = await selectText(page, text);
    await expect.poll(() => page.evaluate(id => {
      const p = (window as any).__fernworkPdfDragPreview;
      return p?.sourceId === id && p.ready === true && p.previewKind === 'raster';
    }, sourceId), { timeout: 30_000 }).toBe(true);
    await installGates(page);
    await page.evaluate(installNativeQueueProvenance);
    const initial = await snapshot(page, surface, `${tag}-p0`);
    await drag(page, text, 185, 0);
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    await releaseCommit(page, 0, false, sourceId);
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
    await expect(page.locator(native)).toHaveCount(1);
    await selectText(page, text);
    await drag(page, text, 0, 74);
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    const images = surface.locator('.oo-pdf-imagebox');
    const imageBoxes = await images.evaluateAll(nodes => nodes.map(node =>
      node.getBoundingClientRect().toJSON()));
    const imageIndex = imageBoxes.findIndex(box => box.width > 40 && box.width < 100 &&
      box.height > 25 && box.height < 70);
    expect(imageIndex, 'separate small native image is the foreign edit source')
      .toBeGreaterThanOrEqual(0);
    const image = images.nth(imageIndex);
    const imageSourceId = await image.getAttribute('data-source-id');
    expect(imageSourceId).toBeTruthy();
    await image.click();
    await expect(image).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await drag(page, image, 6, 4);
    await expect.poll(() => page.evaluate(() => (window as any).__rs1Gates.atomic
      .filter((entry: any) => entry.event === 'commitPending').length))
      .toBeGreaterThanOrEqual(3);
    // Escape only clears image selection. Its pending foreign edit must remain.
    await page.keyboard.press('Escape');
    await selectText(page, text);
    await drag(page, text, -185, 0, false);
    const activeC = await snapshot(page, surface, `${tag}-c-active`);
    expect(activeC.atomic.some((entry: any) => entry.event === 'canShowComposition' &&
      entry.allowed === false && entry.info.targetId?.includes(sourceId)),
    'the foreign pending edit must truly refuse same-key composition takeover').toBe(true);
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    const cOutlineX = surfaceBox!.x + 65 * surfaceBox!.width / 460;
    expect(activeC.outlines.filter(entry => entry.visible &&
      Math.abs(entry.rect.x - cOutlineX) < 12).length,
    'C must have exactly one own destination outline; the foreign image may have another')
      .toBe(1);
    expect(activeC.status.length).toBeLessThanOrEqual(1);
    expect(activeC.compositions.length, 'a proven B/S/U source hold must be parked').toBe(1);
    expect(activeC.compositions.every(entry => !entry.spriteVisible &&
      entry.destinationClip.width === 0 && entry.destinationClip.height === 0),
    'parked A/B sprite and destination clip must both be absent beside C outline').toBe(true);
    const sourceZone = { x: 65, y: 144, width: 151, height: 27 };
    const aZone = { x: 250, y: 144, width: 151, height: 27 };
    const bZone = { x: 250, y: 70, width: 151, height: 27 };
    const p0Ink = yellowInk(initial.png, sourceZone);
    const heldInk = [sourceZone, aZone, bZone].map(zone => yellowInk(activeC.png, zone));
    writeFileSync(path.join(artifacts, `${tag}-c-active-ink.json`),
      JSON.stringify({ p0Ink, heldInk }, null, 2));
    expect(p0Ink).toBeGreaterThan(300);
    for (const count of heldInk) expect(count,
      'P0/P1/P2 glyphs must be cleaned while only C outline marks its target')
      .toBeLessThan(p0Ink / 3);
    return { surface, text, sourceId, imageSourceId: imageSourceId!, initial, activeC, p0Ink };
}

test('RS1 parked C owns the only destination while a foreign page edit is pending',
  async ({ page }) => {
    test.setTimeout(180_000);
    const { sourceId } = await prepareParkedC(page, 'rs1-admission');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await releaseCommit(page, 1, false, sourceId);
    await allowRemainingCommits(page);
    await releaseTiles(page);
  });

test('RS1 accepts C without publishing the parked B destination', async ({ page }) => {
  test.setTimeout(180_000);
  const { surface, sourceId, p0Ink } = await prepareParkedC(page, 'rs1-c-accepted');
  await page.mouse.up();
  await expect(surface.locator(outline)).toHaveCount(2); // C and the separate foreign image
  await releaseCommit(page, 1, false, sourceId); // B native transaction
  await expect.poll(() => revision(page)).toBe(2);
  await expect.poll(() => page.evaluate(() => (window as any).__rs1Gates.tiles.some(
    (entry: any) => entry.info.revision === 2))).toBe(true);
  // Prepare A and B rasters while C owns the parked overlay. This fixture has
  // a whole-page crop; the separate zoomed fixture tests crop-boundary pins.
  await releaseTilesForRevision(page, 1);
  await releaseTilesForRevision(page, 2);
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const partial = await snapshot(page, surface, 'rs1-c-accepted-r2-prepared');
  const bInk = yellowInk(partial.png, { x: 250, y: 70, width: 151, height: 27 });
  expect(bInk, 'B text must stay hidden while its raster revision is prepared under C')
    .toBeLessThan(p0Ink / 3);
  expect(partial.outlines.filter(entry => entry.visible && entry.rect.x < 700).length)
    .toBeGreaterThan(0);
  await allowRemainingCommits(page);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(4);
  await releaseTiles(page);
  await expect(surface).toHaveAttribute('data-shown-revision', '4', { timeout: 30_000 });
  await expect(page.locator(outline)).toHaveCount(0);
  await assertExportMatches(page, 'p4', 'rs1-c-accepted');
});

test('RS1 rejects B and its dependent image while coalesced C commits from the confirmed state',
  async ({ page }) => {
    test.setTimeout(180_000);
    const { surface, sourceId, initial, p0Ink } = await prepareParkedC(page,
      'rs1-b-rejected-c-accepted');
    await page.mouse.up();
    await releaseCommit(page, 1, true, sourceId); // B's typed kernel-dispatch rejection
    await expect.poll(() => revision(page)).toBe(1);
    const afterB = await snapshot(page, surface, 'rs1-b-rejected-c-accepted-after-b');
    writeFileSync(path.join(artifacts, 'rs1-b-rejected-queue-provenance.json'),
      JSON.stringify(await page.evaluate(readNativeQueueProvenance), null, 2));
    expect(afterB.status.length).toBeLessThanOrEqual(1);
    expect(yellowInk(afterB.png, { x: 250, y: 70, width: 151, height: 27 }),
      'rejected B must not reappear behind C before C native dispatch')
      .toBeLessThan(p0Ink / 3);
    const imageSourceStripe = { x: 355, y: 245, width: 6, height: 22 };
    const imageMovedStripe = { x: 425, y: 245, width: 6, height: 22 };
    const initialImageInk = orangeInk(initial.png, imageSourceStripe);
    const imageInk = { original: orangeInk(afterB.png, imageSourceStripe),
      moved: orangeInk(afterB.png, imageMovedStripe) };
    writeFileSync(path.join(artifacts, 'rs1-b-rejected-image-ink.json'),
      JSON.stringify({ initialImageInk, imageInk }, null, 2));
    expect(initialImageInk, 'P0 image source stripe must be visibly orange').toBeGreaterThan(80);
    expect(imageInk.original,
      'first held frame after B rejection must restore the foreign image to P0')
      .toBeGreaterThan(initialImageInk * 0.7);
    expect(imageInk.moved,
      'dependency-rejected image must not leave moved ink at its P1 right edge')
      .toBeLessThan(20);
    try {
      await allowRemainingCommits(page); // dependency-cancelled image, re-expressed C
      await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(2);
    } finally {
      writeFileSync(path.join(artifacts, 'rs1-b-rejected-queue-final.json'),
        JSON.stringify(await page.evaluate(readNativeQueueProvenance), null, 2));
    }
    const queue = await page.evaluate(readNativeQueueProvenance);
    const imageTail = queue.find((entry: any) => entry.event === 'tail:assign' &&
      String(entry.flushKey || '').startsWith('image:'))?.tailId;
    expect(imageTail, 'the foreign image must have joined the native queue').toBeTruthy();
    expect(queue.find((entry: any) => entry.event === 'tail:settle' &&
      entry.tailId === imageTail)?.code,
    'the foreign image is dependency-rejected before native dispatch')
      .toBe('queued-predecessor-rejected');
    expect(queue.some((entry: any) => entry.event === 'engine:apply' &&
      entry.commands?.some((command: any) => String(command.semanticSourceId).includes(':img:'))),
    'the rejected image must not be misidentified as revision two').toBe(false);
    const cApply = queue.filter((entry: any) => entry.event === 'engine:apply' &&
      entry.commands?.some((command: any) => command.semanticSourceId === sourceId)).at(-1);
    expect(cApply?.baseRevision, 'C must re-express from confirmed A revision one').toBe(1);
    expect(queue.find((entry: any) => entry.event === 'engine:settle' &&
      entry.transactionId === cApply?.transactionId)?.revision).toBe(2);
    await releaseTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', '2', { timeout: 30_000 });
    await expect(page.locator(outline)).toHaveCount(0);
    await assertExportMatches(page, 'p6', 'rs1-b-rejected-c-accepted');
  });

test('RS1 rejects B and C and restores A in the first unparked frame',
  async ({ page }) => {
    test.setTimeout(180_000);
    const { surface, sourceId, p0Ink } = await prepareParkedC(page, 'rs1-b-c-rejected');
    await page.mouse.up();
    await releaseCommit(page, 1, true, sourceId);
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => (window as any).__rs1Gates.commits.length))
      .toBeGreaterThanOrEqual(3);
    const dispatched = await page.evaluate(readNativeQueueProvenance);
    const transactions = dispatched.filter((entry: any) => entry.event === 'engine:apply');
    expect(transactions.at(-1)?.commands?.some((command: any) =>
      command.semanticSourceId === sourceId),
    'the third gate must dispatch C text, not the dependency-rejected image').toBe(true);
    expect(transactions.some((entry: any) => entry.commands?.some((command: any) =>
      String(command.semanticSourceId).includes(':img:'))),
    'the foreign image must not have reached native dispatch after B rejects').toBe(false);
    await page.evaluate(() => {
      const surface = document.querySelector('.oo-pdf-page-surface')!;
      const originX = surface.getBoundingClientRect().x;
      const frames: any[] = [];
      (window as any).__rs1RejectFrames = frames;
      (window as any).__rs1RejectWatch = true;
      const sample = () => {
        if (!(window as any).__rs1RejectWatch || frames.length >= 120) return;
        const visible = (node: Element) => {
          const css = getComputedStyle(node), rect = node.getBoundingClientRect();
          return css.display !== 'none' && css.visibility !== 'hidden' &&
            rect.width > 0 && rect.height > 0;
        };
        const outlines = [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
          .filter(visible).map(node => node.getBoundingClientRect().x - originX);
        // Destination windows are intentionally visibility:hidden geometry probes.
        // Their display/rect describes the painted sprite clip; the sprite itself
        // must also remain visible for the first-frame assertion below.
        const nativeDestinations = [...document.querySelectorAll(
          '.oo-pdf-drag-composition-window.is-destination')].filter(node => {
            const css = getComputedStyle(node), rect = node.getBoundingClientRect();
            return css.display !== 'none' && rect.width > 0 && rect.height > 0;
          })
          .map(node => node.getBoundingClientRect().x - originX);
        const textInk = [...document.querySelectorAll(
          '.oo-pdf-textbox .oo-pdf-text-inline, .oo-pdf-textbox .oo-pdf-text-snapshot')]
          .filter(node => node.textContent?.includes('MOVE TEXT')).map(node => ({
            visible: visible(node), rect: node.getBoundingClientRect().toJSON(),
            display: getComputedStyle(node).display,
          }));
        const sourceCovers = [...document.querySelectorAll('.oo-pdf-text-cover')]
          .map(node => ({ visible: visible(node), rect: node.getBoundingClientRect().toJSON() }));
        const sprites = [...document.querySelectorAll('.oo-pdf-drag-composition-layer.is-sprite')]
          .map(node => ({ visible: visible(node), visibility: getComputedStyle(node).visibility }));
        const clips = [...document.querySelectorAll('.oo-pdf-drag-composition-stack')]
          .map(node => getComputedStyle(node).clipPath);
        const destinationClips = [...document.querySelectorAll('.oo-pdf-drag-composition')]
          .map(root => {
            const rect = root.querySelector('clipPath rect:nth-of-type(2)');
            const box = root.getBoundingClientRect();
            return { x: box.x - originX + Number(rect?.getAttribute('x') || 0),
              width: Number(rect?.getAttribute('width') || 0),
              height: Number(rect?.getAttribute('height') || 0) };
          });
        frames.push({ at: performance.now(), cOutline: outlines.some(x => Math.abs(x - 65) < 12),
          aDestination: nativeDestinations.some(x => Math.abs(x - 250) < 15),
          outlines, nativeDestinations, textInk, sourceCovers, sprites, clips,
          destinationClips,
          shownRevision: surface.getAttribute('data-shown-revision'),
          canvasRevision: surface.querySelector('.oo-pdf-page-canvas')
            ?.getAttribute('data-render-revision') });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await releaseCommit(page, 2, true, sourceId); // C's own typed rejection
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => page.evaluate(() => (window as any).__rs1RejectFrames
      .some((frame: any) => !frame.cOutline)), { timeout: 10_000 }).toBe(true);
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const frames = await page.evaluate(() => {
      (window as any).__rs1RejectWatch = false;
      return (window as any).__rs1RejectFrames;
    });
    writeFileSync(path.join(artifacts, 'rs1-b-c-rejected-first-frames.json'),
      JSON.stringify(frames, null, 2));
    const restored = await snapshot(page, surface, 'rs1-b-c-rejected-restored-a');
    const firstWithoutC = frames.find((frame: any) => !frame.cOutline);
    expect(firstWithoutC?.aDestination && firstWithoutC.sprites.some(
      (sprite: any) => sprite.visible) && firstWithoutC.clips.some(
      (clip: string) => clip.startsWith('url(')) && firstWithoutC.destinationClips.some(
      (clip: any) => clip.width > 0 && clip.height > 0 &&
        firstWithoutC.nativeDestinations.some((x: number) => Math.abs(clip.x - x) <= 1.5)) &&
      firstWithoutC.textInk.every((entry: any) => !entry.visible) &&
      firstWithoutC.sourceCovers.every((entry: any) => !entry.visible) &&
      firstWithoutC.shownRevision === '0',
    'the first frame without C must already show A geometry and clipped sprite at P1')
      .toBe(true);
    expect(yellowInk(restored.png, { x: 250, y: 144, width: 151, height: 27 }),
      'A glyphs must be visible at P1 while its R1 paint remains gated')
      .toBeGreaterThan(p0Ink / 3);
    expect(yellowInk(restored.png, { x: 250, y: 70, width: 151, height: 27 }))
      .toBeLessThan(p0Ink / 3);
    expect(yellowInk(restored.png, { x: 65, y: 144, width: 151, height: 27 }),
      'P0 native source must remain cleaned when A is restored')
      .toBeLessThan(p0Ink / 3);
    await releaseTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', '1', { timeout: 30_000 });
    await assertExportMatches(page, 'p1', 'rs1-b-c-rejected');
  });

test('RS1 accepts B then rejects C and restores B in the first frame',
  async ({ page }) => {
    test.setTimeout(180_000);
    const { surface, sourceId, imageSourceId, p0Ink } = await prepareParkedC(page,
      'rs1-b-accepted-c-rejected');
    await page.mouse.up();
    await releaseCommit(page, 1, false, sourceId); // B native text accepts
    await expect.poll(() => revision(page)).toBe(2);
    await expect.poll(() => page.evaluate(() => (window as any).__rs1Gates.commits.length))
      .toBeGreaterThanOrEqual(3);
    await releaseCommit(page, 2, false, imageSourceId); // queued foreign image accepts
    await expect.poll(() => revision(page)).toBe(3);
    await expect.poll(() => page.evaluate(() => (window as any).__rs1Gates.commits.length))
      .toBeGreaterThanOrEqual(4);
    const provenance = await page.evaluate(readNativeQueueProvenance);
    const cGate = await page.evaluate(() =>
      (window as any).__rs1Gates.commits[3]?.info?.transactionId);
    expect(provenance.some((entry: any) => entry.event === 'engine:apply' &&
      entry.transactionId === cGate && entry.commands?.some((command: any) =>
        command.semanticSourceId === sourceId)),
    'fourth dispatch must be C text, not a count-based assumption').toBe(true);
    const beforeReject = await snapshot(page, surface, 'rs1-b-accepted-c-rejected-before');
    expect(beforeReject.outlines.some(entry => entry.visible)).toBe(true);
    await page.evaluate(() => {
      const origin = document.querySelector('.oo-pdf-page-surface')!.getBoundingClientRect();
      const frames: any[] = [];
      (window as any).__rs1BRestoreFrames = frames;
      (window as any).__rs1BRestoreWatch = true;
      const sample = () => {
        if (!(window as any).__rs1BRestoreWatch || frames.length >= 120) return;
        const visible = (node: Element) => {
          const css = getComputedStyle(node), rect = node.getBoundingClientRect();
          return css.display !== 'none' && css.visibility !== 'hidden' &&
            rect.width > 0 && rect.height > 0;
        };
        const outlines = [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
          .filter(visible).map(node => node.getBoundingClientRect());
        const natives = [...document.querySelectorAll(
          '.oo-pdf-drag-composition-window.is-destination')].filter(node => {
            const css = getComputedStyle(node), rect = node.getBoundingClientRect();
            return css.display !== 'none' && rect.width > 0 && rect.height > 0;
          })
          .map(node => node.getBoundingClientRect());
        const textInk = [...document.querySelectorAll(
          '.oo-pdf-textbox .oo-pdf-text-inline, .oo-pdf-textbox .oo-pdf-text-snapshot')]
          .filter(node => node.textContent?.includes('MOVE TEXT')).map(node => ({
            visible: visible(node), rect: node.getBoundingClientRect().toJSON(),
            display: getComputedStyle(node).display,
          }));
        const sourceCovers = [...document.querySelectorAll('.oo-pdf-text-cover')]
          .map(node => ({ visible: visible(node), rect: node.getBoundingClientRect().toJSON() }));
        const sprites = [...document.querySelectorAll('.oo-pdf-drag-composition-layer.is-sprite')]
          .map(node => ({ visible: visible(node), visibility: getComputedStyle(node).visibility }));
        const clips = [...document.querySelectorAll('.oo-pdf-drag-composition-stack')]
          .map(node => getComputedStyle(node).clipPath);
        const destinationClips = [...document.querySelectorAll('.oo-pdf-drag-composition')]
          .map(root => {
            const rect = root.querySelector('clipPath rect:nth-of-type(2)');
            const box = root.getBoundingClientRect();
            return { x: box.x, y: box.y,
              clipX: Number(rect?.getAttribute('x') || 0),
              clipY: Number(rect?.getAttribute('y') || 0),
              width: Number(rect?.getAttribute('width') || 0),
              height: Number(rect?.getAttribute('height') || 0) };
          });
        frames.push({ at: performance.now(),
          cOutline: outlines.some(rect => Math.abs(rect.x - origin.x - 65) < 12),
          bDestination: natives.some(rect => Math.abs(rect.x - origin.x - 250) < 15 &&
            Math.abs(rect.y - origin.y - (330 - 70 - 27)) < 18),
          outlines: outlines.map(rect => rect.toJSON()),
          nativeDestinations: natives.map(rect => rect.toJSON()), textInk, sourceCovers, sprites,
          clips, destinationClips,
          shownRevision: document.querySelector('.oo-pdf-page-surface')
            ?.getAttribute('data-shown-revision'),
          canvasRevision: document.querySelector('.oo-pdf-page-canvas')
            ?.getAttribute('data-render-revision') });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await releaseCommit(page, 3, true, sourceId);
    await expect.poll(() => revision(page)).toBe(3);
    await expect.poll(() => page.evaluate(() => (window as any).__rs1BRestoreFrames
      .some((frame: any) => !frame.cOutline)), { timeout: 10_000 }).toBe(true);
    const frames = await page.evaluate(() => {
      (window as any).__rs1BRestoreWatch = false;
      return (window as any).__rs1BRestoreFrames;
    });
    writeFileSync(path.join(artifacts, 'rs1-b-accepted-c-rejected-first-frames.json'),
      JSON.stringify(frames, null, 2));
    const restored = await snapshot(page, surface, 'rs1-b-accepted-c-rejected-restored-b');
    const firstWithoutC = frames.find((frame: any) => !frame.cOutline);
    expect(firstWithoutC?.bDestination && firstWithoutC.sprites.some(
      (sprite: any) => sprite.visible) && firstWithoutC.clips.some(
      (clip: string) => clip.startsWith('url(')) && firstWithoutC.destinationClips.some(
      (clip: any) => clip.width > 0 && clip.height > 0 &&
        firstWithoutC.nativeDestinations.some((rect: Rect) =>
          Math.abs(clip.x + clip.clipX - rect.x) <= 1.5 &&
          Math.abs(clip.y + clip.clipY - rect.y) <= 1.5)) &&
      firstWithoutC.textInk.every((entry: any) => !entry.visible) &&
      firstWithoutC.sourceCovers.every((entry: any) => !entry.visible) &&
      firstWithoutC.shownRevision === '0',
    'the first frame without C must already show B geometry and clipped sprite at P2')
      .toBe(true);
    expect(yellowInk(restored.png, { x: 250, y: 70, width: 151, height: 27 }))
      .toBeGreaterThan(p0Ink / 3);
    expect(yellowInk(restored.png, { x: 65, y: 70, width: 151, height: 27 }))
      .toBeLessThan(p0Ink / 3);
    expect(yellowInk(restored.png, { x: 65, y: 144, width: 151, height: 27 }),
      'P0 native source must remain cleaned when B is restored')
      .toBeLessThan(p0Ink / 3);
    await releaseTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', '3', { timeout: 30_000 });
    await assertExportMatches(page, 'p3', 'rs1-b-accepted-c-rejected');
  });

test('RS1 cancelling armed C immediately restores B while B native paint is gated',
  async ({ page }) => {
    test.setTimeout(180_000);
    const { surface, sourceId, p0Ink } = await prepareParkedC(page, 'rs1-c-cancelled');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    const restored = await snapshot(page, surface, 'rs1-c-cancelled-restored-b');
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    const cOutlineX = surfaceBox!.x + 65 * surfaceBox!.width / 460;
    expect(restored.outlines.filter(entry => entry.visible &&
      Math.abs(entry.rect.x - cOutlineX) < 12).length,
    'cancelled C must leave no own destination outline').toBe(0);
    expect(restored.compositions.length).toBe(1);
    expect(restored.compositions[0].spriteVisible &&
      restored.compositions[0].destinationClip.width > 0 &&
      restored.compositions[0].destinationClip.height > 0 &&
      restored.nativeDestinations.some(entry => entry.geometry),
    'B composition sprite and nonzero destination clip must be restored').toBe(true);
    expect(restored.textInk.every(entry => !entry.visible) &&
      restored.sourceCovers.every(entry => !entry.visible) &&
      restored.shownRevision === '0',
    'restored B paint must belong to held composition over unchanged R0 canvas')
      .toBe(true);
    expect(yellowInk(restored.png, { x: 250, y: 70, width: 151, height: 27 }),
      'B native destination must return at P2 immediately after C cancellation')
      .toBeGreaterThan(p0Ink / 3);
    expect(yellowInk(restored.png, { x: 65, y: 70, width: 151, height: 27 }))
      .toBeLessThan(p0Ink / 3);
    expect(yellowInk(restored.png, { x: 65, y: 144, width: 151, height: 27 }),
      'P0 native source must remain cleaned when B is restored after cancel')
      .toBeLessThan(p0Ink / 3);
    expect(restored.status.length).toBeLessThanOrEqual(1);
    await releaseCommit(page, 1, false, sourceId);
    await allowRemainingCommits(page);
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(3);
    await releaseTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', '3', { timeout: 30_000 });
    await assertExportMatches(page, 'p3', 'rs1-c-cancelled');
  });
