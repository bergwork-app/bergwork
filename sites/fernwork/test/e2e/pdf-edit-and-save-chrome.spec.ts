import { expect, Page, test } from '@playwright/test';
import { addPdfTab, clickAndDownload, openPdfTools, openToolbarPopover, resetAppState, saveWorkspaceFromSettings, uploadPdf } from './util';

// Top bar: Pages and Document tools on the left, the open-documents menu,
// then one highlighted Save (PDF) whose menu has Save as. The editable
// workspace file is saved from the site Settings. Canvas toolbar: Edit PDF is
// one click; its chevron narrows the editable object types.

async function installSavePickerStub(page: Page) {
  await page.addInitScript(() => {
    const state = { pickers: [] as string[], writes: [] as string[], workspaceDocs: [] as string[][], nextName: '' };
    (window as any).__savePickerStub = state;
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: async (options: any) => {
        state.pickers.push(options?.suggestedName || '');
        // The user may type another name in the dialog.
        const name = state.nextName || options?.suggestedName || '';
        state.nextName = '';
        return {
          name,
          async createWritable() {
            return {
              async write(blob: Blob) {
                if (name.endsWith('.bwpdf')) state.workspaceDocs.push(JSON.parse(await blob.text()).docs.map((doc: any) => doc.name));
                state.writes.push(name);
              },
              async close() {},
              async abort() {},
            };
          },
        };
      },
    });
  });
}

const stub = (page: Page) => page.evaluate(() => (window as any).__savePickerStub as { pickers: string[]; writes: string[]; workspaceDocs: string[][] });

test.describe('PDF editor chrome', () => {
  test('Pages and Document tools open the left drawer; no separate open, close or save-as buttons', async ({ page }) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');

    const docMenu = page.locator('.oo-pdf-doc-menu-button');
    await expect(docMenu).toBeEnabled();
    await docMenu.click();
    await expect(page.locator('.oo-pdf-doc-menu-open')).toHaveText('Open PDF…');
    await docMenu.click();

    await uploadPdf(page, 'text-basic.pdf');
    const topbar = page.locator('.oo-pdf-topbar');
    for (const name of ['Functions', 'Open', 'Close document', 'Save as', 'Export', 'Save project']) {
      await expect(topbar.getByRole('button', { name, exact: true })).toHaveCount(0);
    }

    const drawer = page.locator('.oo-pdf-drawer');
    const pages = page.locator('.oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true });
    await pages.click();
    await expect(drawer).toHaveClass(/is-open/);
    await expect(page.getByRole('complementary', { name: 'Pages' })).toBeVisible();
    await expect(drawer.locator('.oo-pdf-thumb').first()).toBeVisible();
    // Reorder by dragging or with Move up / Move down; thumbnails carry no arrows.
    await expect(drawer.locator('.oo-pdf-thumb button')).toHaveCount(0);
    await expect(drawer.locator('.oo-pdf-drawer-title')).toHaveText('Pages');
    await expect(pages).toHaveAttribute('aria-pressed', 'true');

    // Split button: the arrow opens the menu, the button opens the sidebar (PDF-A21).
    const tools = topbar.getByRole('button', { name: 'Document tools', exact: true });
    await topbar.getByRole('button', { name: 'More document tools', exact: true }).click();
    const menu = page.getByRole('group', { name: 'Document tools' });
    // The same list and groups as the sidebar's rail, Pages included.
    await expect(menu.getByRole('button', { name: 'Pages', exact: true })).toHaveCount(1);
    await expect(menu.getByRole('group')).toHaveCount(4);
    await menu.getByRole('button', { name: 'Metadata', exact: true }).click();
    await expect(menu).toBeHidden();
    await expect(page.getByRole('complementary', { name: 'Document tools' })).toBeVisible();
    await expect(drawer.locator('.oo-pdf-drawer-title')).toHaveText('Metadata');
    await expect(drawer.locator('.oo-pdf-rail .oo-pdf-drawer-tool.is-active')).toContainText('Metadata');
    await expect(pages).toHaveAttribute('aria-pressed', 'false');
    await expect(tools).toHaveAttribute('aria-pressed', 'true');

    // Pages switches the open drawer back; pressing it again closes it.
    await pages.click();
    await expect(page.getByRole('complementary', { name: 'Pages' })).toBeVisible();
    await pages.click();
    await expect(drawer).not.toHaveClass(/is-open/);
  });

  test('Document tools is a split button: the button opens the sidebar, a second click closes it (PDF-A21)', async ({ page }) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    const topbar = page.locator('.oo-pdf-topbar');
    const tools = topbar.getByRole('button', { name: 'Document tools', exact: true });
    const drawer = page.locator('.oo-pdf-drawer');
    await tools.click();
    await expect(drawer).toHaveClass(/is-open/);
    await expect(drawer.locator('.oo-pdf-rail .oo-pdf-drawer-tool')).not.toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Document tools' })).toBeVisible();
    await expect(tools).toHaveAttribute('aria-pressed', 'true');
    await drawer.locator('.oo-pdf-rail .oo-pdf-drawer-tool', { hasText: /^Metadata$/ }).click();
    await expect(drawer.locator('.oo-pdf-drawer-title')).toHaveText('Metadata');
    await tools.click();
    await expect(drawer).not.toHaveClass(/is-open/);
    // Opening it again returns to the last tool.
    await tools.click();
    await expect(drawer.locator('.oo-pdf-drawer-title')).toHaveText('Metadata');
  });

  test('Edit PDF turns editing on with every object type in one click', async ({ page }) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

    const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
    const edit = toolbar.getByRole('button', { name: 'Edit PDF', exact: true });
    const pan = toolbar.getByRole('button', { name: 'Pan', exact: true });
    const types = ['Text', 'Images', 'Paths', 'Forms', 'Markup'];
    const typeStates = async () => {
      const panel = await openToolbarPopover(page, 'Select');
      const group = panel.getByRole('group', { name: 'Selectable PDF object types' });
      const states = await Promise.all(types.map(async name =>
        await group.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')));
      await toolbar.getByRole('button', { name: 'Editable objects', exact: true }).click();
      return states;
    };

    await expect(edit).toHaveAttribute('aria-pressed', 'false');
    await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.oo-pdf-tool-group-select .oo-pdf-chrome-popover')).toHaveCount(0);
    expect(await typeStates()).toEqual(['true', 'true', 'true', 'true', 'true']);
    // Text is editable straight away.
    await page.locator('.oo-pdf-textbox').first().click();
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(1);

    // The chevron narrows the types; editing stays on.
    const panel = await openToolbarPopover(page, 'Select');
    await panel.getByRole('group', { name: 'Selectable PDF object types' }).getByRole('button', { name: 'Images', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Editable objects', exact: true }).click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    expect(await typeStates()).toEqual(['true', 'false', 'true', 'true', 'true']);

    // A mode switches off when pressed again (PDF-F8), and the next start has every type again.
    await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'false');
    await expect(pan).toHaveAttribute('aria-pressed', 'true');
    await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    expect(await typeStates()).toEqual(['true', 'true', 'true', 'true', 'true']);
  });

  test('the islands keep their order: document, tools | file, history, panels', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    const labels = (selector: string) => page.locator(selector).locator('button:visible').evaluateAll(buttons =>
      buttons.map(button => button.getAttribute('aria-label')));
    expect((await labels('.oo-pdf-island.is-start')).slice(0, 2)).toEqual(['Open documents: text-basic.pdf', 'Pan']);
    expect((await labels('.oo-pdf-island.is-end')).slice(0, 5)).toEqual(['Save PDF', 'More save options', 'Undo', 'Redo', 'Print']);
    expect(await labels('.oo-pdf-toolbar [aria-label="Pages"]')).toEqual(['Pages', 'Rotate page left', 'Rotate page right']);
  });

  test('Edit PDF keeps its label on narrower windows; Insert replaces Add', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
    await expect(toolbar.getByRole('button', { name: 'Edit PDF', exact: true }).locator('.oo-pdf-chrome-button-text')).toBeVisible();
    const insert = toolbar.getByRole('button', { name: 'Insert', exact: true });
    await expect(insert).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
  });

  test('a saved PDF workspace reopens every PDF it holds', { tag: '@critical' }, async ({ page }) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await addPdfTab(page, 'form-simple.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const workspace = await clickAndDownload(page, () => saveWorkspaceFromSettings(page), 'chrome-workspace');
    expect(workspace.name).toBe('PDF workspace.bwpdf');

    await resetAppState(page);
    await openPdfTools(page, 'document');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(workspace.path);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-doc-tab .oo-pdf-doc-select')).toHaveText([/text-basic/, /form-simple/]);
  });

  test('the open-documents menu shows the name the PDF was saved under', async ({ page }) => {
    await resetAppState(page);
    await installSavePickerStub(page);
    await openPdfTools(page, 'document', { disableNativeSavePicker: false });
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await page.evaluate(() => { (window as any).__savePickerStub.nextName = 'contract-final.pdf'; });
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    await expect(page.locator('.oo-pdf-doc-menu-button')).toHaveAttribute('aria-label', 'Open documents: contract-final.pdf');
    await expect(page.locator('.oo-pdf-doc-tab .oo-pdf-doc-select')).toHaveText(['contract-final.pdf']);
    // Later saves go to that file without asking.
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(async () => (await stub(page)).writes).toEqual(['contract-final.pdf', 'contract-final.pdf']);
    expect((await stub(page)).pickers).toEqual(['text-basic.pdf']);
  });

  test('one highlighted Save for the PDF with Save as in its menu; Settings saves the workspace', { tag: '@critical' }, async ({ page }) => {
    await resetAppState(page);
    await installSavePickerStub(page);
    await openPdfTools(page, 'document', { disableNativeSavePicker: false });
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

    const save = page.getByRole('button', { name: 'Save PDF', exact: true });
    const more = page.getByRole('button', { name: 'More save options', exact: true });
    const menu = page.getByRole('group', { name: 'Save options' });
    await expect(save).toHaveText('Save');
    // Save looks like the other buttons; only the active tool is filled.
    await expect(save).not.toHaveClass(/is-primary|is-active/);
    await expect(more).not.toHaveClass(/is-primary|is-active/);
    await more.click();
    await expect(menu.getByRole('button')).toHaveText(['Save as…', 'Save as PDF/A…']);
    await more.click();

    // The first Save asks where (suggesting the original name); later saves overwrite.
    await save.click();
    await expect.poll(async () => (await stub(page)).writes.length).toBe(1);
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(async () => (await stub(page)).writes.length).toBe(2);
    // Save as always asks.
    await more.click();
    await menu.getByRole('button', { name: 'Save as…', exact: true }).click();
    await expect.poll(async () => (await stub(page)).writes.length).toBe(3);

    // The workspace holds every open PDF; it asks once, then overwrites.
    await addPdfTab(page, 'form-simple.pdf');
    await saveWorkspaceFromSettings(page);
    await expect.poll(async () => (await stub(page)).writes.length).toBe(4);
    await saveWorkspaceFromSettings(page);
    await expect.poll(async () => (await stub(page)).writes.length).toBe(5);

    const { pickers, writes, workspaceDocs } = await stub(page);
    expect(pickers).toEqual(['text-basic.pdf', 'text-basic.pdf', 'PDF workspace.bwpdf']);
    expect(writes).toEqual(['text-basic.pdf', 'text-basic.pdf', 'text-basic.pdf', 'PDF workspace.bwpdf', 'PDF workspace.bwpdf']);
    expect(workspaceDocs).toEqual([['text-basic.pdf', 'form-simple.pdf'], ['text-basic.pdf', 'form-simple.pdf']]);
  });
});
