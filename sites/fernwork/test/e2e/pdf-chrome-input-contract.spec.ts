import { test, expect, Page } from '@playwright/test';
import { openPdfTools, uploadPdf } from './util';

// Parity guard for the PDF editor inside the Fernwork One shell: the input
// contract of the canvas (wheel modes, middle-button pan, zoom range, tool
// letters, file shortcuts) must stay as it was.

const zoomLabel = (page: Page) => page.locator('.oo-pdf-zoom-control');
const zoomPercent = async (page: Page) => Number.parseInt((await zoomLabel(page).innerText()).replace('%', ''), 10);

// Documents in the editor's local workspace record (IndexedDB), the one a reload opens again.
const workspaceDocCount = (page: Page) => page.evaluate(async () => {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('oo-pdf-workbench', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const record = await new Promise<any>((resolve, reject) => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return Array.isArray(record?.docs) ? record.docs.length : 0;
  } finally { database.close(); }
});

async function openDoc(page: Page) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'bookmarked.pdf');
  await expect(zoomLabel(page)).toBeVisible();
}

test('mouse wheel mode is remembered; Zoom mode zooms at the pointer, Scroll mode scrolls', async ({ page }) => {
  await openDoc(page);
  const viewport = page.locator('.oo-pdf-viewport');
  const box = (await viewport.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // Default: the wheel scrolls.
  const before = await zoomPercent(page);
  const top0 = await viewport.evaluate(node => node.scrollTop);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(top0);
  expect(await zoomPercent(page)).toBe(before);

  await zoomLabel(page).click();
  const wheel = page.getByRole('radiogroup', { name: 'Mouse wheel' });
  await wheel.getByRole('radio', { name: 'Zoom' }).click();
  await expect(wheel.getByRole('radio', { name: 'Zoom' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(zoomLabel(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(zoomLabel(page)).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('oo-pdf-wheel-mode'))).toBe('zoom');

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -240);
  await expect.poll(() => zoomPercent(page)).toBeGreaterThan(before);

  // The reload must find the document in the local workspace record (written 350 ms after the last change, and
  // skipped while a commit is pending); otherwise the editor comes back empty and the zoom control stays disabled.
  await expect.poll(() => workspaceDocCount(page), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await zoomLabel(page).click();
  await expect(page.getByRole('radiogroup', { name: 'Mouse wheel' }).getByRole('radio', { name: 'Zoom' }))
    .toHaveAttribute('aria-checked', 'true');
});

test('zoom stays within 5 % and 6400 %', async ({ page }) => {
  await openDoc(page);
  await zoomLabel(page).click();
  const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true });
  for (let i = 0; i < 40; i += 1) await zoomOut.click();
  await expect.poll(() => zoomPercent(page)).toBe(5);
  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
  for (let i = 0; i < 70; i += 1) await zoomIn.click();
  await expect.poll(() => zoomPercent(page)).toBe(6400);
});

test('the middle button pans the page with any tool', async ({ page }) => {
  await openDoc(page);
  await zoomLabel(page).click();
  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
  for (let i = 0; i < 6; i += 1) await zoomIn.click();
  await page.keyboard.press('Escape');
  const viewport = page.locator('.oo-pdf-viewport');
  const box = (await viewport.boundingBox())!;
  const start = await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop }));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 - 120, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  const end = await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop }));
  expect(end.top - start.top).toBeGreaterThan(60);
  expect(end.left - start.left).toBeGreaterThan(30);
});

test('tool letters and file shortcuts still work', async ({ page }) => {
  await openDoc(page);
  const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
  // Tool letters wait for the live session (the editing tools are disabled while it opens).
  await expect(page.locator('.oo-pdf-tool-group-select > .oo-pdf-chrome-button').first()).toBeEnabled({ timeout: 30_000 });
  await page.locator('.oo-pdf-viewport').click({ position: { x: 20, y: 200 } });
  await page.keyboard.press('r');
  await expect(page.locator('.oo-pdf-tool-group-add > .oo-pdf-chrome-button[aria-haspopup]')).toHaveClass(/is-active/);
  await page.keyboard.press('m');
  await expect(page.locator('.oo-pdf-tool-group-markup > .oo-pdf-chrome-button[aria-haspopup]')).toHaveClass(/is-active/);
  await page.keyboard.press('h');
  await expect(toolbar.getByRole('button', { name: 'Pan', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toHaveCount(0);

  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('ControlOrMeta+o');
  expect((await chooser).isMultiple()).toBe(true);

  // Ctrl/⌘+P prints the edited PDF through a hidden frame (or page images), not the page itself.
  await page.evaluate(() => {
    (window as any).__printSeen = false;
    new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes].some(node => node instanceof HTMLIFrameElement))) {
        (window as any).__printSeen = true;
      }
    }).observe(document.body, { childList: true });
  });
  await page.keyboard.press('ControlOrMeta+p');
  await expect.poll(() => page.evaluate(() => (window as any).__printSeen)).toBe(true);
});

test('hash aliases still select their panel', async ({ page }) => {
  const aliases: Array<[string, string]> = [
    ['bookmarks', 'Bookmarks'], ['lesezeichen', 'Bookmarks'], ['outlines', 'Bookmarks'], ['page-numbers', 'Page numbers'],
    ['signature', 'Sign'], ['certificates', 'Sign'], ['certificate-signature', 'Sign'], ['rulers', 'Guides & rulers'],
    ['placement', 'Guides & rulers'], ['utilities', 'Optimize'], ['metadata', 'Metadata'],
  ];
  await openPdfTools(page, 'organize');
  for (const [alias, label] of aliases) {
    await page.evaluate(hash => { window.location.hash = hash; }, alias);
    await expect(page.locator('.oo-pdf-drawer-tool.is-active')).toContainText(label);
  }
  // #find / #search open the top bar search instead of a panel.
  await page.evaluate(() => { window.location.hash = 'search'; });
  await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toBeVisible();
});
