import { test, expect } from '@playwright/test';

test.describe('Utilities — structured QR payloads', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('https://**', route => route.abort());
    await page.goto('/tools/utilities#qr-generate');
  });

  test('generates escaped Wi-Fi and vCard payloads', async ({ page }) => {
    await page.locator('#qr-type').selectOption('wifi');
    await page.locator('#qr-wifi-ssid').fill('Lab;5G');
    await page.locator('#qr-wifi-password').fill('a:b,c');
    await expect(page.locator('#qr-payload-preview')).toHaveValue('WIFI:T:WPA;S:Lab\\;5G;P:a\\:b\\,c;H:false;;');
    await expect(page.locator('#qr-status')).toContainText('Ready');

    await page.locator('#qr-type').selectOption('vcard');
    const panel = page.locator('[data-qr-panel="vcard"]');
    await panel.locator('[name="given"]').fill('Ada');
    await panel.locator('[name="family"]').fill('Lovelace');
    await panel.locator('[name="email"]').fill('ada@example.com');
    await expect(page.locator('#qr-payload-preview')).toHaveValue(/BEGIN:VCARD[\s\S]*FN:Ada Lovelace[\s\S]*END:VCARD/);
  });

  test('supports URL, email, SMS and event payloads with visible errors', async ({ page }) => {
    await page.locator('#qr-type').selectOption('url');
    await page.locator('#qr-url').fill('https://example.com/a b');
    await expect(page.locator('#qr-payload-preview')).toHaveValue('https://example.com/a%20b');

    await page.locator('#qr-type').selectOption('email');
    await page.locator('[data-qr-panel="email"] [name="email"]').fill('team@example.com');
    await page.locator('[data-qr-panel="email"] [name="subject"]').fill('Hello world');
    await expect(page.locator('#qr-payload-preview')).toHaveValue('mailto:team@example.com?subject=Hello+world');

    await page.locator('#qr-type').selectOption('sms');
    await page.locator('[data-qr-panel="sms"] [name="phone"]').fill('+49123');
    await expect(page.locator('#qr-payload-preview')).toHaveValue('sms:+49123');

    await page.locator('#qr-type').selectOption('event');
    const event = page.locator('[data-qr-panel="event"]');
    await event.locator('[name="title"]').fill('Demo');
    await event.locator('[name="start"]').fill('2026-09-20T12:00');
    await event.locator('[name="end"]').fill('2026-09-20T11:00');
    await expect(page.locator('#qr-status')).toContainText('End must be after start');
    await expect(page.locator('#qr-png')).toBeDisabled();
  });
});
