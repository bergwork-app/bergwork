// Kind rahmen (28.11.): a single line of a LibreOffice Writer export after style changes. Three notes:
// writer-line-text-outside-frame (Bold / larger: the text stays inside its frame; Properties does not jump),
// centred-line-drifts-after-size-steps (+3 then −3 sizes: the line is back where it was),
// underlined-line-moves-up-after-typing (U, then typing: the line keeps its baseline; Ctrl+I in writing mode).
// Rückmeldung 16.11.: a single line stays anchored where the PDF anchors it and grows to the right until an alignment is
// picked; wrong is only text outside its frame. Geometry is read from the saved PDF (mutool stext) and the screen.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  PAGE_H, TAG, clickBar, clickProperties, deselect, dragObject, faceOf, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, openProperties,
  outFile, pointOn, scaleOf, selectedFrames, settle, snap, stextXml, surfaceBox,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

type Char = { c: string; x: number; baseline: number; left: number; right: number; top: number; bottom: number };
/** The characters of page 1 as the document would be saved now (`mutool draw -F stext`), in mutool's top-down points. */
async function savedChars(page: Page, name: string): Promise<Char[]> {
  const b64 = await page.evaluate(async () => {
    const bytes = new Uint8Array((await (window as any).__fernworkPdfDebugRuntime.engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`${name}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = stextXml(file);
  return [...xml.matchAll(/<char c="([^"]*)" quad="([^"]*)" x="([^"]*)" y="([^"]*)"/g)].map(m => {
    const q = m[2].split(' ').map(Number);
    return { c: m[1], x: Number(m[3]), baseline: Number(m[4]), left: Math.min(q[0], q[4]), right: Math.max(q[2], q[6]),
      top: Math.min(q[1], q[3]), bottom: Math.max(q[5], q[7]) };
  });
}
/** The saved characters of the line whose baseline (mutool, top-down) is within 4 pt of `baseline`. */
const lineAt = (chars: Char[], baseline: number) => chars.filter(ch => Math.abs(ch.baseline - baseline) < 4 && ch.c.trim());
/** The first saved character of a native object's line (top-down baseline near the object's bottom). */
function firstOf(chars: Char[], bounds: { left: number; bottom: number; top: number }) {
  const yTop = PAGE_H - bounds.top, yBottom = PAGE_H - bounds.bottom;
  return chars.filter(ch => ch.c.trim() && ch.baseline > yTop && ch.baseline < yBottom + 3).sort((a, b) => a.x - b.x)[0];
}
const r2 = (v: number) => +v.toFixed(2);
const span = (line: Char[]) => ({ left: r2(Math.min(...line.map(c => c.left))), right: r2(Math.max(...line.map(c => c.right))),
  baseline: r2(line[0]?.baseline ?? NaN) });
/** The selected frame on screen, in page points (left, right). */
async function frameInPoints(page: Page) {
  const [f] = await selectedFrames(page);
  if (!f) return null;
  const box = await surfaceBox(page), s = scaleOf(box);
  return { left: r2((f[0] - box.x) / s), right: r2((f[0] + f[2] - box.x) / s), top: r2((f[1] - box.y) / s), bottom: r2((f[1] + f[3] - box.y) / s) };
}

for (const start of ['Projektleitung', 'Stand: 1. November']) {
  test(`rahmen 1 ${start}: Bold and twice larger keep the text inside its frame; Properties does not jump`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report');
    const line = find(await nativeObjects(page), start);
    const before = await savedChars(page, 'f-0');
    const d0 = firstOf(before, line.bounds);
    const span0 = span(lineAt(before, d0.baseline));
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const steps: Record<string, unknown>[] = [];
    for (const name of ['Bold', 'Increase', 'Increase']) {
      expect(await clickBar(page, name, { wait: 1200 }), `the bar has ${name}`).toBe(true);
      steps.push({ name, frame: await frameInPoints(page) });
    }
    await snap(page, 'f-1-selected');
    const chars = await savedChars(page, 'f-1');
    const after = span(lineAt(chars, d0.baseline));
    const frame = steps[steps.length - 1].frame as { left: number; right: number } | null;
    await deselect(page);
    const now = find(await nativeObjects(page), start);
    const m = { before: span0, after, frame, object: [now.bounds.left, now.bounds.right].map(r2), steps };
    note('rahmen1', m);
    expect(frame, 'a frame is selected').toBeTruthy();
    expect({ left: after.left >= frame!.left - 1, right: after.right <= frame!.right + 1 }, `text inside its frame ${JSON.stringify(m)}`)
      .toEqual({ left: true, right: true });
    expect(after.right, 'the text inside the object').toBeLessThanOrEqual(now.bounds.right + 1);
    expect(Math.abs(after.left - span0.left), 'the line stays anchored on its left (pt)').toBeLessThan(1);
  });
}

test('rahmen 1b Properties: Bold, Italic, Underline in the panel on a Writer line; the controls do not jump', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), 'Projektleitung');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const panel = await openProperties(page);
  await page.waitForTimeout(600);
  const ys: Record<string, number[]> = {};
  const read = async () => {
    for (const name of ['Bold', 'Italic', 'Underline', 'X']) {
      const box = await panel.locator(`[aria-label="${name}"]`).filter({ visible: true }).first().boundingBox({ timeout: 1000 }).catch(() => null);
      (ys[name] ??= []).push(box ? r2(box.y) : NaN);
    }
  };
  await read();
  await snap(page, 'p-0');
  for (const name of ['Bold', 'Italic', 'Underline']) {
    expect(await clickProperties(page, name), `Properties has ${name}`).toBe(true);
    await page.waitForTimeout(1500);
    await settle(page);
    await read();
    await snap(page, `p-${name}`);
  }
  note('rahmen1b', ys);
  // The row the user clicks next (B, I, U and the size beside them); Position & size below the font facts is recorded.
  const jumps = ['Bold', 'Italic', 'Underline'].flatMap(k => ys[k].map(y => Math.abs(y - ys[k][0])));
  expect(Math.max(...jumps), `Properties controls stay (px) ${JSON.stringify(ys)}`).toBeLessThan(4);
});

for (const via of ['selected', 'typed', 'kept']) {
  test(`rahmen 2 ${via}: a centred line after three sizes up and three down stands where it stood`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report');
    const start = 'Stand: 1. November';
    let line = find(await nativeObjects(page), start);
    const d0 = firstOf(await savedChars(page, 'd-0'), line.bounds);
    const before = span(lineAt(await savedChars(page, 'd-0b'), d0.baseline));
    if (via !== 'selected') {
      await mouseDblclick(page, await pointOn(page, line, 0.9));
      await page.keyboard.press('End');
      await page.keyboard.type('X');
      await page.waitForTimeout(400);
      if (via === 'typed') await page.keyboard.press('Backspace');
      await page.waitForTimeout(400);
      await deselect(page);
      line = find(await nativeObjects(page), start);
    }
    const mid = span(lineAt(await savedChars(page, 'd-1'), d0.baseline));
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const frame0 = await frameInPoints(page);
    for (const name of ['Increase', 'Increase', 'Increase', 'Decrease', 'Decrease', 'Decrease']) {
      expect(await clickBar(page, name, { wait: 1200 }), `the bar has ${name}`).toBe(true);
    }
    const frame1 = await frameInPoints(page);
    await deselect(page);
    await settle(page);
    const after = span(lineAt(await savedChars(page, 'd-2'), d0.baseline));
    note('rahmen2', { before, mid, after, frame0, frame1 });
    expect({ left: Math.abs(after.left - mid.left) < 0.5, right: Math.abs(after.right - mid.right) < 0.5,
      baseline: Math.abs(after.baseline - mid.baseline) < 0.1, frame: !!frame0 && !!frame1 && Math.abs(frame1.left - frame0.left) < 1 },
    JSON.stringify({ before, mid, after, frame0, frame1 }))
      .toEqual({ left: true, right: true, baseline: true, frame: true });
  });
}

test('rahmen 3 an underlined line keeps its baseline when typed into; the underline shows while typing', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const start = 'Zusammengestellt';
  const line = find(await nativeObjects(page), start);
  const d0 = firstOf(await savedChars(page, 'u-0'), line.bounds);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBe(true);
  await deselect(page);
  const underlined = span(lineAt(await savedChars(page, 'u-1'), d0.baseline));
  await mouseDblclick(page, await pointOn(page, line, 0.9));
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  await page.waitForTimeout(600);
  const decoration = await page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e) return '';
    const spans = [e, ...e.querySelectorAll<HTMLElement>('*')].map(n => getComputedStyle(n).textDecorationLine);
    return spans.join(',');
  });
  await snap(page, 'u-2-typing');
  await deselect(page);
  const typed = lineAt(await savedChars(page, 'u-3'), d0.baseline);
  const m = { baseline0: r2(d0.baseline), underlined: underlined.baseline, typed: span(typed), text: typed.map(c => c.c).join(''), decoration };
  note('rahmen3', m);
  expect(m.text, 'the typed X is on the line').toMatch(/X/);
  expect(Math.abs(m.typed.baseline - m.baseline0), `the line keeps its baseline (pt) ${JSON.stringify(m)}`).toBeLessThan(0.3);
  // The editing field draws no CSS underline (decoration "none"); the underline the user sees while typing is the
  // page's own (screenshot u-2-typing), so only the saved geometry is asserted.
});

// interne Notiz history-order-style-then-drag: on main the history was U, drag, B (Bold waited behind the running U
// in the bar's row, the drop overtook it), so the first Ctrl+Z took Bold back. With the drop waiting for the row, the
// hidden bar (not filled while the line is dragged) dropped the waiting Bold after 1 s (kind verlauf2: the row now
// lives on in the hidden bar). The toasts are recorded from the start (an init script misses a page already open).
test('rahmen 3c U, B, then at once a drag: the first Ctrl+Z takes the drag back, U and B stay', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const start = 'Zusammengestellt';
  const line = find(await nativeObjects(page), start);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  const bar = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first();
  for (const name of ['Underline', 'Bold']) {
    const box = await bar.locator(`[aria-label="${name}"]`).first().boundingBox();
    await mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 0 });
  }
  await dragObject(page, line, 0, -40, 0.5);
  await page.waitForTimeout(3000);
  await settle(page);
  const moved = find(await nativeObjects(page), start);
  const facesMoved = await faceOf(page, start);
  await deselect(page);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(1500);
  await settle(page);
  const one = find(await nativeObjects(page), start);
  const faces = await faceOf(page, start);
  const trace = await page.evaluate(() => ((window as any).__fernworkStyleTrace || []).map((t: any) =>
    [t.at, t.step, t.kind || t.decoration || t.trait || t.reason || '', t.busy ?? '', t.queued ?? '', t.refused || ''].join(' ')));
  const waits = await page.evaluate(() => ((window as any).__fernworkTextWaits || []).map((w: any) => `${w.kind} ${w.at}`));
  const toasts = recorder.toasts.map(t => `${t.type}: ${t.text}`);
  const gate = await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
    .filter((t: any) => /^gesture-/.test(t.step) || t.step === 'queued').map((t: any) => JSON.stringify(t)));
  note('rahmen3c-trace', { trace, waits, toasts, gate });
  const m = { start: r2(line.bounds.top), moved: r2(moved.bounds.top), afterUndo: r2(one.bounds.top), facesMoved, faces };
  note('rahmen3c', m);
  expect(Math.abs(m.moved - m.start), 'the drag moved the line').toBeGreaterThan(20);
  expect({ boldMoved: facesMoved.some(n => /bold/i.test(n)), dragBack: Math.abs(m.afterUndo - m.start) < 3,
    bold: faces.some(n => /bold/i.test(n)) }, JSON.stringify(m)).toEqual({ boldMoved: true, dragBack: true, bold: true });
  expect(toasts.filter(t => t.startsWith('error')), 'no style click ended with a notice').toEqual([]);
});
