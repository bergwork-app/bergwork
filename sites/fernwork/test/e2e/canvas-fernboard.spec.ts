import { test, expect, type Page } from '@playwright/test';
import { exportVia, openBoardMenu, drawRectangle, versionCount } from './canvas-helpers';

// Every test gets a fresh browser context (empty storage); only keep the storage notice out of the way.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
});

async function waitMermaid(page: Page) {
  await page.goto('/tools/canvas#mermaid');
  await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#tab-mermaid [data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
}

async function waitMindmap(page: Page) {
  await page.goto('/tools/canvas#mindmap');
  await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
}

/** Text of every <text>/foreignObject label in an SVG document (parsed in the page, never rendered). */
async function svgTexts(page: Page, svg: string) {
  return page.evaluate((markup) => {
    const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
    return [...doc.querySelectorAll('text, foreignObject')]
      .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  }, svg);
}

function pngSize(bytes: Buffer) {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('G2: diagrams, mind maps and drawings get no labels the user did not write — on screen or in exports', async ({ page }) => {
  await waitMermaid(page);
  await page.locator('#mermaid-source').fill('pie\n  "Build" : 45\n  "Test" : 30');
  await expect(page.locator('#mermaid-preview')).toContainText('Build');
  const allowed = /^(Build|Test|\d+(\.\d+)?%)$/;
  const previewTexts = await page.locator('#mermaid-preview svg text').allTextContents();
  expect(previewTexts.map((t) => t.trim()).filter(Boolean).every((t) => allowed.test(t))).toBe(true);
  await expect(page.locator('#tab-mermaid')).not.toContainText(/pie chart/i);
  const pieSvg = await exportVia(page, 'mermaid', 'svg', 'g2-pie');
  const pieTexts = await svgTexts(page, pieSvg.bytes.toString('utf8'));
  expect(pieTexts.length).toBeGreaterThan(0);
  expect(pieTexts.every((t) => allowed.test(t))).toBe(true);

  await waitMindmap(page);
  await page.locator('#mindmap-source').fill('# Root idea\n## Child idea');
  await expect(page.locator('#mindmap-render-meta')).toContainText('2 nodes rendered');
  const mapSvg = await exportVia(page, 'mindmap', 'svg', 'g2-map');
  expect((await svgTexts(page, mapSvg.bytes.toString('utf8'))).sort()).toEqual(['Child idea', 'Root idea']);

  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await drawRectangle(page);
  await expect(page.locator('#draw-status')).toContainText('1 object');
  const drawSvg = await exportVia(page, 'draw', 'svg', 'g2-draw');
  expect(await svgTexts(page, drawSvg.bytes.toString('utf8'))).toEqual([]);
});

test('G3: the export preview and Download show progress while the file is built', async ({ page }) => {
  // Make every canvas encode slow so the waits are visible.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      const delay = (window as any).__slowBlob || 0;
      return original.call(this, (blob) => setTimeout(() => callback(blob), delay), ...args);
    };
  });
  await waitMermaid(page);
  await page.evaluate(() => { (window as any).__slowBlob = 1500; });
  await page.locator('#mermaid-export').click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  const preview = dialog.locator('[data-export-preview]');
  const download = dialog.locator('#canvas-export-download');
  await expect(preview.locator('.fw-progress-overlay')).toBeVisible();
  await expect(preview.locator('.fw-progress-overlay')).toContainText('Rendering preview');
  await expect(preview).toHaveAttribute('aria-busy', 'true');
  await expect(download).toHaveAttribute('aria-busy', 'true');
  await expect(preview.locator('.fb-export__img')).toBeVisible({ timeout: 10_000 });
  await expect(preview.locator('.fw-progress-overlay')).toHaveCount(0);
  await expect(download).not.toHaveAttribute('aria-busy', 'true');
  await expect(dialog.locator('[data-export-size]')).toContainText(/\d+ × \d+ px · [\d.]+ kB/);

  // A format that is not built yet: the shown preview dims under a spinner, Download waits with a spinner.
  await dialog.locator('#canvas-export-format [data-value="pdf"]').click();
  await expect(preview.locator('.fw-progress-overlay')).toBeVisible();
  const downloadPromise = page.waitForEvent('download', { timeout: 20_000 });
  await download.click();
  await expect(download).toContainText('Preparing');
  const file = await downloadPromise;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  await expect(dialog).toBeHidden();
});

test('G3: the first render shows progress while the diagram and mind map engines download', async ({ page }) => {
  await page.route(/\/vendor\/(mermaid\/mermaid|markmap\/markmap)\.esm\.js/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto('/tools/canvas#mermaid');
  await expect(page.locator('#mermaid-preview .fw-progress-overlay')).toContainText('Loading diagram engine');
  await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#mermaid-preview .fw-progress-overlay')).toHaveCount(0);

  await page.goto('/tools/canvas#mindmap');
  await expect(page.locator('#mindmap-preview .fw-progress-overlay')).toContainText('Loading mind map engine');
  await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 20_000 });
  await expect(page.locator('#mindmap-preview .fw-progress-overlay')).toHaveCount(0);
});

test('G1: dragging the divider keeps the diagram frame still and re-fits it once on release', async ({ page }) => {
  await waitMermaid(page);
  const svg = page.locator('#mermaid-preview svg');
  const width = async () => (await svg.boundingBox())!.width;
  const before = await width();
  const handle = (await page.locator('#mermaid-resizer').boundingBox())!;
  const pane = (await page.locator('#mermaid-preview').boundingBox())!;
  // Drag until the preview is only as wide as the diagram card, so it can no longer show it at natural size
  // (independent of viewport and diagram size).
  const distance = pane.x + pane.width - before - (handle.x + handle.width / 2);
  expect(distance).toBeGreaterThan(80);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 300);
  await page.mouse.down();
  const during: number[] = [];
  for (let step = 1; step <= 8; step += 1) {
    await page.mouse.move(handle.x + handle.width / 2 + (distance * step) / 8, handle.y + 300);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    during.push(await width());
  }
  await expect(page.locator('#mermaid-preview .fb-preview__stage.fw-stable-frozen')).toHaveCount(1);
  expect(during.every((w) => Math.abs(w - before) < 0.5)).toBe(true);
  await page.mouse.up();
  await expect(page.locator('#mermaid-preview .fb-preview__stage.fw-stable-frozen')).toHaveCount(0);
  // The preview is now narrower than the diagram: one re-fit makes it smaller.
  await expect.poll(width).toBeLessThan(before - 10);
  const preview = (await page.locator('#mermaid-preview').boundingBox())!;
  expect((await svg.boundingBox())!.width).toBeLessThan(preview.width);
});

test('G1: dragging the divider does not re-layout the mind map until the drag ends', async ({ page }) => {
  await waitMindmap(page);
  await page.waitForTimeout(500);
  const transform = () => page.locator('#mindmap-svg > g').getAttribute('transform');
  const before = await transform();
  const handle = (await page.locator('#mindmap-resizer').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 300);
  await page.mouse.down();
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(handle.x + handle.width / 2 + step * 40, handle.y + 300);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(await transform()).toBe(before);
    await expect(page.locator('#mindmap-preview .fb-preview__stage.fw-stable-frozen')).toHaveCount(1);
  }
  await page.mouse.up();
  await expect(page.locator('#mindmap-preview .fb-preview__stage.fw-stable-frozen')).toHaveCount(0);
  await expect.poll(transform).not.toBe(before);
});

test('the split ratio is remembered per editor', async ({ page }) => {
  await waitMermaid(page);
  const handle = (await page.locator('#mermaid-resizer').boundingBox())!;
  await page.mouse.move(handle.x + 3, handle.y + 200);
  await page.mouse.down();
  await page.mouse.move(handle.x + 3 + 160, handle.y + 200, { steps: 6 });
  await page.mouse.up();
  const source = await page.locator('#mermaid-split .fb-pane--source').boundingBox();
  await page.reload();
  await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 15_000 });
  const after = await page.locator('#mermaid-split .fb-pane--source').boundingBox();
  expect(Math.abs(after!.width - source!.width)).toBeLessThan(4);
  // Keyboard resizing still works on the focused divider.
  await page.locator('#mermaid-resizer').focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await page.locator('#mermaid-split .fb-pane--source').boundingBox())!.width).toBeLessThan(after!.width - 20);
});

test('Mermaid zoom grows the scrollable area instead of clipping, and PNG size ignores the zoom', async ({ page }) => {
  await waitMermaid(page);
  const first = await exportVia(page, 'mermaid', 'png', 'zoom-a');
  for (let i = 0; i < 5; i += 1) await page.locator('#mermaid-zoom-in').click();
  await expect(page.locator('#mermaid-zoom-reset')).toHaveText(/2\d\d %/);
  const metrics = await page.locator('#mermaid-preview').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
  expect(metrics.sh).toBeGreaterThan(metrics.ch + 100);
  // The bottom of the zoomed diagram can be scrolled into view (not cut off by a CSS transform).
  await page.locator('#mermaid-preview').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const svgBox = (await page.locator('#mermaid-preview svg').boundingBox())!;
  const previewBox = (await page.locator('#mermaid-preview').boundingBox())!;
  expect(svgBox.y + svgBox.height).toBeLessThanOrEqual(previewBox.y + previewBox.height + 1);
  const second = await exportVia(page, 'mermaid', 'png', 'zoom-b');
  expect(pngSize(second.bytes)).toEqual(pngSize(first.bytes));
  await page.locator('#mermaid-zoom-reset').click();
  await expect(page.locator('#mermaid-zoom-reset')).toHaveText('100 %');
});

test('Mind map exports the whole map, independent of zoom and pan', async ({ page }) => {
  await waitMindmap(page);
  const viewBox = (svg: string) => /viewBox="([^"]+)"/.exec(svg)?.[1];
  const first = (await exportVia(page, 'mindmap', 'svg', 'whole-a')).bytes.toString('utf8');
  expect(viewBox(first)).toBeTruthy();
  for (let i = 0; i < 4; i += 1) await page.locator('#mindmap-zoom-in').click();
  await page.waitForTimeout(300);
  const second = (await exportVia(page, 'mindmap', 'svg', 'whole-b')).bytes.toString('utf8');
  expect(viewBox(second)).toBe(viewBox(first));
  // Page variables (accent colour) are resolved; Markmap's own <style> block keeps its self-contained variables.
  expect(second).not.toMatch(/="[^"]*var\(--/);
});

test('the board shelf lists boards of every editor, filters, opens, renames, deletes and creates', async ({ page }) => {
  await waitMermaid(page);
  await page.locator('#mermaid-source').fill('flowchart LR\n  Shelf --> Test');
  await expect(page.locator('#tab-mermaid [data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await openBoardMenu(page, 'mermaid');
  await page.locator('#mermaid-board-rename').click();
  const rename = page.getByRole('dialog', { name: 'Rename board' });
  await rename.locator('input').fill('Shelf diagram');
  await rename.getByRole('button', { name: 'Rename' }).click();
  await expect(page.locator('#tab-mermaid [data-board-name]')).toHaveText('Shelf diagram');

  await page.evaluate(() => { location.hash = '#mindmap'; });
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
  await page.locator('#tab-mindmap [data-board-shelf]').click();
  const shelf = page.getByRole('dialog', { name: 'Boards' });
  await expect(shelf.locator('[data-board-card]')).toHaveCount(2);
  await expect(shelf).toContainText('Shelf diagram');
  await expect(shelf).toContainText('Untitled Mind Map');
  await shelf.locator('.fb-shelf__filter [data-value="mermaid"]').click();
  await expect(shelf.locator('[data-board-card]')).toHaveCount(1);
  await shelf.getByRole('button', { name: /Open Shelf diagram/ }).click();
  await expect(shelf).toBeHidden();
  await expect(page).toHaveURL(/#mermaid$/);
  await expect(page.locator('#mermaid-source')).toHaveValue('flowchart LR\n  Shelf --> Test');

  await page.locator('#tab-mermaid [data-board-shelf]').click();
  await expect(shelf.locator('[data-board-card]')).toHaveCount(2);
  await shelf.getByRole('button', { name: 'More for Untitled Mind Map' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  const renameCard = page.getByRole('dialog', { name: 'Rename board' });
  await renameCard.locator('input').fill('Ideas');
  await renameCard.getByRole('button', { name: 'Rename' }).click();
  await expect(shelf).toContainText('Ideas');
  await shelf.getByRole('button', { name: 'More for Ideas' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('dialog', { name: 'Delete board' }).getByRole('button', { name: 'Delete board' }).click();
  // It was the only mind map: like today, a fresh default board takes its place.
  await expect(shelf).not.toContainText('Ideas');
  await expect(shelf.locator('[data-board-card][data-mode="mindmap"]')).toHaveCount(1);
  await expect(shelf.locator('[data-board-card]')).toHaveCount(2);
  // Escape inside a card menu closes only the menu, not the shelf.
  await shelf.getByRole('button', { name: 'More for Shelf diagram' }).click();
  await expect(page.getByRole('menuitem', { name: 'Rename…' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Rename…' })).toBeHidden();
  await expect(shelf).toBeVisible();

  await shelf.locator('[data-shelf-new="draw"]').click();
  await expect(page).toHaveURL(/#draw$/);
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tab-draw [data-board-name]')).toHaveText('Untitled Draw');
  await page.locator('#tab-draw [data-board-shelf]').click();
  await expect(shelf.locator('[data-board-card]')).toHaveCount(3);
  await expect(shelf.locator('[data-board-card][data-mode="draw"]')).toHaveCount(1);
});

test('files open as new boards and keep the current board untouched', async ({ page }) => {
  await waitMermaid(page);
  await page.locator('#mermaid-source').fill('flowchart LR\n  Keep --> Me');
  await expect(page.locator('#tab-mermaid [data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.locator('#mermaid-file').setInputFiles({ name: 'imported.mmd', mimeType: 'text/plain', buffer: Buffer.from('flowchart LR\n  From --> File') });
  await expect(page.locator('#tab-mermaid [data-board-name]')).toHaveText('imported');
  await expect(page.locator('#mermaid-source')).toHaveValue('flowchart LR\n  From --> File');
  await expect(page.locator('#mermaid-preview')).toContainText('File');
  const menu = await openBoardMenu(page, 'mermaid');
  await expect(menu.getByRole('menuitemradio')).toHaveCount(2);
  await menu.getByRole('menuitemradio', { name: /Untitled Mermaid/ }).click();
  await expect(page.locator('#mermaid-source')).toHaveValue('flowchart LR\n  Keep --> Me');
});

test('a template replaces the source with Undo and keeps a version of what was there', async ({ page }) => {
  await waitMindmap(page);
  await page.locator('#mindmap-source').fill('# Mine');
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.locator('#mindmap-template').click();
  await page.getByRole('menuitem', { name: 'Launch plan' }).click();
  await expect(page.locator('#mindmap-source')).toHaveValue(/^# Product Launch/);
  await page.locator('.toast').filter({ hasText: 'Launch plan' }).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#mindmap-source')).toHaveValue('# Mine');
  await page.locator('#tab-mindmap [data-board-history]').click();
  await expect(page.getByRole('dialog', { name: 'Version history' }).locator('[data-board-version]').first()).toBeVisible();
});

test('G4: canvas menus and popovers toggle on their trigger, close on Escape and outside clicks, and return focus', async ({ page }) => {
  await waitMermaid(page);
  const templates = page.locator('#mermaid-template');
  const menu = page.getByRole('menu', { name: 'Templates' });
  await templates.click();
  await expect(menu).toBeVisible();
  await expect(templates).toHaveAttribute('aria-expanded', 'true');
  await templates.click();
  await expect(menu).toBeHidden();
  await expect(templates).toHaveAttribute('aria-expanded', 'false');
  await templates.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(templates).toBeFocused();

  const boardButton = page.locator('#tab-mermaid [data-board-menu]');
  await boardButton.click();
  await expect(page.getByRole('menu', { name: 'Board' })).toBeVisible();
  await page.mouse.click(900, 600);
  await expect(page.getByRole('menu', { name: 'Board' })).toBeHidden();
  await expect(boardButton).toHaveAttribute('aria-expanded', 'false');

  const history = page.locator('#tab-mermaid [data-board-history]');
  await history.click();
  await expect(page.getByRole('dialog', { name: 'Version history' })).toBeVisible();
  await history.click();
  await expect(page.getByRole('dialog', { name: 'Version history' })).toBeHidden();

  const theme = page.locator('#mermaid-theme');
  await theme.click();
  await page.getByRole('menuitemradio', { name: 'Forest' }).click();
  await expect(theme).toContainText('Theme: Forest');
  await expect(theme).toBeFocused();

  await page.locator('#mermaid-export').click();
  await expect(page.getByRole('dialog', { name: 'Export' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Export' })).toBeHidden();
  await expect(page.locator('#mermaid-export')).toBeFocused();
});

test('Ctrl/Cmd+S keeps a version, Ctrl/Cmd+Enter renders now', async ({ page }) => {
  await waitMermaid(page);
  const before = await versionCount(page, 'mermaid');
  await page.locator('#mermaid-source').click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.toast').filter({ hasText: 'Version saved' })).toBeVisible();
  expect(await versionCount(page, 'mermaid')).toBe(before + 1);
  await page.locator('#mermaid-source').fill('flowchart LR\n  Quick --> Render');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('#mermaid-preview')).toContainText('Quick', { timeout: 2_000 });
});

test('Mermaid Copy SVG in the export dialog puts the rendered SVG on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await waitMermaid(page);
  await page.locator('#mermaid-export').click();
  await page.getByRole('dialog', { name: 'Export' }).locator('#mermaid-copy').click();
  await expect(page.locator('.toast').filter({ hasText: 'SVG copied' })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toMatch(/^<svg[\s\S]*Capture input[\s\S]*<\/svg>$/);
});

test('Draw main-menu downloads and Center on content still work', async ({ page }) => {
  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await drawRectangle(page);
  await expect(page.locator('#draw-status')).toContainText('1 object');
  for (const [item, ext] of [['Download as PNG', 'png'], ['Download as SVG', 'svg'], ['Download editable scene', 'excalidraw']]) {
    await page.locator('[data-testid="main-menu-trigger"]').click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByText(item, { exact: true }).click();
    expect((await downloadPromise).suggestedFilename()).toMatch(new RegExp(`\\.${ext}$`));
  }
  await page.locator('[data-testid="main-menu-trigger"]').click();
  await page.getByText('Center on content', { exact: true }).click();
  await expect(page.locator('#draw-status')).toContainText('1 object');
});

test('review #2: a template Undo only ever changes the board the template was applied to', async ({ page }) => {
  await waitMindmap(page);
  await page.locator('#mindmap-source').fill('# ORIGINAL BOARD A');
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.locator('#mindmap-template').click();
  await page.getByRole('menuitem', { name: 'Product map' }).click();
  await expect(page.locator('#mindmap-source')).toHaveValue(/^# Fernwork/);
  await openBoardMenu(page, 'mindmap');
  await page.locator('#mindmap-board-new').click();
  const dialog = page.getByRole('dialog', { name: 'New board' });
  await dialog.locator('input').fill('Board B');
  await dialog.getByRole('button', { name: 'Create board' }).click();
  await expect(page.locator('#tab-mindmap [data-board-name]')).toHaveText('Board B');
  await page.locator('#mindmap-source').fill('# BOARD B WORK');
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.locator('.toast').filter({ hasText: 'Product map' }).getByRole('button', { name: 'Undo' }).click();
  // Undo switches back to board A and restores it there.
  await expect(page.locator('#tab-mindmap [data-board-name]')).toHaveText('Untitled Mind Map');
  await expect(page.locator('#mindmap-source')).toHaveValue('# ORIGINAL BOARD A');
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.reload();
  await expect(page.locator('#tab-mindmap [data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
  await expect(page.locator('#mindmap-source')).toHaveValue('# ORIGINAL BOARD A');
  const menu = await openBoardMenu(page, 'mindmap');
  await menu.getByRole('menuitemradio', { name: /Board B/ }).click();
  await expect(page.locator('#mindmap-source')).toHaveValue('# BOARD B WORK');
});

test('review #4: switching formats while a preview builds leaves no stuck spinner', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      const delay = (window as any).__slowBlob || 0;
      return original.call(this, (blob) => setTimeout(() => callback(blob), delay), ...args);
    };
  });
  await waitMermaid(page);
  await page.evaluate(() => { (window as any).__slowBlob = 1200; });
  await page.locator('#mermaid-export').click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  const preview = dialog.locator('[data-export-preview]');
  await expect(preview.locator('.fb-export__img')).toBeVisible({ timeout: 10_000 });
  await dialog.locator('#canvas-export-format [data-value="pdf"]').click();
  await expect(preview.locator('.fw-progress-overlay')).toBeVisible();
  await dialog.locator('#canvas-export-format [data-value="svg"]').click();
  await page.waitForTimeout(2500); // the overtaken PDF build finishes too
  await expect(preview.locator('.fw-progress-overlay')).toHaveCount(0);
  await expect(preview).not.toHaveAttribute('aria-busy', 'true');
  await expect(dialog.locator('[data-export-size]')).toContainText('kB');
  await expect(dialog.locator('#canvas-export-format [data-value="svg"]')).toHaveAttribute('aria-checked', 'true');
});

test.describe('G5', () => {
  test.use({ locale: 'de-DE' });
  test('Draw object counts never follow the browser locale', async ({ page }) => {
    await page.goto('/tools/canvas#draw');
    await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('#tab-draw [data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
    const elements = Array.from({ length: 1200 }, (_, i) => ({
      id: `r${i}`, type: 'rectangle', x: (i % 40) * 30, y: Math.floor(i / 40) * 30, width: 20, height: 20,
      angle: 0, strokeColor: '#000000', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1,
      strokeStyle: 'solid', roughness: 0, opacity: 100, seed: i + 1, version: 1, versionNonce: i + 1, isDeleted: false,
      groupIds: [], frameId: null, boundElements: null, updated: 1, link: null, locked: false, roundness: null,
    }));
    await page.locator('#draw-file').setInputFiles({
      name: 'many.excalidraw', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: {}, files: {} })),
    });
    await expect(page.locator('#draw-status')).toHaveText('1200 objects', { timeout: 15_000 });
  });
});

test.describe('phones', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('show one pane at a time, keep every action in the More menu and never scroll sideways', async ({ page }) => {
    await page.goto('/tools/canvas#mindmap');
    await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });
    await expect(page.locator('#mindmap-preview')).toBeVisible();
    await expect(page.locator('#mindmap-source')).toBeHidden();
    await page.locator('.fb-paneswitch [data-value="source"]').first().click();
    await expect(page.locator('#mindmap-source')).toBeVisible();
    await expect(page.locator('#mindmap-preview')).toBeHidden();
    await page.locator('#tab-mindmap .fb-paneswitch [data-value="preview"]').click();
    await expect(page.locator('#mindmap-preview svg')).toBeVisible();

    await page.locator('#mindmap-more').click();
    const more = page.getByRole('menu', { name: 'More actions' });
    await expect(more.getByRole('menuitem', { name: 'Open Markdown…' })).toBeVisible();
    await expect(more.getByRole('menuitem', { name: 'Knowledge base' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Export' }).first()).toBeVisible();
    const box = (await page.locator('#mindmap-export').boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const preview = (await page.locator('#mindmap-preview').boundingBox())!;
    expect(preview.height).toBeGreaterThan(400);
  });

  for (const mode of ['mindmap', 'mermaid'] as const) {
    test(`review #1: ${mode} edits right after a reload in the source view are saved`, async ({ page }) => {
      const tab = page.locator(`#tab-${mode}`);
      await page.goto(`/tools/canvas#${mode}`);
      await expect(tab.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
      await tab.locator('.fb-paneswitch [data-value="source"]').click();
      await expect(page.locator(`#${mode}-preview`)).toBeHidden();
      await page.reload();
      const text = mode === 'mindmap' ? '# EARLY EDIT MUST BE SAVED' : 'flowchart LR\n  Early --> Saved';
      // As early as the editor accepts input (it is read-only only until its board is loaded).
      await page.locator(`#${mode}-source`).fill(text);
      await expect(tab.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
      await page.waitForTimeout(800);
      await page.reload();
      await expect(tab.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
      await expect(page.locator(`#${mode}-source`)).toHaveValue(text);
    });
  }

  test('review #3: mind map image export works from the Markdown view', async ({ page }) => {
    await page.goto('/tools/canvas#mindmap');
    await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });
    await page.locator('#tab-mindmap .fb-paneswitch [data-value="source"]').click();
    await expect(page.locator('#mindmap-preview')).toBeHidden();
    await page.locator('#mindmap-source').fill('# Mobile fresh root\n## Fresh leaf');
    const png = await exportVia(page, 'mindmap', 'png', 'mobile-png');
    expect(png.bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(png.bytes.readUInt32BE(16)).toBeGreaterThan(100);
    const svg = (await exportVia(page, 'mindmap', 'svg', 'mobile-svg')).bytes.toString('utf8');
    expect(svg).toContain('Mobile fresh root');
    expect(svg).toContain('Fresh leaf');
    expect(svg).not.toContain('Image Tools');
    await expect(page.locator('#mindmap-source')).toBeVisible();
  });
});
