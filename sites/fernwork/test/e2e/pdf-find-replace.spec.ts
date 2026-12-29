import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { PDFArray, PDFDocument, PDFHexString, PDFName, PDFRawStream, StandardFonts, degrees, rgb } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { at, drag, saved, settle, writeBox } from './support/text-box';
import { clickAndDownload, openLayers, selectAllObjects, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => {
  (window as any).__fernworkPdfDebug = true;
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
}));

async function example(page: Page, info: TestInfo, lines: string[], field = false) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const [i, line] of lines.entries()) {
    const sheet = pdf.addPage([420, 400]);
    sheet.drawText('Team meeting', { font, size: 23, x: 38, y: 336 });
    sheet.drawText(line, { font, size: 15, x: 38, y: 277, color: rgb(0.1, 0.3, 0.65) });
    sheet.drawText('12:30', { size: 15, x: 312, y: 277 });
    if (field && !i) {
      const input = pdf.getForm().createTextField('Location');
      input.setText('Atrium');
      input.addToPage(sheet, { x: 38, y: 124, width: 200, height: 24 });
    }
  }
  const path = info.outputPath('agenda.pdf');
  writeFileSync(path, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, path);
}
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Find and replace' });
const status = (page: Page) => dialog(page).getByRole('status');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
async function find(page: Page, query: string, replacement: string) {
  await page.keyboard.press('Control+h');
  await dialog(page).getByLabel('Find', { exact: true }).fill(query);
  await dialog(page).getByLabel('Replace with').fill(replacement);
}
async function text(page: Page, index = 0) {
  return page.evaluate(async pageIndex => {
    const inspection = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex });
    return inspection.objects.filter((item: any) => !item.nested).map((item: any) => item.text).join(' ');
  }, index);
}

test('a single Undo restores all pages, Redo and a fresh open read only the replacements', async ({ page }, info) => {
  await example(page, info, ['Atrium · lunch', 'Atrium · reception']);
  await page.keyboard.press('Control+f');
  await page.getByRole('searchbox', { name: 'Find in PDF' }).fill('Atrium');
  await page.getByRole('search').getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(dialog(page).getByLabel('Find', { exact: true })).toHaveValue('Atrium');
  await dialog(page).getByLabel('Replace with').fill('Studio');
  await expect(status(page)).toContainText('1 of 2');
  await page.screenshot({ path: info.outputPath('window.png') });
  await button(page, 'Find next').click();
  await expect(status(page)).toContainText('Page 2');
  await expect(page.locator('.oo-pdf-search-hit.is-active')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('match.png') });
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('2 replaced.');
  await page.screenshot({ path: info.outputPath('result.png') });
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('.oo-pdf-viewport')).toBeFocused();
  await page.keyboard.press('Control+z');
  for (const index of [0, 1]) await expect.poll(() => text(page, index)).toContain('Atrium');
  await page.keyboard.press('Control+y');
  for (const index of [0, 1]) await expect.poll(() => text(page, index)).toContain('Studio');
  await waitIdle(page);
  const output = await saved(page, info, 'changed');
  expect(output.text).not.toContain('Atrium');
  expect(output.text.match(/Studio/g)).toHaveLength(2);
  const bytes = execFileSync('qpdf', ['--preserve-unreferenced', '--qdf', '--object-streams=disable', output.file, '-']).toString('latin1');
  expect(bytes).not.toMatch(/Atrium|41747269756d|00410074007200690075006d/iu);
  await openPdf(page, output.file);
  await expect.poll(() => text(page, 1)).toContain('Studio');
});

test('one at a time, whole words, case and no second visit to the inserted word', async ({ page }, info) => {
  await example(page, info, ['Haus Haus haus Haustür']);
  await find(page, 'Haus', 'Hausboot');
  await dialog(page).getByLabel('Match case').check();
  await dialog(page).getByLabel('Whole words only').check();
  await expect(status(page)).toContainText('1 of 2');
  await dialog(page).getByLabel('Whole words only').press('Enter');
  await expect(status(page)).toContainText('1 of 2');
  await button(page, 'Replace').click();
  await expect.poll(() => text(page)).toContain('Hausboot Haus haus Haustür');
  await button(page, 'Replace').click();
  await expect.poll(() => text(page)).toContain('Hausboot Hausboot haus Haustür');
});

test('a new text box and a form value appear once each, only the box changes', async ({ page }, info) => {
  await example(page, info, ['Review'], true);
  await writeBox(page, 'Atrium');
  await find(page, 'Atrium', 'Hall');
  await expect(status(page)).toContainText('1 of 2');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('1 replaced, 1 not replaced.');
  await expect(dialog(page).getByRole('list')).toContainText('Forms');
  await expect.poll(() => text(page)).toContain('Hall');
});

async function checkpoint(page: Page) {
  return page.evaluate(async () => {
    const { bytes } = await (window as any).__fernworkPdfDebugRuntime.engine.checkpoint({ keepDetached: true });
    return Array.from(new Uint8Array(bytes));
  });
}

test('rejection in the middle leaves the second page untouched and one Undo restores all content', async ({ page }, info) => {
  await example(page, info, ['Atrium first', 'Atrium middle', 'Atrium last']);
  await find(page, 'Atrium', 'Hall');
  await expect(status(page)).toContainText('1 of 3');
  const before = await checkpoint(page);
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request: any, transfer: any) {
      if (request.payload?.commands?.some((command: any) => command.type === 'text.replace' && command.payload.pageIndex === 1)) {
        throw new Error('Rejected middle line.');
      }
      return send.call(this, request, transfer);
    };
  });
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('2 replaced, 1 not replaced.');
  await expect(dialog(page).getByRole('list')).toContainText('Rejected middle line.');
  for (const [index, word] of ['Hall first', 'Atrium middle', 'Hall last'].entries()) expect(await text(page, index)).toContain(word);
  await button(page, 'Close replace').click();
  await page.keyboard.press('Control+z');
  await expect.poll(() => text(page)).toContain('Atrium');
  await waitIdle(page);
  const after = await checkpoint(page);
  // The initial checkpoint uses pdf-lib object streams, a restored one uses PDFium's object table.
  // Compare every page's actual content bytes (even before decompression) and its resource bindings.
  const contents = async (bytes: number[]) => {
    const pdf = await PDFDocument.load(Uint8Array.from(bytes), { updateMetadata: false });
    return pdf.getPages().map(sheet => {
      const row = sheet.node.Contents();
      const streams = row instanceof PDFArray ? row.asArray().map(ref => pdf.context.lookup(ref)) : [row];
      const fonts = sheet.node.Resources()!.lookup(PDFName.of('Font'));
      return { bounds: sheet.getMediaBox(), fonts: fonts!.toString().split('\n').sort(), streams: streams.map(stream => {
        if (!(stream instanceof PDFRawStream)) throw new Error('Missing page content');
        return Buffer.from(stream.getContents());
      }) };
    });
  };
  expect(await contents(after)).toEqual(await contents(before));
});

test('deleting a word joins no spaces and deletes a wholly empty object', async ({ page }, info) => {
  await example(page, info, ['West Atrium 12', 'Atrium']);
  await find(page, 'Atrium', '');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('2 replaced.');
  expect(await text(page)).toContain('West 12');
  expect(await text(page, 1)).toBe('Team meeting 12:30');
});

test('a wider line cannot cover an amount on its right, the remaining match stays selectable', async ({ page }, info) => {
  await example(page, info, ['Atrium reception meeting area', 'Atrium']);
  const before = await text(page);
  const amount = () => page.evaluate(async () => {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 1 });
    return objects.find((object: any) => object.text?.includes('12:30')).matrix;
  });
  const position = await amount();
  await find(page, 'Atrium', 'Convention centre');
  await expect(status(page)).toContainText('1 of 2');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('1 replaced, 1 not replaced.');
  const rest = dialog(page).getByRole('list');
  await expect(rest).toContainText('does not fit');
  await settle(page);
  await page.screenshot({ path: info.outputPath('skipped.png') });
  await rest.getByRole('button').click();
  expect(await text(page)).toEqual(before);
  expect(await text(page, 1)).toMatch(/Convention centre\s+12:30/u);
  expect(await amount()).toEqual(position);
});

test('shape, comment and text box remain editable after saving, old contents and appearances are gone', async ({ page }, info) => {
  await example(page, info, ['Review']);
  await writeBox(page, 'Atrium');
  await selectPdfTool(page, 'Rect');
  await drag(page, await at(page, 48, 212), 184, 70);
  await settle(page);
  await page.mouse.dblclick(...await at(page, 140, 247));
  await page.getByRole('textbox', { name: 'Text in the shape' }).fill('Atrium');
  await page.keyboard.press('Escape');
  await settle(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(...await at(page, 310, 184));
  const field = page.locator('.oo-pdf-comment-popover textarea').first();
  await field.fill('Meet in Atrium');
  await field.blur();
  await settle(page);
  await find(page, 'Atrium', 'Foyer');
  await expect(status(page)).toContainText('1 of 3');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('3 replaced.');
  await button(page, 'Close replace').click();
  await expect(dialog(page)).toHaveCount(0);
  const output = await saved(page, info, 'annotations');
  const bytes = execFileSync('qpdf', ['--preserve-unreferenced', '--qdf', '--object-streams=disable', output.file, '-']).toString('latin1');
  expect(bytes).not.toMatch(/Atrium|41747269756d|00410074007200690075006d/iu);
  await openPdf(page, output.file);
  await find(page, 'Foyer', 'Loft');
  await expect(status(page)).toContainText('1 of 3');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('3 replaced.');
  await button(page, 'Close replace').click();
  const again = await saved(page, info, 'annotations-again');
  const qdf = execFileSync('qpdf', ['--preserve-unreferenced', '--qdf', '--object-streams=disable', again.file, '-']).toString('latin1');
  expect(qdf).not.toMatch(/Atrium|41747269756d|00410074007200690075006d|Foyer|466f796572|0046006f007900650072/iu);
});

test('Cancel while the private worker is writing discards all pages', async ({ page }, info) => {
  await example(page, info, Array(36).fill('Atrium'));
  await find(page, 'Atrium', 'Hall');
  await expect(status(page)).toContainText('1 of 36', { timeout: 20_000 });
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request: any, transfer: any) {
      if (request.payload?.commands?.[0]?.type === 'text.replace' && request.payload.commands.length === 4) {
        (window as any).secondBatch = true;
        setTimeout(() => send.call(this, request, transfer), 1200);
        return;
      }
      return send.call(this, request, transfer);
    };
  });
  await button(page, 'Replace all').click();
  await page.waitForFunction(() => (window as any).secondBatch);
  await button(page, 'Cancel').click();
  await expect(status(page)).toContainText('Cancelled. Nothing changed.');
  for (const index of [0, 31, 32, 35]) expect(await text(page, index)).toContain('Atrium');
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
});

test('a subset missing letters uses a substitute, keeps the line size and writes readable characters', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 400]).drawText('Atrium', { x: 46, y: 272, size: 15, font: await pdf.embedFont(StandardFonts.Helvetica) });
  writeFileSync(info.outputPath('plain.pdf'), await pdf.save());
  // Cairo embeds a real subset containing only the six letters on this page.
  const source = info.outputPath('subset.pdf');
  execFileSync('pdftocairo', ['-pdf', info.outputPath('plain.pdf'), source]);
  await gotoEditor(page);
  await openPdf(page, source);
  await find(page, 'Atrium', 'Büro');
  await expect(status(page)).toContainText('1 of 1');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('1 replaced.', { timeout: 15_000 });
  await expect(status(page)).toContainText('Substitute font');
  const printed = await page.evaluate(async () => {
    const { textLines } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 });
    return textLines.map(({ pageBounds, text }: any) => ({ height: pageBounds.top - pageBounds.bottom, text }));
  });
  expect(printed.map((line: any) => line.text).join('')).toContain('Büro');
  expect(printed[0].height).toBeGreaterThan(7);
  expect(printed[0].height).toBeLessThan(22);
  await button(page, 'Close replace').click();
  const output = await saved(page, info, 'substitute');
  expect(output.text).toContain('Büro');
  expect(output.text).not.toContain('Atrium');
});

test('a locked layer stays locked and the result points to it', async ({ page }, info) => {
  await example(page, info, ['Atrium first', 'Atrium second']);
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text*="Atrium"]').first().click();
  await openLayers(page, 'Properties');
  await page.locator('.oo-pdf-layer-item.is-active').getByRole('button', { name: 'Lock layer' }).first().click();
  await find(page, 'Atrium', 'Hall');
  await expect(status(page)).toContainText('locked');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('1 replaced, 1 not replaced.');
  await expect(dialog(page).getByRole('list')).toContainText('locked');
  expect(await text(page)).toContain('Atrium first');
  expect(await text(page, 1)).toContain('Hall second');
});

for (const kind of ['Signed', 'Scan']) {
  test(kind + ' PDF explains why the search cannot change the document', async ({ page }, info) => {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([420, 400]);
    if (kind === 'Scan') {
      const png = await pdf.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
      sheet.drawImage(png, { width: 420, height: 400 });
    } else sheet.drawText('Atrium', { x: 30, y: 200 });
    if (kind === 'Signed') {
      const signature = pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 40, 100, 8], Contents: 'Synthetic' }));
      pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: signature }));
    }
    const source = info.outputPath('source.pdf');
    writeFileSync(source, await pdf.save());
    await gotoEditor(page);
    await openPdf(page, source);
    await find(page, 'Atrium', 'Hall');
    await expect(status(page)).toContainText(kind === 'Scan' ? 'images only' : kind + ' PDF');
    await expect(button(page, 'Replace all')).toBeDisabled();
    if (kind !== 'Scan') expect(await text(page)).toContain('Atrium');
  });
}

for (const password of ['', 'test123']) {
  test('an unlocked ' + (password ? 'password' : 'permissions') + ' PDF keeps its normal warning and Save flow', async ({ page }, info) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([420, 400]).drawText('Atrium', { x: 30, y: 200 });
    const source = info.outputPath('source.pdf'), protectedFile = info.outputPath('protected.pdf');
    writeFileSync(source, await pdf.save());
    execFileSync('qpdf', ['--encrypt', password, 'owner', '256', '--modify=none', '--', source, protectedFile]);
    await gotoEditor(page);
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(protectedFile);
    if (password) {
      const prompt = page.getByRole('dialog', { name: 'Password required' });
      await prompt.getByLabel('Password').fill(password);
      await prompt.getByRole('button', { name: 'Open PDF' }).click();
    }
    const notice = page.getByRole('status', { name: 'PDF protection removed' });
    await expect(notice).toContainText(password ? 'Saved copies have no password' : 'Save writes it without these restrictions');
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await find(page, 'Atrium', 'Foyer');
    await button(page, 'Replace all').click();
    await expect(status(page)).toHaveText('1 replaced.');
    await button(page, 'Close replace').click();
    const out = await clickAndDownload(page, async () => {
      await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
      if (password) {
        const choice = page.getByRole('dialog', { name: 'Save protected PDF' });
        await choice.getByRole('button', { name: 'Save without password' }).click();
      }
    }, 'unlocked');
    const file = info.outputPath('unlocked.pdf');
    writeFileSync(file, out.bytes);
    expect(execFileSync('qpdf', ['--show-encryption', file]).toString()).toContain('File is not encrypted');
    expect(execFileSync('pdftotext', [file, '-']).toString().trim()).toBe('Foyer');
    await openPdf(page, file);
    expect(await text(page)).toContain('Foyer');
  });
}

test('repeated single replacements do not find inserted text, keyboard navigation and reusing the dialog', async ({ page }, info) => {
  await example(page, info, ['Haus Haus']);
  await find(page, 'Haus', 'Hausboot');
  await expect(status(page)).toContainText('1 of 2');
  await expect(page.locator('.oo-pdf-search-hit')).toHaveCount(2);
  await expect(page.locator('.oo-pdf-search-hit.is-active')).toHaveCount(1);
  const input = dialog(page).getByLabel('Find', { exact: true });
  await input.press('Enter');
  await expect(status(page)).toContainText('2 of 2');
  await input.press('Shift+Enter');
  await expect(status(page)).toContainText('1 of 2');
  await button(page, 'Replace').click();
  await expect.poll(() => text(page)).toContain('Hausboot Haus ');
  await button(page, 'Replace').click();
  await expect.poll(() => text(page)).toContain('Hausboot Hausboot');
  await expect(button(page, 'Replace')).toBeDisabled();
  await input.fill('Team');
  await expect(button(page, 'Replace all')).toBeEnabled();
  await button(page, 'Replace all').click();
  await expect(status(page)).toHaveText('1 replaced.');
  await input.fill('meeting');
  await expect(button(page, 'Replace all')).toBeEnabled();
  await input.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('.oo-pdf-viewport')).toBeFocused();
});

test('the movable dialog avoids the toolbar and the current match, and docks on a narrow screen', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  await example(page, info, ['Atrium', 'Atrium']);
  await find(page, 'Atrium', 'Hall');
  await expect(status(page)).toContainText('1 of 2');
  await page.screenshot({ path: info.outputPath('fernwork-dark.png') });
  const bar = (await page.locator('.oo-pdf-topbar').first().boundingBox())!;
  const box = (await dialog(page).boundingBox())!;
  expect(box.y).toBeGreaterThan(bar.y + bar.height);
  const second = (await page.locator('.oo-pdf-search-hit').nth(1).boundingBox())!;
  await drag(page, [box.x + 54, box.y + 22], second.x - box.x - 60, second.y - box.y - 150);
  await expect.poll(async () => (await dialog(page).boundingBox())!.x).toBeLessThan(box.x - 100);
  await button(page, 'Find next').click();
  await expect.poll(async () => {
    const rect = (await dialog(page).boundingBox())!;
    return rect.y + rect.height < second.y || rect.y > second.y + second.height ||
      rect.x > second.x + second.width || rect.x + rect.width < second.x;
  }).toBe(true);
  await page.setViewportSize({ width: 320, height: 812 });
  await expect.poll(async () => {
    const rect = (await dialog(page).boundingBox())!;
    return Math.round(rect.y + rect.height);
  }).toBe(812);
  await expect.poll(async () => {
    const current = (await page.locator('.oo-pdf-search-hit.is-active').boundingBox())!;
    return current.x >= 0 && current.x + current.width <= 320 && current.y + current.height <= (await dialog(page).boundingBox())!.y;
  }).toBe(true);
  await expect(button(page, 'Replace all')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('narrow.png') });
});

// Use the app's own loader, editor bundle and styles. The test supplies the window in place of native file services.
test('berg:work PDF with its light and dark appearance', async ({ page }, info) => {
  const app = path.resolve('../../apps/bergwork-pdf/web/src');
  const loader = stripTypeScriptTypes(readFileSync(path.join(app, 'editor.ts'), 'utf8'));
  const css = (file: string): string => readFileSync(file, 'utf8').replace(/@import\s+(?:url\()?['"](\.[^'"]+)['"]\)?[^;]*;/gu,
    (_, next) => css(path.resolve(path.dirname(file), next))).replace(/url\([^)]*\)/gu, 'none');
  const ui = path.resolve('../../packages/ui-bergwork');
  const files = [ui + '/src/css/index.css', ui + '/schliff/look.css', ui + '/schliff/tinte.css', path.join(app, 'bergwork-pdf.css')];
  // main.tsx loads OpenMoji too. Its relative SVGs must resolve against the original stylesheet.
  const emoji = readFileSync(ui + '/emoji/openmoji.css', 'utf8').replace(/url\('([^']+)'\)/gu, (_, icon) =>
    'url(data:image/svg+xml;base64,' + readFileSync(path.resolve(ui, 'emoji', icon)).toString('base64') + ')');
  await page.route('**/editor-test.js', route => route.fulfill({ contentType: 'text/javascript', body:
    loader + `
      await mountEditor(document.getElementById('pdf-workbench-root'), {
        language: () => 'en', onLanguageChange: () => () => {},
        setTitle(title) { document.querySelector('.bw-titlebar-name').textContent = title; },
      });` }));
  await page.route(/\/tools\/pdf-tools(?:\?.*)?$/u, route => route.fulfill({ contentType: 'text/html', body:
    `<!doctype html><html data-look="schliff" data-theme="light" class="hc-theme-light"><head><base href="/">
      <style>html,body,#root { margin:0;width:100%;height:100%;overflow:hidden }
       ${files.map(css).join('\n')}
       ${emoji}</style></head>
      <body class="oo-pdf-workbench-route"><div id="root"><div class="bw-window">
        <header class="bw-titlebar"><div class="bw-titlebar-brand"><span class="bw-wordmark">berg:work</span><span class="bw-titlebar-product">PDF</span></div>
        <div class="bw-titlebar-document"><span class="bw-titlebar-name"></span></div></header>
        <div id="pdf-workbench-root" class="bw-stage"></div></div></div><script type="module" src="/editor-test.js"></script></body></html>` }));
  await example(page, info, ['Atrium · lunch', 'Atrium · reception']);
  await page.screenshot({ path: info.outputPath('bergwork-before.png') });
  await find(page, 'Atrium', 'Studio');
  await expect(status(page)).toContainText('1 of 2');
  await expect(page.locator('.bw-titlebar-name')).toContainText('agenda');
  const colors = new Set();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      const html = document.documentElement;
      html.dataset.look = 'schliff';
      html.dataset.theme = theme;
      html.classList.remove('hc-theme-light', 'hc-theme-dark');
      html.classList.add('hc-theme-' + theme);
    }, theme);
    await settle(page);
    colors.add(await dialog(page).locator('.oo-ui-dialog-surface').evaluate(node => getComputedStyle(node).backgroundColor));
    await page.screenshot({ path: info.outputPath('bergwork-' + theme + '.png') });
  }
  expect(colors.size).toBe(2);
  await button(page, 'Replace all').click();
  await expect(status(page)).toHaveText('2 replaced.');
});

test('a folded match changes only the original characters of a comment, including after saving', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([420, 400]);
  const prefix = 'Bu\u0308ro  —  ', suffix = '  ﬃ  A\u0308';
  const original = prefix + 'oﬃce\u00a0Bu\u0308ro\u00adhaus' + suffix;
  const note = pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 160, 124, 184],
    Contents: PDFHexString.fromText(original), Name: 'Note', F: 4 });
  sheet.node.addAnnot(pdf.context.register(note));
  const source = info.outputPath('note.pdf');
  writeFileSync(source, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, source);
  await find(page, 'office Bürohaus', 'Raum');
  await expect(status(page)).toContainText('1 of 1');
  await button(page, 'Replace all').click();
  await expect(status(page)).toHaveText('1 replaced.');
  await button(page, 'Close replace').click();
  const output = await saved(page, info, 'note-changed');
  const changed = await PDFDocument.load(readFileSync(output.file));
  const annotations = changed.getPages()[0].node.Annots()!;
  const entry = changed.context.lookup(annotations.get(0)) as any;
  expect(entry.lookup(PDFName.of('Contents')).decodeText()).toBe(prefix + 'Raum' + suffix);
});

// Live check 2026-12-27: searched before the file's comments were read, the comment stayed in the list as one that cannot be changed.
test('a comment is replaced when the search was typed while the file was still opening', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([420, 400]);
  sheet.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 160, 124, 184],
    Contents: PDFHexString.fromText('Atrium at noon'), Name: 'Note', F: 4 })));
  const source = info.outputPath('early.pdf');
  writeFileSync(source, await pdf.save());
  // The worker is asked for the file's comments three seconds late, so that the search surely comes first.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...given: any[]) {
      const go = () => (post as any).apply(this, given);
      if (given[0]?.type === 'extractAnnotations') setTimeout(go, 3_000); else go();
    } as any;
  });
  await gotoEditor(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(source);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
  await find(page, 'Atrium', 'Raum');
  await expect(status(page)).toContainText('1 of 1', { timeout: 30_000 });
  await button(page, 'Replace all').click();
  await expect(status(page)).toHaveText('1 replaced.', { timeout: 30_000 });
});

test('a word split between lines is reported without changing either piece', async ({ page }, info) => {
  await example(page, info, ['Meeting-\nroom']);
  await find(page, 'Meetingroom', 'Atrium');
  await expect(status(page)).toContainText('separate pieces');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('0 replaced, 1 not replaced.');
  await expect(dialog(page).getByRole('list')).toContainText('separate pieces');
  expect(await text(page)).toContain('Meeting- room');
});

test('replacing one styled word keeps bold and underline and leaves the next word plain', async ({ page }, info) => {
  await example(page, info, ['Review']);
  await writeBox(page, 'Atrium today');
  await selectPdfTool(page, 'Select');
  const box = (await page.locator('.oo-pdf-sheet .oo-pdf-object.type-text').first().boundingBox())!;
  const selectWord = () => page.mouse.dblclick(box.x + 12, box.y + box.height / 2, { delay: 25 });
  await selectWord();
  await expect(page.locator('textarea:focus')).toHaveValue('Atrium today');
  await selectWord();
  await expect.poll(() => page.evaluate(() => {
    const field = document.activeElement as HTMLTextAreaElement;
    return field.value.slice(field.selectionStart, field.selectionEnd).trim();
  })).toBe('Atrium');
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.keyboard.press('Control+u');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  const styles = () => page.evaluate(async () => {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 });
    const rich = objects.find((object: any) => object.richTextDocument?.text?.endsWith('today'))?.richTextDocument;
    return rich?.runs.map(({ style }: any) => ({ weight: style.weight, underline: style.decoration?.underline,
      size: style.fontSize, family: style.family, color: style.color }));
  });
  const before = await styles();
  expect(before[0]).toMatchObject({ weight: '700', underline: true });
  expect(before.at(-1)).toMatchObject({ weight: '400', underline: false });
  await find(page, 'Atrium', 'Hall');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('1 replaced.');
  expect(await styles()).toEqual(before);
  await button(page, 'Close replace').click();
  const output = await saved(page, info, 'styled');
  expect(output.text).toContain('Hall today');
  await openPdf(page, output.file);
  expect(await styles()).toEqual(before);
});

test('equal-looking table columns on turned pages keep their amounts in place', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const turn of [0, 90, 180, 270]) {
    const sheet = pdf.addPage([420, 400]);
    sheet.setRotation(degrees(turn));
    sheet.drawText('Room', { font, x: 42, y: 272, size: 15 });
    sheet.drawText('103.75', { font, x: 145, y: 272, size: 15 });
  }
  writeFileSync(info.outputPath('amounts.pdf'), await pdf.save());
  await gotoEditor(page);
  await openPdf(page, info.outputPath('amounts.pdf'));
  const columns = () => page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime.engine;
    return Promise.all([0, 1, 2, 3].map(async pageIndex => {
      const row = await engine.inspectPage({ pageIndex });
      return row.objects.map(({ text, matrix, fontSize }: any) => ({ text, matrix, fontSize }));
    }));
  });
  const before = await columns();
  await page.setViewportSize({ width: 1200, height: 510 });
  await find(page, 'Room', 'Conference room in the north wing');
  await expect(status(page)).toContainText('1 of 4');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('0 replaced, 4 not replaced.');
  await expect(dialog(page).getByRole('listitem')).toHaveCount(4);
  await expect(button(page, 'Replace all')).toBeInViewport({ ratio: 1 });
  expect(await columns()).toEqual(before);
  await dialog(page).getByLabel('Replace with').fill('Studio');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('4 replaced.');
  expect(await columns()).toEqual(before.map(row => row.map((column: any) =>
    ({ ...column, text: column.text.replace('Room', 'Studio') }))));
});

test('one visible word across different fonts stays intact and is listed exactly once', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const sheet = pdf.addPage([420, 400]);
  sheet.drawText('Courtyard', { font: regular, size: 15, x: 40, y: 248 });
  sheet.drawText('garden', { font: bold, size: 15, x: 40 + regular.widthOfTextAtSize('Courtyard', 15), y: 248 });
  writeFileSync(info.outputPath('split.pdf'), await pdf.save());
  await gotoEditor(page);
  await openPdf(page, info.outputPath('split.pdf'));
  const before = await text(page);
  await find(page, 'Courtyardgarden', 'Terrace');
  await expect(status(page)).toContainText('1 of 1');
  await button(page, 'Replace all').click();
  await expect(status(page)).toContainText('0 replaced, 1 not replaced.');
  await expect(dialog(page).getByRole('listitem')).toContainText('separate pieces');
  expect(await text(page)).toEqual(before);
});

test('deleting the only word in a new text box leaves no empty frame or saved appearance', async ({ page }, info) => {
  await example(page, info, ['Review']);
  await writeBox(page, 'Atrium');
  await find(page, 'Atrium', '');
  await expect(status(page)).toContainText('1 of 1');
  await button(page, 'Replace all').click();
  await expect(status(page)).toHaveText('1 replaced.');
  await button(page, 'Close replace').click();
  await selectPdfTool(page, 'Select');
  const box = page.locator('.oo-pdf-sheet .oo-pdf-object.type-text');
  await expect(box).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(box).toHaveCount(1);
  await waitIdle(page);
  await page.keyboard.press('Control+y');
  await expect(box).toHaveCount(0);
  await waitIdle(page);
  const output = await saved(page, info, 'without-box');
  const qdf = execFileSync('qpdf', ['--preserve-unreferenced', '--qdf', '--object-streams=disable', output.file, '-']).toString('latin1');
  expect(qdf).not.toMatch(/Atrium|41747269756d|00410074007200690075006d|\/FWTextFrame|\/Subtype\s*\/FreeText/iu);
});

test('Find and replace keeps its actions in place throughout a search', async ({ page }, info) => {
  await example(page, info, ['Atrium']);
  await page.keyboard.press('Control+h');
  const bar = dialog(page).locator('.oo-ui-dialog-actions');
  const positions = () => bar.locator('button').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    return [rect.x, rect.y];
  }));
  await expect(button(page, 'Find next')).toBeVisible();
  const before = await positions();
  expect(before).toHaveLength(3);
  await dialog(page).getByLabel('Find', { exact: true }).fill('Atrium');
  const during = await positions();
  await expect(status(page)).toContainText('1 of 1');
  expect(await positions()).toEqual(before);
  expect(during).toEqual(before);
});

test('End immediately after Edit PDF goes to the last sheet', async ({ page }, info) => {
  await example(page, info, ['One', 'Two', 'Three', 'Four', 'Five']);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  await page.keyboard.press('End');
  await expect(page.locator('.oo-pdf-sheet').last()).toBeInViewport({ timeout: 3000 });
});
