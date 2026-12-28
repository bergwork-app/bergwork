// Umbau U1c part 1 (docs/pdf/UMBAU-2026-11.md, "U1"): with `textSource=pdfium` a line is one object everywhere: on the
// page (one click surface), in Layers (one row), in Properties (its PDFium colour) and in the mini toolbar, under one
// key `<page>:txt:native:<stableId>`, also after Underline made the line a Fernwork frame (U1d2: the only text source).
// Shipped defaults, the Writer export test/fixtures/office-everyday.fodt, real mouse.
import { expect, test, type Page } from '@playwright/test';
import { openLayers, switchTab } from './util';
import { shippedDefaults } from './support/editor';
import {
  barState, changedOthers, clickBar, deselect, describe, exact, find, mouseClick, mouseDrag, nativeObjects, norm, note, openEveryday,
  pixelDiff, pointOn, rendered, scaleOf, settle, snap, surfaceBox, toScreen, type NativeObject,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);


/** The page's click surfaces over most of an object's box (screen), as their distinct source ids. */
async function surfaces(page: Page, o: NativeObject) {
  const a = await toScreen(page, o.bounds.left, o.bounds.top);
  const b = await toScreen(page, o.bounds.right, o.bounds.bottom);
  return page.evaluate(box => [...document.querySelectorAll('.oo-pdf-sheet [data-source-id]')].filter(node => {
    const r = node.getBoundingClientRect();
    const w = Math.min(r.right, box.right) - Math.max(r.left, box.left);
    const h = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
    return w > 0 && h > 0 && w * h > 0.5 * (box.right - box.left) * (box.bottom - box.top);
  }).map(node => node.getAttribute('data-source-id') || ''), { left: a.x, top: a.y, right: b.x, bottom: b.y })
    .then(ids => [...new Set(ids)].filter(id => id.includes(':txt:')));
}

/** Layers rows of a line (the panel lists every object of the page). */
async function layerRows(page: Page, start: string) {
  const layers = await openLayers(page, 'Layers');
  const rows = (await layers.locator('.oo-pdf-layer-row').allTextContents()).filter(text => norm(text).includes(start));
  await openLayers(page, 'Properties');
  return rows;
}

test('U1c: a line stays one object with one key through Underline (frame), on the page, in Layers and in the bar', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const start = 'Rückfrage an die Planung';
  const line = find(await nativeObjects(page), start);
  expect(line.fill).toBe('#1f5fbf');
  const keysBefore = await surfaces(page, line);
  expect(keysBefore, 'one click surface, keyed by the PDFium object').toHaveLength(1);
  expect(keysBefore[0]).toMatch(/:txt:native:/);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const barBefore = await barState(page);
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  const barAfter = await barState(page);
  await snap(page, 'underlined');
  await deselect(page);
  await settle(page);
  const now = find(await nativeObjects(page), start);
  const keysAfter = await surfaces(page, now);
  await mouseClick(page, await pointOn(page, now, 0.5), { wait: 900 });
  const barAgain = await barState(page);
  const rows = await layerRows(page, start);
  const result = { keysBefore, keysAfter, rows, fill: now.fill, swatch: [barBefore?.swatch, barAfter?.swatch, barAgain?.swatch],
    underline: [barBefore?.pressed.Underline, barAfter?.pressed.Underline, barAgain?.pressed.Underline] };
  note('U1c one object', result);
  expect(now.fill, 'the PDF keeps the blue').toBe('#1f5fbf');
  expect(keysAfter, `one click surface after Underline, same key\n${JSON.stringify(result)}`).toEqual(keysBefore);
  expect(rows, `Layers lists the line once\n${JSON.stringify(result)}`).toHaveLength(1);
  expect(result.swatch, `the bar's colour field shows the line's colour\n${JSON.stringify(result)}`).toEqual(['#1f5fbf', '#1f5fbf', '#1f5fbf']);
  expect(result.underline, `the bar's Underline follows the text\n${JSON.stringify(result)}`).toEqual([false, true, true]);
});

test('U1c: "Seite 1" (two PDF objects) is one surface, one Layers row and one key, also after Underline', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const number = exact(objects, '1')[1];
  const seite = objects.find(o => /^Seite/.test(norm(o.text)) && Math.abs(o.bounds.bottom - number.bounds.bottom) < 1.5)!;
  expect(seite, '"Seite" beside the page number').toBeTruthy();
  const keys = [...new Set([...await surfaces(page, seite), ...await surfaces(page, number)])];
  expect(keys, 'one click surface over "Seite" and "1"').toHaveLength(1);
  const rowsBefore = await layerRows(page, 'Seite 1');
  await mouseClick(page, await pointOn(page, number, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  await deselect(page);
  await settle(page);
  const after = await nativeObjects(page);
  // After Underline the line is a Fernwork frame (a Form object around the text).
  const near = after.filter(o => o.bounds.top > number.bounds.bottom - 6 && o.bounds.bottom < number.bounds.top + 6 &&
    o.bounds.right > seite.bounds.left - 3 && o.bounds.left < number.bounds.right + 6);
  const line = near.filter(o => !/path/i.test(o.type));
  const keysAfter = [...new Set((await Promise.all(line.map(o => surfaces(page, o)))).flat())];
  const rowsAfter = await layerRows(page, 'Seite 1');
  const result = { keys, keysAfter, rowsBefore, rowsAfter, line: near.map(o => `${o.type} ${norm(o.text)} [${o.bounds.left.toFixed(1)}, ${o.bounds.right.toFixed(1)}]`) };
  note('U1c Seite 1', result);
  expect(rowsBefore, `Layers lists "Seite 1" once\n${JSON.stringify(result)}`).toHaveLength(1);
  expect(keysAfter, `one surface after Underline, same key\n${JSON.stringify(result)}`).toEqual(keys);
  expect(rowsAfter, `Layers lists "Seite 1" once after Underline\n${JSON.stringify(result)}`).toHaveLength(1);
});

// U1c part 2: Shift+click a line of several objects ("Seite 1") and drag it at once, without a pause for its binding:
// the whole line moves with the other selected line, or the drag waits for the binding; never another object.
test('U1c: Shift+click "Seite 1" and drag at once: both lines move whole, nothing else changes', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const number = exact(objects, '1')[1];
  const seite = objects.find(o => /^Seite/.test(norm(o.text)) && Math.abs(o.bounds.bottom - number.bounds.bottom) < 1.5)!;
  const other = find(objects, 'Rückfrage an die Planung');
  await mouseClick(page, await pointOn(page, other, 0.5), { wait: 700 });
  const s = scaleOf(await surfaceBox(page));
  const at = await pointOn(page, number, 0.5);
  const [dx, dy] = [30, 40];
  // Shift+click and the drag in one go: press, release, press again and move (no wait in between).
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.mouse.down();
  await page.mouse.move(at.x + dx * s * 0.3, at.y - dy * s * 0.3, { steps: 4 });
  await page.mouse.move(at.x + dx * s, at.y - dy * s, { steps: 12 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await settle(page);
  await page.waitForTimeout(600);
  await settle(page);
  const after = await nativeObjects(page);
  const tol = 1.5 / s + 0.5 + 6 / s + 0.5;
  // By Stable ID: once "Seite 1" is bound as one line, its carrier "Seite" reports the line's text.
  const movedBy = (o: NativeObject) => after.find(x => /text/i.test(x.type) && x.stableId === o.stableId &&
    Math.abs(x.bounds.left - o.bounds.left - dx) < tol && Math.abs(x.bounds.top - o.bounds.top - dy) < tol);
  const result = { seite: !!movedBy(seite), one: !!movedBy(number), other: !!movedBy(other),
    changed: changedOthers(objects, after, [seite, number, other]), after: [seite, number, other].map(o => describe(after.find(x => x.stableId === o.stableId) || o)) };
  note('U1c Shift+click and drag at once', result);
  await snap(page, 'shift-drag-at-once');
  const text = JSON.stringify(result);
  expect(result.seite && result.one, `"Seite" and "1" moved together by the drag\n${text}`).toBeTruthy();
  expect(result.other, `the other selected line moved with them\n${text}`).toBeTruthy();
  expect(result.changed, `every other object of the page is unchanged\n${text}`).toEqual([]);
});

// U1c part 2: the font preview (a hovered font drawn over the selected text) finds the selected PDFium line; it read the
// PDF.js rows only, so with the switch on it drew nothing. Since font-hover-preview-jumps-on-choose PDFium draws it.
test('U1c: the hovered font is drawn over the selected PDFium line', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Rückfrage an die Planung');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('oo-pdf-font-hover', { detail: { value: 'times' } })));
  await expect(page.locator('.oo-pdf-font-hover-layer canvas[data-text-edit-overlay]').first()).toBeAttached({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || [])
    .some((entry: any) => entry.fontHover && entry.supported && entry.route === 'frame')), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('oo-pdf-font-hover', { detail: { value: '', now: true } })));
  await expect(page.locator('.oo-pdf-font-hover-layer canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 5_000 });
});

// U1c part 2: a duplicated page does not take the source page's `:txt:native:` keys along (they would name the source
// page's objects); a line dragged on the copy moves on the copy only. Review F7: the line on the copy must really have
// moved (and nothing else on the copy), and the source page is unchanged in its objects and its picture.
async function objectsOf(page: Page, pageIndex: number): Promise<NativeObject[]> {
  return page.evaluate(async index => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const result = await engine.inspectPage({ pageIndex: index });
    return result.objects.map((object: any) => {
      const b = object.pageBounds || object.bounds;
      const c = object.fillColor;
      const fill = c ? '#' + [c.r, c.g, c.b].map((v: number) => Number(v).toString(16).padStart(2, '0')).join('') : '';
      return { stableId: String(object.stableId), type: String(object.typeName || object.kind || object.type),
        bounds: { left: b.left, bottom: b.bottom, right: b.right, top: b.top }, fill, text: String(object.text || '') };
    });
  }, pageIndex);
}

test('U1c: after Duplicate page a line dragged on the copy leaves the source page as it was', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Rückfrage an die Planung');
  const s = scaleOf(await surfaceBox(page));
  const a = await pointOn(page, line, 0.5);
  await mouseDrag(page, a, { x: a.x, y: a.y + 40 * s }, { wait: 300 });
  await settle(page);
  await deselect(page);
  const sourceBefore = await objectsOf(page, 0);
  const sourcePicture = await rendered(page, 'duplicate-source-before');
  await switchTab(page, 'document');
  await page.getByRole('button', { name: /^Duplicate$/ }).first().click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
  await switchTab(page, 'edit').catch(() => {});
  await settle(page);
  const sourceId = await page.locator('.oo-pdf-sheet[data-page-index="0"]').getAttribute('data-page-id');
  const copy = page.locator('.oo-pdf-sheet[data-page-index="1"]');
  const copyId = await copy.getAttribute('data-page-id');
  expect(copyId, 'the copy has its own page id').toBeTruthy();
  expect(copyId).not.toBe(sourceId);
  await copy.scrollIntoViewIfNeeded();
  await settle(page);
  const copyBefore = await objectsOf(page, 1);
  const copyLine = find(copyBefore, 'Rückfrage an die Planung');
  const target = copy.locator('.oo-pdf-textbox[data-source-text^="Rückfrage an die Planung"]').first();
  await expect(target).toBeVisible({ timeout: 30_000 });
  const ids = await copy.locator('.oo-pdf-textbox').evaluateAll(nodes => nodes.map(n => (n as HTMLElement).dataset.sourceId || ''));
  const box = (await target.boundingBox())!;
  const from = { x: box.x + Math.min(60, box.width / 2), y: box.y + box.height / 2 };
  await mouseDrag(page, from, { x: from.x + 50 * s, y: from.y }, { wait: 300 });
  await settle(page);
  const copyAfter = await objectsOf(page, 1);
  const moved = copyAfter.find(o => o.stableId === copyLine.stableId);
  const sourceAfter = await objectsOf(page, 0);
  await page.locator('.oo-pdf-sheet[data-page-index="0"]').scrollIntoViewIfNeeded();
  await settle(page);
  const picture = pixelDiff(sourcePicture, await rendered(page, 'duplicate-source-after'));
  const result = { sourceId, copyId, foreign: ids.filter(id => !id.startsWith(`${copyId}:`)),
    movedBy: moved ? [moved.bounds.left - copyLine.bounds.left, moved.bounds.top - copyLine.bounds.top] : null,
    copyChanged: changedOthers(copyBefore, copyAfter, [copyLine]),
    sourceChanged: changedOthers(sourceBefore, sourceAfter, []), sourcePixels: picture };
  note('U1c duplicate page', result);
  expect(ids.length, 'the copy has click surfaces').toBeGreaterThan(0);
  expect(result.foreign, `the copy's texts are keyed on the copy\n${JSON.stringify(result)}`).toEqual([]);
  expect(moved, `the copy's line is still there\n${JSON.stringify(result)}`).toBeTruthy();
  expect(Math.abs(result.movedBy![0] - 50), `the line on the copy moved 50 pt right\n${JSON.stringify(result)}`).toBeLessThan(3);
  expect(Math.abs(result.movedBy![1]), `and not up or down\n${JSON.stringify(result)}`).toBeLessThan(1.5);
  expect(result.copyChanged, `nothing else on the copy changed\n${JSON.stringify(result)}`).toEqual([]);
  expect(result.sourceChanged, `the source page is unchanged\n${JSON.stringify(result)}`).toEqual([]);
  expect(picture.count, `the source page looks as before\n${JSON.stringify(result)}`).toBe(0);
});

// "Edit as paragraph" is not offered (Rückmeldung 16.11.: no paragraphs from geometry; later from the structure tree, U6).
// Neither the context menu entry nor the ¶ button of the mini toolbar may stay as a control that does nothing.
// U1d2: the PDF.js rows that offered both (the half of this check that saw them at all) are gone with the switch.
test('U1c: "Edit as paragraph" on a paragraph line: no menu entry, no ¶ button', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Die Bodenplatte');
  const at = await pointOn(page, line, 0.3);
  await mouseClick(page, at, { wait: 900 });
  // The mini toolbar is there (a count of 0 ¶ buttons below says nothing without it; review ein F5).
  expect(await barState(page), 'the line is selected and the mini toolbar shows').toBeTruthy();
  const paragraphButton = page.locator('button[aria-label="Edit as paragraph"]');
  const button = await paragraphButton.count();
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const menu = page.locator('.oo-pdf-context-menu[role="menu"]');
  await expect(menu).toBeVisible();
  const items = await menu.getByRole('menuitem').allTextContents();
  note('U1c paragraph controls', { button, items });
  expect(button, 'no ¶ button in the mini toolbar').toBe(0);
  expect(items.some(text => /Edit as paragraph/.test(text)), `no menu entry\n${items.join(' | ')}`).toBe(false);
  expect(items.some(text => /Edit text/.test(text)), 'the menu itself is there').toBe(true);
});
