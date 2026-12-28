// Umbau U0 (docs/pdf/UMBAU-2026-11.md, "Abnahme"): the clicked text is the changed text, through the user's everyday
// sequences, A8, A9, A10, A11. Shipped defaults, LibreOffice Writer exports (test/fixtures/office-everyday.fodt: the
// same word twice and a page number next to a table number; office-report.fodt), real mouse and keyboard. The oracle
// is the whole page: every native object and the rendered image before and after. See support/everyday.ts.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { clickAndDownload, openLayers } from './util';
import { shippedDefaults } from './support/editor';
import {
  TAG, barState, centre, changedOthers, clickBar, clickProperties, deselect, describe, exact, find, inkIn, mouseClick,
  mouseDblclick, mouseDrag, nativeObjects, norm, note, openEveryday, openProperties, outFile, pixelDiff, pointOn, rendered, scaleOf,
  selectedFrames, settle, snap, surfaceBox, toScreen, unchangedIn, type NativeObject,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

/** Snapping on: a drop may be pulled up to 6 screen px onto a guide; plus one screen pixel of pointer rounding. */
const tolerance = (page: Page) => surfaceBox(page).then(box => { const s = scaleOf(box); return 1.5 / s + 0.5 + 6 / s; });

/** The object at about the place of `o` (same text start), after it may have been rebuilt. */
function near(objects: NativeObject[], o: NativeObject, dx = 0, dy = 0, tol = 6) {
  const hits = objects.filter(x => /text/i.test(x.type) && x.text.trim().slice(0, 4) === o.text.trim().slice(0, 4) &&
    Math.abs(x.bounds.left - (o.bounds.left + dx)) < tol && Math.abs(x.bounds.top - (o.bounds.top + dy)) < tol);
  return hits[0] ?? null;
}

async function drag(page: Page, o: NativeObject, dx: number, dy: number) {
  const s = scaleOf(await surfaceBox(page));
  const a = await pointOn(page, o, 0.5);
  await mouseDrag(page, a, { x: a.x + dx * s, y: a.y - dy * s }, { wait: 300 });
  await settle(page);
  await deselect(page);
}
async function styleWithBar(page: Page, o: NativeObject, label: string) {
  await mouseClick(page, await pointOn(page, o, 0.5), { wait: 900 });
  const ok = await clickBar(page, label, { wait: 1200 });
  await deselect(page);
  return ok;
}

/**
 * A8: two objects with the same text. The first is underlined, then the second is dragged and made bold. Only the
 * second may change: the first keeps place and look, every other object of the page stays.
 */
async function duplicatePair(page: Page, text: string, dx: number, dy: number) {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const pair = exact(objects, text);
  expect(pair.map(describe), `two objects "${text}"`).toHaveLength(2);
  const [first, second] = pair;
  expect(await styleWithBar(page, first, 'Underline'), 'the bar has Underline').toBeTruthy();
  const styled = await nativeObjects(page);
  const firstNow = near(styled, first) ?? first;
  const image = await rendered(page, '1-first-underlined');
  const secondBefore = unchangedIn(styled, second);
  expect(secondBefore, `underlining the first "${text}" leaves the second as it was`).toBeTruthy();
  await drag(page, second, dx, dy);
  const dragged = await nativeObjects(page);
  const changedByDrag = changedOthers(styled, dragged, [second]);
  const tol = await tolerance(page);
  const moved = near(dragged, second, dx, dy, tol + 0.5);
  const bold = moved ? await styleWithBar(page, moved, 'Bold') : false;
  const after = await nativeObjects(page);
  const imageAfter = await rendered(page, '2-second-dragged-bold');
  const secondNow = moved ? near(after, moved, 0, 0, 3) : null;
  const result = {
    first: describe(first), firstAfterUnderline: describe(firstNow), second: describe(second),
    secondAfterDrag: moved ? describe(moved) : 'not at the target', secondAfterBold: secondNow ? describe(secondNow) : 'missing',
    firstUntouchedByDragAndBold: !!unchangedIn(after, firstNow), changedByDrag,
    changedByBold: moved ? changedOthers(dragged, after, [moved]) : [], othersChanged: changedOthers(styled, after, [second]),
  };
  note('A8', result);
  expect(result.othersChanged, `only the clicked "${text}" changed\n${JSON.stringify(result, null, 1)}`).toEqual([]);
  expect(moved, `the dragged "${text}" lands at the target\n${JSON.stringify(result, null, 1)}`).toBeTruthy();
  expect(bold, 'the bar has Bold').toBeTruthy();
  expect(secondNow, 'the bold one is still at its new place').toBeTruthy();
  const diff = pixelDiff(image, imageAfter, [second.bounds, moved!.bounds, secondNow!.bounds]);
  expect(diff.count, `no pixel changed outside the dragged one (the underlined one included; first at ${JSON.stringify(diff.first)})`).toBeLessThan(20);
  const inkBefore = inkIn(image, second.bounds).dark;
  const inkAfter = inkIn(imageAfter, secondNow!.bounds).dark;
  // The bold face is set to the width the word had, so a short word gains less ink than in a wider one: its font says it, too.
  const face = await page.evaluate(async ({ text, bottom }) => {
    const { textLines = [] } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 });
    const line = textLines.find((item: any) => item.text.trim() === text && Math.abs(item.pageBounds.bottom - bottom) < 3);
    return `${line?.font?.name}${line?.characterStyles?.some((style: any) => style.bold) ? ' bold' : ''}`;
  }, { text, bottom: secondNow!.bounds.bottom });
  expect(face, 'the dragged one is in a bold face').toMatch(/bold/iu);
  expect(inkAfter, `the dragged one is bold on the page (ink ${inkBefore} → ${inkAfter})`).toBeGreaterThan(inkBefore * 1.05);
}

test('A8 the same word twice: underline one, drag and bold the other, only the clicked one changes', { tag: TAG }, async ({ page }) => {
  await duplicatePair(page, 'Erledigt', 0, -230);
});

/** The PDF objects of the footer line "Seite 1": the page number "1" (the lowest "1") and what stands beside it on its
 *  baseline ("Seite"). PDFium may hold them as one object or as two. */
function footerLine(objects: NativeObject[]) {
  const ones = exact(objects, '1');
  expect(ones.map(describe), 'the table "1" and the page number "1"').toHaveLength(2);
  const [table, number] = ones;
  const parts = objects.filter(o => /text/i.test(o.type) && norm(o.text) &&
    Math.abs(o.bounds.bottom - number.bounds.bottom) < 1.5 && o.bounds.right <= number.bounds.right + 0.5 &&
    o.bounds.right >= number.bounds.left - 40);
  expect(parts.some(o => /^Seite/.test(norm(o.text))), `"Seite" beside the page number: ${parts.map(describe)}`).toBeTruthy();
  return { table, number, parts };
}
const unionOf = (objects: NativeObject[]) => ({
  left: Math.min(...objects.map(o => o.bounds.left)), bottom: Math.min(...objects.map(o => o.bounds.bottom)),
  right: Math.max(...objects.map(o => o.bounds.right)), top: Math.max(...objects.map(o => o.bounds.top)),
});

test('A8 page number: "Seite 1" is one object: a click on "1" or "Seite" selects the line, a drag moves it, Bold makes it bold, Layers lists it once', { tag: TAG }, async ({ page }) => {
  // Rückmeldung 16.11.: what is recognised as a line is one object everywhere (page, bar, Properties, Layers).
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const { table, number, parts } = footerLine(objects);
  const seite = parts.find(o => /^Seite/.test(norm(o.text)))!;
  // The table's "1" is underlined first: the footer stays as it was.
  expect(await styleWithBar(page, table, 'Underline'), 'the bar has Underline').toBeTruthy();
  const styled = await nativeObjects(page);
  expect(parts.filter(o => !unchangedIn(styled, o)).map(describe), 'underlining the table "1" leaves "Seite 1"').toEqual([]);
  const image = await rendered(page, '1-table-one-underlined');
  // A click on the "1" and a click on "Seite" select the same one frame, around the whole line.
  const s = scaleOf(await surfaceBox(page));
  const line = unionOf(parts);
  const lineLeft = (await toScreen(page, line.left, line.top)).x;
  const lineRight = (await toScreen(page, line.right, line.top)).x;
  await mouseClick(page, await pointOn(page, number, 0.5), { wait: 900 });
  const onNumber = await selectedFrames(page);
  await deselect(page);
  await mouseClick(page, await pointOn(page, seite, 0.5), { wait: 900 });
  const onSeite = await selectedFrames(page);
  await deselect(page);
  const selection = { onNumber, onSeite, line: [lineLeft, lineRight].map(v => +v.toFixed(1)) };
  note('A8 selection', selection);
  expect(onNumber, `a click on "1" selects one frame\n${JSON.stringify(selection)}`).toHaveLength(1);
  expect(onSeite, `a click on "Seite" selects one frame\n${JSON.stringify(selection)}`).toHaveLength(1);
  expect(onNumber[0][0] <= lineLeft + 2 && onNumber[0][0] + onNumber[0][2] >= lineRight - 2,
    `the frame of the "1" holds "Seite" too\n${JSON.stringify(selection)}`).toBeTruthy();
  expect(onSeite[0].every((v, i) => Math.abs(v - onNumber[0][i]) <= 1), `"Seite" and "1" select the same frame\n${JSON.stringify(selection)}`).toBeTruthy();
  // A drag from the "1" moves the whole line.
  const [dx, dy] = [-40, 300];
  await drag(page, number, dx, dy);
  const dragged = await nativeObjects(page);
  const tol = await tolerance(page);
  const movedParts = parts.map(o => near(dragged, o, dx, dy, tol + 0.5));
  const result: any = {
    parts: parts.map(describe), movedParts: movedParts.map(o => o ? describe(o) : 'not at the target'),
    changedByDrag: changedOthers(styled, dragged, parts), scale: s,
  };
  expect(movedParts.every(Boolean), `every part of "Seite 1" lands at the target\n${JSON.stringify(result, null, 1)}`).toBeTruthy();
  // Rigid: the parts keep their distances.
  const offsets = movedParts.map((o, i) => [o!.bounds.left - parts[i].bounds.left, o!.bounds.bottom - parts[i].bounds.bottom]);
  result.offsets = offsets;
  expect(offsets.every(([x, y]) => Math.abs(x - offsets[0][0]) < 0.6 && Math.abs(y - offsets[0][1]) < 0.6),
    `"Seite" and "1" moved together\n${JSON.stringify(result, null, 1)}`).toBeTruthy();
  // Bold on the "1" makes the whole line bold.
  const movedNumber = movedParts[parts.indexOf(number)]!;
  const bold = await styleWithBar(page, movedNumber, 'Bold');
  const after = await nativeObjects(page);
  const imageAfter = await rendered(page, '2-line-dragged-bold');
  // Bold may write the line as one PDF object: the line is what lies on the moved line's place now.
  const movedLine = unionOf(movedParts as NativeObject[]);
  const nowObjects = after.filter(o => /text/i.test(o.type) && norm(o.text) &&
    o.bounds.left < movedLine.right + 1 && o.bounds.right > movedLine.left - 1 &&
    o.bounds.bottom < movedLine.top + 3 && o.bounds.top > movedLine.bottom - 3);
  result.afterBold = nowObjects.map(describe);
  result.othersChanged = changedOthers(styled, after, parts);
  note('A8', result);
  expect(result.othersChanged, `nothing but "Seite 1" changed\n${JSON.stringify(result, null, 1)}`).toEqual([]);
  expect(bold, 'the bar has Bold').toBeTruthy();
  const nowLine = nowObjects.length ? unionOf(nowObjects) : null;
  expect(nowLine && Math.abs(nowLine.left - movedLine.left) < 1.5 && nowLine.right >= movedLine.right - 1 &&
    nowObjects.some(o => /Seite/.test(o.text)) && nowObjects.some(o => /1/.test(o.text)),
  `"Seite 1" is still at its new place\n${JSON.stringify(result, null, 1)}`).toBeTruthy();
  const diff = pixelDiff(image, imageAfter, [line, movedLine, nowLine!]);
  expect(diff.count, `no pixel changed outside "Seite 1" (first at ${JSON.stringify(diff.first)})`).toBeLessThan(20);
  const [ox, oy] = offsets[0];
  for (const part of parts) {
    const there = { left: part.bounds.left + ox, right: part.bounds.right + ox + 1, bottom: part.bounds.bottom + oy - 1, top: part.bounds.top + oy + 1 };
    const inkBefore = inkIn(image, part.bounds).dark;
    const inkAfter = inkIn(imageAfter, there).dark;
    expect(inkAfter, `"${norm(part.text)}" is bold on the page (ink ${inkBefore} → ${inkAfter})`).toBeGreaterThan(inkBefore * 1.1);
  }
  // Layers lists the line once, as one row with its whole text.
  await mouseClick(page, await pointOn(page, nowObjects.find(o => /1/.test(o.text))!, 0.8), { wait: 900 });
  const layers = await openLayers(page, 'Layers');
  const rows = await layers.locator('.oo-pdf-layer-row').allTextContents();
  const footerRows = rows.filter(text => /Seite/.test(text) && !/Nordseite/.test(text));
  const pressed = await layers.locator('.oo-pdf-layer-row[aria-pressed="true"]').allTextContents();
  note('A8 layers', { footerRows, pressed });
  expect(footerRows, 'Layers lists "Seite 1" once').toHaveLength(1);
  expect(footerRows[0], 'the row holds the whole line').toMatch(/Seite\s*1/);
  expect(pressed, 'the selected line is one row in Layers').toHaveLength(1);
  expect(pressed[0]).toMatch(/Seite\s*1/);
});

/** Colour state of the blue line(s): the bar's colour field (selected) and the colour of the PDF objects. */
async function blueState(page: Page, starts: string[], step: string) {
  const objects = await nativeObjects(page);
  const fills = starts.map(start => find(objects, start).fill);
  const bar = await barState(page);
  // Without the bar (the Properties panel open), the panel's colour field.
  const panel = bar ? null : await page.locator('.oo-pdf-inspector input[type="color"]').filter({ visible: true }).first().inputValue({ timeout: 1000 }).catch(() => null);
  return { step, swatch: bar ? bar.swatch : panel ? panel.toLowerCase() : 'no colour field', where: bar ? 'bar' : 'Properties', fills };
}

test('A9 a blue line stays blue: drag, then U, B, size +1 and opacity (Properties)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const blue = find(objects, 'Rückfrage an die Planung');
  expect(blue.fill).toBe('#1f5fbf');
  const image = await rendered(page, '0-before');
  await drag(page, blue, 20, -170);
  const states: any[] = [];
  const moved = find(await nativeObjects(page), 'Rückfrage an die Planung');
  await mouseClick(page, await pointOn(page, moved, 0.5), { wait: 900 });
  states.push(await blueState(page, ['Rückfrage an die Planung'], 'dragged'));
  for (const label of ['Underline', 'Bold', 'Increase']) {
    const ok = await clickBar(page, label, { wait: 1200 });
    states.push({ ...await blueState(page, ['Rückfrage an die Planung'], label), bar: ok });
  }
  const imageStyled = await rendered(page, '1-styled');
  const styled = find(await nativeObjects(page), 'Rückfrage an die Planung');
  const inkStyled = inkIn(imageStyled, styled.bounds);
  // Opacity from the Properties panel, with the mouse on its slider (at 60 %).
  await mouseClick(page, await pointOn(page, styled, 0.5), { wait: 900 });
  const panel = await openProperties(page);
  const slider = (await panel.locator('input[type="range"][aria-label="Opacity"]').first().boundingBox())!;
  await mouseClick(page, { x: slider.x + slider.width * 0.6, y: slider.y + slider.height / 2 }, { wait: 1200 });
  await settle(page);
  states.push(await blueState(page, ['Rückfrage an die Planung'], 'Opacity'));
  await snap(page, '2-opacity');
  const imageEnd = await rendered(page, '3-end');
  const end = find(await nativeObjects(page), 'Rückfrage an die Planung');
  const inkEnd = inkIn(imageEnd, end.bounds);
  note('A9 one line', { states, inkStyled, inkEnd });
  const wrong = states.flatMap(s => [s.swatch !== '#1f5fbf' ? `${s.step}: colour field ${s.swatch}` : '',
    ...s.fills.filter(f => f !== '#1f5fbf').map(f => `${s.step}: PDF colour ${f}`)]).filter(Boolean);
  if (inkStyled.blue < inkStyled.dark * 0.5) wrong.push(`after U, B, size: ${inkStyled.blue} of ${inkStyled.dark} ink pixels blue`);
  if (inkEnd.blue <= inkEnd.grey) wrong.push(`after opacity: ${inkEnd.blue} blue, ${inkEnd.grey} grey ink pixels`);
  expect(wrong, 'Blue stays blue').toEqual([]);
  expect(changedOthers(objects, await nativeObjects(page), [blue]), 'every other object of the page is unchanged').toEqual([]);
  const diff = pixelDiff(image, imageEnd, [blue.bounds, end.bounds, { ...end.bounds, right: end.bounds.right + 60, bottom: end.bounds.bottom - 6 }]);
  expect(diff.count, `no pixel outside the blue line changed (first at ${JSON.stringify(diff.first)})`).toBeLessThan(20);
});

test('A9 two blue lines selected together: drag both, U and B, both stay blue', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const names = ['Rückfrage an die Planung', 'Rückfrage an die Statik'];
  const [one, two] = names.map(n => find(objects, n));
  // The upper line first: the mini toolbar opens above the selection (PDF-F42 S1), so the lower line stays free for
  // Shift+click.
  await mouseClick(page, await pointOn(page, one, 0.5), { wait: 700 });
  await page.keyboard.down('Shift');
  await mouseClick(page, await pointOn(page, two, 0.5), { wait: 700 });
  await page.keyboard.up('Shift');
  const selected = await page.evaluate(() => {
    const sel = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection;
    const n = Array.isArray(sel?.items) ? sel.items.length : Array.isArray(sel?.ids) ? sel.ids.length : sel?.count ?? (sel ? 1 : 0);
    return { n, raw: JSON.stringify(sel)?.slice(0, 400) };
  });
  note('selection after Shift+click', selected);
  await snap(page, '1-two-selected');
  const s = scaleOf(await surfaceBox(page));
  const a = await pointOn(page, one, 0.5);
  await mouseDrag(page, a, { x: a.x + 20 * s, y: a.y + 170 * s }, { wait: 300 });
  await settle(page);
  const afterDrag = await nativeObjects(page);
  const tol = await tolerance(page);
  const moved = [one, two].map(o => !!near(afterDrag, o, 20, -170, tol + 0.5));
  // Two objects selected: the panel shows no shared colour field, so after the drag only the PDF colours count.
  const states: any[] = [{ ...await blueState(page, names, 'dragged'), swatch: null }];
  const via: string[] = [];
  // Two objects: the mini toolbar offers Arrange and Group, the Properties panel lists both objects with a section each
  // (no shared U/B). U and B go through each object's section in Properties, the two still selected.
  const panel = await openProperties(page);
  for (const name of names) {
    const head = panel.getByRole('button').filter({ hasText: name.slice(0, 22) }).first();
    // The second object's section may lie below the panel's fold (the first one is open): bring its head into view.
    await head.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    let headBox = await head.boundingBox({ timeout: 5000 }).catch(() => null);
    if (!headBox) { via.push(`${name}: no section in Properties`); continue; }
    if (await head.getAttribute('aria-expanded') !== 'true') {
      await mouseClick(page, { x: headBox.x + headBox.width / 2, y: headBox.y + headBox.height / 2 }, { wait: 700 });
      // Opening one section may close the other above it: the head moves up, its controls lie below its new place.
      headBox = (await head.boundingBox({ timeout: 5000 }).catch(() => null)) || headBox;
    }
    for (const label of ['Underline', 'Bold']) {
      // The control of this object's section: the first one below its head.
      const boxes = await panel.locator(`[aria-label="${label}"]`).filter({ visible: true }).evaluateAll((els, top) => els
        .map(e => e.getBoundingClientRect()).filter(r => r.top > top).sort((a, b) => a.top - b.top)
        .map(r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })), headBox.y);
      if (!boxes.length) { via.push(`${name}: no ${label} in its section`); continue; }
      await mouseClick(page, boxes[0], { wait: 1200 });
      await settle(page);
      via.push(`${name}: ${label} in its section`);
    }
    const colour = await panel.locator('input[type="color"]').filter({ visible: true }).evaluateAll((els, top) => els
      .map(e => ({ top: e.getBoundingClientRect().top, value: (e as HTMLInputElement).value })).filter(e => e.top > top)
      .sort((a, b) => a.top - b.top)[0]?.value ?? 'no colour field', headBox.y);
    const objectsNow = await nativeObjects(page);
    states.push({ step: `${name.slice(0, 24)} U+B`, swatch: colour.toLowerCase(), where: 'Properties section', fills: names.map(n => find(objectsNow, n).fill) });
    const selectedNow = await page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection?.count ?? 1);
    via.push(`selected after ${name.slice(0, 24)}: ${selectedNow}`);
  }
  await snap(page, '2-styled');
  const image = await rendered(page, '3-end');
  const after = await nativeObjects(page);
  const inks = names.map(n => inkIn(image, find(after, n).bounds));
  const result = { selected, moved, via, states, inks };
  note('A9 two lines', result);
  const wrong = [
    ...(selected.n < 2 ? [`Shift+click selected ${selected.n} object(s)`] : []),
    ...via.filter(v => /^.*: no /.test(v)),
    ...moved.flatMap((m, i) => m ? [] : [`${names[i]} not moved with the other`]),
    ...states.flatMap(st => [st.swatch !== null && st.swatch !== '#1f5fbf' ? `${st.step}: colour field ${st.swatch}` : '',
      ...st.fills.filter(f => f !== '#1f5fbf').map(f => `${st.step}: PDF colour ${f}`)]).filter(Boolean),
    ...inks.flatMap((k, i) => k.blue < k.dark * 0.5 ? [`${names[i]}: ${k.blue} of ${k.dark} ink pixels blue`] : []),
  ];
  expect(wrong, `two blue lines together\n${JSON.stringify(result)}`).toEqual([]);
  expect(changedOthers(objects, after, [one, two]), 'every other object of the page is unchanged').toEqual([]);
});

const undoButton = (page: Page, name: 'Undo' | 'Redo') => page.locator('.oo-pdf-shell button').filter({ visible: true }).and(page.locator(`[aria-label="${name}"]`)).first();

test('A10 six steps, then Ctrl+Z back to the original page and Ctrl+Y forward to the end (0 px difference)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const original = await nativeObjects(page);
  const image0 = await rendered(page, '0-original');
  const steps: string[] = [];
  await drag(page, find(original, 'Stand: 1. November'), -100, -30); steps.push('drag "Stand"');
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), 'Projektleitung'), 0.5));
  await page.keyboard.press('End'); await page.keyboard.type(' X'); await page.waitForTimeout(400);
  await deselect(page); steps.push('type into "Projektleitung"');
  steps.push(`Bold "PLANUNG GMBH": ${await styleWithBar(page, find(await nativeObjects(page), 'PLANUNG GMBH'), 'Bold')}`);
  steps.push(`size +1 "Anlage 3": ${await styleWithBar(page, find(await nativeObjects(page), 'Anlage 3'), 'Increase')}`);
  steps.push(`Underline "Zusammengestellt": ${await styleWithBar(page, find(await nativeObjects(page), 'Zusammengestellt'), 'Underline')}`);
  await drag(page, find(await nativeObjects(page), 'Hinweis'), 20, -60); steps.push('drag "Hinweis"');
  const end = await nativeObjects(page);
  const imageEnd = await rendered(page, '1-end');
  const press = async (key: string, name: 'Undo' | 'Redo') => {
    let n = 0;
    while (n < 15 && await undoButton(page, name).isEnabled().catch(() => false)) {
      await page.keyboard.press(key);
      await settle(page);
      n += 1;
    }
    return n;
  };
  await page.keyboard.press('Escape');
  const undos = await press('Control+z', 'Undo');
  const undone = await nativeObjects(page);
  const imageUndone = await rendered(page, '2-undone');
  const redos = await press('Control+y', 'Redo');
  const redone = await nativeObjects(page);
  const imageRedone = await rendered(page, '3-redone');
  const toOriginal = pixelDiff(image0, imageUndone, [], { threshold: 48 });
  const toOriginalFaint = pixelDiff(image0, imageUndone, [], { threshold: 8 });
  const toEnd = pixelDiff(imageEnd, imageRedone, [], { threshold: 48 });
  const toEndFaint = pixelDiff(imageEnd, imageRedone, [], { threshold: 8 });
  const result = { steps, undos, redos, toOriginal, toOriginalFaint, toEnd, toEndFaint,
    objectsUndone: changedOthers(original, undone, []), objectsRedone: changedOthers(end, redone, []) };
  note('A10', result);
  // A letter the line's font lacks is an object of its own: one more, and not one more with every change (below).
  expect([0, 1], `objects after the six steps: ${end.length - original.length} more`).toContain(end.length - original.length);
  expect(changedOthers(original, end, []).length, 'the six steps changed the page').toBeGreaterThan(0);
  expect(result.objectsUndone, `Ctrl+Z restores every object\n${JSON.stringify(result)}`).toEqual([]);
  expect(toOriginal.count, `Ctrl+Z restores the page image (first at ${JSON.stringify(toOriginal.first)})`).toBe(0);
  expect(result.objectsRedone, `Ctrl+Y restores the end state\n${JSON.stringify(result)}`).toEqual([]);
  expect(toEnd.count, `Ctrl+Y restores the end image (first at ${JSON.stringify(toEnd.first)})`).toBe(0);

  // Six more rounds of typing, Undo and Redo, each with a letter the line's font lacks: they join the one that completes the
  // line, it does not fall into more and more objects.
  for (const letter of ['Q', 'W', 'Y', 'O', 'C', 'E']) {
    await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), 'Projektleitung'), 0.5));
    await page.keyboard.press('End'); await page.keyboard.type(letter); await page.waitForTimeout(300);
    await deselect(page);
    await page.keyboard.press('Control+z'); await settle(page);
    await page.keyboard.press('Control+y'); await settle(page);
  }
  const grown = await nativeObjects(page);
  expect(find(grown, 'Projektleitung').text.trim().endsWith(' XQWYOCE'), find(grown, 'Projektleitung').text).toBe(true);
  expect(grown.length - original.length, 'at most one object more than at the start').toBeLessThanOrEqual(1);
  // Saved and opened again it is still one line.
  const save = page.getByRole('button', { name: 'Save PDF', exact: true }).first();
  const { bytes } = await clickAndDownload(page, async () => { await mouseClick(page, await centre(page, save), { wait: 0 }); }, 'everyday-a10');
  const file = outFile('a10-saved.pdf');
  writeFileSync(file, bytes);
  await openEveryday(page, file);
  await expect(page.locator('.oo-pdf-textbox[data-source-text^="Projektleitung"][data-source-text$=" XQWYOCE"]')).toHaveCount(1);
});

// The pieces of a line depend on its text, not on how often it was changed: letters its font has stay in that font, the
// others share one that completes it. Typed in many small changes, each undone and redone, the line has as many pieces as
// when the same text is typed at once.
test('A10 mixed letters in ten changes with Undo and Redo: as many pieces as typed at once, one line when opened again', { tag: TAG }, async ({ page }) => {
  const START = 'Projektleitung';
  const steps = [' X', 'a', 'V', 'Q', 'b', 'W', ' Y', 'n', 'o', 'ß'];
  const pieces = async () => {
    const objects = await nativeObjects(page);
    const line = find(objects, START);
    return { text: norm(line.text), count: objects.filter(o => /text/i.test(o.type) && o.bounds.top <= line.bounds.top + 1 && o.bounds.bottom >= line.bounds.bottom - 1).length };
  };
  const type = async (text: string) => {
    await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), START), 0.3));
    await page.keyboard.press('End'); await page.keyboard.type(text); await page.waitForTimeout(300);
    await deselect(page); await settle(page);
  };
  await openEveryday(page, 'office-report');
  const original = await pieces();
  await type(steps.join(''));
  const atOnce = await pieces();
  expect(atOnce.text).toBe(`${original.text}${steps.join('')}`);
  await openEveryday(page, 'office-report');
  const grown: number[] = [];
  for (const step of steps) {
    await type(step);
    await page.keyboard.press('Control+z'); await settle(page);
    await page.keyboard.press('Control+y'); await settle(page);
    grown.push((await pieces()).count);
  }
  note('A10 pieces', { original: original.count, atOnce: atOnce.count, grown });
  expect(await pieces()).toEqual(atOnce);
  const save = page.getByRole('button', { name: 'Save PDF', exact: true }).first();
  const { bytes } = await clickAndDownload(page, async () => { await mouseClick(page, await centre(page, save), { wait: 0 }); }, 'everyday-a10-mixed');
  const file = outFile('a10-mixed-saved.pdf');
  writeFileSync(file, bytes);
  await openEveryday(page, file);
  await expect(page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(atOnce.text)}]`)).toHaveCount(1);
});

/** `o` still there by its Stable ID, colour and place (a bound line's carrier reports the line's text, "Seite 1"). */
// The carrier of a bound line keeps the binding after Undo and reports the line's box (it holds its own).
const samePlace = (after: NativeObject[], o: NativeObject) => after.some(a => a.stableId === o.stableId && a.fill === o.fill &&
  a.bounds.left <= o.bounds.left + 0.5 && a.bounds.bottom <= o.bounds.bottom + 0.5 &&
  a.bounds.right >= o.bounds.right - 0.5 && a.bounds.top >= o.bounds.top - 0.5 &&
  Math.abs(a.bounds.left - o.bounds.left) <= 0.5 && Math.abs(a.bounds.bottom - o.bounds.bottom) <= 0.5);

// U1c part 2 (Rückmeldung 16.11.): Undo after a style on a line of several objects. "Seite 1" dragged, then Bold (the two
// PDF objects may be written as one); Ctrl+Z gives exactly the state before Bold (parts at the dragged place, not bold,
// 0 px difference to the image then), Ctrl+Z again the original page; Ctrl+Y twice the end image.
test('U1c "Seite 1" dragged and bold: Ctrl+Z back to the dragged line, again to the original, Ctrl+Y twice to the end (0 px)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const original = await nativeObjects(page);
  const { number, parts } = footerLine(original);
  const image0 = await rendered(page, 'u5-0-original');
  const [dx, dy] = [40, 30];
  await drag(page, number, dx, dy);
  const dragged = await nativeObjects(page);
  const tol = await tolerance(page);
  const draggedParts = parts.map(o => near(dragged, o, dx, dy, tol + 0.5));
  const image1 = await rendered(page, 'u5-1-dragged');
  const movedNumber = draggedParts[parts.indexOf(number)] || number;
  const bold = await styleWithBar(page, movedNumber, 'Bold');
  const image2 = await rendered(page, 'u5-2-bold');
  const end = await nativeObjects(page);
  await page.keyboard.press('Escape');
  const step = async (key: string) => { await page.keyboard.press(key); await settle(page); };
  await step('Control+z');
  const undoneOnce = await nativeObjects(page);
  const imageU1 = await rendered(page, 'u5-3-undo-1');
  await step('Control+z');
  const undoneTwice = await nativeObjects(page);
  const imageU2 = await rendered(page, 'u5-4-undo-2');
  await step('Control+y');
  await step('Control+y');
  const redone = await nativeObjects(page);
  const imageR = await rendered(page, 'u5-5-redo-2');
  const result = {
    bold,
    draggedParts: draggedParts.map(o => (o ? describe(o) : 'missing')),
    boldChanged: pixelDiff(image1, image2).count,
    toDragged: pixelDiff(image1, imageU1), partsAfterUndo: draggedParts.map(o => (o && unchangedIn(undoneOnce, o) ? 'same' : 'changed')),
    toOriginal: pixelDiff(image0, imageU2), objectsOriginal: changedOthers(original, undoneTwice, [])
      .filter(entry => !original.some(o => describe(o) === entry && samePlace(undoneTwice, o))),
    toEnd: pixelDiff(image2, imageR), objectsEnd: changedOthers(end, redone, []),
  };
  note('U1c Seite 1 Undo after Bold', { ...result, footerBefore: parts.map(o => `${o.stableId} ${describe(o)}`),
    footerAfter: undoneTwice.filter(o => o.bounds.top < 80).map(o => `${o.stableId} ${describe(o)}`) });
  const text = JSON.stringify(result);
  expect(bold, 'the bar has Bold').toBeTruthy();
  expect(draggedParts.every(Boolean), `the drag moved "Seite" and "1" together\n${text}`).toBeTruthy();
  expect(result.boldChanged, `Bold changed the page\n${text}`).toBeGreaterThan(0);
  expect(result.partsAfterUndo, `Ctrl+Z: the parts as after the drag\n${text}`).toEqual(parts.map(() => 'same'));
  expect(result.toDragged.count, `Ctrl+Z: the image before Bold (first at ${JSON.stringify(result.toDragged.first)})`).toBe(0);
  expect(result.objectsOriginal, `Ctrl+Z twice: every object as on the original page\n${text}`).toEqual([]);
  expect(result.toOriginal.count, `Ctrl+Z twice: the original image (first at ${JSON.stringify(result.toOriginal.first)})`).toBe(0);
  expect(result.objectsEnd, `Ctrl+Y twice: the end state\n${text}`).toEqual([]);
  expect(result.toEnd.count, `Ctrl+Y twice: the end image (first at ${JSON.stringify(result.toEnd.first)})`).toBe(0);
});

test('A11 after saving, dragging and styling still hit the clicked text', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  let objects = await nativeObjects(page);
  await drag(page, find(objects, 'Projektleitung'), 30, -300);
  expect(await styleWithBar(page, find(await nativeObjects(page), 'Stand: 1. November'), 'Underline'), 'the bar has Underline').toBeTruthy();
  const save = page.getByRole('button', { name: 'Save PDF', exact: true }).first();
  const { bytes } = await clickAndDownload(page, async () => { await mouseClick(page, await centre(page, save), { wait: 0 }); }, 'everyday-a11');
  expect(bytes.subarray(0, 5).toString(), 'a PDF was saved').toBe('%PDF-');
  await settle(page);
  await page.waitForTimeout(800);
  const saved = await nativeObjects(page);
  const tol = await tolerance(page);
  // Go on working: drag the blue line, make another line bold, click the moved line.
  const blue = find(saved, 'Hinweis');
  await drag(page, blue, 20, -60);
  const afterDrag = await nativeObjects(page);
  const blueNow = near(afterDrag, blue, 20, -60, tol + 0.5);
  const target = find(afterDrag, 'Zusammengestellt');
  const bold = await styleWithBar(page, target, 'Bold');
  const after = await nativeObjects(page);
  const image = await rendered(page, '1-after');
  const moved = find(after, 'Projektleitung');
  await mouseClick(page, await pointOn(page, moved, 0.5), { wait: 900 });
  const frames = await page.$$eval('.oo-pdf-sheet .is-selected', els => els.map(e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }).filter(r => r[2] > 0));
  const at = await pointOn(page, moved, 0.5);
  const onMoved = frames.some(f => at.y >= f[1] - 3 && at.y <= f[1] + f[3] + 3);
  await snap(page, '2-click-moved');
  const result = { blueAfterDrag: blueNow ? describe(blueNow) : 'not at the target', bold, onMoved,
    changedByDrag: changedOthers(saved, afterDrag, [blue]), changedByBold: changedOthers(afterDrag, after, [target]),
    inkBold: [inkIn(image, find(after, 'Zusammengestellt').bounds).dark] };
  note('A11', result);
  expect(result.changedByDrag, 'the drag after saving moved only the dragged line').toEqual([]);
  expect(blueNow, 'the dragged line lands at the target').toBeTruthy();
  expect(bold, 'the bar has Bold').toBeTruthy();
  expect(result.changedByBold, 'Bold after saving changed only the clicked line').toEqual([]);
  expect(onMoved, 'a click on the line moved before saving selects it').toBeTruthy();
  objects = after;
});
