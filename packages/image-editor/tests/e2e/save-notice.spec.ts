import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test.use({ viewport: { width: 390, height: 760 } });

test('a project that will not open whole is saved, and a quiet line names the layer once', async ({ page }) => {
  await mountForTest(page, { locale: 'de' });
  await page.evaluate(() => {
    const { session } = (window as any).__editorForTests;
    session.createNewProject(60, 40, 'Plakat');
    // Nothing in the program makes this; it stands for whatever the reader does not accept.
    session.replaceDocument({ ...session.document, psdColorMode: 3, layers: [{ ...session.document.layers[0], name: 'Verlauf 2', opacity: 2 }] });
    session.history.markUnsaved();
  });
  const save = () => page.evaluate(() => (window as any).__editorForTests.save());
  await save();
  const notice = page.getByTestId('save-notice');
  await expect(notice).toHaveText('Gesichert. Beim nächsten Öffnen können Teile fehlen: „Verlauf 2“. Heb die Photoshop-Datei auf.');
  const box = (await notice.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorForTests.session.isModified)).toBe(false);
  await expect(notice).toHaveCount(0, { timeout: 20_000 });
  await save();
  await page.waitForTimeout(500);
  await expect(notice).toHaveCount(0);
});

test('Save explains a blocked shortcut and works again when the operation finishes', async ({ page }) => {
  await mountForTest(page);
  await page.evaluate(() => {
    const { session } = (window as any).__editorForTests;
    session.createNewProject(60, 40);
    session.isProjectBusy = true;
    session.notify('ui');
  });
  await page.keyboard.press('Control+s');
  await expect(page.getByRole('alertdialog')).toContainText('Finish the current operation before saving.');
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await page.evaluate(() => {
    const { session } = (window as any).__editorForTests;
    session.isProjectBusy = false;
    session.notify('ui');
  });
  await page.keyboard.press('Control+Shift+s');
  await expect.poll(() => page.evaluate(() => (window as any).__saved.length)).toBe(1);
});
