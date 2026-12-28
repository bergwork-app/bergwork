import { test, expect, type Page } from '@playwright/test';
import { activateSelectTool, clickInDocumentMenu, clickZoom, openPdfTools, openToolbarPopover, resetAppState, selectPdfTool, setSelectableType, switchDocument, uploadPdf, closeToolsDrawer } from './util';

// The top bar and the canvas toolbar float over the page area; tool groups,
// selectable types, guides and zoom steps open as popovers.
test.describe('floating workbench chrome', () => {
  test('bars float over the page area and the popovers drive tools, selection and guides', async ({ page }) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

    const editor = (await page.locator('.oo-pdf-editor').boundingBox())!;
    const top = (await page.locator('.oo-pdf-topbar').boundingBox())!;
    const bar = (await page.locator('.oo-pdf-toolbar').boundingBox())!;
    // Both rows span the page area with an inset and have the same height.
    expect(top.y - editor.y).toBeGreaterThan(4);
    expect(top.y - editor.y).toBeLessThan(24);
    expect(Math.abs((top.x - editor.x) - (editor.x + editor.width - top.x - top.width))).toBeLessThanOrEqual(2);
    expect(editor.y + editor.height - (bar.y + bar.height)).toBeGreaterThan(4);
    expect(editor.y + editor.height - (bar.y + bar.height)).toBeLessThan(24);
    expect(Math.abs((bar.x + bar.width / 2) - (editor.x + editor.width / 2))).toBeLessThanOrEqual(2);
    expect(Math.abs(bar.height - top.height)).toBeLessThanOrEqual(1);

    const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
    const select = toolbar.getByRole('button', { name: 'Edit PDF', exact: true });
    await expect(select).toHaveAttribute('aria-pressed', 'false');
    // Nothing is selectable until a type is ticked; ticking one turns Select on.
    await setSelectableType(page, 'Text', true);
    await expect(select).toHaveAttribute('aria-pressed', 'true');
    await setSelectableType(page, 'Text', false);
    await expect(select).toHaveAttribute('aria-pressed', 'false');
    await expect(toolbar.getByRole('button', { name: 'Pan', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // The test helper chooses a menu row instead of toggling the Select trigger.
    await activateSelectTool(page, 'Text');
    await activateSelectTool(page, 'Text');
    await expect(select).toHaveAttribute('aria-pressed', 'true');
    let selectable = await openToolbarPopover(page, 'Select');
    await expect(selectable.getByRole('button', { name: 'Text', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await select.click();
    await activateSelectTool(page);
    await activateSelectTool(page);
    selectable = await openToolbarPopover(page, 'Select');
    await expect(selectable.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await select.click();

    // Choosing the active tool again puts it down.
    await selectPdfTool(page, 'Rect');
    await expect(toolbar.getByRole('button', { name: 'Insert', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const add = await openToolbarPopover(page, 'Add');
    await add.getByRole('button', { name: 'Rect', exact: true }).click();
    await expect(toolbar.getByRole('button', { name: 'Pan', exact: true })).toHaveAttribute('aria-pressed', 'true');

    const guides = await openToolbarPopover(page, 'Guides');
    await guides.getByRole('button', { name: 'Rulers', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet[data-page-index="0"]').getByRole('button', { name: /Top ruler/ })).toBeVisible();
    await guides.getByRole('button', { name: 'Guide settings…' }).click();
    const panel = page.locator('.oo-pdf-drawer .oo-pdf-placement-panel');
    await expect(panel.getByRole('checkbox', { name: 'Show rulers' })).toBeChecked();
    await expect(panel.getByLabel('Ruler units')).toBeVisible();

    // Zoom steps appear above the zoom level; the page field jumps.
    await closeToolsDrawer(page);
    const level = toolbar.getByRole('button', { name: /^\d+%$/ });
    const before = await level.textContent();
    await clickZoom(page, 'in');
    await expect(level).not.toHaveText(before || '');
    const pageField = toolbar.getByRole('textbox', { name: 'Page number' });
    await pageField.fill('2');
    await pageField.press('Enter');
    await expect(toolbar.locator('.oo-pdf-page-jump')).toContainText('2 / 2');

    // In the browser the fullscreen toggle is in the top bar.
    await expect(page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Fullscreen', exact: true })).toHaveCount(1);
  });

  test('the document menu lists open documents, opens another and closes one', async ({ page }) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf', 'bookmarked.pdf');
    const menu = page.locator('.oo-pdf-doc-menu-button');
    await expect(menu).toContainText('text-basic.pdf');
    await switchDocument(page, 'bookmarked.pdf');
    await expect(menu).toContainText('bookmarked.pdf');
    await menu.click();
    await expect(page.locator('.oo-pdf-doc-menu-list').getByRole('button', { name: 'Open another PDF…' })).toBeVisible();
    await clickInDocumentMenu(page.getByRole('button', { name: 'Close bookmarked.pdf', exact: true }));
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(menu).toContainText('text-basic.pdf');
  });
});

// A host shell (berg:work) can turn the top row into its window title bar and
// owns the window title and fullscreen.
async function openWithHost(page: Page) {
  await resetAppState(page);
  await page.route('**/tools/pdf-host-shell-test.html', route => route.fulfill({
    contentType: 'text/html',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    body: `<!doctype html><html data-theme="light"><head><meta charset="utf-8">
<link rel="stylesheet" href="./vendor/pdf-tools/oo-pdf-tools.css"></head>
<body class="oo-pdf-workbench-route" style="margin:0;display:flex;height:100vh">
<div id="pdf-workbench-root"></div>
<script type="module">
  import * as PDFLib from './vendor/pdf-runtime/pdf-lib.esm.min.js';
  import * as pdfjsLib from './vendor/pdf-runtime/pdf.min.mjs';
  globalThis.PDFLib = PDFLib;
  globalThis.pdfjsLib = pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf-runtime/pdf.worker.min.mjs', import.meta.url).href;
  const calls = window.__hostCalls = [];
  const leading = document.createElement('span');
  leading.className = 'test-app-icon';
  leading.textContent = 'APP';
  const trailing = document.createElement('span');
  trailing.className = 'test-window-controls';
  trailing.innerHTML = '<button type="button">Close window</button>';
  const bundle = await import('./vendor/pdf-tools/oo-pdf-tools.js');
  bundle.mount(document.getElementById('pdf-workbench-root'), { host: { capabilities: { shell: {
    version: 1,
    setTitle: (title, options) => calls.push(['setTitle', title, Boolean(options?.dirty)]),
    titleBar: {
      leading, trailing,
      startDrag: () => calls.push(['startDrag']),
      toggleMaximize: () => calls.push(['toggleMaximize']),
    },
  } } } });
</script></body></html>`,
  }));
  await page.goto('/tools/pdf-host-shell-test.html');
  await expect(page.locator('.oo-pdf-shell')).toBeVisible();
}

test.describe('host shell', () => {
  test('title bar slots, window drag, title and no browser fullscreen', async ({ page }) => {
    await openWithHost(page);
    const topbar = page.locator('.oo-pdf-topbar');
    await expect(page.locator('.oo-pdf-shell')).toHaveClass(/has-host-titlebar/);
    await expect(topbar.locator('.test-app-icon')).toHaveText('APP');
    await expect(topbar.locator('.test-window-controls')).toBeVisible();
    const order = await topbar.evaluate(node => [...node.children].map(child => child.className));
    expect(order[0]).toContain('oo-pdf-titlebar-leading');
    expect(order[order.length - 1]).toContain('oo-pdf-titlebar-trailing');

    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect.poll(() => page.evaluate(() => (window as any).__hostCalls.filter((call: any[]) => call[0] === 'setTitle').at(-1)))
      .toEqual(['setTitle', 'text-basic.pdf', false]);

    const calls = () => page.evaluate(() => (window as any).__hostCalls.filter((call: any[]) => call[0] !== 'setTitle').map((call: any[]) => call[0]));
    const spacer = (await page.locator('.oo-pdf-topbar-spacer').boundingBox())!;
    const blank = { x: spacer.x + spacer.width / 2, y: spacer.y + spacer.height / 2 };
    await page.mouse.move(blank.x, blank.y);
    await page.mouse.down();
    await page.mouse.up();
    expect(await calls()).toEqual(['startDrag']);
    await page.mouse.dblclick(blank.x, blank.y);
    expect(await calls()).toContain('toggleMaximize');
    const before = (await calls()).length;
    await page.getByRole('button', { name: 'Find in PDF', exact: true }).click();
    await topbar.locator('.test-window-controls button').click();
    expect((await calls()).length).toBe(before);

    await expect(page.getByRole('button', { name: 'Fullscreen', exact: true })).toHaveCount(0);
  });
});
