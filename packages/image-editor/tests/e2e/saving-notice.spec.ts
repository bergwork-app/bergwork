import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test('a save on a slow disk says so in the status bar until it is done', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountForTest(page, { fileTargets: true, locale: 'de' });
  await page.getByTestId('createCanvas').click();
  await page.getByTestId('addBlankLayer').click();
  await page.evaluate(() => {
    const w = window as any, { files } = w.__editorForTests.capabilities, write = files.writeFile;
    files.writeFile = async (...args: unknown[]) => { await new Promise<void>((resolve) => { w.__disk = resolve; }); return write(...args); };
  });
  await page.keyboard.press('Control+s');
  const bar = page.getByTestId('status-bar');
  await expect(bar).toContainText('Speichert …');
  await page.screenshot({ path: test.info().outputPath('speichert.png') });
  await page.evaluate(() => (window as any).__disk());
  await expect(bar).not.toContainText('Speichert …');
  expect(await page.evaluate(() => (window as any).__editorForTests.session.isModified)).toBe(false);
});
