import { test, expect } from '@playwright/test';
import { openPdfTools, selectDrawerTool, uploadPdf } from './util';

// On phones, ghost buttons that carry an icon collapse to the icon. A rule that
// hit every ghost button cut text-only ones down to 36 px ("ertical",
// "rizonta" in the guides menu).
for (const width of [390, 320]) {
  test(`text-only buttons in the guides panel are not clipped at ${width}px`, width === 390 ? { tag: '@critical' } : {}, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    // Guide settings are the "Guides & rulers" panel of the tools drawer.
    await selectDrawerTool(page, 'Guides & rulers');
    const popover = page.locator('.oo-pdf-drawer .oo-pdf-placement-panel');
    await expect(popover).toBeVisible();
    const buttons = popover.locator('button');
    await expect(buttons).toHaveCount(2);
    const measured = await buttons.evaluateAll(nodes => nodes.map(node => {
      const button = node as HTMLElement;
      const box = button.getBoundingClientRect();
      return { text: button.textContent, clipped: button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1, left: box.left, right: box.right };
    }));
    for (const button of measured) {
      expect(button.clipped, `${button.text} is clipped`).toBe(false);
      expect(button.left).toBeGreaterThanOrEqual(0);
      expect(button.right).toBeLessThanOrEqual(width);
    }
    // The popover itself stays inside the screen.
    const box = (await popover.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  });
}
