import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test('a page rule that limits canvases to their parent does not cut the picture off', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountForTest(page);
  // fernwork.net's own style sheet has this rule; the canvas reaches past its pane, below the floating bars.
  await page.addStyleTag({ content: 'img, video, canvas { max-width: 100%; display: block; }' });
  await page.getByRole('button', { name: 'Create canvas' }).click();
  const widths = () => page.evaluate(() => [...document.querySelectorAll('canvas')]
    .filter((canvas) => canvas.style.position === 'absolute' && canvas.getBoundingClientRect().width > 200)
    .map((canvas) => {
      const box = canvas.getBoundingClientRect(), pane = canvas.parentElement!.getBoundingClientRect();
      return { left: box.left <= pane.left, right: box.right >= pane.right };
    }));
  await expect.poll(async () => (await widths()).length).toBeGreaterThan(0);
  expect((await widths()).every(({ left, right }) => left && right)).toBe(true);
});
