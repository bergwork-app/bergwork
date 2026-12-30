import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test.use({ viewport: { width: 1280, height: 820 } });

test('About opens the complete offline licence inventory and full licence texts', async ({ page }) => {
  await mountForTest(page);
  await page.getByTestId('menu-Help').click();
  await page.getByTestId('menu-about').click();
  const about = page.getByTestId('about-dialog');
  await expect(about).toContainText('Works offline. No account, no telemetry.');
  await expect(about).toContainText('Compositor by Wonder Assembly LLC');
  await page.getByTestId('about-licenses').click();

  const dialog = page.getByTestId('licenses-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('license-group-bundled')).toBeVisible();
  await expect(dialog.getByTestId('license-group-optional-download')).toContainText('BiRefNet_lite 1024');
  await expect(dialog.getByTestId('license-group-opt-in-host')).toContainText('system LibRaw');
  await expect(dialog.getByTestId('license-group-tauri-runtime')).toContainText('option-ext');
  const { entries } = JSON.parse(readFileSync('public/licenses.json', 'utf8')) as {
    entries: { category: string; name: string; version: string; license: string }[];
  };
  await expect(dialog.locator('tbody tr')).toHaveCount(entries.length);
  for (const category of new Set(entries.map(entry => entry.category))) {
    const rows = dialog.getByTestId(`license-group-${category}`).locator('tbody tr');
    const displayed = await rows.evaluateAll(items => items.map(row => Array.from(row.querySelectorAll('td'), cell => cell.textContent)));
    const expected = entries.filter(entry => entry.category === category).map(({ name, version, license }) => [name, version, license]);
    expect(displayed).toEqual(expected);
  }

  await dialog.getByTestId('license-search').fill('option-ext');
  await expect(dialog.locator('tbody tr')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'MPL-2.0' }).click();
  await expect(dialog.getByTestId('license-text')).toContainText('Mozilla Public License Version 2.0');
  await dialog.getByRole('button', { name: 'Back' }).click();
  await dialog.getByTestId('license-search').fill('');
  await dialog.getByTestId('own-license-text').click();
  await expect(dialog.getByTestId('license-text')).toContainText('Additional Use Grant');
  await expect(dialog.getByTestId('license-text')).toContainText('Licensed Work:        Fernwork and berg:work (berg:work Projects, berg:work');
});

test('About names the version the host reports, and none where there is none', async ({ page }) => {
  await mountForTest(page);
  const open = async () => { await page.getByTestId('menu-Help').click(); await page.getByTestId('menu-about').click(); await expect(page.getByTestId('about-dialog')).toBeVisible(); };
  await open();
  await expect(page.getByTestId('about-version')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => { (window as any).__editorForTests.legal = { version: '1.2.3', platform: 'Linux', surface: 'desktop', openUrl() {} }; });
  await open();
  await expect(page.getByTestId('about-version')).toHaveText('Version 1.2.3');
});

test('the licences view and free-tier summary are German-localized', async ({ page }) => {
  await mountForTest(page, { locale: 'de' });
  await page.getByTestId('menu-Hilfe').click();
  await page.getByTestId('menu-about').click();
  await page.getByTestId('about-licenses').click();
  const dialog = page.getByTestId('licenses-dialog');
  await expect(dialog.getByRole('heading', { name: 'Lizenzen' })).toBeVisible();
  await expect(dialog).toContainText('Organisationen mit höchstens drei Personen');
  await expect(dialog.getByTestId('license-group-opt-in-host')).toContainText('Zuschaltbare Host-Komponenten (nicht mitgeliefert)');
  await expect(dialog.getByPlaceholder('Lizenzen durchsuchen')).toBeVisible();
});
