import { expect, test, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';
import { chooseImageTool, filmstrip, imagePanel, openImageAction, openImageMode } from './image-tools-ui';

// Fernwork One Image Tools: owner bugs (compare split, resize/compress first-class), G1 (no rebuild while
// resizing), G3 (progress while previews compute), G4 (popover toggles) and small fixes from the parity audit.

function solid(width: number, height: number, color: string) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

function transparentPng(width: number, height: number) {
  const canvas = createCanvas(width, height);
  return canvas.toBuffer('image/png');
}

async function open(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles(files);
  await expect(filmstrip(page).getByRole('option')).toHaveCount(files.length);
  // Let the stage settle after the dock and panel appeared.
  await page.waitForTimeout(400);
}

/** RGB at a CSS-pixel offset from the centre of the visible stage (above a phone sheet; the canvas centre on
 *  desktop). */
async function pixel(page: Page, dx: number, dy = 0) {
  return page.locator('.oo-img-canvas').evaluate((node: HTMLCanvasElement, [ox, oy]) => {
    const dpr = node.width / node.getBoundingClientRect().width;
    const covered = parseFloat(getComputedStyle(node.closest('.oo-img-workbench')!).getPropertyValue('--oo-img-inset-b')) || 0;
    const x = Math.round(node.width / 2 + ox * dpr);
    const y = Math.round((node.height - covered * dpr) / 2 + oy * dpr);
    const data = node.getContext('2d')!.getImageData(x, y, 1, 1).data;
    return [data[0], data[1], data[2]];
  }, [dx, dy]);
}

const isRed = (rgb: number[]) => rgb[0] > 180 && rgb[1] < 80 && rgb[2] < 120;
const isDark = (rgb: number[]) => rgb[0] < 60 && rgb[1] < 60 && rgb[2] < 60;

test.describe('Image Tools · compare split (owner bug 2)', () => {
  test('Compare toggles a before/after split on the canvas in Edit, follows the handle and peeks on \\', async ({ page }) => {
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    const compare = page.getByRole('toolbar', { name: 'Image document controls' }).getByRole('button', { name: 'Compare' });
    await expect(compare).toBeDisabled();

    const edit = await openImageAction(page, 'Adjust');
    await edit.locator('label', { hasText: 'Brightness' }).locator('input').fill('-100');
    await expect.poll(() => pixel(page, 40).then(isDark)).toBe(true);
    await expect(compare).toBeEnabled();

    await compare.click();
    await expect(compare).toHaveAttribute('aria-pressed', 'true');
    const split = page.getByRole('slider', { name: 'Compare before and after' });
    await expect(split).toBeVisible();
    await expect(page.locator('.oo-img-compare-label.is-left')).toContainText('Original');
    await expect(page.locator('.oo-img-compare-label.is-right')).toContainText('Edited');
    // Left of the split: the untouched original; right: the live edit.
    await expect.poll(() => pixel(page, -40).then(isRed)).toBe(true);
    expect(isDark(await pixel(page, 40))).toBe(true);

    // Dragging the handle moves the split.
    const stage = (await page.locator('.oo-img-stage').boundingBox())!;
    const knob = (await split.boundingBox())!;
    await page.mouse.move(knob.x + knob.width / 2, stage.y + stage.height / 2);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width * 0.5 + 80, stage.y + stage.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => pixel(page, 40).then(isRed)).toBe(true);
    // Keyboard on the handle.
    await split.focus();
    await page.keyboard.press('Home');
    await expect.poll(() => pixel(page, -40).then(isDark)).toBe(true);

    // Clicking Compare again turns the split off.
    await compare.click();
    await expect(compare).toHaveAttribute('aria-pressed', 'false');
    await expect(split).toHaveCount(0);
    await expect.poll(() => pixel(page, -40).then(isDark)).toBe(true);

    // Hold \ to peek at the original, release to return.
    await page.locator('.oo-img-canvas').focus();
    await page.keyboard.down('\\');
    await expect.poll(() => pixel(page, 40).then(isRed)).toBe(true);
    await page.keyboard.up('\\');
    await expect.poll(() => pixel(page, 40).then(isDark)).toBe(true);
  });

  test('Compare is available after an applied edit in every editing mode', async ({ page }) => {
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    const compare = page.getByRole('toolbar', { name: 'Image document controls' }).getByRole('button', { name: 'Compare' });
    await openImageAction(page, 'Resize');
    await page.locator('.oo-img-action-panel').getByRole('spinbutton', { name: 'Width' }).fill('120');
    await page.getByRole('button', { name: 'Apply resize' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('120x60');
    for (const mode of ['Resize', 'Edit', 'Markup', 'Inspect'] as const) {
      await openImageMode(page, mode);
      await expect(compare).toBeEnabled();
    }
    await compare.click();
    await expect(page.getByRole('slider', { name: 'Compare before and after' })).toBeVisible();
    await expect(page.locator('.oo-img-compare-label.is-left')).toContainText('Original · 240×120');
    await expect(page.locator('.oo-img-compare-label.is-right')).toContainText('Edited · 120×60');
  });

  test('Compare in Compress shows the real encoded output on the right of the split', async ({ page }) => {
    await open(page, [{ name: 'clear.png', mimeType: 'image/png', buffer: transparentPng(240, 120) }]);
    const compress = await openImageMode(page, 'Compress');
    await expect(compress.getByAltText('Export preview')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Compare' }).click();
    await expect(page.locator('.oo-img-compare-label.is-right')).toContainText(/JPG 82 % · .*(KB|B)/);
    await expect(page.locator('.oo-img-compare-label.is-left')).toContainText('Current');
    // JPEG flattens transparency onto white: the right half turns white, the left keeps the checkerboard.
    await expect.poll(async () => {
      const samples = await Promise.all([10, 30, 50, 70].map((dx) => pixel(page, dx, 8)));
      return samples.every((rgb) => rgb.every((value) => value >= 250));
    }).toBe(true);
    const left = await Promise.all([-14, -22, -30, -38, -46].map((dx) => pixel(page, dx, 8)));
    expect(left.some((rgb) => rgb.some((value) => value < 245))).toBe(true);
  });
});

test.describe('Image Tools · resize and compression are first-class (owner bug 3)', () => {
  test('Resize and Compress are top-level tabs; single resize offers every size mode, presets and Don\'t enlarge', async ({ page }) => {
    await open(page, [{ name: 'wide.png', mimeType: 'image/png', buffer: solid(2000, 1000, '#2563eb') }]);
    const tabs = page.getByRole('toolbar', { name: 'Image document controls' }).getByRole('tab');
    await expect(tabs.filter({ hasText: 'Resize' })).toBeVisible();
    await expect(tabs.filter({ hasText: 'Compress' })).toBeVisible();

    const panel = await openImageMode(page, 'Resize');
    const mode = panel.getByLabel('Size mode');
    await expect(mode.locator('option')).toHaveText(['Exact size', 'Longest side', 'Width', 'Height', 'Percent', 'Fit in box']);
    await mode.selectOption('long-edge');
    await panel.getByRole('group', { name: 'Size presets' }).getByRole('button', { name: '800' }).click();
    await expect(panel.locator('.oo-img-resize-summary')).toContainText('2000×1000');
    await expect(panel.locator('.oo-img-resize-summary')).toContainText('800×400');

    await mode.selectOption('width');
    await panel.getByRole('spinbutton', { name: 'Size (px)', exact: true }).fill('3000');
    await expect(panel.getByText('Don\'t enlarge smaller images')).toBeVisible();
    await expect(panel.locator('.oo-img-resize-summary')).toContainText('unchanged');
    await expect(panel.getByRole('button', { name: 'Apply resize' })).toBeDisabled();
    await panel.getByText('Don\'t enlarge smaller images').click();
    await expect(panel.locator('.oo-img-resize-summary')).toContainText('3000×1500');

    await mode.selectOption('percent');
    await panel.getByRole('group', { name: 'Size presets' }).getByRole('button', { name: '25 %' }).click();
    await expect(panel.locator('.oo-img-resize-summary')).toContainText('500×250');
    await panel.getByRole('button', { name: 'Apply resize' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('500x250');

    const compress = await openImageMode(page, 'Compress');
    await expect(compress.getByLabel('Format')).toBeVisible();
    await expect(compress.getByText('Target size (KB, optional)')).toBeVisible();
    await expect(compress.locator('.oo-img-output-preview')).toContainText(/Saving -?\d+%/, { timeout: 15_000 });
  });

  test('the dock shows the export format, before and after size next to Download', async ({ page }) => {
    await open(page, [{ name: 'photo.png', mimeType: 'image/png', buffer: solid(400, 300, '#16a34a') }]);
    const summary = page.locator('.oo-img-expbar-sum');
    await expect(summary).toContainText('PNG · 400×300');
    await expect(summary.locator('b')).toHaveText(/\d+(\.\d)? (B|KB)/, { timeout: 15_000 });
    await summary.click();
    await expect(imagePanel(page).getByRole('heading', { name: 'Export', exact: true })).toBeVisible();
  });
});

test.describe('Image Tools · progress and resizing', () => {
  test('previews and the export size show a spinner while they compute (G3)', async ({ page }) => {
    await resetAppState(page);
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function slowToBlob(callback, type, quality) {
        return original.call(this, (blob) => window.setTimeout(() => callback(blob), 1200), type, quality);
      };
    });
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({ name: 'slow.png', mimeType: 'image/png', buffer: solid(300, 200, '#7c3aed') });
    await expect(page.locator('.oo-img-expbar').getByRole('status', { name: 'Calculating size' })).toBeVisible();
    await expect(page.locator('.oo-img-expbar-sum b')).toHaveText(/\d/, { timeout: 15_000 });
    const compress = await openImageMode(page, 'Compress');
    await expect(compress.getByRole('status', { name: 'Calculating preview' })).toBeVisible();
    await expect(compress.locator('.oo-img-output-preview')).toContainText('Calculating…');
    await expect(compress.getByAltText('Export preview')).toBeVisible({ timeout: 15_000 });
    await expect(compress.getByRole('status', { name: 'Calculating preview' })).toHaveCount(0);
  });

  test('toggling the panel keeps the last frame and derived results, then redraws once (G1)', async ({ page }) => {
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    await openImageAction(page, 'Colors');
    await page.getByRole('button', { name: 'Extract palette' }).click();
    await expect(page.locator('.oo-img-palette button')).not.toHaveCount(0);

    const before = await page.locator('.oo-img-canvas').evaluate((node: HTMLCanvasElement) => node.width);
    const trace = await page.evaluate(() => new Promise<{ widths: number[]; blank: boolean }>((resolve) => {
      const canvas = document.querySelector('.oo-img-canvas') as HTMLCanvasElement;
      const widths: number[] = [];
      let blank = false;
      const started = performance.now();
      (document.querySelector('.oo-img-panel-toggle') as HTMLButtonElement).click();
      const sample = () => {
        widths.push(canvas.width);
        const ctx = canvas.getContext('2d')!;
        const data = ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
        if (data[3] === 0) blank = true;
        if (performance.now() - started < 500) requestAnimationFrame(sample);
        else resolve({ widths, blank });
      };
      requestAnimationFrame(sample);
    }));
    // The bitmap is never cleared to transparent, and its size changes once (no per-frame rebuild).
    expect(trace.blank).toBe(false);
    expect(new Set(trace.widths).size).toBeLessThanOrEqual(2);
    expect(trace.widths[0]).toBe(before);
    expect(trace.widths.at(-1)).toBeGreaterThan(before);
    // The image is still centred and fitted after the panel closed.
    await expect.poll(() => pixel(page, 0).then(isRed)).toBe(true);
    await page.getByRole('button', { name: 'Show panel' }).click();
    await expect(page.locator('.oo-img-palette button')).not.toHaveCount(0);
  });
});

test.describe('Image Tools · overlays, keys and files', () => {
  test('menus toggle on their trigger, close on Escape and return focus (G4)', async ({ page }) => {
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    for (const name of ['Download options', 'More image actions', /^\d+%$/]) {
      const trigger = page.getByRole('button', { name, exact: typeof name === 'string' });
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await trigger.click();
      await page.keyboard.press('Escape');
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger).toBeFocused();
      await trigger.click();
      await page.locator('.oo-img-stage').click({ position: { x: 20, y: 20 } });
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    }
  });

  test('single-letter tools ignore modifier keys; plain letters switch tools and modes', async ({ page }) => {
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    await page.locator('.oo-img-canvas').focus();
    await page.keyboard.press('Control+c');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-pan/);
    await page.keyboard.press('Control+b');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-pan/);
    await page.keyboard.press('b');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-brush/);
    await expect(imagePanel(page).getByRole('heading', { name: 'Markup', exact: true })).toBeVisible();
    await page.keyboard.press('c');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-crop/);
    await expect(imagePanel(page).getByRole('heading', { name: 'Edit', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apply crop' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-pan/);
  });

  test('one broken file no longer drops the rest of a multi-file open', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
      { name: 'good.png', mimeType: 'image/png', buffer: solid(80, 40, '#e11d48') },
      { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') },
      { name: 'also-good.png', mimeType: 'image/png', buffer: solid(40, 80, '#2563eb') },
    ]);
    await expect(filmstrip(page).getByRole('option')).toHaveCount(2);
    await expect(page.locator('.toast').filter({ hasText: 'Could not open broken.jpg' })).toBeVisible();
  });

  test('legacy deep links open their mode on load and on later hash changes', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/image-tools#compress');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: solid(80, 40, '#e11d48') });
    await expect(imagePanel(page).getByRole('heading', { name: 'Compress', exact: true })).toBeVisible();
    await page.evaluate(() => { window.location.hash = 'ocr'; });
    await expect(imagePanel(page).getByRole('heading', { name: 'Inspect', exact: true })).toBeVisible();
    await expect(imagePanel(page).getByRole('button', { name: 'Extract text', exact: true })).toBeInViewport();
    await page.evaluate(() => { window.location.hash = 'crop'; });
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-crop/);
  });

  test('phone: tapping the active tab closes the panel; every mode stays reachable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    await expect(imagePanel(page)).toBeHidden();
    const tabbar = page.getByRole('tablist', { name: 'Image tools' });
    await tabbar.getByRole('tab', { name: 'Resize', exact: true }).click();
    await expect(imagePanel(page).getByRole('button', { name: 'Apply resize' })).toBeAttached();
    await tabbar.getByRole('tab', { name: 'Resize', exact: true }).click();
    await expect(imagePanel(page)).toBeHidden();
    await chooseImageTool(page, 'Text');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-text/);
    const box = (await page.locator('.oo-img-canvas').boundingBox())!;
    expect(box.width).toBeGreaterThan(300);
  });
});

// Review findings (reviews/image-tools.md): IT-01 … IT-04.
test.describe('Image Tools · review fixes', () => {
  test('IT-01: Compare never shows the output of the previously active image', async ({ page }) => {
    await resetAppState(page);
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      (window as any).__slowBlob = false;
      HTMLCanvasElement.prototype.toBlob = function slowToBlob(callback, type, quality) {
        const delay = (window as any).__slowBlob ? 1500 : 0;
        return original.call(this, (blob) => window.setTimeout(() => callback(blob), delay), type, quality);
      };
    });
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
      { name: 'blue.png', mimeType: 'image/png', buffer: solid(240, 160, '#2563eb') },
      { name: 'green.png', mimeType: 'image/png', buffer: solid(160, 240, '#16a34a') },
    ]);
    await expect(filmstrip(page).getByRole('option')).toHaveCount(2);
    const compress = await openImageMode(page, 'Compress');
    await expect(compress.getByAltText('Export preview')).toBeVisible({ timeout: 15_000 });
    const compare = page.getByRole('toolbar', { name: 'Image document controls' }).getByRole('button', { name: 'Compare' });
    await expect(compare).toBeEnabled();

    await page.evaluate(() => { (window as any).__slowBlob = true; });
    await filmstrip(page).locator('.oo-img-tab-select').nth(1).click();
    // The new image's output is still being encoded: Compare waits for it instead of reusing blue.png's.
    await expect(compare).toBeDisabled();
    await expect(compress.getByAltText('Export preview')).toHaveCount(0);
    await expect(compare).toBeEnabled({ timeout: 15_000 });
    await compare.click();
    await expect(page.getByRole('slider', { name: 'Compare before and after' })).toBeVisible();
    const isGreen = (rgb: number[]) => rgb[1] > 120 && rgb[0] < 80 && rgb[2] < 120;
    await expect.poll(() => pixel(page, 40).then(isGreen)).toBe(true);
    expect(isGreen(await pixel(page, -40))).toBe(true);
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test(`IT-02: the expanded phone panel leaves a usable stage at ${viewport.width}×${viewport.height}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
      for (const mode of ['Edit', 'Markup', 'Resize', 'Compress', 'Inspect', 'Export'] as const) {
        const panel = await openImageMode(page, mode);
        const expand = panel.getByRole('button', { name: 'Show all options' });
        if (await expand.count()) await expand.click();
        await expect(panel.getByRole('button', { name: 'Show less' })).toBeVisible();
        await page.waitForTimeout(250);
        const stage = (await page.locator('.oo-img-stage').boundingBox())!;
        expect(stage.height, `${mode} stage height`).toBeGreaterThanOrEqual(90);
        if (viewport.height >= 800) expect(stage.height, `${mode} stage height`).toBeGreaterThanOrEqual(170);
        const overflow = await page.locator('.oo-img-action-panel').evaluate((node) => node.scrollHeight > node.clientHeight || node.clientHeight > 0);
        expect(overflow).toBe(true);
      }
      // The canvas still shows the image (centre pixel is the image, not a clipped 1 px canvas).
      await expect.poll(() => pixel(page, 0).then(isRed)).toBe(true);
      await context.close();
    });
  }

  test('IT-03: Escape leaves a tool first, then closes the panel on desktop', async ({ page }) => {
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    await openImageMode(page, 'Compress');
    await page.locator('.oo-img-canvas').focus();
    await page.keyboard.press('b');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-brush/);
    await page.keyboard.press('Escape');
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-pan/);
    await expect(imagePanel(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(imagePanel(page)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show panel' })).toBeVisible();
  });

  test('IT-04: phone touch targets are at least 44×44 px', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await open(page, [{ name: 'red.png', mimeType: 'image/png', buffer: solid(240, 120, '#e11d48') }]);
    const expectTargets = async (targets: ReturnType<Page['locator']>[]) => {
      for (const target of targets) {
        await target.scrollIntoViewIfNeeded();
        const box = (await target.boundingBox())!;
        expect(box.width, String(target)).toBeGreaterThanOrEqual(44);
        expect(box.height, String(target)).toBeGreaterThanOrEqual(44);
      }
    };
    // The filmstrip dock gives way while a panel is open on a phone, so measure it first.
    await expectTargets([
      page.getByRole('button', { name: 'Compare' }),
      page.getByRole('button', { name: 'Undo', exact: true }),
      page.getByRole('button', { name: 'More image actions' }),
      page.getByRole('button', { name: 'Download current image' }),
      page.getByRole('button', { name: 'Download options' }),
      page.getByRole('button', { name: 'Fit image' }),
      page.getByRole('button', { name: /^\d+%$/ }),
      page.getByRole('tab', { name: 'Compress', exact: true }),
      page.locator('.oo-img-tab-select').first(),
    ]);
    const inspect = await openImageMode(page, 'Inspect');
    await expectTargets([
      inspect.getByRole('group', { name: 'OCR overlay' }).getByRole('button', { name: 'Off' }),
      inspect.getByRole('button', { name: 'Close image tools' }),
      inspect.getByRole('button', { name: 'Show all options' }),
      inspect.getByRole('button', { name: 'Collapse panel' }),
    ]);
    await context.close();
  });
});
