// BW-UI-1: the markup and comment bars keep clear of their neighbours by the mini toolbar's rule.
// - The bar of a text selection (Copy, Highlight, Underline, Strikethrough): above the selected lines, below them only
//   without room above and then under the next line, inside the window, left of the open Properties panel, every button
//   reachable. Before, it hung under the end of the last line inside the page: it lay over the next line, and the page's
//   right edge cut off its markup buttons (with a line running to the right margin only Copy showed).
// - A comment's colour bar: the first spot that covers no text and not the open note. Before, it sat 8 px over the
//   marker and hid the three lines of the paragraph above it.
// Writer export, shipped defaults, a real mouse.
import { test, expect, Page } from '@playwright/test';
import { openEveryday, openProperties, mouseClick } from './support/everyday';
import { openToolbarPopover, selectPdfTool } from './util';

test.use({ storageState: { cookies: [], origins: [] } });

type Box = { left: number; top: number; right: number; bottom: number };
type Geometry = {
  bar: Box; selected: Box[]; next: Box | null; covered: { text: string; box: Box }[]; cut: Box[];
  hidden: string[]; chrome: number; panel: number | null; w: number; h: number;
};

const geometry = (page: Page): Promise<Geometry> => page.evaluate(() => {
  const box = (b: DOMRect) => ({ left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom) });
  const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  const barNode = document.querySelector('.oo-pdf-selection-menu')!;
  const bar = barNode.getBoundingClientRect();
  const range = getSelection()!.getRangeAt(0);
  const lines = [...document.querySelectorAll('.oo-pdf-reading-text')].map(node => ({ node, b: node.getBoundingClientRect() }))
    .filter(line => line.b.height > 0);
  const selected = lines.filter(line => range.intersectsNode(line.node));
  const first = Math.min(...selected.map(line => line.b.top));
  const last = Math.max(...selected.map(line => line.b.bottom));
  const next = lines.filter(line => !selected.includes(line) && line.b.top >= last - 1 && line.b.left < bar.right && line.b.right > bar.left)
    .sort((a, b) => a.b.top - b.b.top)[0];
  // Lines the bar's edge at the text cuts (its lower edge when above the selection, its upper edge when below).
  const edge = bar.bottom <= first + 1 ? bar.bottom : bar.top;
  const cut = lines.filter(line => line.b.left < bar.right && line.b.right > bar.left && line.b.top < edge - 1 && line.b.bottom > edge + 1);
  // A button is usable when it is the topmost element at its centre (not cut off by the page, not under a panel).
  const hidden = [...barNode.querySelectorAll('button')].filter(button => {
    const b = button.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    return x < 0 || y < 0 || x > innerWidth || y > innerHeight || !button.contains(document.elementFromPoint(x, y));
  }).map(button => button.getAttribute('aria-label') || '?');
  const chrome = Math.max(0, ...[...document.querySelectorAll('.oo-pdf-island, .oo-pdf-topbar, .oo-pdf-toolbar')]
    .map(node => node.getBoundingClientRect()).filter(b => b.height && b.top < innerHeight / 3).map(b => b.bottom));
  const panel = document.querySelector('.oo-pdf-shell.has-inspector .oo-pdf-inspector:not(.is-headless)')?.getBoundingClientRect();
  return {
    bar: box(bar), selected: selected.map(line => box(line.b)), next: next ? box(next.b) : null,
    covered: lines.filter(line => hit(bar, line.b)).map(line => ({ text: (line.node.textContent || '').slice(0, 24), box: box(line.b) })),
    cut: cut.map(line => box(line.b)), hidden, chrome: Math.round(chrome),
    panel: panel && panel.width > 0 && panel.left > innerWidth / 2 ? Math.round(panel.left) : null, w: innerWidth, h: innerHeight,
  };
});

const overlaps = (a: Box, b: Box) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

function expectClear(g: Geometry) {
  const text = JSON.stringify(g);
  expect(g.hidden, `every button of the bar is reachable (${text})`).toEqual([]);
  expect(g.bar.left, `inside the window (${text})`).toBeGreaterThanOrEqual(0);
  expect(g.bar.right, `inside the window (${text})`).toBeLessThanOrEqual(g.w);
  expect(g.bar.top, `below the top bars (${text})`).toBeGreaterThanOrEqual(g.chrome);
  expect(g.bar.bottom, `inside the window (${text})`).toBeLessThanOrEqual(g.h);
  for (const line of g.selected) expect(overlaps(g.bar, line), `not over a selected line (${text})`).toBe(false);
  if (g.next) expect(overlaps(g.bar, g.next), `not over the line after the selection (${text})`).toBe(false);
  expect(g.cut, `the bar's edge at the text cuts no line (${text})`).toEqual([]);
  if (g.panel != null) expect(g.bar.right, `not over the Properties panel (${text})`).toBeLessThanOrEqual(g.panel);
}

async function lineBox(page: Page, start: string) {
  const line = page.locator('.oo-pdf-reading-text').filter({ hasText: start }).first();
  await expect(line).toBeVisible();
  const b = await line.boundingBox();
  if (!b) throw new Error(`No reading line "${start}".`);
  return b;
}

/** Drags over the line (or from it to the end line) with the mouse, as a reader selects. */
async function selectLines(page: Page, start: string, end = start) {
  const a = await lineBox(page, start);
  const b = await lineBox(page, end);
  await page.mouse.move(a.x + a.width * 0.04, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.97, b.y + b.height / 2, { steps: 14 });
  await page.mouse.up();
  await expect(page.getByRole('toolbar', { name: 'Selected text' })).toBeVisible();
  await page.waitForTimeout(300);
}

/** Scrolls with the wheel (pointer beside the page) until the line's top sits at `y`. */
async function scrollLineTo(page: Page, start: string, y: number) {
  await page.mouse.move(150, 500);
  for (let i = 0; i < 14; i += 1) {
    const b = await lineBox(page, start);
    if (Math.abs(b.y - y) <= 3) return;
    await page.mouse.wheel(0, b.y - y);
    await page.waitForTimeout(350);
  }
}

async function open(page: Page, viewport = { width: 1440, height: 900 }) {
  await openEveryday(page, 'writer-office-letter', { viewport });
  await selectPdfTool(page, 'Pan');
  await expect(page.locator('.oo-pdf-reading-text').first()).toBeVisible({ timeout: 30_000 });
}

test('the text selection bar sits above the selected line, clear of the next one, with every button reachable', async ({ page }) => {
  await open(page);
  // A full line in the middle of a tight paragraph (line pitch 9 px): the bar goes above, not over the next line.
  await selectLines(page, 'Diese Aufstellung');
  let g = await geometry(page);
  expectClear(g);
  expect(g.bar.bottom, `above the selection (${JSON.stringify(g)})`).toBeLessThanOrEqual(g.selected[0].top);
  expect(g.selected[0].top - g.bar.bottom, `close above the text, as the object's bar (${JSON.stringify(g)})`).toBeLessThanOrEqual(24);

  // The markup buttons work from there: Highlight marks the selection.
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Highlight' }).click();
  await expect(page.locator('.oo-pdf-text-markup')).toHaveCount(1, { timeout: 15_000 });

  // Two lines running to the right margin with Properties open: the bar stays left of the panel and whole.
  await page.mouse.click(150, 600);
  await openProperties(page);
  await page.waitForTimeout(500);
  await selectLines(page, 'Diese Aufstellung', 'getrennt auf');
  g = await geometry(page);
  expect(g.panel, 'the Properties panel is open').not.toBeNull();
  expectClear(g);
});

test('the text selection bar goes below a line under the top bars, under the next line, and follows the scroll', async ({ page }) => {
  await open(page);
  await scrollLineTo(page, 'Fuer drei Arbeitsplaetze', 140);
  await selectLines(page, 'Fuer drei Arbeitsplaetze');
  let g = await geometry(page);
  expectClear(g);
  expect(g.bar.top, `below the selection (${JSON.stringify(g)})`).toBeGreaterThanOrEqual(g.selected[0].bottom);
  expect(g.next, 'a line follows the selection').not.toBeNull();

  // Scrolling the page moves the bar with its text (it floats over the page, not in it): with room above it now, the
  // bar goes back above the line.
  const before = g;
  await page.mouse.move(150, 500);
  await page.mouse.wheel(0, -160);
  await page.waitForTimeout(600);
  g = await geometry(page);
  expect(Math.abs((g.selected[0].top - before.selected[0].top) - 160), `the page scrolled by 160 px (${JSON.stringify(g)})`).toBeLessThanOrEqual(8);
  expectClear(g);
  expect(g.bar.bottom, `above the selection (${JSON.stringify(g)})`).toBeLessThanOrEqual(g.selected[0].top);
  expect(g.selected[0].top - g.bar.bottom, `close above the text (${JSON.stringify(g)})`).toBeLessThanOrEqual(24);
});

// The comment's bar, the marker, the open note and the page's text lines (Select: the text boxes).
const commentGeometry = (page: Page) => page.evaluate(() => {
  const box = (b: DOMRect) => ({ left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom) });
  const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  const barNode = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(node => node.querySelector('.oo-pdf-mini-annotation'))!;
  const bar = barNode.getBoundingClientRect();
  const marker = document.querySelector('.oo-pdf-comment-marker')!.getBoundingClientRect();
  const note = document.querySelector('.oo-pdf-comment-popover')?.getBoundingClientRect() || null;
  const covered = [...document.querySelectorAll('.oo-pdf-viewport .oo-pdf-textbox')].map(node => ({ node, b: node.getBoundingClientRect() }))
    .filter(line => line.b.height > 0 && hit(bar, line.b))
    .map(line => ({ text: (line.node.textContent || '').slice(0, 24), box: box(line.b) }));
  const hidden = [...barNode.querySelectorAll('button, input')].filter(control => {
    const b = control.getBoundingClientRect();
    if (!b.width) return false;
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    return x < 0 || y < 0 || x > innerWidth || y > innerHeight || !control.contains(document.elementFromPoint(x, y));
  }).map(control => control.getAttribute('aria-label') || control.getAttribute('title') || '?');
  return { bar: box(bar), marker: box(marker), note: note && note.width ? box(note) : null, covered, hidden,
    overNote: Boolean(note && note.width && hit(bar, note)), overMarker: hit(bar, marker), w: innerWidth, h: innerHeight };
});

test('a comment\'s colour bar covers no text and not the comment\'s note', async ({ page }) => {
  await open(page);
  // A comment right under a paragraph's last line, as one notes a remark on it (the line read off Pan's text layer).
  const b = await lineBox(page, 'Katalogen, eigenen');
  await selectPdfTool(page, 'Comment');
  await mouseClick(page, { x: b.x + b.width * 0.85, y: b.y + b.height + 16 }, { wait: 600 });
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await textarea.fill('Check the prices');
  await textarea.blur();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await selectPdfTool(page, 'Select');
  const marker = page.locator('.oo-pdf-comment-marker').first();
  const m = (await marker.boundingBox())!;
  await mouseClick(page, { x: m.x + m.width / 2, y: m.y + m.height / 2 }, { wait: 900 });
  await expect(page.locator('.oo-pdf-mini-toolbar .oo-pdf-mini-annotation')).toBeVisible();
  const g = await commentGeometry(page);
  const text = JSON.stringify(g);
  expect(g.covered, `the colour bar covers no line of the text (${text})`).toEqual([]);
  expect(g.overNote, `not over the comment's note (${text})`).toBe(false);
  expect(g.overMarker, `not over the comment itself (${text})`).toBe(false);
  expect(g.hidden, `every control of the bar is reachable (${text})`).toEqual([]);
  expect(g.bar.top >= 0 && g.bar.bottom <= g.h && g.bar.left >= 0 && g.bar.right <= g.w, `inside the window (${text})`).toBe(true);
});

// A comment selected with its bar, then Properties opened in a narrow window: the note moves left of the marker, under
// the spot the bar had, and there is no spot free of both text and note. The bar stayed on the note's head ("Comment"
// hidden; 900×700, 2026-12-01). It places itself again when the note moves and keeps the note whole.
test('a comment\'s colour bar gives way to its note when Properties opens (900 × 700)', async ({ page }) => {
  await open(page, { width: 900, height: 700 });
  const b = await lineBox(page, 'Katalogen, eigenen');
  await selectPdfTool(page, 'Comment');
  await mouseClick(page, { x: Math.min(b.x + b.width * 0.6, 560), y: b.y + b.height + 16 }, { wait: 600 });
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await textarea.fill('Check the prices');
  await textarea.blur();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await selectPdfTool(page, 'Select');
  // Nothing selected, the note closed; then a click on the marker: the note and the bar open.
  await mouseClick(page, { x: 80, y: 420 }, { wait: 600 });
  await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);
  const m = (await page.locator('.oo-pdf-comment-marker').first().boundingBox())!;
  await mouseClick(page, { x: m.x + m.width / 2, y: m.y + m.height / 2 }, { wait: 900 });
  await expect(page.locator('.oo-pdf-comment-popover')).toBeVisible();
  await expect(page.locator('.oo-pdf-mini-toolbar .oo-pdf-mini-annotation')).toBeVisible();
  // Properties opens with the comment selected (its tab shows the comment): the note moves beside the marker. The bar
  // gives way to the panel; a press on the selected comment brings it back, now in the narrow room.
  await openProperties(page);
  const tab = page.getByRole('tab', { name: 'Properties', exact: true });
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
  await page.waitForTimeout(600);
  const again = (await page.locator('.oo-pdf-comment-marker').first().boundingBox())!;
  await mouseClick(page, { x: again.x + again.width / 2, y: again.y + again.height / 2 }, { wait: 900 });
  await expect(page.locator('.oo-pdf-comment-popover')).toBeVisible();
  await expect(page.locator('.oo-pdf-mini-toolbar .oo-pdf-mini-annotation')).toBeVisible();
  const g = await commentGeometry(page);
  const text = JSON.stringify(g);
  expect(g.note, `the note is open (${text})`).not.toBeNull();
  expect(g.overNote, `not over the comment's note (${text})`).toBe(false);
  expect(g.overMarker, `not over the comment itself (${text})`).toBe(false);
  expect(g.hidden, `every control of the bar is reachable (${text})`).toEqual([]);
  expect(g.bar.top >= 0 && g.bar.bottom <= g.h && g.bar.left >= 0 && g.bar.right <= g.w, `inside the window (${text})`).toBe(true);
  const panel = await page.evaluate(() => [...document.querySelectorAll('.oo-pdf-shell.has-inspector .oo-pdf-inspector:not(.is-headless)')]
    .map(n => n.getBoundingClientRect()).find(r => r.width > 0)?.left ?? innerWidth);
  expect(g.bar.right, `left of the Properties panel at ${Math.round(panel)} (${text})`).toBeLessThanOrEqual(panel);
});

// The top bar's menus lie over the Properties panel: in a 900 px window the Insert menu opened under it (the bar's
// stacking level 950 under the panel's 1400) and "Comment" and "Visual signature" could not be clicked (2026-12-01, also
// on the stand before BW-UI-1).
test('the Insert menu lies over the open Properties panel in a 900 × 700 window', async ({ page }) => {
  await open(page, { width: 900, height: 700 });
  await openProperties(page);
  await page.waitForTimeout(600);
  const menu = await openToolbarPopover(page, 'Add');
  const hidden = await menu.evaluate(node => [...node.querySelectorAll('button')].filter(button => {
    const b = button.getBoundingClientRect();
    return !button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
  }).map(button => button.getAttribute('aria-label') || button.textContent?.trim()));
  expect(hidden, 'every item of the Insert menu is the topmost element').toEqual([]);
  await menu.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.locator('.oo-pdf-tool-group-add > .oo-pdf-chrome-button').first()).toHaveAttribute('aria-pressed', 'true');
});
