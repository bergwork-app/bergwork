// u4a1-leftovers-suspected-and-session: what the U4a1 session found beside the frame jumps (Florian: a jump is a
// blocker). Shipped defaults, LibreOffice Writer exports, real mouse; what is "unchanged" is counted in pixels.
import { expect, test, type Page } from '@playwright/test';
import { recordToasts, shippedDefaults, zoomTo } from './support/editor';
import {
  PAGE_H, barState, clickBar, deselect, faceOf, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, pointOn,
  rendered, settle, snap, surfaceBox, type NativeObject,
} from './support/everyday';
import { decodePng, type DecodedPng } from '../helpers/drag-composition-pixels';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

const PAGE_W = 595.304;
const boldFace = (names: string[]) => names.some(n => /bold|black|heavy|semibold/i.test(n));

/**
 * Ink of a line in a page picture (3 pt around its box): dark pixels per row, the rows of an underline (a run of ink over
 * half the box's width) apart from the glyph rows.
 */
function ink(image: DecodedPng, b: NativeObject['bounds']) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  const x0 = Math.max(0, Math.floor((b.left - 3) * sx)), x1 = Math.min(image.width, Math.ceil((b.right + 3) * sx));
  const y0 = Math.max(0, Math.floor((PAGE_H - b.top - 3) * sy)), y1 = Math.min(image.height, Math.ceil((PAGE_H - b.bottom + 3) * sy));
  let glyphs = 0;
  const underline: number[] = [];
  for (let py = y0; py < y1; py += 1) {
    let dark = 0, run = 0, longest = 0;
    for (let px = x0; px < x1; px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 600) { dark += 1; run += 1; longest = Math.max(longest, run); } else run = 0;
    }
    if (longest >= (x1 - x0) * 0.5) underline.push(py); else glyphs += dark;
  }
  return { glyphs, underline };
}

/** The page as the user sees it now, with the editor open (no Escape): selection frames, handles and caret hidden. */
async function pageNow(page: Page, name: string) {
  const box = await surfaceBox(page);
  const chrome = await page.addStyleTag({ content: `.oo-pdf-page-surface *::before { box-shadow: none !important; border-color: transparent !important; background: none !important; }
    .oo-pdf-page-surface *:not(canvas):not(img) { outline-color: transparent !important; border-color: transparent !important; box-shadow: none !important; caret-color: transparent !important; }
    .oo-pdf-resize, .oo-pdf-rotate-handle { visibility: hidden !important; }` });
  const buffer = await page.screenshot({ path: test.info().outputPath(`${name}.png`), clip: box });
  await chrome.evaluate(node => (node as Element).remove());
  return decodePng(new Uint8Array(buffer));
}

test('1 Underline, then Bold on the table cell "Gerüst an der Nordseite": the cell is bold in the PDF and on the page', async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const name = 'Gerüst an der Nordseite';
  const cell = find(await nativeObjects(page), name);
  const before = ink(await rendered(page, 'cell-0-before'), cell.bounds);
  await mouseClick(page, await pointOn(page, cell, 0.5), { wait: 900 });
  const underlined = await clickBar(page, 'Underline', { wait: 1500 });
  const bolded = await clickBar(page, 'Bold', { wait: 1500 });
  await settle(page);
  const bar = await barState(page);
  await snap(page, 'cell-1-bold');
  const faces = await faceOf(page, name);
  await deselect(page);
  const now = find(await nativeObjects(page), name);
  const after = ink(await rendered(page, 'cell-2-after'), now.bounds);
  const m = { underlined, bolded, pressed: bar?.pressed, faces, inkBefore: before.glyphs, inkAfter: after.glyphs,
    inkRatio: +(after.glyphs / Math.max(1, before.glyphs)).toFixed(3), underlineRows: after.underline, toasts: recorder.toasts,
    object: { before: cell.bounds, after: now.bounds, text: now.text } };
  note('cell', m);
  // Bold glyphs of Liberation Sans 9 pt carry about a tenth more ink than the regular ones at 100 % (regular: ± 1 %).
  expect({ clicked: underlined && bolded, pressed: bar?.pressed?.Bold === true, boldInPdf: boldFace(faces),
    boldOnPage: m.inkRatio >= 1.05, underlined: after.underline.length > 0, text: now.text.startsWith(name) }, JSON.stringify(m))
    .toEqual({ clicked: true, pressed: true, boldInPdf: true, boldOnPage: true, underlined: true, text: true });
});

for (const how of ['append', 'replace-word', 'dom-editor'] as const) test(`2 typing in an underlined line keeps the underline on the page while the editor is open (${how})`, async ({ page }) => {
  // The DOM editor: the one a line edits in when PDFium's preview cannot draw it (the session's picture showed it).
  if (how === 'dom-editor') await page.addInitScript(() => { try { localStorage.setItem('oo-pdf-text-edit-renderer', 'dom'); } catch {} });
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = find(await nativeObjects(page), name);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  await deselect(page);
  const underlined = find(await nativeObjects(page), name);
  const rest = ink(await rendered(page, 'type-0-underlined'), underlined.bounds);
  await mouseClick(page, await pointOn(page, underlined, 0.5), { wait: 700 });
  await mouseDblclick(page, await pointOn(page, underlined, 0.5), { wait: 900 });
  const opened = ink(await pageNow(page, 'type-1-editor-open'), underlined.bounds);
  // The session's way: the double click marks the word under it, the typed letter replaces it (the line gets shorter).
  if (how !== 'replace-word') await page.keyboard.press('End');
  await page.keyboard.type(how !== 'replace-word' ? ' X' : 'X', { delay: 80 });
  await page.waitForTimeout(900);
  const typing = ink(await pageNow(page, 'type-2-typing'), underlined.bounds);
  // Which editor drew the line: PDFium's picture (the field transparent) or the DOM editor (the field's own text).
  const editor = await page.evaluate(() => {
    const area = document.querySelector('.oo-pdf-sheet .oo-pdf-textbox > textarea') as HTMLTextAreaElement | null;
    const log = (window as any).__fernworkTextEditPreviewLog || [];
    return { renderer: area?.dataset.textEditRenderer || 'dom', decoration: area ? getComputedStyle(area).textDecorationLine : null,
      log: log.slice(-4).map((e: any) => JSON.stringify(e).slice(0, 160)) };
  });
  await page.keyboard.press('Escape');
  await settle(page); await page.waitForTimeout(600);
  const typed = find(await nativeObjects(page), name);
  const done = ink(await rendered(page, 'type-3-done'), typed.bounds);
  const m = { rest: rest.underline, opened: opened.underline, typing: typing.underline, done: done.underline, text: typed.text, editor };
  note('typing', m);
  expect({ rest: rest.underline.length > 0, opened: opened.underline.length > 0, typing: typing.underline.length > 0,
    done: done.underline.length > 0, typed: typed.text.includes('X') }, JSON.stringify(m))
    .toEqual({ rest: true, opened: true, typing: true, done: true, typed: true });
});

for (const how of ['buttons', 'ctrl-wheel'] as const) test(`3 zooming to 200 % keeps the mini toolbar of the selected line, beside the line (${how})`, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = find(await nativeObjects(page), name);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const barAt100 = await barState(page);
  let zoom = 1;
  if (how === 'buttons') zoom = await zoomTo(page, 2);
  else {
    // Ctrl + wheel over the line, notch by notch, as with a mouse (each notch about ×1.2).
    const at = await pointOn(page, line, 0.5);
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await page.keyboard.down('Control');
    for (let i = 0; i < 4; i += 1) { await page.mouse.wheel(0, -100); await page.waitForTimeout(250); }
    await page.keyboard.up('Control');
    zoom = await page.evaluate(() => parseFloat(document.querySelector('.oo-pdf-zoom-level')?.textContent || '0') / 100);
  }
  await page.waitForTimeout(1500);
  const frame = await page.evaluate(() => {
    const r = document.querySelector('.oo-pdf-sheet .oo-pdf-textbox.is-selected')?.getBoundingClientRect();
    return r ? { rect: [r.left, r.top, r.width, r.height].map(v => +v.toFixed(1)),
      onScreen: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth } : null;
  });
  const barAt200 = await barState(page);
  await snap(page, 'zoom-200');
  const bars = await page.evaluate(() => [...document.querySelectorAll('.oo-pdf-mini-toolbar')].map(e => {
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    return { rect: [r.left, r.top, r.width, r.height].map(Math.round), hidden: (e as HTMLElement).dataset.hidden || '',
      visibility: cs.visibility, display: cs.display, opacity: cs.opacity, style: (e as HTMLElement).getAttribute('style') };
  }));
  const m = { zoom, barAt100: barAt100?.rect, frame, barAt200: barAt200?.rect, bars };
  note('zoom', m);
  const bar = barAt200?.rect, f = frame?.rect;
  expect({ zoomed: zoom > 1.6, bar100: !!barAt100, selectedOnScreen: frame?.onScreen === true, bar200: !!bar,
    besideLine: !!bar && !!f && (bar[1] + bar[3] <= f[1] + 1 || bar[1] >= f[1] + f[3] - 1) && Math.abs(bar[1] - f[1]) < 200 }, JSON.stringify(m))
    .toEqual({ zoomed: true, bar100: true, selectedOnScreen: true, bar200: true, besideLine: true });
});

/** The selected line's frame on screen and whether it is tinted; the share of tinted paper in it (counted pixels). */
async function tintState(page: Page, name: string) {
  const state = await page.evaluate(() => {
    const e = document.querySelector('.oo-pdf-sheet .oo-pdf-textbox.is-selected');
    const r = e?.getBoundingClientRect();
    return e && r ? { tint: e.classList.contains('is-tint-frame'), rect: [r.left, r.top, r.width, r.height] } : null;
  });
  if (!state) return null;
  const [x, y, w, h] = state.rect;
  const png = decodePng(new Uint8Array(await page.screenshot({ path: test.info().outputPath(`${name}.png`),
    clip: { x: Math.floor(x) + 2, y: Math.floor(y) + 1, width: Math.max(1, Math.floor(w) - 4), height: Math.max(1, Math.floor(h) - 2) } })));
  let paper = 0, tinted = 0;
  for (let i = 0; i < png.rgba.length; i += 4) {
    const [r, g, b] = [png.rgba[i], png.rgba[i + 1], png.rgba[i + 2]];
    if (r + g + b < 450) continue; // glyphs and the underline
    paper += 1;
    if (b - r >= 12) tinted += 1;
  }
  return { tint: state.tint, tintedShare: +(tinted / Math.max(1, paper)).toFixed(3) };
}

test('4 a grip that pulls a tight line\'s frame over the next line keeps its tint: held, released, selected again', async ({ page }) => {
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = find(await nativeObjects(page), name);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  await deselect(page);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const before = await tintState(page, 'tint-0-before');
  const handle = await page.locator('.oo-pdf-textbox.is-selected > .oo-pdf-resize.se').first().boundingBox();
  const h = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  await page.mouse.move(h.x, h.y, { steps: 5 });
  await page.waitForTimeout(80);
  await page.mouse.down();
  await page.mouse.move(h.x + 12, h.y + 4, { steps: 5 });
  await page.mouse.move(h.x + 40, h.y + 12, { steps: 15 });
  await page.waitForTimeout(300);
  const held = await tintState(page, 'tint-1-held');
  await page.mouse.up();
  await settle(page); await page.waitForTimeout(900);
  const released = await tintState(page, 'tint-2-released');
  await deselect(page);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), name), 0.3), { wait: 900 });
  const again = await tintState(page, 'tint-3-again');
  const m = { before, held, released, again };
  note('tint', m);
  const tinted = (s: typeof before) => !!s && s.tint && s.tintedShare >= 0.5;
  expect({ before: tinted(before), held: tinted(held), released: tinted(released), again: tinted(again) }, JSON.stringify(m))
    .toEqual({ before: true, held: true, released: true, again: true });
});

for (const how of ['arrow', 'drag'] as const) test(`5 right after a grip resize, ${how === 'arrow' ? 'Shift+Down' : 'a drag'} moves the resized frame, size kept`, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = find(await nativeObjects(page), name);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  await deselect(page);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const start = find(await nativeObjects(page), name).bounds;
  const s = (await surfaceBox(page)).width / PAGE_W;
  const handle = await page.locator('.oo-pdf-textbox.is-selected > .oo-pdf-resize.se').first().boundingBox();
  const h = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  await page.mouse.move(h.x, h.y, { steps: 5 });
  await page.mouse.down();
  await page.mouse.move(h.x + 15, h.y, { steps: 5 });
  await page.mouse.move(h.x + 50, h.y, { steps: 15 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  // At once, before the resize has landed.
  if (how === 'arrow') await page.keyboard.press('Shift+ArrowDown');
  else {
    const frame = await page.locator('.oo-pdf-textbox.is-selected').first().boundingBox();
    const a = { x: frame!.x + frame!.width * 0.3, y: frame!.y + frame!.height / 2 };
    await page.mouse.move(a.x, a.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(a.x, a.y + 8, { steps: 4 });
    await page.mouse.move(a.x, a.y + 20 * s, { steps: 10 });
    await page.waitForTimeout(120);
    await page.mouse.up();
  }
  await settle(page); await page.waitForTimeout(900);
  const end = find(await nativeObjects(page), name).bounds;
  await snap(page, `after-${how}`);
  const r2 = (v: number) => +v.toFixed(2);
  const m = { start, end, pxPerPt: s, widthGrowPt: r2((end.right - end.left) - (start.right - start.left)),
    heightChangePt: r2((end.top - end.bottom) - (start.top - start.bottom)), leftPt: r2(end.left - start.left), downPt: r2(start.top - end.top) };
  note('after-grip', m);
  // The suspicion (review U4a1): the gesture right after the release starts from the element's frame without the draft
  // size. The size must be the resized one. A drag may snap to a neighbour's edge (shipped defaults: 2.9 pt left, 0.4 pt up).
  const [wanted, slack] = how === 'arrow' ? [10, 0.1] : [20, 3];
  expect({ width: Math.abs(m.widthGrowPt - 50 / s) <= 1.5, height: Math.abs(m.heightChangePt) <= 0.1, left: Math.abs(m.leftPt) <= (how === 'arrow' ? 0.1 : 4),
    down: Math.abs(m.downPt - wanted) <= Math.max(1, slack) }, JSON.stringify(m)).toEqual({ width: true, height: true, left: true, down: true });
});
