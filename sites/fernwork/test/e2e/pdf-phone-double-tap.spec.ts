// A double tap on a line opens it for writing, wherever it is in the window. Before: the first tap selected the line, the page
// moved to make room for the selection card and the card covered the lower lines, so the second tap missed (inventory of
// 2026-12-24 with a real PDF: upright no line opened). Real touches through CDP; the taps are 80 to 200 ms apart.
import { expect, test, type CDPSession } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { fixturePath } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

/** Two taps `pause` seconds apart by the clock of the screen: a phone stamps them so too when the page is still busy with the first. */
async function doubleTap(session: CDPSession, x: number, y: number, pause: number) {
  const start = Date.now() / 1000;
  for (const [type, at] of [['touchStart', 0], ['touchEnd', 0.05], ['touchStart', 0.05 + pause], ['touchEnd', 0.1 + pause]] as const) {
    const wait = start + at - Date.now() / 1000;
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait * 1000));
    await session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x, y }] : [], timestamp: start + at });
  }
}

for (const [name, size] of [['upright', { width: 412, height: 786 }], ['small', { width: 360, height: 526 }], ['sideways', { width: 866, height: 308 }]] as const) {
  for (const [where, share] of [['at the top', 0.04], ['in the middle', 0.5], ['just above the bar', 0.93]] as const) {
    test(`a double tap opens the line it hits: ${name}, ${where}`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await page.goto('/tools/pdf-tools#document');
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('external-arxiv-1706.03762v7.pdf'));
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      const session = await page.context().newCDPSession(page);
      // Dense text over the whole free part of the window.
      await page.locator('.oo-pdf-viewport').evaluate(node => { node.scrollTop += node.querySelector('.oo-pdf-sheet')!.getBoundingClientRect().height * 1.3; });
      await page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Edit PDF', exact: true }).tap();
      await expect(page.locator('.oo-pdf-textbox').first()).toBeAttached({ timeout: 40_000 });
      await page.waitForTimeout(1_200); // the objects of the page in view have come, nothing moves
      const target = await page.evaluate(at => {
        const top = document.querySelector('.oo-pdf-topbar')!.getBoundingClientRect().bottom + 4;
        const bottom = document.querySelector('.oo-pdf-toolbar')!.getBoundingClientRect().top - 4;
        const wanted = top + (bottom - top) * at;
        const lines = [...document.querySelectorAll<HTMLElement>('.oo-pdf-textbox')].map(node => ({ node, box: node.getBoundingClientRect() }))
          .filter(({ node, box }) => box.width > 60 && box.top >= top && box.bottom <= bottom && box.left >= 0 && box.left < innerWidth - 60 &&
            node.contains(document.elementFromPoint(box.left + 30, box.top + box.height / 2)));
        lines.sort((a, b) => Math.abs(a.box.top + a.box.height / 2 - wanted) - Math.abs(b.box.top + b.box.height / 2 - wanted));
        const { node, box } = lines[0];
        return { x: box.left + 30, y: box.top + box.height / 2, text: node.dataset.sourceText || '' };
      }, share);
      await doubleTap(session, target.x, target.y, where === 'in the middle' ? 0.08 : 0.16); // the pauses of a real double tap
      const field = page.locator('.oo-pdf-textbox textarea').first();
      await expect(field, `"${target.text}" opens`).toBeFocused({ timeout: 10_000 });
      await expect(field).toHaveValue(target.text);
      await page.screenshot({ path: info.outputPath('open.png') });
    });
  }
}

// A line tapped before the page is ready gets its press again from the editor a moment later (waiting presses): one finger, one tap.
test('a press the editor gives again selects the line and does not open it', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 786 });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('external-arxiv-1706.03762v7.pdf'));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Edit PDF', exact: true }).tap();
  const line = page.locator('.oo-pdf-textbox[data-source-text="Attention Is All You Need"]').first();
  await expect(line).toBeVisible({ timeout: 40_000 });
  // The same press once more, 60 ms after the finger's own, as the editor makes it.
  await line.evaluate(node => {
    window.addEventListener('pointerup', event => {
      if (!event.isTrusted) return;
      const at = { bubbles: true, cancelable: true, composed: true, clientX: event.clientX, clientY: event.clientY, pointerType: 'touch', isPrimary: true, pointerId: event.pointerId };
      setTimeout(() => { for (const type of ['pointerdown', 'pointerup']) node.dispatchEvent(new PointerEvent(type, at)); (window as any).__givenAgain = true; }, 60);
    }, { capture: true, once: true });
  });
  await line.tap();
  await expect.poll(() => page.evaluate(() => (window as any).__givenAgain)).toBe(true);
  await page.waitForTimeout(800);
  await expect(line).toHaveClass(/is-selected/);
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0);
});
