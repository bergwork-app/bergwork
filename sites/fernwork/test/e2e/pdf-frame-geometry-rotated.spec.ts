// Rahmenlage: three faults of where a text frame goes, in the shipped state on a Writer export.
// - arrow keys on a new text box move its frame and not its text (interne Notiz arrow-keys-move-frame-not-text-of-new-box)
// - a turned page: the corner grip of a text frame swaps the axes (interne Notiz rotated-page-frame-resize-swaps-axes)
// - a line turned ~93°, Bold, double click, type, Escape: the frame jumps (interne Notiz rotated-line-bold-type-frame-jumps)
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import {
  TAG, clickBar, deselect, editing, find, inkIn, mouseClick, mouseDblclick, mouseDrag, nativeObjects, note, openEveryday, openProperties,
  rendered, settle, snap, surfaceBox, toScreen,
} from './support/everyday';
import { rotatePage, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);


type Rect = { x: number; y: number; width: number; height: number };
const centreOf = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const round = (r: Rect | null) => r && [r.x, r.y, r.width, r.height].map(v => +v.toFixed(1));

test('rahmenlage: Shift+Down twice and Right on a new, dragged text box move its text, not only the frame', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const field = page.locator('.oo-pdf-inline-textarea').first();
  await selectPdfTool(page, 'Text');
  const spot = await toScreen(page, 300, 200);
  await page.mouse.click(spot.x, spot.y);
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('Pfeilprobe Neu', { delay: 20 });
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await page.waitForTimeout(900);
  const created = find(await nativeObjects(page), 'Pfeilprobe');
  // Drag the new box 60 px right by its text, as the user did.
  const grab = await toScreen(page, created.bounds.left + 15, (created.bounds.top + created.bounds.bottom) / 2);
  await mouseDrag(page, grab, { x: grab.x + 60, y: grab.y }, { steps: 15, wait: 600 });
  await settle(page);
  await page.waitForTimeout(900);
  const dragged = find(await nativeObjects(page), 'Pfeilprobe');
  const selectedKey = await page.locator('.oo-pdf-sheet .is-selected').first().evaluate(e => (e.closest('[data-selection-key]') as HTMLElement | null)?.dataset.selectionKey || e.getAttribute('data-selection-key'));
  const frameBefore = await page.locator('.oo-pdf-sheet .is-selected').first().boundingBox();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('ArrowRight');
  await settle(page);
  await page.waitForTimeout(1500);
  const frameAfter = await page.locator('.oo-pdf-sheet .is-selected').first().boundingBox();
  const moved = find(await nativeObjects(page), 'Pfeilprobe');
  note('ids', { created: created.stableId, dragged: dragged.stableId, moved: moved.stableId, selectedKey });
  await deselect(page);
  await snap(page, 'rahmenlage-arrows');
  const image = await rendered(page, 'rahmenlage-arrows-page');
  const inkNew = inkIn(image, moved.bounds), inkOld = inkIn(image, dragged.bounds);
  note('arrows', { created: created.bounds, dragged: dragged.bounds, moved: moved.bounds, frameBefore: round(frameBefore), frameAfter: round(frameAfter), inkNew, inkOld });
  expect({
    objectDown20pt: Math.abs(dragged.bounds.top - moved.bounds.top - 20) <= 0.6,
    objectRight1pt: Math.abs(moved.bounds.left - dragged.bounds.left - 1) <= 0.6,
    inkAtNewPlace: inkNew.dark > 20,
    noInkAtOldPlace: inkOld.dark < inkNew.dark / 4,
  }, JSON.stringify({ dragged: dragged.bounds, moved: moved.bounds, inkNew, inkOld })).toEqual({
    objectDown20pt: true, objectRight1pt: true, inkAtNewPlace: true, noInkAtOldPlace: true,
  });
});

for (const [start, underline] of [['Projektleitung', true], ['Stand', false], ['Stand', true]] as const) test(`rahmenlage: on a page turned right (${start}${underline ? ', underlined' : ''}), the corner grip dragged 40 px down lengthens the frame downwards and keeps it on the page`, { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  await rotatePage(page, 'right');
  await settle(page);
  await page.waitForTimeout(1200);
  const box = page.locator(`.oo-pdf-textbox[data-source-text^="${start}"]`).first();
  const at = centreOf((await box.boundingBox())!);
  await mouseClick(page, at, { wait: 900 });
  if (underline) expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  await page.waitForTimeout(900);
  const before = (await box.boundingBox())!;
  const handle = await page.locator('.oo-pdf-textbox.is-selected .oo-pdf-resize.se').first().boundingBox();
  expect(handle, 'the selected line has its corner handle').toBeTruthy();
  const h = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  await mouseDrag(page, h, { x: h.x, y: h.y + 40 }, { steps: 15, wait: 400 });
  await settle(page);
  await page.waitForTimeout(1200);
  let after = (await box.boundingBox())!;
  const released = after;
  await deselect(page);
  await mouseClick(page, centreOf((await box.boundingBox())!), { wait: 900 });
  after = (await box.boundingBox())!;
  const surface = await surfaceBox(page);
  await snap(page, 'rahmenlage-turned-resize');
  note('turned resize', { surface: round(surface), before: round(before), released: round(released), after: round(after), handle: round(handle) });
  expect({
    widthKept: Math.abs(after.width - before.width) <= 3,
    heightGrows40: Math.abs(after.height - before.height - 40) <= 8,
    insidePage: after.x >= surface.x - 1 && after.x + after.width <= surface.x + surface.width + 1
      && after.y >= surface.y - 1 && after.y + after.height <= surface.y + surface.height + 1,
  }, JSON.stringify({ before: round(before), after: round(after), surface: round(surface) })).toEqual({
    widthKept: true, heightGrows40: true, insidePage: true,
  });
});

async function setAngle(page: Page, degrees: number) {
  const panel = await openProperties(page);
  let input = panel.getByLabel('Angle (°)').filter({ visible: true }).first();
  if (!await input.isVisible().catch(() => false)) {
    const section = panel.getByRole('button', { name: 'Position & size', exact: true }).filter({ visible: true }).first();
    if (await section.getAttribute('aria-expanded') !== 'true') await section.click();
    input = panel.getByLabel('Angle (°)').filter({ visible: true }).first();
  }
  await input.fill(String(degrees));
  await input.press('Enter');
  await settle(page);
  await page.waitForTimeout(900);
}

test('rahmenlage: a line turned 93°, Bold, double click, type, Escape: the frame stays where the line is, no ghost', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const name = 'Stand: 1. November';
  const line = find(await nativeObjects(page), name);
  const box = page.locator('.oo-pdf-textbox[data-source-text^="Stand"]').first();
  await mouseClick(page, centreOf((await box.boundingBox())!), { wait: 900 });
  await setAngle(page, 93);
  const turned = find(await nativeObjects(page), 'Stand');
  const turnedBox = (await box.boundingBox())!;
  await mouseClick(page, centreOf(turnedBox), { wait: 900 });
  expect(await clickBar(page, 'Bold', { wait: 1500 }), 'the bar has Bold').toBeTruthy();
  await page.waitForTimeout(900);
  const boldBox = (await box.boundingBox())!;
  await mouseDblclick(page, centreOf(boldBox), { wait: 900 });
  await expect.poll(() => editing(page), { timeout: 15_000 }).toBe(true);
  await page.keyboard.type('xy', { delay: 40 });
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await settle(page);
  await page.waitForTimeout(1500);
  const afterBox = await box.boundingBox();
  const frames = await page.locator('.oo-pdf-sheet .is-selected').evaluateAll(els => els.map(e => {
    const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(v => +v.toFixed(1));
  }));
  const objects = (await nativeObjects(page)).filter(o => /text/i.test(o.type) && /^Stand/.test(o.text.trim()));
  await snap(page, 'rahmenlage-turned-bold-type');
  note('turned bold type', { line: line.bounds, turned: turned.bounds, turnedBox: round(turnedBox), boldBox: round(boldBox), afterBox: round(afterBox), frames, objects: objects.map(o => o.bounds) });
  const c1 = afterBox ? centreOf(afterBox) : { x: NaN, y: NaN };
  // The click opens the text with "November" marked, "xy" replaces it. The line stays a line and ends where its text ends, so its
  // middle moves; until 0.1.2 Bold made it a frame that kept its length. Where it begins (at 93° the upper end) must stay.
  const s0 = { x: boldBox.x + boldBox.width / 2, y: boldBox.y }, s1 = { x: c1.x, y: afterBox?.y ?? NaN };
  const nativeStart = (b: typeof line.bounds) => ({ x: (b.left + b.right) / 2, y: b.top });
  const n0 = nativeStart(turned.bounds), n1 = objects[0] ? nativeStart(objects[0].bounds) : { x: NaN, y: NaN };
  expect({
    oneLine: objects.length === 1,
    domFrameStays: Math.hypot(s1.x - s0.x, s1.y - s0.y) <= 5,
    objectStays: Math.hypot(n1.x - n0.x, n1.y - n0.y) <= 5,
    selectionFrameOnLine: frames.every(f => Math.hypot(f[0] + f[2] / 2 - c1.x, f[1] + f[3] / 2 - c1.y) <= 25),
  }, JSON.stringify({ boldBox: round(boldBox), afterBox: round(afterBox), frames, turned: turned.bounds, objects: objects.map(o => o.bounds) })).toEqual({
    oneLine: true, domFrameStays: true, objectStays: true, selectionFrameOnLine: true,
  });
});
