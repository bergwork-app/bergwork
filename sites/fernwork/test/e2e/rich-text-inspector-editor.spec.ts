import { test, expect } from '@playwright/test';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';
import { resolve } from 'node:path';

const sourceRoot = resolve('../../packages/pdf-editor/src').replace(/\\/gu, '/');

async function mountHarness(page) {
  const entry = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { RichTextInspectorEditor } from ${JSON.stringify(`${sourceRoot}/pdf-editor/interaction/rich-text-inspector-editor.jsx`)};
    import { createRichTextDocument } from ${JSON.stringify(`${sourceRoot}/pdf-editor/model/rich-text-document.js`)};
    const faces = [
      ['base14:Helvetica', '400', 'normal'], ['base14:Helvetica-Bold', '700', 'normal'],
      ['base14:Helvetica-Oblique', '400', 'oblique'], ['base14:Helvetica-BoldOblique', '700', 'oblique'],
      ['base14:Times-Roman', '400', 'normal'], ['base14:Times-Bold', '700', 'normal'],
      ['base14:Times-Italic', '400', 'italic'], ['base14:Times-BoldItalic', '700', 'italic'],
    ].map(([resourceId, weight, style]) => ({ resourceId, kind: 'base14', family: resourceId.includes('Times') ? 'Times' : 'Helvetica', weight, style }));
    window.commits = [];
    window.globalHistoryKeys = [];
    window.globalHistoryRequests = [];
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
        window.globalHistoryKeys.push(event.key.toLowerCase());
      }
    });
    window.commitMode = 'accept';
    window.rerenderDuringUpload = false;
    window.deferUpload = false;
    window.releaseUpload = null;
    const root = createRoot(document.getElementById('root'));
    window.renderEditor = (text = 'same 👩‍💻 same') => {
      const doc = createRichTextDocument({ text, fontResources: faces,
        defaultCharacterStyle: { resourceId: faces[0].resourceId, family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#112233ff' } });
      root.render(React.createElement(RichTextInspectorEditor, {
        document: doc, onCommit: value => { window.commits.push(value); return window.commitMode !== 'reject'; },
        onRequestHistory: direction => { window.globalHistoryRequests.push(direction); return true; },
        onUploadFont: window.commitMode === 'upload-sync-reject' ? () => { throw new Error('Synchronous font failure'); } : async file => {
          if (window.rerenderDuringUpload) { window.renderEditor(text); await Promise.resolve(); }
          if (window.deferUpload) await new Promise(resolve => { window.releaseUpload = resolve; });
          if (window.commitMode === 'upload-reject') throw new Error('Unreadable font program');
          const styles = file.name.includes('bold-italic') ? ['700', 'italic']
            : file.name.includes('bold') ? ['700', 'normal']
              : file.name.includes('italic') ? ['400', 'italic'] : ['400', 'normal'];
          const ids = { '400:normal': 'a', '700:normal': 'b', '400:italic': 'c', '700:italic': 'd' };
          return ({ resourceId: ids[styles.join(':')].repeat(64), kind: 'embedded', family: 'Uploaded Face', weight: styles[0], style: styles[1] });
        },
      }));
    };
    window.renderMixedEditor = () => {
      const normal = { resourceId: faces[0].resourceId, family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#112233ff' };
      const times = { ...normal, resourceId: 'base14:Times-Roman', family: 'Times' };
      const doc = createRichTextDocument({ text: 'hellotimes', fontResources: faces, defaultCharacterStyle: normal,
        runs: [{ start: 0, end: 5, style: normal }, { start: 5, end: 10, style: times }] });
      root.render(React.createElement(RichTextInspectorEditor, { document: doc, onCommit: value => window.commits.push(value) }));
    };
    window.renderMixedAlphaEditor = () => {
      window.commits = [];
      const first = { resourceId: faces[0].resourceId, family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#11223366' };
      const second = { resourceId: 'base14:Times-BoldItalic', family: 'Times', weight: '700', style: 'italic', fontSize: 19, color: '#445566cc' };
      const doc = createRichTextDocument({ text: 'alphamixed', fontResources: faces, defaultCharacterStyle: first,
        runs: [{ start: 0, end: 5, style: first }, { start: 5, end: 10, style: second }] });
      root.render(React.createElement(RichTextInspectorEditor, { document: doc, onCommit: value => window.commits.push(value) }));
    };
    window.renderSlantedMixedEditor = () => {
      window.commits = [];
      const helvetica = { resourceId: 'base14:Helvetica-Oblique', family: 'Helvetica', weight: '400', style: 'oblique', fontSize: 12, color: '#112233ff' };
      const times = { ...helvetica, resourceId: 'base14:Times-Italic', family: 'Times', style: 'italic' };
      const doc = createRichTextDocument({ text: 'helvtimes', fontResources: faces, defaultCharacterStyle: helvetica,
        runs: [{ start: 0, end: 4, style: helvetica }, { start: 4, end: 9, style: times }] });
      root.render(React.createElement(RichTextInspectorEditor, { document: doc, onCommit: value => window.commits.push(value) }));
    };
    window.renderExternalCatalogEditor = () => {
      window.commits = [];
      const normal = { resourceId: faces[0].resourceId, family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#112233ff' };
      const doc = createRichTextDocument({ text: 'catalog', fontResources: [faces[0]], defaultCharacterStyle: normal });
      root.render(React.createElement(RichTextInspectorEditor, {
        document: doc,
        availableFontResources: [faces[4]],
        onCommit: value => window.commits.push(value),
      }));
    };
  `;
  // Resolve React from the editor package so the harness and the editor share one copy.
  const result = await build({ stdin: { contents: entry, resolveDir: sourceRoot, loader: 'js' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' });
  await page.setContent('<div id="root"></div><button id="outside">Outside</button>');
  await page.addScriptTag({ content: result.outputFiles[0].text });
  await page.evaluate(() => (window as any).renderEditor());
  await expect(page.getByLabel('Rich text', { exact: true })).toHaveValue('same 👩‍💻 same');
  for (const title of ['Text', 'Font']) {
    const disclosure = page.getByRole('button', { name: title, exact: true });
    if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
  }
}

async function openFontPicker(page, query = '') {
  const font = page.getByRole('combobox', { name: 'Font', exact: true });
  if (await font.getAttribute('aria-expanded') !== 'true') {
    await font.focus();
    await font.press('ArrowDown');
  }
  const picker = page.getByRole('listbox', { name: 'Font' });
  if (query) await picker.getByRole('searchbox', { name: 'Search fonts' }).fill(query);
  return picker;
}

async function pickFont(page, name: string) {
  const picker = await openFontPicker(page, name);
  await picker.getByRole('option', { name, exact: true }).click();
}

async function uploadFont(page, file: any, { expectRegistration = true } = {}) {
  const editor = page.locator('.oo-rich-text-inspector');
  const before = Number(await editor.getAttribute('data-font-resource-count') || 0);
  const picker = await openFontPicker(page);
  await picker.getByRole('button', { name: 'Upload font file…', exact: true }).click();
  await page.getByLabel('Upload font file', { exact: true }).setInputFiles(file);
  if (expectRegistration && !String(file?.name || '').startsWith('bad')) {
    await expect.poll(() => editor.getAttribute('data-font-resource-count').then(value => Number(value || 0)))
      .not.toBe(before);
    await expect(editor).not.toHaveAttribute('aria-busy', 'true');
  }
}

async function expectFontOptionCount(page, name: string, count: number) {
  const picker = await openFontPicker(page, name);
  await expect(picker.getByRole('option', { name, exact: true })).toHaveCount(count);
  await page.keyboard.press('Escape');
}

test('rich text inspector offers only face-identified document catalog resources and persists the selected face', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => (window as any).renderExternalCatalogEditor());
  const textarea = page.getByLabel('Rich text', { exact: true });
  await expect(textarea).toHaveValue('catalog');
  await textarea.selectText();
  const fontSelect = page.getByRole('combobox', { name: 'Font', exact: true });
  await pickFont(page, 'Times');
  await expect(fontSelect).toHaveAttribute('data-value', 'Times');
  await page.locator('#outside').click();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBeGreaterThan(0);
  const committed = await page.evaluate(() => (window as any).commits.at(-1));
  expect(committed.fontResources).toContainEqual(expect.objectContaining({
    resourceId: 'base14:Times-Roman', family: 'Times', weight: '400', style: 'normal',
  }));
  expect(committed.runs).toEqual([expect.objectContaining({
    start: 0, end: 7, style: expect.objectContaining({ resourceId: 'base14:Times-Roman', family: 'Times' }),
  })]);
});

test('RGB editing across mixed-alpha runs preserves each alpha and all other character attributes', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => (window as any).renderMixedAlphaEditor());
  const textarea = page.getByLabel('Rich text', { exact: true });
  await expect(textarea).toHaveValue('alphamixed');
  await textarea.selectText();
  await page.getByLabel('Rich text color', { exact: true }).fill('#a1b2c3');
  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  const runs = await page.evaluate(() => (window as any).commits[0].runs);
  expect(runs).toEqual([
    expect.objectContaining({ start: 0, end: 5, style: expect.objectContaining({
      resourceId: 'base14:Helvetica', family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#a1b2c366',
    }) }),
    expect.objectContaining({ start: 5, end: 10, style: expect.objectContaining({
      resourceId: 'base14:Times-BoldItalic', family: 'Times', weight: '700', style: 'italic', fontSize: 19, color: '#a1b2c3cc',
    }) }),
  ]);
});

test('keyboard range and keyboard font choice preserve the exact formatting target', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('Control+Home');
  await textarea.press('Shift+ArrowRight');
  await textarea.press('Shift+ArrowRight');
  await textarea.press('Shift+ArrowRight');
  await textarea.press('Shift+ArrowRight');
  await expect.poll(() => textarea.evaluate((node: HTMLTextAreaElement) =>
    [node.selectionStart, node.selectionEnd])).toEqual([0, 4]);
  const font = page.getByRole('combobox', { name: 'Font', exact: true });
  await font.focus();
  await font.press('t');
  await page.getByRole('searchbox', { name: 'Search fonts' }).fill('times');
  await page.keyboard.press('Enter');
  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  const runs = await page.evaluate(() => (window as any).commits[0].runs);
  expect(runs[0]).toEqual(expect.objectContaining({
    start: 0, end: 4, style: expect.objectContaining({ family: 'Times', resourceId: 'base14:Times-Roman' }),
  }));
});

test('italic treats genuine italic and oblique faces as slanted while retaining each exact face', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => (window as any).renderSlantedMixedEditor());
  const textarea = page.getByLabel('Rich text', { exact: true });
  await expect(textarea).toHaveValue('helvtimes');
  await textarea.selectText();
  const italic = page.getByRole('button', { name: 'Italic', exact: true });
  await expect(italic).toHaveAttribute('aria-pressed', 'true');
  await textarea.press('Control+i');
  await expect(italic).toHaveAttribute('aria-pressed', 'false');
  // Back to the same document would commit nothing, so the upright state commits first.
  await textarea.press('Control+Enter');
  await textarea.focus();
  await textarea.selectText();
  await textarea.press('Control+i');
  await expect(italic).toHaveAttribute('aria-pressed', 'true');
  await textarea.press('Control+Enter');
  const slanted = await page.evaluate(() => (window as any).commits.at(-1).runs.map((run: any) => [run.style.family, run.style.style]));
  expect(slanted).toEqual([['Helvetica', 'oblique'], ['Times', 'italic']]);

  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 4));
  await textarea.dispatchEvent('select');
  await pickFont(page, 'Times');
  await page.locator('#outside').click();
  const switched = await page.evaluate(() => (window as any).commits.at(-1).runs);
  expect(switched[0].style).toEqual(expect.objectContaining({ family: 'Times', style: 'italic', resourceId: 'base14:Times-Italic' }));
});

test('rich text inspector preserves exact selection, real faces and commit lifecycle', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  const secondSame = 'same 👩‍💻 '.length;
  await textarea.evaluate((node: HTMLTextAreaElement, start) => node.setSelectionRange(start, start + 4), secondSame);
  await textarea.dispatchEvent('select');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await textarea.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]))
    .toEqual([secondSame, secondSame + 4]);
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(0);
  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).commits[0].runs.at(-1).style.weight)).toBe('700');
  expect(await page.evaluate(() => (window as any).commits[0].runs[0].style.weight)).toBe('400');
  await textarea.focus();
  await textarea.press('Control+Enter');
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(1);

  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(5, 5));
  await textarea.press('Backspace');
  await expect(textarea).toHaveValue('same👩‍💻 same');
  await textarea.press('Escape');
  await expect(textarea).toHaveValue('same 👩‍💻 same');
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(1);
});

test('toolbar formatting without an active text selection applies to the whole object in one commit', async ({ page }) => {
  await mountHarness(page);
  const bold = page.getByRole('button', { name: 'Bold', exact: true });
  const italic = page.getByRole('button', { name: 'Italic', exact: true });
  const underline = page.getByRole('button', { name: 'Underline', exact: true });
  const strike = page.getByRole('button', { name: 'Strikethrough', exact: true });
  await expect(page.getByLabel('Rich text', { exact: true })).not.toBeFocused();

  await bold.click();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  let committed = await page.evaluate(() => (window as any).commits.at(-1));
  expect(committed.runs).toEqual([expect.objectContaining({
    start: 0, end: 'same 👩‍💻 same'.length,
    style: expect.objectContaining({ weight: '700', resourceId: 'base14:Helvetica-Bold' }),
  })]);

  await underline.click();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(2);
  committed = await page.evaluate(() => (window as any).commits.at(-1));
  expect(committed.runs).toEqual([expect.objectContaining({
    start: 0, end: 'same 👩‍💻 same'.length,
    style: expect.objectContaining({
      weight: '700', decoration: { underline: true, strike: false },
    }),
  })]);

  await italic.click();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(3);
  await strike.click();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(4);
  committed = await page.evaluate(() => (window as any).commits.at(-1));
  expect(committed.runs).toEqual([expect.objectContaining({
    start: 0, end: 'same 👩‍💻 same'.length,
    style: expect.objectContaining({
      weight: '700', style: 'oblique', resourceId: 'base14:Helvetica-BoldOblique',
      decoration: { underline: true, strike: true },
    }),
  })]);
});

test('underline and strikethrough toggle ranges, caret typing and local undo', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 4));
  await textarea.dispatchEvent('select');
  const underline = page.getByRole('button', { name: 'Underline', exact: true });
  const strike = page.getByRole('button', { name: 'Strikethrough', exact: true });
  await underline.click();
  await strike.click();
  await expect(underline).toHaveAttribute('aria-pressed', 'true');
  await expect(strike).toHaveAttribute('aria-pressed', 'true');
  await textarea.press('Control+z');
  await expect(strike).toHaveAttribute('aria-pressed', 'false');
  await textarea.press('Control+Shift+z');
  await expect(strike).toHaveAttribute('aria-pressed', 'true');

  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(5, 5));
  await textarea.dispatchEvent('select');
  await textarea.press('Control+u');
  await textarea.press('X');
  await textarea.press('Control+Enter');
  const committed = await page.evaluate(() => (window as any).commits.at(-1));
  expect(committed.runs.find((run: any) => run.start <= 5 && run.end > 5).style.decoration)
    .toEqual({ underline: true, strike: false });
  expect(committed.runs[0].style.decoration).toEqual({ underline: true, strike: true });
});

test('uploaded exact face joins the canonical draft and survives commit', async ({ page }) => {
  await mountHarness(page);
  await uploadFont(page, { name: 'misleading-name.ttf', mimeType: 'font/ttf', buffer: Buffer.from([0, 1, 2, 3]) });
  await expectFontOptionCount(page, 'Uploaded Face', 1);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).commits[0].fontResources.at(-1))).toEqual({
    resourceId: 'a'.repeat(64),
    kind: 'embedded', family: 'Uploaded Face', weight: '400', style: 'normal',
  });
});

test('uploads before textarea focus survive equivalent parent renders and enable exact styles', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => { (window as any).rerenderDuringUpload = true; });
  for (const name of ['uploaded-regular.ttf', 'uploaded-bold.ttf', 'uploaded-italic.ttf', 'uploaded-bold-italic.ttf']) {
    await uploadFont(page, { name, mimeType: 'font/ttf', buffer: Buffer.from([0, 1, 2, 3]) });
  }
  await expectFontOptionCount(page, 'Uploaded Face', 1);
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Italic', exact: true })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(4);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(4);
  expect(await page.evaluate(() => (window as any).commits.at(-1).fontResources
    .filter((resource: any) => resource.family === 'Uploaded Face')
    .map((resource: any) => [resource.weight, resource.style]))).toEqual([
    ['400', 'normal'], ['700', 'normal'], ['400', 'italic'], ['700', 'italic'],
  ]);
});

test('an upload completing after a different document arrives cannot contaminate it', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => { (window as any).deferUpload = true; (window as any).commitMode = 'upload-reject'; });
  const pending = uploadFont(page, { name: 'uploaded-regular.ttf', mimeType: 'font/ttf', buffer: Buffer.from([1]) },
    { expectRegistration: false });
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseUpload)).toBe('function');
  await page.evaluate(() => (window as any).renderEditor('different document'));
  await expect(page.getByLabel('Rich text', { exact: true })).toHaveValue('different document');
  await page.evaluate(() => (window as any).releaseUpload());
  await pending;
  await expectFontOptionCount(page, 'Uploaded Face', 0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('rich text inspector rolls back a rejected asynchronous commit', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => { (window as any).commitMode = 'reject'; });
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('End');
  await textarea.press('X');
  await expect(textarea).toHaveValue('same 👩‍💻 sameX');
  await page.locator('#outside').focus();
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  await expect(textarea).toHaveValue('same 👩‍💻 same');
});

test('font upload rejection is visible and does not become unhandled', async ({ page }) => {
  await mountHarness(page);
  await page.evaluate(() => { (window as any).commitMode = 'upload-reject'; });
  await uploadFont(page, { name: 'bad.ttf', mimeType: 'font/ttf', buffer: Buffer.from([0]) });
  await expect(page.getByRole('alert')).toHaveText('Unreadable font program');
  await expectFontOptionCount(page, 'Uploaded Face', 0);
});

test('size editing permits clearing and rejects invalid values without changing selected text', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('Control+Home');
  for (let index = 0; index < 4; index += 1) await textarea.press('Shift+ArrowRight');
  const size = page.getByLabel('Rich text size', { exact: true });
  await size.fill('');
  await expect(size).toHaveValue('');
  await size.press('Enter');
  await expect(size).toHaveValue('12');
  await size.fill('0');
  await size.press('Enter');
  await expect(size).toHaveValue('12');
  await size.fill('24.5');
  await size.press('Enter');
  await expect(size).toHaveValue('24.5');
  await textarea.press('Control+Enter');
  const runs = await page.evaluate(() => (window as any).commits[0].runs);
  expect(runs[0].style.fontSize).toBe(24.5);
  expect(runs.at(-1).style.fontSize).toBe(12);
});

test('synchronous font upload errors are visible and contained', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mountHarness(page);
  await page.evaluate(() => { (window as any).commitMode = 'upload-sync-reject'; (window as any).renderEditor(); });
  await uploadFont(page, { name: 'bad.ttf', mimeType: 'font/ttf', buffer: Buffer.from([0]) });
  await expect(page.getByRole('alert')).toHaveText('Synchronous font failure');
  expect(errors).toEqual([]);
});

test('rich text inspector contains IME composition and local undo', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 4));
  await textarea.dispatchEvent('select');
  await textarea.dispatchEvent('compositionstart', { data: '' });
  await textarea.evaluate((node: HTMLTextAreaElement) => { node.value = `入力${node.value.slice(4)}`; });
  await textarea.dispatchEvent('input', { inputType: 'insertCompositionText', data: '入力', isComposing: true });
  await textarea.dispatchEvent('compositionend', { data: '入力' });
  await expect(textarea).toHaveValue('入力 👩‍💻 same');
  await textarea.press('Control+z');
  await expect(textarea).toHaveValue('same 👩‍💻 same');
  await textarea.press('Control+Shift+z');
  await expect(textarea).toHaveValue('入力 👩‍💻 same');
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(0);
});

test('local undo restores canonical styles and exhausted history bubbles safely', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 4));
  await textarea.dispatchEvent('select');
  await textarea.press('Control+b');
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await textarea.press('Control+z');
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await textarea.press('Control+y');
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await textarea.press('Control+i');
  await expect(page.getByRole('button', { name: 'Italic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(0);

  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  const committedRuns = await page.evaluate(() => (window as any).commits[0].runs);
  expect(committedRuns[0].style).toMatchObject({ weight: '700', style: 'oblique' });
  await textarea.focus();
  await textarea.press('Control+z');
  expect(await page.evaluate(() => (window as any).globalHistoryRequests)).toEqual(['undo']);
  expect(await page.evaluate(() => (window as any).globalHistoryKeys)).toEqual([]);
  await expect(textarea).toHaveValue('same 👩‍💻 same');
});

test('caret movement breaks typing coalescing and undo does not cross locations', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('Control+Home');
  await textarea.press('A');
  await textarea.press('End');
  await textarea.press('B');
  await expect(textarea).toHaveValue('Asame 👩‍💻 sameB');
  await textarea.press('Control+z');
  await expect(textarea).toHaveValue('Asame 👩‍💻 same');
  await textarea.press('Control+z');
  await expect(textarea).toHaveValue('same 👩‍💻 same');
});

test('rich text controls keep selection and apply exact faces per family', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  await textarea.focus();
  await textarea.press('Home');
  for (let index = 0; index < 4; index += 1) await textarea.press('Shift+ArrowRight');
  const size = page.getByLabel('Rich text size');
  await size.fill('24');
  await size.press('Enter');
  await expect(size).toHaveValue('24');
  expect(await textarea.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, 4]);
  const font = page.getByRole('combobox', { name: 'Font', exact: true });
  await pickFont(page, 'Times');
  await expect(font).toHaveAttribute('data-value', 'Times');
  await expect.poll(() => textarea.evaluate((node: HTMLTextAreaElement) =>
    [node.selectionStart, node.selectionEnd])).toEqual([0, 4]);
  await pickFont(page, 'Helvetica');
  const color = page.getByLabel('Rich text color');
  await color.evaluate((node: HTMLInputElement) => { node.value = '#445566'; node.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(0);
  await textarea.focus();
  await textarea.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);

  await page.evaluate(() => { (window as any).commits.length = 0; (window as any).renderMixedEditor(); });
  await expect(textarea).toHaveValue('hellotimes');
  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 10));
  await textarea.dispatchEvent('select');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await textarea.press('Control+Enter');
  const runs = await page.evaluate(() => (window as any).commits[0].runs);
  expect(runs.map(run => [run.style.family, run.style.weight, run.style.resourceId])).toEqual([
    ['Helvetica', '700', 'base14:Helvetica-Bold'], ['Times', '700', 'base14:Times-Bold'],
  ]);
});

test('collapsed style resets on cursor movement and composition blur commits once', async ({ page }) => {
  await mountHarness(page);
  const textarea = page.getByLabel('Rich text', { exact: true });
  const bold = page.getByRole('button', { name: 'Bold', exact: true });
  await textarea.focus();
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 0));
  await textarea.dispatchEvent('select');
  await bold.click();
  await textarea.press('X');
  await expect(textarea).toHaveValue('Xsame 👩‍💻 same');
  await textarea.focus();
  await textarea.press('End');
  await expect(bold).toHaveAttribute('aria-pressed', 'false');

  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(1, 1));
  await textarea.dispatchEvent('compositionstart', { data: '' });
  await textarea.evaluate((node: HTMLTextAreaElement) => { node.value = `${node.value.slice(0, 1)}e\u0301${node.value.slice(1)}`; });
  await textarea.dispatchEvent('input', { inputType: 'insertCompositionText', data: 'é', isComposing: true });
  await page.locator('#outside').focus();
  expect(await page.evaluate(() => (window as any).commits.length)).toBe(0);
  await textarea.dispatchEvent('compositionend', { data: 'é' });
  await expect.poll(() => page.evaluate(() => (window as any).commits.length)).toBe(1);
  await expect(textarea).toHaveValue('Xésame 👩‍💻 same');
});
