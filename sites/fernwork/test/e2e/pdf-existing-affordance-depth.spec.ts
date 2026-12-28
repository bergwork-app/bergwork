import { Browser, expect, Locator, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { clickAndDownload, openDetails, openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, selectAllObjects, rotatePage } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}
async function open(page: Page, path = 'text-basic.pdf') {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}
async function download(page: Page, name: string) {
  const result = await clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, name);
  validatePdfWithExternalReaders(result.path); return result;
}
async function drag(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox(); expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2; const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 }); await page.mouse.up();
}
let nextTouchId = 500;
async function pacedTouchArc(page: Page, target: Locator, center: { x: number; y: number }, radians: number) {
  const box = await target.boundingBox(); expect(box).toBeTruthy();
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  const radius = Math.hypot(start.x - center.x, start.y - center.y);
  const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
  const id = nextTouchId++;
  // CSS pixels may be fractional. Rounded points turned the arc by up to 0.7 px / radius more or less than asked
  // (15.6 instead of 15 degrees at this handle's radius), more than the 0.005 rad the check below allows.
  const point = (angle: number) => ({ id, x: center.x + Math.cos(angle) * radius,
    y: center.y + Math.sin(angle) * radius, radiusX: 2, radiusY: 2, force: 1 });
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(startAngle)] });
    for (let step = 1; step <= 8; step += 1) {
      // A zero-duration CDP burst suppresses Chromium's later compatibility
      // click. Frame pacing models a real contact and keeps history controls usable.
      await page.waitForTimeout(18);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove',
        touchPoints: [point(startAngle + radians * step / 8)] });
    }
    await page.waitForTimeout(18);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}
async function selectRotatedText(page: Page) {
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'); await text.click();
  await openLayers(page);
  const details = page.locator('.oo-pdf-geometry-section'); await openDetails(details);
  const before = await revision(page); const input = details.getByLabel('Angle (°)', { exact: true });
  await input.fill('30'); await input.press('Enter'); await committed(page, before);
  return text;
}
function nativeText(path: string) {
  const result = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-native-text-characters.mjs', path, 'Hello World'], { encoding: 'utf8' }));
  expect(result.text).toBe('HelloWorld'); expect(result.characters).toHaveLength(10);
  const first = result.characters[0].origin;
  return result.characters.map((character: any) => ({ text: character.value, linear: character.matrix.slice(0, 4),
    matrix: character.matrix, origin: character.origin,
    relative: [character.origin[0] - first[0], character.origin[1] - first[1]], size: character.fontSize }));
}
async function resizeAndProve(page: Page, text: Locator, handle: string, dx: number, dy: number, name: string) {
  const beforePdf = await download(page, `${name}-before`); const before = nativeText(beforePdf.path);
  const rev = await revision(page); await drag(page, text.locator(`.oo-pdf-resize.${handle}`), dx, dy); await committed(page, rev);
  const afterPdf = await download(page, `${name}-after`); const after = nativeText(afterPdf.path);
  expect(after.map(item => item.text).join('').replace(/\s+/gu, '')).toBe(before.map(item => item.text).join('').replace(/\s+/gu, ''));
  expect(after).toHaveLength(before.length);
  after.forEach((item, index) => { item.linear.forEach((value, component) => expect(value).toBeCloseTo(before[index].linear[component], 4)); expect(item.size).toBeCloseTo(before[index].size, 4);
    expect(item.relative[0]).toBeCloseTo(before[index].relative[0], 3); expect(item.relative[1]).toBeCloseTo(before[index].relative[1], 3); });
}

test('NW corner resize at 30 degrees preserves relative glyph geometry and font size', async ({ page }) => {
  await open(page); const text = await selectRotatedText(page); await resizeAndProve(page, text, 'nw', -24, -12, 'nw30');
});

test('NE and SW corner resizes at 30 degrees preserve relative glyph geometry and font size', async ({ page }) => {
  // Native text intentionally exposes four corner handles. Independent Width/Height
  // changes are covered through the numeric Geometry controls, not edge handles.
  await open(page); const text = await selectRotatedText(page);
  await resizeAndProve(page, text, 'ne', 20, -12, 'ne30');
  await resizeAndProve(page, text, 'sw', -20, 12, 'sw30');
});

async function freshNativeGeometry(browser: Browser, path: string, baseURL: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL }); const page = await context.newPage();
  try {
    await open(page, path); const object = page.locator('.oo-pdf-native-object.type-path').first(); await object.click();
    await openLayers(page);
    const section = page.locator('.oo-pdf-geometry-section'); await openDetails(section);
    const group = section.getByRole('group', { name: 'Position and size' });
    const value = async (name: string) => Number(await group.getByLabel(name, { exact: true }).inputValue());
    return { x: await value('X'), y: await value('Y'), width: await value('Width'), height: await value('Height'),
      angle: Number((await group.getByLabel('Selection angle').textContent())?.match(/[-\d.]+/)?.[0]) };
  } finally { await context.close(); }
}

test.describe('coarse pointer native path', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('resize cancels without preview residue and then commits', async ({ browser, page }) => {
  await open(page, resolve('test/fixtures/ux-audit-objects.pdf'));
  const path = page.locator('.oo-pdf-native-object.type-path').first(); await path.click();
  const baseURL = new URL(page.url()).origin;
  const baseline = await download(page, 'native-path-touch-before'); const nativeBefore = await freshNativeGeometry(browser, baseline.path, baseURL);
  await path.click();
  const handle = path.locator('.oo-pdf-resize.se'); const box = await handle.boundingBox(); expect(box).toBeTruthy();
  let touchId = 1;
  const point = (x: number, y: number) => ({ id: touchId, x, y, radiusX: 2, radiusY: 2, force: 1 });
  const session = await page.context().newCDPSession(page); const before = await revision(page);
  const visualBeforeCancel = await path.boundingBox(); expect(visualBeforeCancel).toBeTruthy();
  try {
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(box!.x + 10, box!.y + 10)] });
  await page.waitForTimeout(18);
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(box!.x + 38, box!.y + 30)] });
  await page.waitForTimeout(18);
  await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  expect(await revision(page)).toBe(before); await expect(path).not.toHaveAttribute('data-interaction-draft', 'active');
  const visualAfterCancel = await path.boundingBox(); expect(visualAfterCancel).toBeTruthy();
  expect(visualAfterCancel!.x).toBeCloseTo(visualBeforeCancel!.x, 1); expect(visualAfterCancel!.y).toBeCloseTo(visualBeforeCancel!.y, 1);
  expect(visualAfterCancel!.width).toBeCloseTo(visualBeforeCancel!.width, 1); expect(visualAfterCancel!.height).toBeCloseTo(visualBeforeCancel!.height, 1);
  touchId += 1;
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(box!.x + 10, box!.y + 10)] });
  for (let step = 1; step <= 8; step += 1) {
    await page.waitForTimeout(18);
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(
      box!.x + 10 + 30 * step / 8,
      box!.y + 10 + 22 * step / 8,
    )] });
  }
  await page.waitForTimeout(18);
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await committed(page, before);
  const resized = await download(page, 'native-path-touch-resized'); const nativeAfter = await freshNativeGeometry(browser, resized.path, baseURL);
  expect(nativeAfter.x).toBeCloseTo(nativeBefore.x, 3); expect(nativeAfter.y).toBeCloseTo(nativeBefore.y, 3);
  expect(nativeAfter.width).toBeGreaterThan(nativeBefore.width + 1); expect(nativeAfter.height).toBeGreaterThan(nativeBefore.height + 1);
  expect(nativeAfter.angle).toBeCloseTo(nativeBefore.angle, 4);
  const beforeUndo = await revision(page);
  await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).tap();
  await committed(page, beforeUndo);
  const undone = await download(page, 'native-path-touch-undone');
  const nativeUndone = await freshNativeGeometry(browser, undone.path, baseURL);
  expect(nativeUndone.x).toBeCloseTo(nativeBefore.x, 3); expect(nativeUndone.y).toBeCloseTo(nativeBefore.y, 3);
  expect(nativeUndone.width).toBeCloseTo(nativeBefore.width, 3); expect(nativeUndone.height).toBeCloseTo(nativeBefore.height, 3);
  expect(nativeUndone.angle).toBeCloseTo(nativeBefore.angle, 4);
  } finally {
    await session.detach();
  }
  });
});

test.describe('coarse touch rotation', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('paced touch rotates clockwise 15 degrees on page 270 and Undo restores every native glyph', async ({ page }) => {
    await open(page);
    for (let index = 0; index < 3; index += 1) {
      const rev = await revision(page); await rotatePage(page, 'right'); await committed(page, rev);
    }
    const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'); await text.tap();
    const baseline = await download(page, 'touch-page270-rotate-baseline');
    const baselineNative = nativeText(baseline.path); const before = await revision(page);
    const handle = text.getByRole('button', { name: 'Rotate PDF text' }); await handle.scrollIntoViewIfNeeded();
    const handleBox = await handle.boundingBox(); const objectBox = await text.boundingBox();
    expect(handleBox).toBeTruthy(); expect(objectBox).toBeTruthy();
    const hit = await handle.evaluate((node, point) => {
      const top = document.elementFromPoint(point.x, point.y); return top === node || !!top && node.contains(top);
    }, { x: handleBox!.x + handleBox!.width / 2, y: handleBox!.y + handleBox!.height / 2 });
    expect(hit).toBe(true);
    await pacedTouchArc(page, handle, { x: objectBox!.x + objectBox!.width / 2,
      y: objectBox!.y + objectBox!.height / 2 }, Math.PI / 12);
    await committed(page, before);
    const rotatedNative = nativeText((await download(page, 'touch-page270-rotated')).path);
    const displayAngle = (matrix: number[]) => 3 * Math.PI / 2 - Math.atan2(matrix[1], matrix[0]);
    const delta = Math.atan2(Math.sin(displayAngle(rotatedNative[0].matrix) - displayAngle(baselineNative[0].matrix)),
      Math.cos(displayAngle(rotatedNative[0].matrix) - displayAngle(baselineNative[0].matrix)));
    expect(delta).toBeCloseTo(Math.PI / 12, 2);
    const undoRevision = await revision(page); await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true }).tap(); await committed(page, undoRevision);
    const undone = nativeText((await download(page, 'touch-page270-rotate-undone')).path);
    undone.forEach((glyph, index) => {
      glyph.matrix.forEach((value: number, component: number) => expect(value).toBeCloseTo(baselineNative[index].matrix[component], 4));
      glyph.origin.forEach((value: number, axis: number) => expect(value).toBeCloseTo(baselineNative[index].origin[axis], 4));
    });
  });
});

for (const pageAngle of [90, 270]) test(`pointer rotation remains clockwise on a ${pageAngle} degree page and Undo restores native output`, async ({ page }) => {
  await open(page); for (let index = 0; index < pageAngle / 90; index += 1) { const rev = await revision(page);
    await rotatePage(page, 'right'); await committed(page, rev); }
  const text = page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'); await text.click(); await expect(text).toHaveClass(/is-selected/);
  const baseline = await download(page, `page${pageAngle}-rotate-baseline`); const before = await revision(page);
  await expect(text, 'export preserves the selected object').toHaveClass(/is-selected/);
  const handle = text.getByRole('button', { name: 'Rotate PDF text' }); await expect(handle).toBeVisible();
  // Selecting a tall rotated object only scrolls the object itself into view.
  // Bring its outside rotation control below the sticky toolbar as a user can
  // by scrolling; do not dispatch through an occluding toolbar. The
  // Properties panel floats over the right of the viewport, where a
  // "nearest" scroll can leave the handle of text at the page's right edge,
  // so close that panel and pan the handle to the viewport centre first.
  const layersPanel = page.getByRole('complementary', { name: 'Layers and properties' });
  if (await layersPanel.isVisible()) {
    await layersPanel.getByRole('button', { name: 'Close layers', exact: true }).click();
  }
  await expect(layersPanel).toBeHidden();
  await expect(text, 'closing the panel keeps the selection').toHaveClass(/is-selected/);
  await expect(handle).toBeVisible();
  await handle.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox(); const object = await text.boundingBox();
  expect(box).toBeTruthy(); expect(object).toBeTruthy(); const cx = object!.x + object!.width / 2; const cy = object!.y + object!.height / 2;
  const sx = box!.x + box!.width / 2; const sy = box!.y + box!.height / 2; const radius = Math.hypot(sx - cx, sy - cy);
  expect(await handle.evaluate((node, point) => { const hit = document.elementFromPoint(point.x, point.y);
    return hit === node || !!hit && node.contains(hit); }, { x: sx, y: sy }), 'rotation handle is the top pointer hit before drag').toBe(true);
  const angle = Math.atan2(sy - cy, sx - cx) + Math.PI / 12;
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, { steps: 8 }); await page.mouse.up();
  await committed(page, before); const rotated = await download(page, `page${pageAngle}-rotated`);
  const baselineNative = nativeText(baseline.path); const rotatedNative = nativeText(rotated.path);
  expect(rotatedNative).toHaveLength(baselineNative.length);
  const pageRotation = pageAngle * Math.PI / 180;
  const displayAngleOf = (matrix: number[]) => pageRotation - Math.atan2(matrix[1], matrix[0]);
  const normalizedDelta = (value: number) => Math.atan2(Math.sin(value), Math.cos(value));
  expect(normalizedDelta(displayAngleOf(rotatedNative[0].matrix) - displayAngleOf(baselineNative[0].matrix))).toBeCloseTo(Math.PI / 12, 2);
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(() => revision(page)).toBe(before + 2);
  const undone = nativeText((await download(page, `page${pageAngle}-rotate-undone`)).path); expect(undone).toHaveLength(baselineNative.length);
  undone.forEach((glyph, index) => {
    glyph.matrix.forEach((value: number, component: number) => expect(value).toBeCloseTo(baselineNative[index].matrix[component], 4));
    glyph.origin.forEach((value: number, axis: number) => expect(value).toBeCloseTo(baselineNative[index].origin[axis], 4));
  });
});
