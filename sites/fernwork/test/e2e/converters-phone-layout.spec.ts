import { test, expect, devices } from '@playwright/test';
import { resetAppState } from './util';

// Convert on a phone (owner feedback 2026-10-22): the content gets the room. The empty intake is one compact row
// (the whole card is the button, no second big "Choose files" button), a file is one compact row, and long
// single-line data wraps instead of running off the right edge.

const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'];
test.use(pixel);

function svgImage(width: number, height: number) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#155eef"/></svg>`);
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('every converter intake is a compact row without a redundant button', async ({ page }) => {
  for (const tab of ['image', 'video', 'audio', 'table-convert']) {
    await page.goto(`/tools/converters#${tab}`);
    const intake = page.locator(`#tab-${tab} .cv-intake`);
    await expect(intake).toBeVisible();
    const box = (await intake.boundingBox())!;
    expect(box.height, `${tab} intake height`).toBeLessThanOrEqual(96);
    await expect(intake.locator('.cv-intake__cta')).toBeHidden();
    await expect(intake.locator('.fw-intake__title')).toBeVisible();
    const formats = intake.locator('.cv-intake__formats');
    const one = await formats.evaluate((el) => el.getBoundingClientRect().height < parseFloat(getComputedStyle(el).fontSize) * 2);
    expect(one, `${tab} formats stay on one line`).toBe(true);
  }
});

test('an image file is one compact row with its actions beside the name', async ({ page }) => {
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'IMG_20261022_134501_HDR_portrait_mode_final_version_two.png', mimeType: 'image/svg+xml', buffer: svgImage(300, 200) },
    { name: 'b.png', mimeType: 'image/svg+xml', buffer: svgImage(200, 300) },
  ]);
  const rows = page.locator('#img-file-list .file-item');
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.height).toBeLessThanOrEqual(84);
    const name = (await row.locator('.fw-item__name').boundingBox())!;
    const actions = (await row.locator('.fw-item__actions').boundingBox())!;
    expect(actions.y, 'actions sit beside the name, not on a line of their own').toBeLessThan(name.y + name.height);
    expect(actions.x + actions.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // Unresized files skip the "original size" filler; a real resize is shown.
  await expect(rows.first().locator('.image-size-summary')).toBeHidden();
  await page.locator('#img-more').click();
  await page.selectOption('#img-size-mode', 'percent');
  await expect(rows.first().locator('.image-size-summary')).toBeVisible();
  await expect(rows.first().locator('.image-size-summary')).toHaveText('300×200 → 150×100');
});

test('long single-line data wraps in the input and output', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await page.fill('#dc-in', JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ id: i, name: `Row number ${i}` }))));
  await page.selectOption('#dc-to', 'json');
  await expect(page.locator('#dc-out')).not.toHaveValue('');
  for (const id of ['#dc-in', '#dc-out']) {
    const overflow = await page.locator(id).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, `${id} has no hidden text to the right`).toBeLessThanOrEqual(1);
  }
});

test('a finger swiping over the trim strip scrolls the page; only a handle trims', async ({ page }) => {
  await page.goto('/tools/converters#video');
  await page.locator('#video-dropzone-area input[type="file"]').setInputFiles('test/fixtures/media/sample-h264-aac.mp4');
  const start = page.locator('#video-handle-start');
  const end = page.locator('#video-handle-end');
  await expect(end).toHaveAttribute('aria-valuenow', /^(0\.\d+|1(\.0+)?)$/);
  await expect(start).toBeEnabled();
  const endBefore = await end.getAttribute('aria-valuenow');
  const strip = (await page.locator('#video-timeline').boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const swipe = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] });
    for (let i = 1; i <= 8; i += 1) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8, id: 1 }] });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(150);
  };
  // A tap and a swipe in the middle of the strip leave the trim alone.
  const mid = { x: strip.x + strip.width * 0.7, y: strip.y + strip.height / 2 };
  await swipe(mid, mid);
  await swipe(mid, { x: mid.x + 10, y: mid.y - 120 });
  await expect(start).toHaveAttribute('aria-valuenow', '0');
  await expect(end).toHaveAttribute('aria-valuenow', endBefore!);
  // Dragging the start handle trims.
  const handle = (await start.boundingBox())!;
  await swipe({ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, { x: strip.x + strip.width * 0.4, y: handle.y + handle.height / 2 });
  expect(Number(await start.getAttribute('aria-valuenow'))).toBeGreaterThan(0.2);
});
