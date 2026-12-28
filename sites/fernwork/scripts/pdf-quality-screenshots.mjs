import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

// Repeatable visual evidence for the current PDF editor. Run against an
// already-started local server; screenshots are deliberately not golden tests.
const phase = process.argv[2] || 'after';
if (!/^[a-z0-9-]+$/i.test(phase)) throw new Error('Invalid evidence directory');
const theme = process.env.PDF_QUALITY_THEME || 'light';
if (!['light', 'dark'].includes(theme)) throw new Error('Invalid evidence theme');
const baseURL = process.env.PW_BASE_URL || 'http://127.0.0.1:8765';
const output = path.resolve('test/artifacts/pdf-quality', phase);
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  for (const width of [1440, 1280, 1024, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await page.addInitScript(selectedTheme => {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      localStorage.setItem('oo-theme', selectedTheme);
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    }, theme);
    await page.goto(`${baseURL}/tools/pdf-tools#document`);
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first()
      .setInputFiles(path.resolve('test/fixtures/text-basic.pdf'));
    await expect(page.locator('.oo-pdf-sheet canvas').first()).toBeVisible();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await expect(page.locator('.oo-pdf-textbox').first()).toBeVisible();
    const drawer = page.locator('.oo-pdf-drawer');
    if ((await drawer.getAttribute('class'))?.includes('is-open')) {
      await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
    }
    await page.screenshot({ path: path.join(output, `editor-${width}.png`) });
    if (width >= 1024) {
      await page.locator('.oo-pdf-textbox').first().click();
      await page.getByRole('button', { name: 'Layers', exact: true }).click();
      await expect(page.locator('.oo-pdf-inspector')).toBeVisible();
      await page.screenshot({ path: path.join(output, `properties-${width}.png`) });
      const geometry = page.locator('.oo-pdf-layer-item.is-active .oo-pdf-geometry-section');
      if (await geometry.count()) {
        await geometry.locator('summary').click();
        await page.screenshot({ path: path.join(output, `precision-${width}.png`) });
      }
    } else {
      await page.locator('.oo-pdf-textbox').first().click();
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('menuitemcheckbox', { name: 'Layers', exact: true }).click();
      await expect(page.locator('.oo-pdf-inspector')).toBeVisible();
      await page.screenshot({ path: path.join(output, `properties-${width}.png`) });
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Export PDF', exact: true }).click();
      await download;
      await expect(page.locator('.toast').last()).toBeVisible();
      const font = page.locator('.oo-pdf-layer-item.is-active').getByLabel('Font', { exact: true });
      await font.scrollIntoViewIfNeeded();
      await font.click();
      await page.keyboard.press('Escape');
      await expect(font).toBeFocused();
      await expect.poll(() => page.evaluate(() => {
        const inspector = document.querySelector('.oo-pdf-inspector')?.getBoundingClientRect();
        const toast = document.querySelector('.toast-container')?.getBoundingClientRect();
        return !!inspector && !!toast && inspector.bottom <= toast.top;
      })).toBe(true);
      await page.screenshot({ path: path.join(output, `properties-toast-${width}.png`) });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(output);
