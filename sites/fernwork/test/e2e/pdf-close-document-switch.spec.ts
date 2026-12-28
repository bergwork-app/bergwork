// The desktop app takes Ctrl+W and Ctrl+Tab in capture, before the editor's modal can stop them.
// Run its key handler against the editor's real desktop bridge. Only the file handles are substitutes:
// they write to two disposable PDFs inside this test's output folder.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { openPdfTools, rotatePage, uploadPdf } from './util';
import { settle } from './support/office-drag';

async function desktopKeys(page: Page) {
  const app = readFileSync(new URL('../../../../apps/bergwork-pdf/web/src/desktopDocuments.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('function onKey(');
  expect(start).toBeGreaterThan(0);
  const keys = stripTypeScriptTypes(app.slice(start, app.indexOf('\n}', start) + 2));
  await page.route('**/tools/js/pdf-tools-shell.js*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const mount = 'controller = bundle.mount(host, {';
    expect(source).toContain(mount);
    await route.fulfill({ response, body: source.replace(mount, `
      const desktop = {
        connect(editor) {
          const fileActionsBlocked = () => false;
          ${keys}
          window.addEventListener('keydown', onKey, true);
          return () => window.removeEventListener('keydown', onKey, true);
        },
        nativeFileOf: file => ({ path: file.name }),
        saveHandle(file) {
          return {
            name: file.path, nativeFile: file,
            async createWritable() {
              let bytes;
              return {
                async write(blob) { bytes = Array.from(new Uint8Array(await blob.arrayBuffer())); },
                close() { return window.writeTestPdf(file.path, bytes); },
              };
            },
          };
        },
      };
      window.showSaveFilePicker = async () => { throw new Error('Both PDFs already have a destination'); };
      ${mount} host: { capabilities: { shell: { version: 1, desktop } } },
    `) });
  });
}

const active = async (page: Page, name: string) => {
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText(name);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await settle(page);
};

for (const slow of [false, true]) test(slow
  ? 'switching during a slow Save PDF & close still writes and closes only the requested PDF'
  : 'switching away from Save PDF & close cancels the question and cannot write the other PDF', async ({ page }, info) => {
  test.setTimeout(120_000);
  const files = new Map<string, Buffer>();
  const writes: string[] = [];
  let releaseWrite!: () => void;
  const pendingWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  await page.exposeFunction('writeTestPdf', async (name: string, bytes: number[]) => {
    if (!files.has(name)) throw new Error('Unexpected save destination');
    writes.push(name);
    if (slow) await pendingWrite;
    writeFileSync(info.outputPath(name), Buffer.from(bytes));
  });
  await desktopKeys(page);
  await openPdfTools(page, 'document', { disableNativeSavePicker: false });
  for (const [name, width] of [['B.pdf', 420], ['A.pdf', 540]] as const) {
    const pdf = await PDFDocument.create();
    pdf.addPage([width, 600]).drawText(name, { x: 50, y: 450, size: 24 });
    files.set(name, Buffer.from(await pdf.save()));
    writeFileSync(info.outputPath(name), files.get(name)!);
    await uploadPdf(page, info.outputPath(name));
    await active(page, name);
    await rotatePage(page, 'right');
    await expect(page.locator('.oo-pdf-doc-tab.is-active .oo-pdf-unsaved')).toHaveCount(1);
    await settle(page);
  }
  await expect(page.locator('.oo-pdf-doc-tab .oo-pdf-unsaved')).toHaveCount(2);
  const question = page.getByRole('dialog', { name: 'Keep your changes?' });
  const save = question.getByRole('button', { name: 'Save PDF & close', exact: true });
  await page.keyboard.press('Control+w');
  await expect(question).toContainText('A.pdf');
  await page.keyboard.press('Control+Tab');
  await active(page, 'B.pdf');
  // On the broken build the stale button is still offered. Follow through and check the actual destination.
  if (await save.isVisible()) {
    await expect(question).toContainText('A.pdf');
    await save.click();
    await expect.poll(() => writes.length).toBe(1);
  }
  expect(writes, 'the question about A must never save B').toEqual([]);
  await expect(question).toBeHidden();
  await page.keyboard.press('Control+Tab');
  await active(page, 'A.pdf');
  await expect(question, 'returning to A must not resurrect its earlier question').toBeHidden();
  for (const [name, bytes] of files) expect(readFileSync(info.outputPath(name)).equals(bytes)).toBe(true);

  await page.keyboard.press('Control+w');
  await expect(question).toContainText('A.pdf');
  await save.click();
  if (slow) {
    try {
      await expect.poll(() => writes).toEqual(['A.pdf']);
      await page.keyboard.press('Control+Tab');
      await active(page, 'B.pdf');
      await expect(question).toBeHidden();
      await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
      for (const [name, bytes] of files) expect(readFileSync(info.outputPath(name)).equals(bytes)).toBe(true);
    } finally { releaseWrite(); }
  }
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await active(page, 'B.pdf');
  expect(writes).toEqual(['A.pdf']);
  const saved = await PDFDocument.load(readFileSync(info.outputPath('A.pdf')));
  expect(saved.getPage(0).getWidth()).toBe(540);
  expect(saved.getPage(0).getRotation().angle).toBe(90);
  expect(readFileSync(info.outputPath('B.pdf')).equals(files.get('B.pdf')!)).toBe(true);
  await expect(page.locator('.oo-pdf-doc-tab.is-active .oo-pdf-unsaved')).toHaveCount(1);
});
