import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test('after closing a dialog, save, save as and open work once even when WebKit targets body', async ({ page }) => {
  await mountForTest(page);
  await page.evaluate(() => {
    const w = window as any, editor = w.__editorForTests;
    editor.session.createNewProject(8, 8);
    w.__actions = [];
    editor.save = (as: boolean) => w.__actions.push(as ? 'as' : 'save');
    editor.chooseAndOpen = () => w.__actions.push('open');
    editor.alert('Notice', 'Close this dialog');
  });
  const root = page.getByTestId('compositor-editor');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(root).toBeFocused();
  await page.keyboard.press('Control+s');
  const bodyKey = (key: string, shiftKey = false) => page.evaluate(({ key, shiftKey }) => {
    (document.activeElement as HTMLElement).blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ctrlKey: true, shiftKey }));
  }, { key, shiftKey });
  await bodyKey('s', true);
  await bodyKey('o');
  await page.evaluate(() => {
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    field.remove();
  });
  expect(await page.evaluate(() => (window as any).__actions)).toEqual(['save', 'as', 'open']);
});

test('a press on the canvas brings the shortcuts back from the page around the editor and from a field', async ({ page }) => {
  await mountForTest(page);
  await page.getByTestId('createCanvas').click();
  await page.evaluate(() => {
    const button = Object.assign(document.createElement('button'), { id: 'theme', textContent: 'Theme' });
    button.style.cssText = 'position:fixed;top:0;left:50%;z-index:9999';
    document.body.append(button);
  });
  const root = page.getByTestId('compositor-editor'), pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const press = () => page.mouse.click(pane.x + pane.width / 2, pane.y + pane.height / 2);
  const tool = () => page.evaluate(() => (window as any).__editorForTests.session.tool);
  await page.locator('#theme').click();
  await expect(page.locator('#theme')).toBeFocused();
  await press();
  await expect(root).toBeFocused();
  await page.keyboard.press('b');
  await expect.poll(tool).toBe('brush');
  // A number field of the options bar: typing stays in the field until the canvas is pressed.
  const field = page.getByLabel('Size', { exact: true }).first();
  await field.click();
  await page.keyboard.press('v');
  expect(await tool()).toBe('brush');
  await press();
  await expect(root).toBeFocused();
  await page.keyboard.press('v');
  await expect.poll(tool).toBe('move');
});
