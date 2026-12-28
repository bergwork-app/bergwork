import { test, expect } from '@playwright/test';

test('replacing a SQLite file clears results and exports from the previous database', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeDatabase {
      label: string;
      closed = false;

      constructor(bytes: Uint8Array) {
        this.label = new TextDecoder().decode(bytes);
      }

      exec(query: string) {
        if (query === 'BAD QUERY') throw new Error('synthetic query failure');
        if (query.includes('sqlite_master')) {
          return [{ columns: ['name'], values: [[this.label]] }];
        }
        if (query.startsWith('PRAGMA table_info')) {
          return [{ columns: ['cid'], values: [[0]] }];
        }
        if (query.startsWith('SELECT *')) {
          return [{ columns: ['value'], values: [[`${this.label} result`]] }];
        }
        return [];
      }

      close() {
        this.closed = true;
      }
    }
    (window as any).SQL = { Database: FakeDatabase };
  });

  await page.goto('/tools/viewers#database');
  await page.locator('#dbv-drop input[type="file"]').setInputFiles({
    name: 'first.sqlite',
    mimeType: 'application/vnd.sqlite3',
    buffer: Buffer.from('first_table'),
  });
  await expect(page.locator('#dbv-shell')).toBeVisible();
  await page.locator('.dbv-table-row').click();
  await expect(page.locator('#dbv-result')).toContainText('first_table result');
  await expect(page.locator('#dbv-export')).toBeEnabled();

  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#dbv-add-file').click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'second.sqlite',
    mimeType: 'application/vnd.sqlite3',
    buffer: Buffer.from('second_table'),
  });

  await expect(page.locator('#dbv-file')).toHaveText('second.sqlite');
  await expect(page.locator('.dbv-table-row')).toContainText('second_table');
  // The new database opens on its first table: nothing of the previous result or query is left.
  await expect(page.locator('#dbv-query')).toHaveValue(/second_table/);
  await expect(page.locator('#dbv-result')).toContainText('second_table result');
  await expect(page.locator('#dbv-result')).not.toContainText('first_table');
});

test('opening a database shows its first table instead of an empty result', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeDatabase {
      exec(query: string) {
        if (query.includes('sqlite_master')) return [{ columns: ['name'], values: [['alpha'], ['beta']] }];
        if (query.startsWith('PRAGMA table_info')) return [{ columns: ['cid'], values: [[0]] }];
        if (query.startsWith('SELECT *')) return [{ columns: ['value'], values: [[query.includes('alpha') ? 'alpha row' : 'beta row']] }];
        return [];
      }
      close() {}
    }
    (window as any).SQL = { Database: FakeDatabase };
  });
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/tools/viewers#database');
  await page.locator('#dbv-drop input[type="file"]').setInputFiles({ name: 'shop.sqlite', mimeType: 'application/vnd.sqlite3', buffer: Buffer.from('db') });
  await expect(page.locator('#dbv-result')).toContainText('alpha row');
  await expect(page.locator('.dbv-table-row.is-active')).toContainText('alpha');
  await expect(page.locator('#dbv-export')).toBeEnabled();
  // The export is named after the table (it was always "result.csv").
  await page.locator('#dbv-export').click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /CSV/ }).click();
  expect((await download).suggestedFilename()).toBe('alpha.csv');
});

test('a failed query replaces the previous row count with an error state', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeDatabase {
      exec(query: string) {
        if (query === 'BAD QUERY') throw new Error('synthetic query failure');
        if (query.includes('sqlite_master')) return [{ columns: ['name'], values: [['items']] }];
        if (query.startsWith('PRAGMA table_info')) return [{ columns: ['cid'], values: [[0]] }];
        if (query.startsWith('SELECT *')) return [{ columns: ['value'], values: [['valid result']] }];
        return [];
      }
      close() {}
    }
    (window as any).SQL = { Database: FakeDatabase };
  });
  await page.goto('/tools/viewers#database');
  await page.locator('#dbv-drop input[type="file"]').setInputFiles({
    name: 'items.sqlite',
    mimeType: 'application/vnd.sqlite3',
    buffer: Buffer.from('database'),
  });
  await page.locator('.dbv-table-row').click();
  await expect(page.locator('#dbv-status')).toContainText('1 row');

  await page.locator('#dbv-query').fill('BAD QUERY');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#dbv-result')).toContainText('synthetic query failure');
  await expect(page.locator('#dbv-status')).toHaveText('Query failed');
  await expect(page.locator('#dbv-export')).toBeDisabled();
});
