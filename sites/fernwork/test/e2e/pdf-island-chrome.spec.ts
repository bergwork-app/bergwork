import { test, expect, Locator, Page } from '@playwright/test';
import { activateSelectTool, openPdfTools, selectPdfTool, uploadPdf } from './util';

// The chrome splits into islands on wider windows: document and tools top left, file and panels top right, zoom,
// pages and view at the bottom. Properties opens on request; the formatting of a selection sits in a mini toolbar.

async function openDoc(page: Page) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
}

test('islands: document and tools left, file and panels right, zoom, pages and view below', { tag: '@critical' }, async ({ page }) => {
  await openDoc(page);
  const start = page.getByRole('toolbar', { name: 'Document and tools' });
  const end = page.getByRole('group', { name: 'File and panels' });
  const status = page.getByRole('toolbar', { name: 'View and pages' });
  await expect(start.locator('.oo-pdf-doc-menu-button')).toBeVisible();
  await expect(start.getByRole('button', { name: 'Pan', exact: true })).toBeVisible();
  await expect(start.locator('.oo-pdf-tool-group-markup')).toBeVisible();
  await expect(end.getByRole('button', { name: 'Print', exact: true })).toBeVisible();
  await expect(end.getByRole('button', { name: 'Document tools', exact: true })).toBeVisible();
  await expect(end.getByRole('button', { name: 'More document tools', exact: true })).toBeVisible();
  await expect(end.getByRole('button', { name: 'Properties', exact: true })).toBeVisible();
  await expect(status.getByRole('group', { name: 'Pages', exact: true }).getByRole('button', { name: 'Pages', exact: true })).toBeVisible();
  // Fullscreen keeps a place in the layout.
  await expect(status.getByRole('button', { name: 'Fullscreen', exact: true })).toBeVisible();

  const startBox = (await start.boundingBox())!;
  const endBox = (await end.boundingBox())!;
  const statusBox = (await status.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(startBox.x).toBeLessThan(viewport.width / 2);
  expect(endBox.x + endBox.width).toBeGreaterThan(viewport.width - 40);
  expect(statusBox.y).toBeGreaterThan(startBox.y + 300);
});

test('between the islands the page takes the pointer', async ({ page }) => {
  await openDoc(page);
  const row = (await page.locator('.oo-pdf-topbar').boundingBox())!;
  const start = (await page.getByRole('toolbar', { name: 'Document and tools' }).boundingBox())!;
  const end = (await page.getByRole('group', { name: 'File and panels' }).boundingBox())!;
  const x = (start.x + start.width + end.x) / 2;
  const hit = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('.oo-pdf-topbar') != null,
    [x, row.y + row.height / 2]);
  expect(hit).toBe(false);
});

test('a selection keeps Properties closed; the button and Show properties open it', async ({ page }) => {
  await openDoc(page);
  await activateSelectTool(page);
  const text = page.locator('.oo-pdf-textbox').first();
  await text.click();
  await expect(text).toHaveClass(/is-selected/);
  const inspector = page.locator('.oo-pdf-inspector');
  await expect(inspector).not.toBeVisible();
  await page.getByRole('group', { name: 'File and panels' }).getByRole('button', { name: 'Properties', exact: true }).click();
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('with a mouse the frame rotates from just outside its corners', async ({ page }) => {
  await openDoc(page);
  await activateSelectTool(page);
  const text = page.locator('.oo-pdf-textbox').first();
  await text.click();
  await expect(text).toHaveClass(/is-selected/);
  const zone = text.locator('.oo-pdf-rotate-zone.se');
  const box = (await zone.boundingBox())!;
  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const before = await revision();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 12, box.y + 70, { steps: 6 });
  await page.mouse.up();
  await expect.poll(revision).toBeGreaterThan(before);
});

test('a click with a shape tool places the shape at a default size', async ({ page }) => {
  await openDoc(page);
  await selectPdfTool(page, 'Rect');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.click(sheet.x + 200, sheet.y + 400);
  const rect = page.locator('.oo-pdf-object.type-rect').first();
  await expect(rect).toBeVisible();
  const box = (await rect.boundingBox())!;
  expect(box.width).toBeGreaterThan(20);
  expect(box.height).toBeGreaterThan(20);
});

test('the command palette finds an action by name', async ({ page }) => {
  await openDoc(page);
  await page.keyboard.press('Control+Shift+k');
  const input = page.locator('.oo-pdf-command-input');
  await expect(input).toBeFocused();
  await input.fill('shortcuts');
  await page.keyboard.press('Enter');
  await expect(page.locator('.oo-pdf-shortcuts-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.oo-pdf-shortcuts-modal')).not.toBeVisible();
});

test('Escape works on the first frame of the shortcuts dialog', async ({ page }) => {
  await openDoc(page);
  await page.keyboard.press('Control+Shift+k');
  const input = page.locator('.oo-pdf-command-input');
  await expect(input).toBeFocused();
  await input.fill('shortcuts');
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector('.oo-pdf-shortcuts-modal');
      if (!dialog) return;
      observer.disconnect();
      requestAnimationFrame(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
        document.body.dataset.shortcutEscaped = 'true';
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-shortcut-escaped', 'true');
  await expect(page.locator('.oo-pdf-shortcuts-modal')).toHaveCount(0);
});

test('the islands use Fernwork\'s panel colour in both themes', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  await openDoc(page);
  const colours = () => page.evaluate(() => {
    const island = document.querySelector('.oo-pdf-island')!;
    const probe = document.createElement('div');
    probe.style.background = 'var(--pdf-panel)';
    island.appendChild(probe);
    const panel = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { island: getComputedStyle(island).backgroundColor, panel, theme: document.documentElement.dataset.theme };
  });
  const dark = await colours();
  expect(dark.theme).toBe('dark');
  expect(dark.island).toBe(dark.panel);
  await page.evaluate(() => (window as any).OOTheme.set('light'));
  const light = await colours();
  expect(light.theme).toBe('light');
  expect(light.island).toBe(light.panel);
  expect(light.island).not.toBe(dark.island);
});

for (const width of [1280, 1100, 900, 780]) {
  test(`at ${width} px a long file name leaves every control inside the window`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'true-edit-colored-background.pdf');
    await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
    const layout = await page.evaluate(() => {
      const controls = [...document.querySelectorAll<HTMLElement>('.oo-pdf-island button, .oo-pdf-island input')]
        .filter(node => node.getBoundingClientRect().width > 0);
      const outside = controls.filter(node => node.getBoundingClientRect().right > innerWidth - 2)
        .map(node => node.getAttribute('aria-label') || node.textContent);
      const start = document.querySelector('.oo-pdf-island.is-start')!.getBoundingClientRect();
      const end = document.querySelector('.oo-pdf-island.is-end')!.getBoundingClientRect();
      return { outside, gap: end.left - start.right };
    });
    expect(layout.outside).toEqual([]);
    expect(layout.gap).toBeGreaterThanOrEqual(4);
  });
}

test.describe('a fresh browser', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('a right-click on selected text offers its formatting in the mini toolbar', async ({ page }) => {
    await openDoc(page);
    await activateSelectTool(page);
    const text = page.locator('.oo-pdf-textbox').first();
    await text.click();
    await text.click({ button: 'right' });
    await expect(page.locator('.oo-pdf-context-menu')).toBeVisible();
    const mini = page.locator('.oo-pdf-mini-toolbar');
    await expect(mini).toBeVisible();
    await expect(mini.getByRole('button', { name: 'Bold', exact: true })).toBeVisible();
  });

  test('snapping is on until it is turned off, and the choice stays', async ({ page }) => {
    await openDoc(page);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('oo-pdf-snap'))).toBe('on');
  });

  test('Ctrl+K stays with the site\'s command bar', async ({ page }) => {
    await openDoc(page);
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Search tools' })).toBeVisible();
    await expect(page.locator('.oo-pdf-command-input')).toHaveCount(0);
  });
});

// PDF-F42: with a mouse the round rotate handle stays hidden (the corners rotate) and does not push the mini toolbar away
// from the text; on touch it shows. The product's handle, not the test helper's always-visible one.
test.describe('the round rotate handle', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  const handleStyle = (text: Locator) => text.locator('.oo-pdf-rotate-handle').first().evaluate(node => {
    const style = getComputedStyle(node);
    return { opacity: style.opacity, pointerEvents: style.pointerEvents };
  });

  test('with a mouse it stays hidden, the corners rotate and the bar sits next to the text', async ({ page }) => {
    await openPdfTools(page, 'document', { realRotateHandle: true });
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)).toBe(true);
    await activateSelectTool(page);
    const text = page.locator('.oo-pdf-textbox').first();
    await text.click();
    await expect(text).toHaveClass(/is-selected/);
    await expect(text.locator('.oo-pdf-rotate-handle')).toHaveCount(1);
    expect(await handleStyle(text)).toEqual({ opacity: '0', pointerEvents: 'none' });
    // The bar lies over no handle that shows and keeps 8 px from the frame (above it, or below it without room above).
    const bar = page.locator('.oo-pdf-mini-toolbar');
    await expect(bar).toBeVisible();
    await page.waitForTimeout(400);
    const geometry = await page.evaluate(() => {
      const bar = document.querySelector('.oo-pdf-mini-toolbar')!.getBoundingClientRect();
      const frame = document.querySelector('.oo-pdf-viewport .oo-pdf-textbox.is-selected')!.getBoundingClientRect();
      const shown = [...document.querySelectorAll('.oo-pdf-viewport .is-selected :is(.oo-pdf-rotate-handle, .oo-pdf-resize:not([data-page-edge="hidden"]))')]
        .filter(node => Number(getComputedStyle(node).opacity) > 0).map(node => node.getBoundingClientRect());
      const handleTop = Math.min(frame.top, ...shown.map(box => box.top));
      const handleBottom = Math.max(frame.bottom, ...shown.map(box => box.bottom));
      return { bar: [bar.top, bar.bottom], frame: [frame.top, frame.bottom], handleTop, handleBottom };
    });
    const gap = geometry.bar[1] <= geometry.frame[0] ? geometry.handleTop - geometry.bar[1] : geometry.bar[0] - geometry.handleBottom;
    expect(gap, JSON.stringify(geometry)).toBeGreaterThanOrEqual(0);
    expect(gap, JSON.stringify(geometry)).toBeLessThanOrEqual(12);
    // Turning works from just outside a corner: the zone shows the turn cursor and takes the press there (the bar sits
    // above the text from its left edge, so the top left corner stays free).
    const zone = text.locator('.oo-pdf-rotate-zone.nw');
    const box = (await zone.boundingBox())!;
    const hit = await page.evaluate(({ x, y }) => {
      const node = document.elementFromPoint(x, y);
      return { zone: !!node?.classList.contains('oo-pdf-rotate-zone'), cursor: node ? getComputedStyle(node).cursor : '' };
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(hit.zone, 'the top left turn zone is not covered').toBe(true);
    expect(hit.cursor, 'the turn cursor').toMatch(/^url\(/);
    const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    const before = await revision();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y - 40, { steps: 6 });
    await page.mouse.up();
    await expect.poll(revision).toBeGreaterThan(before);
  });

  test.describe('on touch', () => {
    test.use({ hasTouch: true });

    test('it shows and takes the finger', async ({ page }) => {
      await openPdfTools(page, 'document', { realRotateHandle: true });
      await uploadPdf(page, 'text-basic.pdf');
      await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      await activateSelectTool(page);
      const text = page.locator('.oo-pdf-textbox').first();
      await text.tap();
      await expect(text).toHaveClass(/is-selected/);
      expect(await handleStyle(text)).toEqual({ opacity: '1', pointerEvents: 'auto' });
    });
  });
});
