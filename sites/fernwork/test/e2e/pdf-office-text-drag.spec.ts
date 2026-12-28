import { expect, test, type Page } from '@playwright/test';
import {
  changedOutside, describe, dragLine, nativeObjects, open, rendered, settle, writeFixture, type NativeObject,
} from './support/office-drag';
import { shippedDefaults } from './support/editor';
import { selectedFrames } from './support/everyday';

// Wave 20, the user's everyday faults on an office document (15.11.): (d) a dragged line springs back and another one
// moves, (e) Underline shifts the line in height, (g) the header cannot be clicked afterwards, (h) after a drag the
// next style change writes black into a blue line. Shipped defaults (a fresh context: snapping and mini toolbar on),
// a real mouse with intermediate steps, a LibreOffice Writer export (test/fixtures/office-report.fodt). The oracle is
// the page as the user sees it: every native object before/after and the rendered page outside the moved line.
test.beforeAll(writeFixture);
// The suite's default storage switches snapping and the mini toolbar off; this spec runs as a new user sees the editor.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const lineOf = (objects: NativeObject[], start: string) => {
  const found = objects.filter(o => o.type === 'text' && o.text.replace(/\s+/g, ' ').trim().startsWith(start));
  expect(found, `one text object starting "${start}"`).toHaveLength(1);
  return found[0];
};
const grabPoint = (o: NativeObject) => ({ x: o.bounds.left + Math.min(25, (o.bounds.right - o.bounds.left) / 3), y: (o.bounds.top + o.bounds.bottom) / 2 });

async function screenPoint(page: Page, at: { x: number; y: number }) {
  const box = (await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').boundingBox())!;
  const s = box.width / 595.304;
  return { x: box.x + at.x * s, y: box.y + (841.89 - at.y) * s };
}

async function clickLine(page: Page, at: { x: number; y: number }) {
  const p = await screenPoint(page, at);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(300);
}

/** The glyph box of the line starting with `start` (pt): a frame's `paintedPageBounds`, else the object's box. */
async function glyphBox(page: Page, start: string) {
  const box = await page.evaluate(async (start) => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine) throw new Error('PDFium debug runtime is required');
    const found = (await engine.inspectPage({ pageIndex: 0 })).objects.filter((o: any) =>
      String(o.text || '').replace(/\s+/g, ' ').trim().startsWith(start));
    if (found.length !== 1) return null;
    const b = found[0].paintedPageBounds || found[0].pageBounds || found[0].bounds;
    return { left: b.left, bottom: b.bottom, right: b.right, top: b.top };
  }, start);
  expect(box, `one object starting "${start}"`).not.toBeNull();
  const r = (v: number) => +v.toFixed(3);
  return { left: r(box!.left), bottom: r(box!.bottom), right: r(box!.right), top: r(box!.top) };
}

/**
 * Clicks the line and reads the one selection frame the user sees, then deselects. Screen px to 0.1 px, as A13 reads
 * the same frame (`selectedFrames`); the header's frame rises 1.02 px after Underline (U4a1: "8 -> 8.7 px, top -1.0 px").
 */
async function selectionFrame(page: Page, at: { x: number; y: number }) {
  await clickLine(page, at);
  const frames = await selectedFrames(page);
  expect(frames, `one selection frame after a click on the line (${JSON.stringify(frames)})`).toHaveLength(1);
  await page.keyboard.press('Escape');
  await settle(page);
  const [x, y, width, height] = frames[0];
  return { x, y, width, height };
}

const selection = (page: Page) => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection ?? null);

/** Clicks the line, opens Properties and presses one of its style buttons (Bold, Italic, Underline), then closes it. */
async function styleLine(page: Page, at: { x: number; y: number }, button: 'Bold' | 'Underline') {
  await clickLine(page, at);
  const properties = page.getByRole('button', { name: 'Properties', exact: true });
  await properties.click();
  await page.locator(`button[aria-label="${button}"]:visible`).first().click({ timeout: 10_000 });
  await settle(page);
  await properties.click();
  await page.keyboard.press('Escape');
  await settle(page);
}

/** The colour the Properties panel shows for the selected text (its #RRGGBB field). */
async function shownColour(page: Page, at: { x: number; y: number }) {
  await clickLine(page, at);
  const properties = page.getByRole('button', { name: 'Properties', exact: true });
  await properties.click();
  await page.waitForTimeout(500);
  const colour = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>('body *')].filter(node => node.children.length === 0 &&
      /^#[0-9a-f]{6}$/i.test((node.textContent || '').trim()) && node.getBoundingClientRect().width > 0);
    const inputs = [...document.querySelectorAll<HTMLInputElement>('input')].filter(input => /^#[0-9a-f]{6}$/i.test(input.value) && input.getBoundingClientRect().width > 0);
    return ((nodes[0]?.textContent || inputs[0]?.value || '').trim()).toLowerCase();
  });
  await properties.click();
  await page.keyboard.press('Escape');
  return colour;
}

test.describe('office document: text with the mouse, as Florian used it', () => {
  test.setTimeout(150_000);

  test('the first drag right after opening moves only that line', async ({ page }) => {
    await open(page);
    await expect(page.locator('.oo-pdf-sheet canvas').first()).toBeVisible();
    const objects = await nativeObjects(page);
    // A line of the italic paragraph, grabbed as soon as the page is there.
    await dragLine(page, 'first', grabPoint(lineOf(objects, 'Ergänzungen')), 30, -120, { settleFirst: false });
  });

  test('several drags in a row move only the dragged lines, Undo restores the page', async ({ page }) => {
    await open(page);
    await settle(page);
    await page.waitForTimeout(1500);
    const objects = await nativeObjects(page);
    const first = await dragLine(page, 'one', grabPoint(lineOf(objects, 'Projektleitung')), 30, -330);
    await dragLine(page, 'two', grabPoint(lineOf(objects, 'Hinweis')), 20, -150);
    await dragLine(page, 'three', grabPoint(lineOf(objects, 'Stand: 1.')), -25, -330);
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+z');
      await settle(page);
    }
    expect((await nativeObjects(page)).map(describe)).toEqual(first.before.map(describe));
    const diff = changedOutside(first.imageBefore, await rendered(page, 'undone'), []);
    expect(diff.count, `after Undo the page looks as before (first at ${JSON.stringify(diff.first)})`).toBeLessThan(20);
  });

  test('(d, g) after the header is underlined, dragging the title moves the title, the header stays and stays clickable', async ({ page }) => {
    await open(page);
    await settle(page);
    let objects = await nativeObjects(page);
    const header = lineOf(objects, 'NORDLICHT PLANUNG');
    await styleLine(page, grabPoint(header), 'Underline');
    objects = await nativeObjects(page);
    const title = objects.find(o => o.type === 'text' && o.text.trim() === 'NORDLICHT')!;
    expect(title).toBeTruthy();
    // "NORDLICHT" starts the header's text: the binding must go by place, not by text.
    await dragLine(page, 'title', grabPoint(title), 30, 40);
    const headerNow = lineOf(await nativeObjects(page), 'NORDLICHT PLANUNG');
    await clickLine(page, grabPoint(headerNow));
    const picked = await selection(page);
    expect(picked?.type, '(g) a click on the header selects it').toBe('text');
    const box = await page.locator('.oo-pdf-sheet').first().locator('.is-selected').first().boundingBox();
    const p = await screenPoint(page, grabPoint(headerNow));
    expect(box && p.y >= box.y - 4 && p.y <= box.y + box.height + 4, `(g) the selected frame is the header (${JSON.stringify(box)} vs ${JSON.stringify(p)})`).toBeTruthy();
  });

  // A1 of the rebuild's acceptance set (docs/pdf/UMBAU-2026-11.md); A13 measures the glyph ink of the same step.
  // Umbau U4a2 (Rückmeldung 20.11.): A1 measures what the user sees, not the PDF object's box. After Underline the line is
  // a Fernwork text frame whose object box holds an invisible frame rectangle (line height 1.2) and the underline
  // (798.62-807.22 -> 795.99-808.39 pt on the header); that box is not on the page. Measured instead:
  //   - the glyph box from PDFium (`paintedPageBounds` of the frame; before, the plain line's box is its glyph box):
  //     bottom exact (0.01 pt, rounding), top 0.15 pt (the substitute font's ascent puts it 0.10-0.11 pt higher while
  //     the ink moves 0 px),
  //   - the selection frame the user sees, top and height within 1 px (read to 0.1 px like A13; the header's measures
  //     top -1.0 px, height +0.7 px).
  test('(e) Underline keeps the line at its height', { tag: '@everyday' }, async ({ page }) => {
    await open(page);
    await settle(page);
    const header = lineOf(await nativeObjects(page), 'NORDLICHT PLANUNG');
    const glyphsBefore = await glyphBox(page, 'NORDLICHT PLANUNG');
    const frameBefore = await selectionFrame(page, grabPoint(header));
    await styleLine(page, grabPoint(header), 'Underline');
    const glyphsAfter = await glyphBox(page, 'NORDLICHT PLANUNG');
    const frameAfter = await selectionFrame(page, grabPoint(header));
    const glyphs = { bottom: +(glyphsAfter.bottom - glyphsBefore.bottom).toFixed(3), top: +(glyphsAfter.top - glyphsBefore.top).toFixed(3) };
    expect(Math.abs(glyphs.bottom), `the glyphs' bottom stays: moved ${glyphs.bottom} pt (glyph box before `
      + `${JSON.stringify(glyphsBefore)}, after ${JSON.stringify(glyphsAfter)})`).toBeLessThanOrEqual(0.01);
    expect(Math.abs(glyphs.top), `the glyphs' top stays: moved ${glyphs.top} pt (glyph box before `
      + `${JSON.stringify(glyphsBefore)}, after ${JSON.stringify(glyphsAfter)})`).toBeLessThanOrEqual(0.15);
    const frame = { top: +(frameAfter.y - frameBefore.y).toFixed(1), height: +(frameAfter.height - frameBefore.height).toFixed(1) };
    expect({ top: Math.abs(frame.top) <= 1, height: Math.abs(frame.height) <= 1 }, `the selection frame stays: top moved `
      + `${frame.top} px, height changed ${frame.height} px (before ${JSON.stringify(frameBefore)}, after ${JSON.stringify(frameAfter)})`)
      .toEqual({ top: true, height: true });
  });

  test('(h) a blue line stays blue: Properties before and after a drag, and after the next style change', async ({ page }) => {
    await open(page);
    await settle(page);
    const blue = lineOf(await nativeObjects(page), 'Hinweis');
    expect(blue.fill).toBe('#1f5fbf');
    // Shipped defaults: a click on a text shows the mini toolbar next to it.
    await clickLine(page, grabPoint(blue));
    await expect(page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }), 'the mini toolbar is on').toHaveCount(1);
    await page.keyboard.press('Escape');
    expect(await shownColour(page, grabPoint(blue)), 'Properties shows the line\'s colour').toBe('#1f5fbf');
    await dragLine(page, 'blue', grabPoint(blue), 20, -60);
    const moved = lineOf(await nativeObjects(page), 'Hinweis');
    expect(await shownColour(page, grabPoint(moved)), 'after the drag Properties still shows blue').toBe('#1f5fbf');
    await styleLine(page, grabPoint(moved), 'Underline');
    const styled = lineOf(await nativeObjects(page), 'Hinweis');
    expect(styled.fill, 'the next style change keeps the colour of the PDF').toBe('#1f5fbf');
  });
});
