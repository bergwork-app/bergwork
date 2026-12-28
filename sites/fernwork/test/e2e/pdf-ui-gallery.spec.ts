import { expect, Page, test } from '@playwright/test';
import { lintSurface } from './support/ui-lint';
// @ts-ignore -- plain ESM build script without types
import { bundleUiGallery } from '../../scripts/build-ui-gallery.mjs';

// The gallery of the PDF editor's building blocks and surfaces (packages/pdf-editor/src/pdf-editor/ui/gallery/):
// every entry in every state, light and dark, desktop and phone, against committed baseline images; and the
// contracts of the blocks in a real browser (toggle switches off, bar closes, popover stays in the window and out of
// the islands, a banner cancels on Cancel and when its owner goes away). A new block or surface gets an entry in
// ui/gallery/*.gallery.jsx; its images appear with `--update-snapshots` and are looked at before they are committed.

let bundle = '';
test.beforeAll(async () => { bundle = await bundleUiGallery(); });

async function openGallery(page: Page, query = '') {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(String(error)));
  await page.route('**/test/ui-gallery/gallery.bundle.js', route => route.fulfill({
    body: bundle, contentType: 'text/javascript; charset=utf-8', headers: { 'Cross-Origin-Resource-Policy': 'same-origin' },
  }));
  await page.goto(`/test/ui-gallery/index.html${query ? `?${query}` : ''}`);
  await page.evaluate(() => document.fonts.ready);
  return errors;
}

const contractViolations = (page: Page) => page.evaluate(() => (window as any).__pdfUiContractViolations || []);

// Tall windows on purpose: Chromium captures an element taller than the window with a temporary viewport that drops
// the touch emulation (pointer: coarse), so the phone images would show desktop sizes. Keep each entry shorter than
// these heights, or split it.
const LAYOUTS = {
  desktop: { viewport: { width: 1280, height: 1400 } },
  phone: { viewport: { width: 390, height: 1600 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
} as const;

for (const [layout, options] of Object.entries(LAYOUTS)) {
  test.describe(`gallery on ${layout}`, () => {
    test.use(options);
    for (const theme of ['dark', 'light'] as const) {
      test(`every entry matches its baseline (${theme})`, theme === 'dark' ? { tag: '@critical' } : {}, async ({ page }) => {
        test.setTimeout(240_000); // one screenshot per entry in two themes and layouts: the gallery keeps growing
        const errors = await openGallery(page, `theme=${theme}`);
        const entries: { id: string }[] = await page.evaluate(() => (window as any).__uiGallery.entries);
        expect(entries.length).toBeGreaterThan(10);
        await expect(page.locator('[data-gallery-entry]')).toHaveCount(entries.length);
        for (const { id } of entries) {
          const height = await page.locator(`[data-gallery-entry="${id}"]`).evaluate(node => node.getBoundingClientRect().height);
          expect.soft(height, `${id} fits the window (split the entry)`).toBeLessThanOrEqual(page.viewportSize()!.height);
          await expect.soft(page.locator(`[data-gallery-entry="${id}"]`), id)
            .toHaveScreenshot(`${id}-${layout}-${theme}.png`, { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 });
        }
        expect(await contractViolations(page)).toEqual([]);
        expect(errors).toEqual([]);
      });
    }

    test('controls have one height: 36 px in a bar (the islands\' height), 32 px in panels, 44 px on touch', async ({ page }) => {
      await openGallery(page);
      const heights = await page.evaluate(() => {
        const box = (node: Element) => Math.round(node.getBoundingClientRect().height);
        const controls = '.oo-ui-button, .oo-ui-input, .oo-ui-segmented, .oo-ui-color, .oo-ui-status, .oo-ui-check, .oo-ui-switch';
        return {
          bars: [...document.querySelectorAll('.oo-ui-bar')].map(bar => [...new Set([...bar.querySelectorAll(controls)].map(box))]),
          barBoxes: [...new Set([...document.querySelectorAll('.oo-ui-bar')].map(box))],
          panel: [...new Set([...document.querySelectorAll('[data-gallery-entry="dialog"] :is(.oo-ui-button, .oo-ui-input)')].map(box))],
          // The one-row card leaves the stack switcher's arrows out: what is not shown has no height.
          smallest: Math.min(...[...document.querySelectorAll(controls)].filter(node => node.getClientRects().length > 0).map(box)),
        };
      });
      for (const bar of heights.bars) expect(bar).toEqual([layout === 'phone' ? 44 : 36]);
      // A bar is as tall as an island: its controls plus the island inset (5 px) and border.
      expect(heights.barBoxes).toEqual([layout === 'phone' ? 56 : 48]);
      expect(heights.panel).toEqual([layout === 'phone' ? 44 : 32]);
      if (layout === 'phone') expect(heights.smallest).toBeGreaterThanOrEqual(44);
    });

    test('every mini toolbar of the gallery, with its font size field, is one row of equally high controls (rule toolbar-row, PDF-F32)', async ({ page }) => {
      await openGallery(page, 'entry=mini-toolbar');
      // Every cell is on screen (a toolbar that is hidden has no controls, and the rule would pass with nothing to measure):
      // the legacy bar with a short and with a long font name (PDF-F42), the rich bar and the text box bar.
      await expect(page.locator('[data-gallery-entry="mini-toolbar"] .oo-ui-preset-button:visible')).toHaveCount(4);
      const findings = await lintSurface(page, '[data-gallery-entry="mini-toolbar"] .oo-pdf-mini-toolbar, [data-gallery-entry="mini-toolbar"] .oo-pdf-contextbar', 'bar');
      expect(findings.filter(finding => finding.rule === 'toolbar-row' || finding.rule === 'missing'), JSON.stringify(findings, null, 1)).toEqual([]);
    });

    test('a bar that does not fit scrolls by groups and fades the hidden side; native lists follow the theme', async ({ page }) => {
      await openGallery(page, 'entry=tool-options-bar');
      const groups = page.locator('.oo-ui-bar').first().locator('.oo-ui-bar-groups');
      if (layout === 'phone') {
        await expect(groups).toHaveAttribute('data-overflow-end', 'true');
        await expect(groups).not.toHaveAttribute('data-overflow-start', 'true');
        expect(await groups.evaluate(node => getComputedStyle(node).scrollSnapType)).toContain('mandatory');
        await groups.evaluate(node => { node.scrollLeft = node.scrollWidth; });
        await expect(groups).toHaveAttribute('data-overflow-start', 'true');
        await expect(groups).not.toHaveAttribute('data-overflow-end', 'true');
      } else {
        await expect(groups).not.toHaveAttribute('data-overflow-end', 'true');
      }
      expect(await page.locator('.oo-ui-bar select').first().evaluate(node => getComputedStyle(node).colorScheme)).toBe('dark');
    });
  });
}

test.describe('contracts in the browser', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a toggle switches off on the second click; a sticky toggle with a reason stays on', async ({ page }) => {
    await openGallery(page, 'playground');
    const toggle = page.getByTestId('toggle');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    const sticky = page.getByTestId('sticky');
    await sticky.click();
    await sticky.click();
    await expect(sticky).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => (window as any).__uiPlayground.events)).toEqual(['toggle:true', 'toggle:false', 'sticky:true']);
  });

  test('a tool option bar closes with its Close button and with Escape from a field', async ({ page }) => {
    await openGallery(page, 'playground');
    const bar = page.getByTestId('bar');
    await expect(bar.getByRole('button', { name: 'Close' })).toBeVisible();
    await bar.getByLabel('Scale 1 :').fill('250');
    await bar.getByLabel('Scale 1 :').press('Escape'); // first Escape restores the typed value
    await expect(bar).toBeVisible();
    await expect(bar.getByLabel('Scale 1 :')).toHaveValue('500');
    await bar.getByLabel('Scale 1 :').press('Escape'); // second Escape closes the bar
    await expect(bar).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__uiPlayground.events)).toEqual(['bar:close:escape']);
  });

  test('a popover stays inside the window and below a simulated island wherever its anchor goes', async ({ page }) => {
    await openGallery(page, 'playground');
    const set = (patch: object) => page.evaluate(value => (window as any).__uiPlayground.set(value), patch);
    const popover = page.getByTestId('popover');
    const island = await page.getByTestId('island').boundingBox();
    const viewport = page.viewportSize()!;
    const inside = async () => {
      await page.waitForTimeout(80); // the popover follows its anchor every frame
      const box = (await popover.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.y).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 8 + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 8 + 0.5);
      return box;
    };
    await set({ popover: true, anchor: { x: viewport.width - 4, y: 300 } });
    await expect(popover).toBeVisible();
    await inside();
    // Anchor under the island: the popover goes below the island, not over it.
    await set({ anchor: { x: 400, y: 30 } });
    expect((await inside()).y).toBeGreaterThanOrEqual(island!.y + island!.height);
    // Near the bottom edge it opens upwards.
    await set({ anchor: { x: 600, y: viewport.height - 10 } });
    expect((await inside()).y + 0).toBeLessThan(viewport.height - 10);
    // Zoomed far in: the anchor leaves the window; the popover stays in it.
    for (const anchor of [{ x: -800, y: 2400 }, { x: 3000, y: -500 }]) {
      await set({ anchor });
      await inside();
    }
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__uiPlayground.events)).toEqual(['popover:close:escape']);
  });

  test('a number field has arrows, steps with the keys and the arrows (Shift ×10, Alt ×0.1, holding repeats), calculates and offers its list (PDF-F25)', async ({ page }) => {
    await openGallery(page);
    const entry = page.locator('[data-gallery-entry="number-presets"]');
    const live = entry.getByLabel('Size', { exact: true }).last();
    const frame = live.locator('xpath=ancestor::span[contains(@class,"oo-ui-input")][1]');
    await expect(frame.locator('.oo-ui-stepper-button')).toHaveCount(2);
    await expect(live).toHaveValue('12');
    await live.focus();
    await page.keyboard.press('ArrowUp');
    await expect(live).toHaveValue('13');
    await page.keyboard.press('Shift+ArrowUp');
    await expect(live).toHaveValue('23');
    await page.keyboard.press('Alt+ArrowDown');
    await expect(live).toHaveValue('22.9');
    await page.keyboard.press('Escape');
    // The arrows in the field: a click steps once, holding repeats.
    await frame.getByRole('button', { name: 'Increase' }).click();
    await expect(live).toHaveValue('23.9');
    await frame.getByRole('button', { name: 'Decrease' }).click({ modifiers: ['Shift'] });
    await expect(live).toHaveValue('13.9');
    const up = await frame.getByRole('button', { name: 'Increase' }).boundingBox();
    await page.mouse.move(up!.x + up!.width / 2, up!.y + up!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(1100);
    await page.mouse.up();
    expect(Number(await live.inputValue()), 'held arrow repeats').toBeGreaterThan(18);
    // A sum is calculated; Enter takes it.
    await live.fill('12+2');
    await live.press('Enter');
    await expect(live).toHaveValue('14');
    // The list: choosing a size takes it.
    await frame.getByRole('button', { name: 'Common values' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: '14', exact: true }).last()).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('menuitemcheckbox', { name: '48', exact: true }).last().click();
    await expect(live).toHaveValue('48');
    expect(await contractViolations(page)).toEqual([]);
  });

  test('a progress banner cancels its job on Cancel, and when its document closes', async ({ page }) => {
    await openGallery(page, 'playground');
    const events = () => page.evaluate(() => [...(window as any).__uiPlayground.events]);
    await page.getByTestId('banner').getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(events).toEqual(['abort:user', 'cancel:user']);

    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByTestId('banner')).toBeVisible();
    await page.getByTestId('owner-toggle').click(); // "Close document": the banner's owner unmounts
    await expect(page.getByTestId('banner')).toHaveCount(0);
    await expect.poll(events).toEqual(['abort:unmount', 'cancel:unmount']);
    expect(await contractViolations(page)).toEqual([]);
  });
});
