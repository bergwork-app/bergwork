import { test, expect, devices, type Page, type Locator } from '@playwright/test';
import { resetAppState } from './util';

// Phones (Pixel 7): the Text / Security / Utilities panes stack, and 14–18-row inputs pushed the output a whole screen
// below the button, so Format, Compare, Run, Generate… seemed to do nothing. Inputs now start small, the result of an
// action is brought into view, and the password generator shows its password first.

const { defaultBrowserType: _engine, ...pixel7 } = devices['Pixel 7'];
test.use(pixel7);
test.beforeEach(async ({ page }) => resetAppState(page));

async function inViewport(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const vh = page.viewportSize()!.height;
  // The head of the result and a first part of its content are on screen.
  return box.y >= 56 - 1 && box.y + Math.min(box.height, 100) <= vh;
}

const flows: Array<[string, (page: Page) => Promise<void>, string]> = [
  ['/tools/text-tools#json', async (page) => {
    await page.locator('#json-input').fill(JSON.stringify({ a: 1, list: Array.from({ length: 30 }, (_, i) => i) }));
    await page.locator('#json-format').tap();
  }, '#json-output'],
  ['/tools/text-tools#diff', async (page) => {
    await page.locator('#diff-a').fill(Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'));
    await page.locator('#diff-b').fill(Array.from({ length: 20 }, (_, i) => `line ${i % 7 ? i : 'x'}`).join('\n'));
    await page.locator('#diff-compare').tap();
  }, '#diff-result'],
  ['/tools/text-tools#cleanup', async (page) => {
    await page.locator('#cleanup-input').fill(Array.from({ length: 20 }, (_, i) => `item ${20 - i}`).join('\n'));
    await page.locator('#cleanup-action').selectOption('sort');
    await page.locator('#cleanup-run').tap();
  }, '#cleanup-output'],
  ['/tools/crypto#kdf', async (page) => {
    await page.locator('#hmac-message').fill('hello');
    await page.locator('#hmac-key').fill('secret');
    await page.locator('#hmac-run').tap();
  }, '#hmac-output'],
  ['/tools/crypto#jwt', async (page) => {
    await page.locator('#jwt-input').fill('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');
    await page.locator('#jwt-decode-btn').tap();
  }, '#jwt-results'],
];

for (const [url, act, result] of flows) {
  test(`${url}: the result is on screen after the action`, async ({ page }) => {
    await page.goto(url);
    await act(page);
    const target = page.locator(result);
    await expect(target).not.toBeEmpty();
    await expect.poll(() => inViewport(page, target), { timeout: 3000 }).toBe(true);
  });
}

test('stacked inputs start compact (output pane visible below an empty input)', async ({ page }) => {
  await page.goto('/tools/text-tools#json');
  const input = (await page.locator('#json-input').boundingBox())!;
  expect(input.height).toBeLessThanOrEqual(260);
  const output = (await page.locator('#json-output').boundingBox())!;
  expect(output.y).toBeLessThan(page.viewportSize()!.height);
});

test('password generator: a password is ready on arrival, above the options', async ({ page }) => {
  await page.goto('/tools/crypto#password');
  const password = page.locator('#pw-results .file-item .text-mono');
  await expect(password).toHaveText(/^.{20}$/);
  const result = (await password.boundingBox())!;
  const generate = (await page.locator('#pw-generate').boundingBox())!;
  const options = (await page.locator('#pw-preset').boundingBox())!;
  expect(result.y).toBeLessThan(generate.y);
  expect(generate.y).toBeLessThan(options.y);
  expect(generate.y + generate.height).toBeLessThanOrEqual(page.viewportSize()!.height);
});
