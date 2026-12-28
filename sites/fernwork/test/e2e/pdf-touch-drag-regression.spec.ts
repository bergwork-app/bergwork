import { expect, Locator, Page, test } from '@playwright/test';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf, selectAllObjects, selectableTypeState, setSelectableType, rotatePage } from './util';

async function openForSelection(page: Page, file = 'text-basic.pdf') {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function exportedHelloWorldScale(page: Page, prefix: string) {
  const download = await clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, prefix);
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(download.bytes),
    isEvalSupported: false,
    standardFontDataUrl: `${resolve('tools/vendor/pdf-runtime/standard_fonts')}/`,
  }).promise;
  try {
    // Native frame reflow may expose one PDF.js item per glyph. Require the
    // complete unique target and check EVERY target glyph's physical scale;
    // an exact single-item lookup incorrectly rejected this valid export.
    const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((item: any) => item.str?.trim());
    const expected = 'HelloWorld';
    const matches: any[][] = [];
    for (let start = 0; start < items.length; start += 1) {
      let text = '';
      for (let end = start; end < items.length; end += 1) {
        text += items[end].str.replace(/\s+/gu, '');
        if (!expected.startsWith(text)) break;
        if (text === expected) { matches.push(items.slice(start, end + 1)); break; }
      }
    }
    expect(matches, 'complete unique Hello World character stream').toHaveLength(1);
    const scales = matches[0].map(item => Math.hypot(item.transform[0], item.transform[1]));
    for (const scale of scales) expect(scale).toBeCloseTo(scales[0], 4);
    return scales[0];
  } finally {
    await pdf.destroy();
  }
}

async function exportCurrentPdf(page: Page, prefix: string) {
  return clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, prefix);
}

async function expectCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 15_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

async function rotateRight(page: Page, degrees: number) {
  for (let angle = 0; angle < degrees; angle += 90) {
    const before = await revision(page);
    await rotatePage(page, 'right');
    await expectCommit(page, before);
  }
}

let nextRawTouchId = 1;

async function touchDrag(page: Page, target: Locator, dx: number, dy: number) {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  expect(await target.evaluate((element, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit === element || element.contains(hit);
  }, { x, y }), 'touch drag target owns its center hit point').toBe(true);
  const requestedDistance = Math.hypot(dx, dy);
  // Chromium's synthesized touch-scroll gesture crosses a 15 CSS-pixel
  // compositor slop radius before applying the requested scroll distance.
  // Remove that radial slop from the protocol vector so the delivered pointer
  // displacement remains the caller's requested drag vector.
  expect(requestedDistance).toBeGreaterThan(15);
  const protocolScale = (requestedDistance - 15) / requestedDistance;
  await target.evaluate(element => {
    const proof: any = { down: null, last: null, up: null, cancelled: false };
    const ownsTarget = (event: PointerEvent) => event.target === element || element.contains(event.target as Node);
    const record = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !ownsTarget(event)) return;
      const sample = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      if (event.type === 'pointerdown') proof.down = sample;
      if (event.type === 'pointermove') proof.last = sample;
      if (event.type === 'pointerup') proof.up = sample;
      if (event.type === 'pointercancel') proof.cancelled = true;
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      document.addEventListener(type, record as EventListener, true);
    }
    (window as any).__synthesizedTouchDragProof = proof;
    (window as any).__synthesizedTouchDragProofCleanup = () => {
      for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
        document.removeEventListener(type, record as EventListener, true);
      }
      delete (window as any).__synthesizedTouchDragProofCleanup;
    };
  });
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.synthesizeScrollGesture', {
      x: Math.round(x),
      y: Math.round(y),
      xDistance: dx * protocolScale,
      yDistance: dy * protocolScale,
      speed: 300,
      preventFling: true,
      gestureSourceType: 'touch',
    });
  } finally {
    try {
      await session.detach();
    } finally {
      await page.evaluate(() => (window as any).__synthesizedTouchDragProofCleanup?.());
    }
  }
  const proof = await page.evaluate(() => (window as any).__synthesizedTouchDragProof);
  expect(proof?.cancelled, 'native touch gesture is not cancelled').toBe(false);
  expect(proof?.down, 'native touch gesture emits pointerdown on the handle').toBeTruthy();
  expect(proof?.up, 'native touch gesture emits pointerup on the handle').toBeTruthy();
  expect(proof.up.pointerId).toBe(proof.down.pointerId);
  const deliveredDx = proof.up.x - proof.down.x;
  const deliveredDy = proof.up.y - proof.down.y;
  for (const [requested, delivered, axis] of [[dx, deliveredDx, 'x'], [dy, deliveredDy, 'y']] as const) {
    if (requested !== 0) {
      expect(Math.sign(delivered), `native touch ${axis} direction`).toBe(Math.sign(requested));
    }
    expect(delivered, `native touch ${axis} distance`).toBeCloseTo(requested, 0);
  }
}

async function pacedTouchTap(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  await expect(target).toBeEnabled();
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  expect(await target.evaluate((element, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit === element || element.contains(hit);
  }, { x, y }), 'touch target owns its center hit point').toBe(true);
  const touchId = nextRawTouchId++;
  const point = {
    id: touchId,
    x: Math.round(x),
    y: Math.round(y),
    radiusX: 2,
    radiusY: 2,
    force: 1,
  };
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point],
    });
    // Keep the contact observable rather than sending both protocol events in
    // one zero-duration burst.
    await page.waitForTimeout(50);
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await session.detach();
  }
}

async function cancelledTouchDrag(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  const touchId = nextRawTouchId++;
  const point = (px: number, py: number) => ({ id: touchId, x: Math.round(px), y: Math.round(py), radiusX: 2, radiusY: 2, force: 1 });
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(x, y)] });
    await page.waitForTimeout(18);
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(x + 18, y + 14)] });
    await page.waitForTimeout(18);
    await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  } finally {
    await session.detach();
  }
}

async function shiftDrag(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
}

async function createRectangle(page: Page) {
  await selectPdfTool(page, 'Rect');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  const before = await revision(page);
  await page.mouse.move(box!.x + 120, box!.y + 140);
  await page.mouse.down();
  await page.mouse.move(box!.x + 220, box!.y + 210, { steps: 6 });
  await page.mouse.up();
  await expectCommit(page, before);
  await selectAllObjects(page);
  return page.locator('.oo-pdf-object.type-rect').first();
}

test.describe('touch object dragging keeps capture on the object wrapper', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('mobile Undo generates a compatibility click before raw CDP touch injection', async ({ page }) => {
    await openForSelection(page);
    const beforeRotate = await revision(page);
    await rotatePage(page, 'right');
    await expectCommit(page, beforeRotate);
    const beforeUndo = await revision(page);
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).tap();
    await expectCommit(page, beforeUndo);
  });

  for (const angle of [0, 90, 180, 270]) {
    for (const kind of ['original text', 'native path'] as const) {
      test(`${kind} commits repeated touch drags after ${angle} degree page rotation`, async ({ page }) => {
        await openForSelection(page, kind === 'native path' ? resolve('test/fixtures/ux-audit-objects.pdf') : undefined);
        await rotateRight(page, angle);
        if (kind === 'native path') {
          await setSelectableType(page, 'Paths', true);
        }
        const object = page.locator(kind === 'original text'
          ? '.oo-pdf-textbox[data-source-text="Hello World"]'
          : '.oo-pdf-native-object.type-path').first();
        await object.scrollIntoViewIfNeeded();
        await object.tap();
        await expect(object).toHaveClass(/is-selected/);

        for (let attempt = 0; attempt < 2; attempt += 1) {
          const beforeBox = await object.boundingBox();
          const beforeRevision = await revision(page);
          const dx = angle === 90 || angle === 180 ? -24 : 24;
          const dy = angle === 180 || angle === 270 ? -18 : 18;
          await touchDrag(page, object, dx, dy);
          await expectCommit(page, beforeRevision);
          const afterBox = await object.boundingBox();
          expect(afterBox!.x - beforeBox!.x).toBeCloseTo(dx, 0);
          expect(afterBox!.y - beforeBox!.y).toBeCloseTo(dy, 0);
        }
      });
    }
  }

  test('selected text keeps its touch drag when the layer reorders the same line', async ({ page }) => {
    await openForSelection(page);
    await rotateRight(page, 270);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').first();
    await line.tap();
    await expect(line).toHaveClass(/is-selected/);
    const before = (await line.boundingBox())!;
    const start = await revision(page);
    // Reproduce a layer reconciliation while the first touch move is inside
    // the drag threshold. The node stays the same, but capture can be lost.
    await line.evaluate(node => {
      node.addEventListener('pointermove', () => {
        node.parentNode!.appendChild(node);
        node.setAttribute('data-test-reordered', 'yes');
      }, { once: true });
    });
    await touchDrag(page, line, 24, -18);
    await expect(line).toHaveAttribute('data-test-reordered', 'yes');
    await expectCommit(page, start);
    const after = (await line.boundingBox())!;
    expect(after.x - before.x).toBeCloseTo(24, 0);
    expect(after.y - before.y).toBeCloseTo(-18, 0);
  });

  for (const kind of ['original text', 'native path'] as const) {
    test(`${kind} rolls back a genuine touch cancellation and accepts the next drag`, async ({ page }) => {
      await openForSelection(page, kind === 'native path' ? resolve('test/fixtures/ux-audit-objects.pdf') : undefined);
      await rotateRight(page, 90);
      if (kind === 'native path') await expect(await selectableTypeState(page, 'Paths')).toBe(true);
      const object = page.locator(kind === 'original text'
        ? '.oo-pdf-textbox[data-source-text="Hello World"]'
        : '.oo-pdf-native-object.type-path').first();
      await object.scrollIntoViewIfNeeded();
      await object.tap();
      const beforeBox = await object.boundingBox();
      const beforeRevision = await revision(page);
      await cancelledTouchDrag(page, object);
      await expect.poll(() => revision(page)).toBe(beforeRevision);
      const cancelledBox = await object.boundingBox();
      expect(cancelledBox!.x).toBeCloseTo(beforeBox!.x, 0);
      expect(cancelledBox!.y).toBeCloseTo(beforeBox!.y, 0);

      await touchDrag(page, object, -24, 18);
      await expectCommit(page, beforeRevision);
    });
  }

  test('a second touch cancels freehand ink and the next single-touch stroke commits', async ({ page }) => {
    await openForSelection(page);
    await selectPdfTool(page, 'Draw');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    expect(box).toBeTruthy();
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    const primaryTouchId = nextRawTouchId++;
    const secondaryTouchId = nextRawTouchId++;
    const point = (px: number, py: number, id = primaryTouchId) => ({ id, x: Math.round(px), y: Math.round(py), radiusX: 2, radiusY: 2, force: 1 });
    const session = await page.context().newCDPSession(page);
    const before = await revision(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(x, y)] });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(x + 18, y + 12)] });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [point(x + 18, y + 12), point(x + 48, y + 12, secondaryTouchId)],
      });
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => revision(page)).toBe(before);
      await expect(page.locator('.oo-pdf-object.is-draft, .oo-pdf-object.type-draw:not(.is-draft)')).toHaveCount(0);

      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(x, y)] });
      for (let step = 1; step <= 8; step += 1) {
        await page.waitForTimeout(18);
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(x + step * 4, y + step * 3)] });
      }
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expectCommit(page, before);
      await expect(page.locator('.oo-pdf-object.type-draw')).toHaveCount(1);
    } finally {
      await session.detach();
    }
  });
});

test.describe('mobile PDF controls', () => {
  for (const width of [320, 390, 760]) {
    test(`Layers remains directly discoverable at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await openForSelection(page);
      // Phones keep Layers as a direct top bar button (not in "More document actions").
      const topbar = page.locator('.oo-pdf-topbar');
      const layers = topbar.getByRole('button', { name: 'Properties', exact: true });
      await expect(layers).toBeVisible();
      await expect(layers).toBeInViewport({ ratio: 1 });
      await layers.click();
      await expect(page.getByRole('searchbox', { name: 'Find a layer' })).toBeVisible();
      // Neither floating bar scrolls sideways or cuts off a control.
      for (const bar of [topbar, page.locator('.oo-pdf-toolbar')]) {
        const metrics = await bar.evaluate((node) => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
      }
      await page.screenshot({ path: testInfo.outputPath(`mobile-layers-${width}.png`), fullPage: true });
    });
  }

  test('page rotation controls use distinct directional icons', async ({ page }) => {
    await openForSelection(page);
    const left = await page.getByRole('button', { name: 'Rotate page left', exact: true }).locator('svg').innerHTML();
    const right = await page.getByRole('button', { name: 'Rotate page right', exact: true }).locator('svg').innerHTML();
    expect(left).not.toBe(right);
  });

  for (const width of [320, 390]) {
    test(`Draw Signature traps focus and clears mobile chrome at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await openForSelection(page);
      await selectPdfTool(page, 'Visual signature');
      const opener = page.getByLabel('Visual signature options').getByRole('button', { name: 'Draw', exact: true });
      await opener.click();
      const dialog = page.getByRole('dialog', { name: 'Draw signature', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      await expect(dialog).toBeInViewport({ ratio: 1 });
      // The dialog stays clear of the floating canvas toolbar at the bottom.
      const toolbar = page.locator('.oo-pdf-toolbar');
      const geometry = await page.evaluate(() => {
        const dialogRect = document.querySelector('.oo-pdf-sign-modal')?.getBoundingClientRect();
        const toolbarRect = document.querySelector('.oo-pdf-toolbar.is-floating')?.getBoundingClientRect();
        return { dialogBottom: dialogRect?.bottom || 0, toolbarTop: toolbarRect?.top || 0 };
      });
      expect(geometry.dialogBottom).toBeLessThanOrEqual(geometry.toolbarTop + 1);
      await expect(toolbar).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`draw-signature-focus-${width}.png`), fullPage: true });
      await page.keyboard.press('Shift+Tab');
      await expect(dialog.locator('button:not(:disabled), input:not(:disabled), select:not(:disabled)').last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
    });
  }

  test('medium-width canvas toolbar does not overflow', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openForSelection(page);
    const toolbar = page.locator('.oo-pdf-toolbar');
    const metrics = await toolbar.evaluate((node) => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  });

  test('Escape cancels an in-progress freehand stroke', async ({ page }) => {
    await openForSelection(page);
    await selectPdfTool(page, 'Draw');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    const before = await revision(page);
    await page.mouse.move(box!.x + 100, box!.y + 100);
    await page.mouse.down();
    await page.mouse.move(box!.x + 140, box!.y + 130, { steps: 5 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(() => revision(page)).toBe(before);
    await expect(page.locator('.oo-pdf-object.is-draft, .oo-pdf-object.type-draw:not(.is-draft)')).toHaveCount(0);
  });
});

test.describe('constrained moves and rotated touch resize', () => {
  for (const angle of [0, 90]) {
    for (const kind of ['text', 'image', 'native path', 'annotation'] as const) {
      test(`Shift-drag constrains ${kind} to its dominant axis after ${angle} degree rotation`, async ({ page }) => {
        await openForSelection(page, ['image', 'native path'].includes(kind) ? resolve('test/fixtures/ux-audit-objects.pdf') : undefined);
        await rotateRight(page, angle);
        if (kind === 'native path') await expect(await selectableTypeState(page, 'Paths')).toBe(true);
        const object = kind === 'annotation'
          ? await createRectangle(page)
          : page.locator(kind === 'text'
            ? '.oo-pdf-textbox[data-source-text="Hello World"]'
            : kind === 'image'
              ? '.oo-pdf-imagebox'
              : '.oo-pdf-native-object.type-path').first();
        await object.scrollIntoViewIfNeeded();
        await object.click();
        const beforeBox = await object.boundingBox();
        const beforeRevision = await revision(page);
        await shiftDrag(page, object, 40, 15);
        await expectCommit(page, beforeRevision);
        const afterBox = await object.boundingBox();
        expect(afterBox!.x - beforeBox!.x).toBeCloseTo(40, 0);
        expect(afterBox!.y - beforeBox!.y).toBeCloseTo(0, 0);
      });
    }

    test(`Shift-drag constrains a multi-selection after ${angle} degree rotation`, async ({ page }) => {
      await openForSelection(page);
      await rotateRight(page, angle);
      const texts = page.locator('.oo-pdf-textbox');
      await texts.nth(0).click();
      await texts.nth(1).click({ modifiers: ['Shift'] });
      const selection = page.locator('.oo-pdf-multi-selection');
      await expect(selection).toBeVisible();
      const beforeBox = await selection.boundingBox();
      const beforeRevision = await revision(page);
      // Drag a selected member, as a user does: pressing any selected object
      // moves the whole selection. The frame's geometric centre can lie on an
      // unselected object between the members (here on the rotated page), and
      // pressing that object correctly selects and drags it alone.
      const member = page.locator('.oo-pdf-textbox.is-selected').first();
      await shiftDrag(page, member, 38, 13);
      await expectCommit(page, beforeRevision);
      const afterBox = await selection.boundingBox();
      expect(afterBox!.x - beforeBox!.x).toBeCloseTo(38, 0);
      expect(afterBox!.y - beforeBox!.y).toBeCloseTo(0, 0);
    });
  }

  test('Escape rolls back a constrained rotated text move atomically', async ({ page }) => {
    await openForSelection(page);
    await rotateRight(page, 90);
    const object = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').first();
    await object.click();
    const beforeBox = await object.boundingBox();
    const beforeRevision = await revision(page);
    const x = beforeBox!.x + beforeBox!.width / 2;
    const y = beforeBox!.y + beforeBox!.height / 2;
    await page.mouse.move(x, y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(x + 44, y + 16, { steps: 6 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect.poll(() => revision(page)).toBe(beforeRevision);
    const cancelledBox = await object.boundingBox();
    expect(cancelledBox!.x).toBeCloseTo(beforeBox!.x, 0);
    expect(cancelledBox!.y).toBeCloseTo(beforeBox!.y, 0);
  });

  test.describe('coarse pointer handles', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    for (const kind of ['text', 'image', 'annotation'] as const) {
      test(`touch-resizes rotated ${kind} without changing text font size`, async ({ page }, testInfo) => {
        await openForSelection(page, kind === 'image' ? resolve('test/fixtures/ux-audit-objects.pdf') : undefined);
        await rotateRight(page, 90);
        const object = kind === 'annotation'
          ? await createRectangle(page)
          : page.locator(kind === 'text' ? '.oo-pdf-textbox[data-source-text="Hello World"]' : '.oo-pdf-imagebox').first();
        await object.scrollIntoViewIfNeeded();
        await object.tap();
        const beforeBox = await object.boundingBox();
        const beforeFontScale = kind === 'text' ? await exportedHelloWorldScale(page, 'touch-resize-before') : 0;
        const beforeRevision = await revision(page);
        await touchDrag(page, object.locator('.oo-pdf-resize.se'), 30, 22);
        await expectCommit(page, beforeRevision);
        const afterBox = await object.boundingBox();
        expect(Math.abs(afterBox!.width - beforeBox!.width) + Math.abs(afterBox!.height - beforeBox!.height)).toBeGreaterThan(10);
        if (kind === 'text') {
          const afterFontScale = await exportedHelloWorldScale(page, 'touch-resize-after');
          expect(afterFontScale).toBeCloseTo(beforeFontScale, 3);
          for (const action of ['Undo', 'Redo'] as const) {
            const historyRevision = await revision(page);
            const diagnoseTouchUndo = action === 'Undo';
            if (diagnoseTouchUndo) {
              await page.evaluate(() => {
                const button = document.querySelector<HTMLButtonElement>('.oo-pdf-topbar button[aria-label="Undo"]');
                const identity = (node: EventTarget | null) => {
                  if (!(node instanceof Element)) return String(node);
                  return {
                    tag: node.tagName,
                    id: node.id,
                    className: node.getAttribute('class'),
                    ariaLabel: node.getAttribute('aria-label'),
                    role: node.getAttribute('role'),
                  };
                };
                const rect = button?.getBoundingClientRect();
                const state: any = {
                  before: {
                    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
                    session: { ...(window as any).__fernworkPdfSession },
                    shell: Object.fromEntries([...document.querySelector('.oo-pdf-shell')?.attributes || []]
                      .map(attribute => [attribute.name, attribute.value])),
                    button: button ? {
                      identity: identity(button),
                      disabled: button.disabled,
                      ariaDisabled: button.getAttribute('aria-disabled'),
                      rect: rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                      centerHit: rect ? identity(document.elementFromPoint(
                        rect.x + rect.width / 2,
                        rect.y + rect.height / 2,
                      )) : null,
                    } : null,
                  },
                  events: [],
                };
                const record = (phase: string) => (event: Event) => {
                  const touch = event instanceof TouchEvent
                    ? event.changedTouches[0] || event.touches[0]
                    : null;
                  const pointer = event instanceof PointerEvent ? event : null;
                  const currentButton = document.querySelector<HTMLButtonElement>('.oo-pdf-topbar button[aria-label="Undo"]');
                  state.events.push({
                    phase,
                    type: event.type,
                    timeStamp: event.timeStamp,
                    target: identity(event.target),
                    currentTarget: identity(event.currentTarget),
                    targetIsOriginalUndo: event.target === button || Boolean(button?.contains(event.target as Node)),
                    originalUndoConnected: button?.isConnected ?? false,
                    originalIsCurrentUndo: button === currentButton,
                    defaultPrevented: event.defaultPrevented,
                    cancelable: event.cancelable,
                    pointerType: pointer?.pointerType,
                    pointerId: pointer?.pointerId,
                    isPrimary: pointer?.isPrimary,
                    touchIdentifier: touch?.identifier,
                    touches: event instanceof TouchEvent ? event.touches.length : null,
                    changedTouches: event instanceof TouchEvent ? event.changedTouches.length : null,
                    clientX: pointer?.clientX ?? touch?.clientX ?? null,
                    clientY: pointer?.clientY ?? touch?.clientY ?? null,
                    movementFromCenter: rect && (pointer || touch) ? {
                      x: (pointer?.clientX ?? touch?.clientX ?? 0) - (rect.x + rect.width / 2),
                      y: (pointer?.clientY ?? touch?.clientY ?? 0) - (rect.y + rect.height / 2),
                    } : null,
                  });
                };
                for (const type of [
                  'touchstart', 'touchmove', 'touchend', 'touchcancel',
                  'pointerdown', 'pointermove', 'pointerup', 'pointercancel',
                  'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick',
                ]) {
                  document.addEventListener(type, record('capture'), { capture: true, passive: true });
                  document.addEventListener(type, record('bubble'), { capture: false, passive: true });
                  // Window bubble runs after document and application bubble
                  // listeners, exposing final preventDefault state.
                  window.addEventListener(type, record('window-bubble'), { capture: false, passive: true });
                }
                (window as any).__touchUndoDiagnostic = state;
              });
            }
            try {
              // Phones: Redo lives in "More document actions".
              const more = page.getByRole('button', { name: 'More document actions', exact: true });
              if (action === 'Redo') await more.tap();
              await pacedTouchTap(
                page,
                action === 'Redo'
                  ? page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: action, exact: true })
                  : page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: action, exact: true }),
              );
              await expectCommit(page, historyRevision);
              if (action === 'Redo') await more.tap();
              await expect(object).toHaveClass(/is-selected/);
              await expect(object.locator('.oo-pdf-resize.se')).toBeVisible();
            } finally {
              if (diagnoseTouchUndo) {
                const evidence = await page.evaluate(() => {
                  const state: any = (window as any).__touchUndoDiagnostic || {};
                  const shell = document.querySelector('.oo-pdf-shell');
                  const session = (window as any).__fernworkPdfSession;
                  return {
                    ...state,
                    after: {
                      revision: Number(session?.revision || 0),
                      session: session ? { ...session } : null,
                      shell: Object.fromEntries([...shell?.attributes || []]
                        .map(attribute => [attribute.name, attribute.value])),
                    },
                  };
                });
                await testInfo.attach('touch-undo-event-diagnostic', {
                  body: Buffer.from(JSON.stringify(evidence, null, 2)),
                  contentType: 'application/json',
                });
              }
            }
          }
          const continuedRevision = await revision(page);
          await touchDrag(page, object.locator('.oo-pdf-resize.se'), 18, 14);
          await expectCommit(page, continuedRevision);
          expect(await exportedHelloWorldScale(page, 'touch-resize-history-continued'))
            .toBeCloseTo(beforeFontScale, 3);
        }
      });
    }
  });
});

test.describe('creation affordance lifecycle gaps', () => {
  for (const tool of ['Rect', 'Ellipse', 'Arrow', 'Highlight']) {
    test(`${tool} rolls back an interrupted drag`, async ({ page }) => {
      await openForSelection(page);
      const surface = page.locator('.oo-pdf-page-surface').first();
      const box = await surface.boundingBox();
      const type = tool.toLowerCase();
      const objects = page.locator(`.oo-pdf-object.type-${type}`);
      const beforeRevision = await revision(page);
      await selectPdfTool(page, tool);

      await page.mouse.move(box!.x + 150, box!.y + 190);
      await page.mouse.down();
      await page.mouse.move(box!.x + 230, box!.y + 245, { steps: 5 });
      await expect(page.locator(`.oo-pdf-object.is-draft.type-${type}`)).toHaveCount(1);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await expect(objects).toHaveCount(0);
      await expect.poll(() => revision(page)).toBe(beforeRevision);
    });
  }

  test('390px comment editor receives focus and survives delete, undo, export, and reopen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openForSelection(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    const before = await revision(page);
    await selectPdfTool(page, 'Comment');
    await page.mouse.click(box!.x + box!.width * 0.55, box!.y + box!.height * 0.35);
    const editor = page.locator('.oo-pdf-comment-popover textarea').first();
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await editor.fill('Mobile review note');
    await editor.blur();
    await expectCommit(page, before);
    const comment = page.locator('.oo-pdf-object.type-comment').first();
    await comment.focus();
    const beforeDelete = await revision(page);
    await page.keyboard.press('Delete');
    await expectCommit(page, beforeDelete);
    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(0);
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
    const download = await exportCurrentPdf(page, 'mobile-comment-lifecycle');
    await uploadPdf(page, download.path);
    await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
  });

  test('typed visual signature survives delete, undo, export, and reopen', async ({ page }, info) => {
    const raster = (path: string, label: string) => {
      const prefix = info.outputPath(label);
      execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
      return createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex');
    };
    const assertPaintedSignature = (path: string) => {
      // MuPDF's draw text device honors the appearance clip; PDF Contents and
      // Poppler text extraction alone can include a wholly clipped second line.
      const painted = execFileSync('mutool', ['draw', '-F', 'txt', path, '1'], { encoding: 'utf8' });
      expect(painted.replace(/\s+/gu, ' ')).toContain('Lifecycle Signer');
    };
    const assertSignatureContent = async (bytes: Buffer) => {
      const pdf = await PDFDocument.load(bytes);
      const annotations = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
      const signatures = Array.from({ length: annotations.size() }, (_, index) => annotations.lookup(index, PDFDict))
        .filter(annotation => {
          const contents = annotation.lookup(PDFName.of('Contents'));
          return (contents instanceof PDFString || contents instanceof PDFHexString)
            && contents.decodeText() === 'Lifecycle Signer';
        });
      expect(signatures).toHaveLength(1);
      expect(signatures[0].get(PDFName.of('Subtype'))?.toString()).toBe('/FreeText');
      const appearance = signatures[0].lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
      expect(appearance).toBeInstanceOf(PDFRawStream);
      expect(decodePDFRawStream(appearance as PDFRawStream).decode().length).toBeGreaterThan(0);
    };
    await openForSelection(page);
    await selectPdfTool(page, 'Visual signature');
    const options = page.getByLabel('Visual signature options');
    await options.getByLabel('Text').fill('Lifecycle Signer');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    const before = await revision(page);
    await page.mouse.click(box!.x + box!.width * 0.45, box!.y + box!.height * 0.45);
    await expectCommit(page, before);
    const signature = page.locator('.oo-pdf-object.type-signature').first();
    const inlineEditor = signature.locator('textarea');
    if (await inlineEditor.isVisible()) await inlineEditor.press('Control+Enter');
    const original = await exportCurrentPdf(page, 'visual-signature-before-delete');
    await assertSignatureContent(original.bytes);
    assertPaintedSignature(original.path);
    const originalRaster = raster(original.path, 'signature-before-delete');
    await signature.focus();
    const beforeDelete = await revision(page);
    await page.keyboard.press('Delete');
    await expectCommit(page, beforeDelete);
    await expect(page.locator('.oo-pdf-object.type-signature')).toHaveCount(0);
    const deleted = await exportCurrentPdf(page, 'visual-signature-deleted');
    expect(raster(deleted.path, 'signature-deleted')).not.toBe(originalRaster);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('.oo-pdf-object.type-signature')).toHaveCount(1);
    const download = await exportCurrentPdf(page, 'visual-signature-lifecycle');
    await assertSignatureContent(download.bytes);
    assertPaintedSignature(download.path);
    expect(raster(download.path, 'signature-restored')).toBe(originalRaster);
    await uploadPdf(page, download.path);
    // Native annotation paint is in the PDFium tile, not overlay DOM text.
    await expect(page.locator('.oo-pdf-object.type-text')).toHaveAttribute('aria-label', 'Text: Lifecycle Signer');
    const reopened = await exportCurrentPdf(page, 'visual-signature-cold-reopen');
    await assertSignatureContent(reopened.bytes);
    assertPaintedSignature(reopened.path);
    expect(raster(reopened.path, 'signature-cold-reopen')).toBe(originalRaster);
  });
});

test.describe('single-object canvas rotation handles', () => {
  for (const angle of [0, 90]) {
    for (const kind of ['image', 'native path', 'annotation'] as const) {
      test(`${kind} pointer rotation commits once and survives export/reopen on a ${angle} degree page`, async ({ page }) => {
        test.setTimeout(120_000);
        await openForSelection(page, kind === 'annotation' ? undefined : resolve('test/fixtures/ux-audit-objects.pdf'));
        await rotateRight(page, angle);
        const object = kind === 'annotation'
          ? await createRectangle(page)
          : page.locator(kind === 'image' ? '.oo-pdf-imagebox' : '.oo-pdf-native-object.type-path').first();
        await object.scrollIntoViewIfNeeded();
        await object.click();
        const handle = object.getByRole('button', { name: /Rotate/ });
        await expect(handle).toBeVisible();
        const before = await revision(page);
        await touchDrag(page, handle, 34, 24);
        await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
        await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
        const exported = await exportCurrentPdf(page, `rotate-${kind.replace(' ', '-')}-${angle}`);
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect.poll(() => revision(page)).toBe(before + 2);
        await uploadPdf(page, exported.path);
        await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      });
    }
  }

  test.describe('mobile reachability', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    test('rotation handles remain visible and expose 44px targets for text, image, path and shape', async ({ page }) => {
      await openForSelection(page);
      const text = page.locator('.oo-pdf-textbox').first();
      await text.scrollIntoViewIfNeeded();
      await text.tap();
      expect((await text.getByRole('button', { name: /Rotate/ }).boundingBox())!.width).toBeGreaterThanOrEqual(44);
      await uploadPdf(page, resolve('test/fixtures/ux-audit-objects.pdf'));
      await selectAllObjects(page);
      for (const selector of ['.oo-pdf-imagebox', '.oo-pdf-native-object.type-path']) {
        const object = page.locator(selector).first();
        await object.scrollIntoViewIfNeeded();
        await object.tap();
        const handle = object.getByRole('button', { name: /Rotate/ });
        await expect(handle).toBeVisible();
        expect((await handle.boundingBox())!.width).toBeGreaterThanOrEqual(44);
      }
      const shape = await createRectangle(page);
      await shape.tap();
      const shapeHandle = shape.getByRole('button', { name: /Rotate/ });
      await expect(shapeHandle).toBeVisible();
      expect((await shapeHandle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    });
  });
});
