import { test, expect, type Page } from '@playwright/test';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

test('right-click selects the object and offers edit, clipboard, duplicate and delete', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'ux-audit-objects.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await expect(path).toBeVisible({ timeout: 30_000 });

  // Right-click on an unselected object selects it and opens the menu.
  await path.click({ button: 'right', force: true });
  const menu = page.getByRole('menu', { name: 'Object actions' });
  await expect(menu).toBeVisible();
  await expect(path).toHaveClass(/is-selected/);
  await expect(menu.getByRole('menuitem', { name: 'Edit points' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^Paste(?! style| here)/ })).toBeDisabled();

  // Escape closes the menu but keeps the selection.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(path).toHaveClass(/is-selected/);

  // Duplicate creates a native transaction.
  let before = await revision(page);
  await path.click({ button: 'right', force: true });
  await menu.getByRole('menuitem', { name: 'Duplicate' }).click();
  await committed(page, before);
  await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(2);

  // Copy enables Paste; Delete removes the selection.
  const selected = page.locator('.oo-pdf-native-object.is-selected').first();
  await selected.click({ button: 'right', force: true });
  await menu.getByRole('menuitem', { name: /^Copy(?! style)/ }).click();
  await expect(menu).toHaveCount(0);
  await page.locator('.oo-pdf-native-object.is-selected').first().click({ button: 'right', force: true });
  await expect(menu.getByRole('menuitem', { name: /^Paste(?! style| here)/ })).toBeEnabled();
  before = await revision(page);
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await committed(page, before);
  await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(1);

  // Empty canvas offers Paste, Paste here and the shortcuts.
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await page.mouse.click(sheet.x + 20, sheet.y + sheet.height - 20, { button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  await page.screenshot({ path: '.audit-tools/shots/context-menu.png' });
  await page.keyboard.press('Escape');
});

test('a touch long press leaves text to the system selection and still opens an object menu', async ({ page }) => {
  // A long press fires contextmenu; cancelling it on text killed the system's selection handles on phones.
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'ux-audit-objects.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const longPress = (selector: string) => page.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (!element) return 'missing';
    const box = element.getBoundingClientRect();
    const point = { clientX: box.left + 4, clientY: box.top + box.height / 2 };
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', ...point }));
    const event = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch', ...point });
    element.dispatchEvent(event);
    return event.defaultPrevented ? 'prevented' : 'native';
  }, selector);
  // Empty page area: the system's selection, no menu.
  expect(await longPress('.oo-pdf-sheet')).toBe('native');
  await expect(page.getByRole('menu', { name: 'Object actions' })).toHaveCount(0);
  // An object: its menu, as with a right-click.
  await selectAllObjects(page);
  expect(await longPress('.oo-pdf-native-object[data-object-type="path"]')).toBe('prevented');
  await expect(page.getByRole('menu', { name: 'Object actions' })).toBeVisible();
});
