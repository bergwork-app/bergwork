import { test, expect } from '@playwright/test';
import { addPdfTab, fixturePath, openPdfTools, resetAppState, selectDrawerTool, selectPdfTool, uploadPdf, openLayers, selectAllObjects, switchDocument, clickInDocumentMenu, openToolbarPopover, openPagesPanel, redoFromChrome } from './util';

/**
 * High-level navigation and orientation checks used for a usability-style pass
 * (wayfinding, deep links, keyboard reachability of primary chrome).
 */
test.describe('Usability — navigation & orientation', () => {
  test('home → tool card → PDF tools → drawer switches panel and title', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#tool-map .fw-catalog__cat').first()).toBeVisible();
    const count = await page.locator('#tool-map .fw-catalog__cat').count();
    expect(count).toBeGreaterThanOrEqual(5);

    await page.locator('#tool-map a.fw-catalog__head[href$="tools/pdf-tools"]').first().click();
    await expect(page).toHaveURL(/\/tools\/pdf-tools$/);
    await expect(page.locator('header .fw-brand')).toContainText('Fernwork');

    await selectDrawerTool(page, 'Metadata');
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    await expect(page).toHaveTitle(/Metadata/i);

    const bc = page.locator('#breadcrumb');
    if (await bc.count()) {
      await expect(bc).toContainText('PDF');
      await expect(bc).toContainText('Metadata');
    }
  });

  test('deep link hash opens the correct sub-panel', async ({ page }) => {
    await page.goto('/tools/pdf-tools#metadata');
    await expect(page.locator('.oo-pdf-drawer-tool.is-active')).toContainText('Metadata');
  });

  test('logo returns to home from a tool page', async ({ page }) => {
    await page.goto('/tools/crypto');
    await page.locator('header a.fw-brand').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#tool-map')).toBeVisible();
  });

  test('rail / tool switcher switch major tool areas', async ({ page }) => {
    // PDF Tools keeps a full-width editor without the rail, so start from another workbench.
    await page.goto('/tools/image-tools');
    const textToolsTab = page.locator('.fw-rail a.fw-rail__item[href*="text-tools"]');
    const usesMobileNavigation = !await textToolsTab.isVisible();
    if (usesMobileNavigation) {
      await page.locator('#fw-switcher').click();
      const navigation = page.getByRole('dialog', { name: 'All tools' });
      await navigation.getByRole('button', { name: 'Text', exact: true }).click();
      await navigation.getByRole('link', { name: 'JSON Formatter', exact: true }).click();
    } else {
      await textToolsTab.click();
    }
    await expect(page).toHaveURL(/\/tools\/text-tools(?:\.html)?(?:#.*)?$/);
    // Desktop: the sub-tools of the current category are listed (rail leaves when the rail is
    // pinned open, otherwise the sub-tool chips under the page title).
    if (!usesMobileNavigation) await expect(page.locator('.fw-rail__leaf:visible, .fw-subchips .fw-chip:visible').first()).toBeVisible();
    await expect(page.locator('#tab-json')).toBeVisible();
  });

  test('keyboard: document tool menu entry receives focus and activates panel', async ({ page }) => {
    await page.goto('/tools/pdf-tools#document');
    await page.locator('.oo-pdf-topbar-tools > [aria-haspopup]').filter({ visible: true }).first().click();
    const btn = page.getByRole('group', { name: 'Document tools' }).getByRole('button', { name: 'Page numbers', exact: true });
    await btn.focus();
    await expect(btn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    await expect(page.locator('.oo-pdf-drawer-tool.is-active')).toContainText('Page numbers');
    await expect(page).toHaveTitle(/Page numbers/i);
  });

  test('document has language and viewport for i18n / mobile baseline', async ({ page }) => {
    await page.goto('/');
    const lang = await page.locator('html').getAttribute('lang');
    expect(lang).toBeTruthy();
    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).toMatch(/width=device-width/i);
  });

  test('narrow viewport: main tool chrome remains usable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tools/pdf-tools');
    // Phones: Pages is the first entry of the Document tools menu.
    await expect(page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true })).toHaveCount(0);
    const toolsButton = page.getByRole('button', { name: 'Document tools', exact: true });
    await expect(toolsButton).toBeVisible();
    await toolsButton.click();
    const toolsMenu = page.getByRole('group', { name: 'Document tools' });
    await expect(toolsMenu.getByRole('button').first()).toHaveAccessibleName('Pages');
    await toolsMenu.getByRole('button', { name: 'Metadata', exact: true }).click();
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    // Phones: the function rail is a scrolling strip with labels.
    const metadata = page.locator('.oo-pdf-rail .oo-pdf-drawer-tool', { hasText: /^Metadata$/ });
    await metadata.scrollIntoViewIfNeeded();
    await expect(metadata).toBeInViewport();
    await metadata.click();
    await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Metadata');
  });

  test('narrow viewport: multiple PDFs stay compact, visible, and can be added from the switcher', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await addPdfTab(page, 'form-simple.pdf');

    // Phones switch documents through the same document menu as desktop.
    const switcher = page.locator('.oo-pdf-doc-menu-button');
    await expect(switcher).toBeVisible();
    await expect(page.locator('.oo-pdf-doc-menu-list .oo-pdf-doc-tab')).toHaveCount(2);
    const box = await switcher.boundingBox();
    // Still room for a readable name beside 44 px touch targets.
    expect(box?.width || 0).toBeGreaterThan(110);
    expect(box?.width || 0).toBeLessThan(300);
    await expect(page.locator('.oo-pdf-doc-menu-count')).toHaveText('2');
    await expect(switcher).toHaveAttribute('aria-label', 'Open documents: form-simple.pdf');

    const topbar = page.locator('.oo-pdf-topbar');
    const toolbar = page.locator('.oo-pdf-toolbar');
    expect((await topbar.boundingBox())?.height || 0).toBeLessThanOrEqual(56);
    // File actions, Find, Print etc. move into "More document actions".
    await expect(page.locator('.oo-pdf-topbar-file-actions')).toHaveCount(0);
    await expect(topbar.getByRole('button', { name: 'Print', exact: true })).toHaveCount(0);

    const visibleLabels = (bar: typeof topbar) => bar.locator('button:visible').evaluateAll(buttons =>
      buttons.map(button => button.getAttribute('aria-label')),
    );
    expect(await visibleLabels(topbar)).toEqual([
      'Document tools',
      'Open documents: form-simple.pdf',
      'Save PDF',
      'Undo',
      'Properties',
      'More document actions',
    ]);
    // Up to 400 px wide the Guides toggles live in "More document actions".
    expect(await visibleLabels(toolbar)).toEqual(['Pan', 'Edit PDF', 'Insert', 'Markup', expect.stringMatching(/^\d+%$/)]);
    // Icon-only buttons on phones (the document name and zoom level are text).
    for (const bar of [topbar, toolbar]) {
      expect(await bar.locator('button:visible').evaluateAll(buttons =>
        buttons.every(button => button.classList.contains('oo-pdf-doc-menu-button') || /^\d+%$/.test(button.getAttribute('aria-label') || '')
          ? true
          : (button.textContent || '').trim() === ''),
      )).toBe(true);
    }

    // Both bars are centred with equal insets and fit the width. Controls are
    // 44 px touch targets on touch screens (compact for a mouse).
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    const minTarget = coarse ? 44 : 32;
    for (const bar of [topbar, toolbar]) {
      const layout = await bar.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const buttons = [...node.querySelectorAll<HTMLElement>('button')].filter(button => button.offsetParent)
          .map(button => button.getBoundingClientRect());
        return {
          leftInset: rect.left,
          rightInset: window.innerWidth - rect.right,
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
          height: rect.height,
          buttons: buttons.map(button => ({ width: button.width, height: button.height, left: button.left, right: button.right })),
        };
      });
      expect(Math.abs(layout.leftInset - layout.rightInset)).toBeLessThanOrEqual(2);
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
      expect(layout.height).toBeGreaterThanOrEqual(minTarget + 8);
      for (const button of layout.buttons) {
        expect(button.width).toBeGreaterThanOrEqual(minTarget);
        expect(button.height).toBeGreaterThanOrEqual(minTarget);
      }
      for (let index = 1; index < layout.buttons.length; index += 1) {
        expect(layout.buttons[index].left).toBeGreaterThanOrEqual(layout.buttons[index - 1].right + 2);
      }
    }

    await switchDocument(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('text-basic.pdf');
    await expect(switcher).toHaveAttribute('aria-label', 'Open documents: text-basic.pdf');

    const chooserPromise = page.waitForEvent('filechooser');
    await switcher.click();
    await page.locator('.oo-pdf-doc-menu-open').click();
    const chooser = await chooserPromise;
    await chooser.setFiles(fixturePath('big.pdf'));
    await expect(page.locator('.oo-pdf-doc-menu-list .oo-pdf-doc-tab')).toHaveCount(3, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-doc-menu-count')).toHaveText('3');
    await expect(switcher).toHaveAttribute('aria-label', 'Open documents: big.pdf');

    await clickInDocumentMenu(page.getByRole('button', { name: 'Close big.pdf', exact: true }));
    await expect(page.locator('.oo-pdf-doc-menu-list .oo-pdf-doc-tab')).toHaveCount(2);
  });

  test('narrow viewport: tool and layer panels stay between chrome bars and scroll vertically', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    // Panels open between the floating top bar and the floating canvas toolbar.
    const topbar = page.locator('.oo-pdf-topbar');
    const toolbar = page.locator('.oo-pdf-toolbar');
    await openPagesPanel(page);
    const drawer = page.locator('.oo-pdf-drawer');
    await expect(drawer).toHaveClass(/is-open/);

    const [topbarBox, toolbarBox, drawerBox] = await Promise.all([
      topbar.boundingBox(),
      toolbar.boundingBox(),
      drawer.boundingBox(),
    ]);
    expect(topbarBox && toolbarBox && drawerBox).toBeTruthy();
    expect(drawerBox!.y).toBeGreaterThanOrEqual(topbarBox!.y + topbarBox!.height - 1);
    expect(drawerBox!.y + drawerBox!.height).toBeLessThanOrEqual(toolbarBox!.y + 1);

    // The panel body scrolls; its header and primary action stay in place.
    const body = drawer.locator('.oo-pdf-drawer-panel');
    await expect(body).toBeVisible();
    const scrollMetrics = await body.evaluate(node => ({
      client: (node as HTMLElement).clientHeight,
      scroll: (node as HTMLElement).scrollHeight,
      overflow: getComputedStyle(node).overflowY,
    }));
    expect(scrollMetrics.client).toBeGreaterThan(0);
    expect(scrollMetrics.scroll).toBeGreaterThanOrEqual(scrollMetrics.client);
    expect(scrollMetrics.overflow).toBe('auto');

    // Layers has its own top bar button; the "…" menu does not duplicate it.
    const more = topbar.getByRole('button', { name: 'More document actions', exact: true });
    await more.click();
    const moreMenu = page.getByRole('group', { name: 'More document actions' });
    await expect(moreMenu).toBeVisible();
    await expect(moreMenu.getByRole('button', { name: 'Properties', exact: true })).toHaveCount(0);
    await more.click();
    await expect(moreMenu).toBeHidden();
    await openLayers(page);
    await expect(drawer).not.toHaveClass(/is-open/);
    const inspector = page.locator('.oo-pdf-inspector');
    await expect(inspector).toBeVisible();
    const inspectorBox = await inspector.boundingBox();
    expect(inspectorBox).toBeTruthy();
    expect(inspectorBox!.y).toBeGreaterThanOrEqual(topbarBox!.y + topbarBox!.height - 1);
    expect(inspectorBox!.y + inspectorBox!.height).toBeLessThanOrEqual(toolbarBox!.y + 1);
    await expect(inspector.locator('.oo-pdf-layer-list')).toHaveCSS('overflow-y', 'auto');

    await openPagesPanel(page);
    await expect(inspector).toHaveCount(0);
    await expect(drawer).toHaveClass(/is-open/);
  });

  test('narrow viewport: page scroll, pinch zoom, tools, undo, and redo remain functional', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'big.pdf');
    await page.evaluate(() => document.querySelectorAll('.oo-consent-notice, .toast').forEach(node => node.remove()));

    const toolbar = page.locator('.oo-pdf-toolbar');
    // The toolbar never scrolls sideways; every tool is either a visible
    // toolbar button or an entry of the Select, Add or Markup popover, fully
    // on screen.
    expect(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    for (const button of await toolbar.locator('button:visible').all()) await expect(button).toBeInViewport({ ratio: 1 });
    await expect(toolbar.getByRole('button', { name: 'Pan', exact: true })).toBeInViewport({ ratio: 1 });
    const groups: Array<['Select' | 'Add' | 'Markup', string[]]> = [
      ['Select', ['All', 'Text', 'Images', 'Paths', 'Forms', 'Markup']],
      ['Add', ['Text', 'Image', 'Rect', 'Ellipse', 'Arrow', 'Draw', 'Comment', 'Visual signature']],
      ['Markup', ['Highlight', 'Underline', 'Strikethrough', 'Redact']],
    ];
    for (const [group, names] of groups) {
      const panel = await openToolbarPopover(page, group);
      await expect(panel).toBeInViewport({ ratio: 1 });
      for (const name of names) await expect(panel.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    }

    const viewport = page.locator('.oo-pdf-viewport');
    await expect.poll(() => viewport.evaluate(node => (node as HTMLElement).scrollHeight > (node as HTMLElement).clientHeight)).toBe(true);
    const scrollBefore = await viewport.evaluate(node => (node as HTMLElement).scrollTop);
    await viewport.evaluate(node => {
      (node as HTMLElement).scrollTop += 500;
      node.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(await viewport.evaluate(node => (node as HTMLElement).scrollTop)).toBeGreaterThan(scrollBefore);

    await selectAllObjects(toolbar);
    const sheet = page.locator('.oo-pdf-sheet').first();
    await sheet.scrollIntoViewIfNeeded();
    const beforeWidth = (await sheet.boundingBox())?.width || 0;
    await viewport.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + Math.min(rect.height / 2, 220);
      const send = (type: string, pointerId: number, x: number) => node.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId,
        pointerType: 'touch',
        isPrimary: pointerId === 201,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY: centerY,
      }));
      send('pointerdown', 201, centerX - 40);
      send('pointerdown', 202, centerX + 40);
      send('pointermove', 201, centerX - 80);
      send('pointermove', 202, centerX + 80);
      send('pointerup', 201, centerX - 80);
      send('pointerup', 202, centerX + 80);
    });
    await expect.poll(async () => (await sheet.boundingBox())?.width || 0).toBeGreaterThan(beforeWidth * 1.5);

    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await selectPdfTool(page, 'Rect');
    await expect(toolbar.getByRole('button', { name: 'Insert', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const surface = page.locator('.oo-pdf-page-surface').first();
    await surface.scrollIntoViewIfNeeded();
    const surfaceBox = await surface.boundingBox();
    const topbarBox = await page.locator('.oo-pdf-topbar').boundingBox();
    expect(surfaceBox).toBeTruthy();
    expect(topbarBox).toBeTruthy();
    // Start below the floating top bar (a press there would hit the bar).
    const drawX = Math.max(surfaceBox!.x + 40, 40);
    const drawY = Math.max(surfaceBox!.y + 40, topbarBox!.y + topbarBox!.height + 40);
    await page.mouse.move(drawX, drawY);
    await page.mouse.down();
    await page.mouse.move(drawX + 80, drawY + 60, { steps: 4 });
    await expect(page.locator('.oo-pdf-object.is-draft.type-rect')).toHaveCount(1);
    await page.mouse.up();
    await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(1);

    const topbar = page.locator('.oo-pdf-topbar');
    const undo = topbar.getByRole('button', { name: 'Undo', exact: true });
    await expect(undo).toBeInViewport({ ratio: 1 });
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(0);
    // Phones: Redo is in "More document actions".
    await redoFromChrome(page);
    await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(1);
  });

  test('mobile layout remains bounded on small portrait and landscape screens', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await page.evaluate(async () => {
      const modulePath = '/assets/toast.js';
      const { showToast } = await import(modulePath);
      showToast('The opened document is ready for local editing and export.', 'info', 60_000);
    });
    const persistentNotice = page.locator('#toast-container .toast-info', {
      hasText: 'The opened document is ready for local editing and export.',
    });
    await expect(persistentNotice).toBeVisible();

    const mobileViewports = [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 667, height: 375 },
    ];
    for (const viewport of mobileViewports) {
      await page.setViewportSize(viewport);
      const metrics = await page.evaluate(() => {
        const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
        const topbar = rect('.oo-pdf-topbar');
        const toolbar = rect('.oo-pdf-toolbar.is-floating');
        const editor = rect('.oo-pdf-editor');
        return {
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          documentWidth: document.documentElement.scrollWidth,
          topbar,
          toolbar,
          editor,
          topbarScrollWidth: document.querySelector('.oo-pdf-topbar')?.scrollWidth || 0,
          topbarClientWidth: document.querySelector('.oo-pdf-topbar')?.clientWidth || 0,
          toolbarScrollWidth: document.querySelector('.oo-pdf-toolbar.is-floating')?.scrollWidth || 0,
          toolbarClientWidth: document.querySelector('.oo-pdf-toolbar.is-floating')?.clientWidth || 0,
        };
      });
      expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth + 1);
      expect(metrics.topbar?.width || 0).toBeLessThanOrEqual(metrics.viewportWidth + 1);
      expect(metrics.toolbar?.width || 0).toBeLessThanOrEqual(metrics.viewportWidth + 1);
      expect(metrics.editor?.height || 0).toBeGreaterThan(40);
      expect((metrics.toolbar?.y || 0) + (metrics.toolbar?.height || 0)).toBeLessThanOrEqual(metrics.viewportHeight + 1);
      expect(metrics.topbarScrollWidth).toBeLessThanOrEqual(metrics.topbarClientWidth + 1);
      expect(metrics.toolbarScrollWidth).toBeLessThanOrEqual(metrics.toolbarClientWidth + 1);
      // The bottom canvas toolbar never slides under the top bar.
      expect(metrics.toolbar?.y || 0).toBeGreaterThanOrEqual((metrics.topbar?.y || 0) + (metrics.topbar?.height || 0) - 1);
    }

    for (const viewport of mobileViewports) {
      await page.setViewportSize(viewport);
      const topbar = page.locator('.oo-pdf-topbar');
      await topbar.getByRole('button', { name: 'More document actions', exact: true }).click();
      const moreMenu = page.getByRole('group', { name: 'More document actions' });
      const findAction = moreMenu.getByRole('button', { name: 'Find in PDF', exact: true });
      await findAction.scrollIntoViewIfNeeded();
      const mobileMenuBounds = await moreMenu.boundingBox();
      const mobileTopbarBounds = await topbar.boundingBox();
      const mobileToolbarBounds = await page.locator('.oo-pdf-toolbar').boundingBox();
      expect(mobileMenuBounds).toBeTruthy();
      expect(mobileTopbarBounds).toBeTruthy();
      expect(mobileToolbarBounds).toBeTruthy();
      // The menu opens between the top bar and the bottom canvas toolbar. A phone held sideways has no room for that: there it lies over the
      // toolbar on purpose (pdf-tools-theme.css, max-height: 520px), so all of it has to be in the window and on top.
      expect(mobileMenuBounds!.y).toBeGreaterThanOrEqual(mobileTopbarBounds!.y + mobileTopbarBounds!.height - 1);
      if (viewport.height > 520) expect(mobileMenuBounds!.y + mobileMenuBounds!.height).toBeLessThanOrEqual(mobileToolbarBounds!.y + 1);
      else {
        expect(mobileMenuBounds!.y + mobileMenuBounds!.height).toBeLessThanOrEqual(viewport.height);
        const last = moreMenu.getByRole('button').last();
        await last.scrollIntoViewIfNeeded();
        await expect(last).toBeInViewport({ ratio: 1 });
        expect(await last.evaluate(node => { const box = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })).toBe(true);
        await findAction.scrollIntoViewIfNeeded();
      }
      // Where a notice and the open menu overlap, the menu paints on top
      // (checked with the notices temporarily hit-testable).
      const noticesAboveMenu = await page.evaluate(() => {
        const menu = document.querySelector('.oo-pdf-topbar-more .oo-pdf-chrome-popover')!;
        const menuRect = menu.getBoundingClientRect();
        const container = document.querySelector<HTMLElement>('#toast-container')!;
        const toasts = [...container.querySelectorAll<HTMLElement>('.toast')];
        const saved = [container, ...toasts].map(node => node.style.pointerEvents);
        [container, ...toasts].forEach(node => { node.style.pointerEvents = 'auto'; });
        try {
          return toasts.flatMap(toast => {
            const rect = toast.getBoundingClientRect();
            const left = Math.max(rect.left, menuRect.left);
            const right = Math.min(rect.right, menuRect.right);
            const top = Math.max(rect.top, menuRect.top);
            const bottom = Math.min(rect.bottom, menuRect.bottom);
            if (right - left < 2 || bottom - top < 2) return [];
            const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
            return hit && menu.contains(hit) ? [] : [toast.textContent];
          });
        } finally {
          [container, ...toasts].forEach((node, index) => { node.style.pointerEvents = saved[index]; });
        }
      });
      expect(noticesAboveMenu).toEqual([]);
      await expect(persistentNotice).toBeVisible();
      await expect(findAction).toBeInViewport({ ratio: 1 });
      const findBounds = await findAction.boundingBox();
      expect(findBounds).toBeTruthy();
      const findOwnsHit = await page.evaluate(({ x, y }) => {
        const target = document.elementFromPoint(x, y);
        return Boolean(target?.closest('button')?.getAttribute('aria-label') === 'Find in PDF');
      }, {
        x: findBounds!.x + findBounds!.width / 2,
        y: findBounds!.y + findBounds!.height / 2,
      });
      expect(findOwnsHit).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`more-menu-${viewport.width}x${viewport.height}.png`),
      });
      await findAction.click();
      await expect(moreMenu).toBeHidden();
      const searchbox = page.locator('.oo-pdf-searchbox');
      await expect(searchbox).toBeVisible();
      const searchBox = await searchbox.boundingBox();
      expect(searchBox).toBeTruthy();
      expect(searchBox!.x).toBeGreaterThanOrEqual(0);
      expect(searchBox!.x + searchBox!.width).toBeLessThanOrEqual(viewport.width);
      // The search field and its buttons do not overlap the other top bar controls.
      const overlaps = await page.evaluate(() => {
        const box = document.querySelector('.oo-pdf-searchbox')!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>('.oo-pdf-topbar button')]
          .filter(button => button.offsetParent && !button.closest('.oo-pdf-searchbox'))
          .filter(button => {
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && rect.left < box.right - 1 && rect.right > box.left + 1 && rect.top < box.bottom - 1 && rect.bottom > box.top + 1;
          })
          .map(button => button.getAttribute('aria-label'));
      });
      expect(overlaps).toEqual([]);
      await page.getByRole('button', { name: 'Close search' }).click();
      await expect(searchbox).toBeHidden();
      await expect(page.locator('.oo-pdf-doc-menu-button')).toBeVisible();
    }
  });
});
