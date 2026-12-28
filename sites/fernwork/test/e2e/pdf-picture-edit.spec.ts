import { expect, test, type Page, type Locator } from '@playwright/test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { openPdfTools, resetAppState, selectAllObjects, uploadPdf } from './util';

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision);
const image = (page: Page) => page.locator('.oo-pdf-imagebox').first();
const menu = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const stable = (page: Page) => expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
async function commit(page: Page, action: () => Promise<unknown>) {
  const before = await revision(page);
  await action();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await stable(page);
}
async function picture(page: Page, width: number, height: number, type = 'image/png') {
  const result = await page.evaluate(({ width, height, type }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const c = canvas.getContext('2d')!;
    ['#1a7883', '#f3a64a', '#b7313c', '#365693'].forEach((colour, i) => {
      c.fillStyle = colour;
      c.fillRect(i * width / 4, 0, width / 4, height);
    });
    c.font = 'bold 22px sans-serif';
    c.fillStyle = 'white';
    c.fillText('OPEN HOUSE', 12, 35);
    c.clearRect(width - 18, height - 18, 12, 12);
    return canvas.toDataURL(type).split(',')[1];
  }, { width, height, type });
  return { name: 'picture.' + type.split('/')[1], mimeType: type, buffer: Buffer.from(result, 'base64') };
}
async function open(page: Page, path: string, dark = false) {
  await resetAppState(page);
  if (dark) await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  await openPdfTools(page, 'document');
  const doc = await PDFDocument.create(), sheet = doc.addPage([480, 400]);
  sheet.drawText('Office programme', { x: 60, y: 335, size: 18 });
  sheet.drawImage(await doc.embedPng((await picture(page, 480, 240)).buffer),
    { x: 100, y: 150, width: 240, height: 120 });
  writeFileSync(path, await doc.save());
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  await expect(image(page)).toBeVisible();
}
async function choose(page: Page, target: Locator, width: number, height: number, type: string) {
  const file = await picture(page, width, height, type);
  await target.click({ button: 'right' });
  const picker = page.waitForEvent('filechooser');
  await menu(page, 'Replace picture…').click();
  await commit(page, async () => (await picker).setFiles(file));
}
async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
}

test('Replace picture fits the complete PNG, keeps the centre, and has one undo step', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const box = image(page), original = (await box.boundingBox())!;
  await choose(page, box, 80, 80, 'image/png');
  await page.screenshot({ path: info.outputPath('replace.png') });
  await expect.poll(async () => Math.round((await box.boundingBox())!.width)).toBe(Math.round(original.height));
  const now = (await box.boundingBox())!;
  expect(Math.abs(now.x + now.width / 2 - original.x - original.width / 2)).toBeLessThan(1);
  await commit(page, () => page.keyboard.press('Control+z'));
  expect((await box.boundingBox())!.width).toBeCloseTo(original.width, 0);
  await commit(page, () => page.keyboard.press('Control+y'));
  expect((await box.boundingBox())!.width).toBeCloseTo(now.width, 0);
  const output = info.outputPath('fitted.pdf');
  await save(page, output);
  expect(execFileSync('pdfimages', ['-list', output], { encoding: 'utf8' })).toMatch(/smask\s+80\s+80/);
});

test('clipboard picture is offered on an image and a file drop still replaces it', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, info.outputPath('sheet.pdf'));
  const png = await picture(page, 160, 160);
  await page.evaluate(async data => navigator.clipboard.write([new ClipboardItem({
    'image/png': new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'image/png' }),
  })]), png.buffer.toString('base64'));
  const box = image(page);
  await box.click({ button: 'right' });
  await commit(page, () => menu(page, 'From clipboard').click());
  const rect = (await box.boundingBox())!;
  expect(rect.width).toBeCloseTo(rect.height, 0);
  await page.screenshot({ path: info.outputPath('clipboard.png') });
  await page.evaluate(() => navigator.clipboard.writeText('No picture'));
  await box.click({ button: 'right' });
  await expect(menu(page, 'Crop')).toBeVisible();
  await expect(menu(page, 'From clipboard')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const webp = await picture(page, 240, 120, 'image/webp');
  await commit(page, () => box.evaluate((node, data) => {
    const dt = new DataTransfer(), b = node.getBoundingClientRect();
    dt.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'card.webp', { type: 'image/webp' }));
    for (const type of ['dragover', 'drop']) node.dispatchEvent(new DragEvent(type, { dataTransfer: dt,
      clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true, cancelable: true }));
  }, webp.buffer.toString('base64')));
  await page.screenshot({ path: info.outputPath('drop.png') });
  await expect(box).toHaveCount(1);
  expect((await box.boundingBox())!.height).toBeCloseTo(rect.height / 2, 0);
});

// Look in the whole file, including streams still in a resource list but no longer drawn (B11).
function hasPictureWidth(path: string, width: number) {
  const decoded = execFileSync('qpdf', ['--decrypt', '--qdf', '--preserve-unreferenced', '--object-streams=disable',
    '--decode-level=all', path, '-'], { maxBuffer: 8 * 1024 * 1024 }).toString('latin1');
  return new RegExp(`/Width ${width}\\b`).test(decoded);
}

for (const action of ['delete', 'replace', 'delete group', 'replace in group', 'delete first use']) {
  test(`Picture resources after ${action} (B11)`, async ({ page }, info) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    const doc = await PDFDocument.create(), sheet = doc.addPage([480, 400]);
    const grouped = action.includes('group'), shared = action === 'delete first use';
    const png = (await picture(page, 480, 240)).buffer;
    sheet.drawText('Office programme', { x: 60, y: 335, size: 18 });
    if (grouped) {
      const inner = await PDFDocument.create();
      inner.addPage([240, 120]).drawImage(await inner.embedPng(png), { x: 0, y: 0, width: 240, height: 120 });
      const [group] = await doc.embedPdf(await inner.save());
      sheet.drawPage(group, { x: 100, y: 150 });
    } else {
      sheet.drawImage(await doc.embedPng(png), { x: 100, y: 150, width: 240, height: 120 });
    }
    // A second page can still name the first page's picture, with or without drawing it.
    const other = doc.addPage([480, 400]);
    other.node.set(PDFName.of('Resources'), sheet.node.Resources()!);
    if (shared) other.node.set(PDFName.of('Contents'), sheet.node.get(PDFName.of('Contents'))!);
    const input = info.outputPath('before.pdf'), output = info.outputPath('after.pdf');
    writeFileSync(input, await doc.save({ useObjectStreams: false }));
    expect(hasPictureWidth(input, 480)).toBe(true);
    await uploadPdf(page, input);
    await selectAllObjects(page);
    const target = grouped ? page.locator('.oo-pdf-native-object[data-object-type="form"]').first() : image(page);
    await expect(target).toBeVisible();
    if (action.startsWith('replace')) await choose(page, target, 80, 80, 'image/png');
    else {
      await target.click();
      await commit(page, () => page.keyboard.press('Delete'));
    }
    if (action === 'delete') {
      await commit(page, () => page.keyboard.press('Control+z'));
      await save(page, info.outputPath('undo.pdf'));
      expect(hasPictureWidth(info.outputPath('undo.pdf'), 480)).toBe(true);
      await commit(page, () => page.keyboard.press('Control+y'));
    }
    await save(page, output);
    expect(hasPictureWidth(output, 480)).toBe(shared);
    if (shared || action.startsWith('replace')) {
      const shown = execFileSync('pdfimages', ['-list', output], { encoding: 'utf8' });
      expect(shown).toMatch(shared ? /2\s+\d+\s+image\s+480\s+240/ : /image\s+80\s+80/);
    }
    if (action === 'delete') {
      expect(readFileSync(output).length).toBeLessThan(readFileSync(input).length);
      for (const name of ['again', 'reopened']) {
        if (name === 'reopened') await uploadPdf(page, output);
        const saved = info.outputPath(name + '.pdf');
        await save(page, saved);
        expect(hasPictureWidth(saved, 480)).toBe(false);
      }
    }
  });
}

test('an inserted picture accepts a JPEG without creating a second layer', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  await page.locator('.oo-pdf-shell input[type="file"][accept^="image/"]').first().setInputFiles(await picture(page, 180, 90));
  await expect(page.getByText('Click a page to place the image.', { exact: true })).toBeVisible();
  await commit(page, () => page.locator('.oo-pdf-sheet').first().click({ position: { x: 110, y: 105 } }));
  const inserted = page.locator('.oo-pdf-object.type-image');
  await choose(page, inserted, 80, 80, 'image/jpeg');
  await page.screenshot({ path: info.outputPath('jpeg.png') });
  await expect(inserted).toHaveCount(1);
  const box = (await inserted.boundingBox())!;
  expect(box.width).toBeCloseTo(box.height, 0);
  await save(page, info.outputPath('inserted.pdf'));
  expect(hasPictureWidth(info.outputPath('inserted.pdf'), 180)).toBe(false);
  await inserted.click();
  await commit(page, () => page.keyboard.press('Delete'));
  await save(page, info.outputPath('removed.pdf'));
  expect(hasPictureWidth(info.outputPath('removed.pdf'), 80)).toBe(false);
});

const cropBar = (page: Page) => page.getByRole('toolbar', { name: 'Crop picture' });
const frame = (page: Page) => page.locator('.oo-picture-crop-frame');
async function enterCrop(page: Page, target = image(page)) {
  await target.click({ button: 'right' });
  const details: unknown[] = [];
  const onWarning = async (log: import('@playwright/test').ConsoleMessage) => {
    if (log.text().includes('[PDF action details]')) details.push(await log.args()[1]?.jsonValue());
  };
  page.on('console', onWarning);
  try {
    await menu(page, 'Crop').click();
    await expect(cropBar(page)).toBeVisible();
  } catch (error) {
    if (details.length) throw new Error(JSON.stringify(details));
    throw error;
  } finally { page.off('console', onWarning); }
  await expect(frame(page).locator('[data-grip]')).toHaveCount(8);
}
async function drag(page: Page, target: Locator, dx: number, dy: number, release = true) {
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  if (release) await page.mouse.up();
}
const grip = (page: Page, edge: string) => frame(page).locator(`[data-grip="${edge}"]`);

test('Crop preview, commit, save, reopen, pan and reset', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const box = image(page);
  const original = (await box.boundingBox())!;
  await enterCrop(page);
  await expect(cropBar(page)).toContainText('Cropped areas stay in the PDF.');
  await page.screenshot({ path: info.outputPath('01-mode.png') });
  const dx = Math.round(original.width / 4);
  await drag(page, grip(page, 'w'), dx, 0, false);
  await page.screenshot({ path: info.outputPath('02-drag.png') });
  const preview = (await frame(page).boundingBox())!;
  expect(preview.width).toBeCloseTo(original.width - dx, 0);
  await page.mouse.up();
  await commit(page, () => page.keyboard.press('Enter'));
  await expect(cropBar(page)).toHaveCount(0);
  await expect.poll(async () => (await box.boundingBox())!.width).toBeCloseTo(preview.width, 0);
  const output = info.outputPath('cropped.pdf');
  await save(page, output);
  execFileSync('pdftoppm', ['-r', '110', '-png', '-singlefile', output, info.outputPath('03-poppler')]);
  await page.screenshot({ path: info.outputPath('04-result.png') });
  await checkRenderedCrop(output, info.outputPath('03-poppler.png'), info.outputPath('05-pdfjs.png'));
  await commit(page, () => page.keyboard.press('Control+z'));
  await expect.poll(async () => (await box.boundingBox())!.width).toBeCloseTo(original.width, 0);
  await commit(page, () => page.keyboard.press('Control+y'));
  await expect.poll(async () => (await box.boundingBox())!.width).toBeCloseTo(preview.width, 0);
  await uploadPdf(page, output);
  await selectAllObjects(page);
  await expect.poll(async () => (await box.boundingBox())!.width).toBeCloseTo(preview.width, 0);
  await enterCrop(page);
  expect((await page.locator('.oo-picture-crop').boundingBox())!.width).toBeCloseTo(original.width, 0);
  const left = (await frame(page).boundingBox())!.x;
  await drag(page, frame(page), dx / 2, 0);
  expect((await frame(page).boundingBox())!.x).toBeCloseTo(left, 0);
  await commit(page, () => cropBar(page).getByRole('button', { name: 'Crop', exact: true }).click());
  await box.click({ button: 'right' });
  await commit(page, () => menu(page, 'Reset crop').click());
  await expect.poll(async () => (await box.boundingBox())!.width).toBeCloseTo(original.width, 0);
});

test('Find and replace accepts an open crop first, and beside its window a picture is chosen and cropped as ever', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const box = image(page), width = async () => (await box.boundingBox())!.width, full = await width(), step = Math.round(full / 4);
  const dialog = page.getByRole('dialog', { name: 'Find and replace' }), title = (words: string) => page.locator(`.oo-pdf-textbox[data-source-text="${words}"]`);
  await enterCrop(page);
  await drag(page, grip(page, 'w'), step, 0);
  await commit(page, () => page.keyboard.press('Control+h'));
  await expect(cropBar(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect.poll(width).toBeCloseTo(full - step, 0);
  await dialog.getByLabel('Find', { exact: true }).fill('programme');
  await dialog.getByLabel('Replace with').fill('plan');
  await expect(dialog.getByRole('status')).toContainText('1 of 1', { timeout: 30_000 });
  // The picture lies clear of the window, in its right half.
  const at = (await box.boundingBox())!;
  await page.mouse.click(at.x + at.width * 0.8, at.y + at.height / 2);
  await expect(box).toHaveClass(/is-selected|selected/);
  await expect(dialog).toBeVisible();
  await enterCrop(page);
  await drag(page, grip(page, 'e'), -step, 0);
  // A press in the window accepts the crop, too; its fields and buttons work on.
  await commit(page, () => dialog.getByLabel('Replace with').click());
  await expect(cropBar(page)).toHaveCount(0);
  await expect.poll(width).toBeCloseTo(full - 2 * step, 0);
  await expect(dialog.getByRole('status')).toContainText('1 of 1', { timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(title('Office plan')).toHaveCount(1, { timeout: 30_000 });
  await stable(page);
  await page.screenshot({ path: info.outputPath('replaced.png') });
  await expect.poll(width).toBeCloseTo(full - 2 * step, 0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  for (const [words, wide] of [['Office programme', full - 2 * step], ['Office programme', full - step], ['Office programme', full]] as const) {
    await page.keyboard.press('Control+z');
    await stable(page);
    await expect(title(words)).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(width, { timeout: 30_000 }).toBeCloseTo(wide, 0);
  }
});

async function checkRenderedCrop(file: string, poppler: string, pdfJs: string) {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const js = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createRequire } = await import('node:module');
  const { dirname } = await import('node:path');
  const standardFontDataUrl = dirname(createRequire(process.cwd() + '/package.json').resolve('pdfjs-dist/package.json')) + '/standard_fonts/';
  const pdf = await js.getDocument({ data: new Uint8Array(readFileSync(file)), isEvalSupported: false, standardFontDataUrl }).promise;
  try {
    const sheet = await pdf.getPage(1), viewport = sheet.getViewport({ scale: 110 / 72 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext('2d');
    await sheet.render({ canvasContext: context, viewport } as any).promise;
    writeFileSync(pdfJs, canvas.toBuffer('image/png'));
    for (const path of [pdfJs, poppler]) {
      context.drawImage(await loadImage(path), 0, 0);
      for (const [x, rgb] of [[130, [255, 255, 255]], [190, [243, 166, 74]], [250, [183, 49, 60]], [310, [54, 86, 147]]] as const) {
        const sample = context.getImageData(Math.round(x * 110 / 72), Math.round(200 * 110 / 72), 1, 1).data;
        rgb.forEach((value, i) => expect(Math.abs(value - sample[i]), path).toBeLessThan(4));
      }
    }
  } finally { await pdf.destroy(); }
}

test('All eight crop grips, Shift, Control, each aspect ratio and Escape are local until accepted', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const box = image(page), before = await revision(page);
  await enterCrop(page);
  const original = (await frame(page).boundingBox())!;
  const reset = () => cropBar(page).getByRole('button', { name: 'Reset crop' }).click();
  for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
    const dx = edge.includes('e') ? -35 : edge.includes('w') ? 35 : 0;
    const dy = edge.includes('n') ? 20 : edge.includes('s') ? -20 : 0;
    await drag(page, grip(page, edge), dx, dy);
    const now = (await frame(page).boundingBox())!;
    expect(now.width).toBeCloseTo(original.width - Math.abs(dx), 0);
    expect(now.height).toBeCloseTo(original.height - Math.abs(dy), 0);
    await page.screenshot({ path: info.outputPath('grip-' + edge + '.png') });
    await reset();
  }
  await page.keyboard.down('Control');
  await drag(page, grip(page, 'e'), -42, 0);
  await page.keyboard.up('Control');
  const symmetric = (await frame(page).boundingBox())!;
  expect(symmetric.x).toBeCloseTo(original.x + 42, 0);
  expect(symmetric.width).toBeCloseTo(original.width - 84, 0);
  await page.screenshot({ path: info.outputPath('control.png') });
  await reset();
  await page.keyboard.down('Shift');
  await drag(page, grip(page, 'nw'), 50, 7);
  await page.keyboard.up('Shift');
  const ratio = async () => { const r = (await frame(page).boundingBox())!; return r.width / r.height; };
  expect(await ratio()).toBeCloseTo(2, 2);
  await page.screenshot({ path: info.outputPath('shift.png') });
  for (const [label, expected] of [['1:1', 1], ['4:3', 4 / 3], ['16:9', 16 / 9], ['Original', 2]] as const) {
    await reset();
    await cropBar(page).getByLabel('Aspect ratio').selectOption(label);
    await drag(page, grip(page, 'e'), -18, 0);
    expect(await ratio()).toBeCloseTo(expected, 2);
    await page.screenshot({ path: info.outputPath('ratio-' + label.replace(':', '-') + '.png') });
  }
  await cropBar(page).getByLabel('Aspect ratio').selectOption('Free');
  await page.keyboard.press('Escape');
  await expect(cropBar(page)).toHaveCount(0);
  expect(await revision(page)).toBe(before);
  expect((await box.boundingBox())!.width).toBeCloseTo(original.width, 0);
});

test('An open crop is applied by a click into the grey beside the page, and is in the file saved at once', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  await enterCrop(page);
  const original = (await frame(page).boundingBox())!;
  await drag(page, grip(page, 'w'), original.width / 2, 0);
  const preview = (await frame(page).boundingBox())!;
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, at = { x: sheet.x - 60, y: sheet.y + sheet.height / 2 };
  expect(await page.evaluate(({ x, y }) => { const met = document.elementFromPoint(x, y); return Boolean(met?.closest('.oo-pdf-viewport')) && !met!.closest('.oo-pdf-sheet'); }, at), 'the grey').toBe(true);
  await commit(page, () => page.mouse.click(at.x, at.y));
  await expect(cropBar(page)).toHaveCount(0);
  const saved = info.outputPath('cropped.pdf');
  await save(page, saved);
  await expect.poll(async () => (await image(page).boundingBox())!.width).toBeCloseTo(preview.width, 0);
  await uploadPdf(page, saved);
  await selectAllObjects(page);
  await expect.poll(async () => (await image(page).boundingBox())?.width ?? 0).toBeCloseTo(preview.width, 0);
});

test('Properties keeps double-click, applies a crop on outside click and fits the next picture into it', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const box = image(page);
  await box.dblclick();
  const layer = page.locator('.oo-pdf-layer-item.is-active').first();
  const button = (name: string) => layer.getByRole('button', { name, exact: true });
  await expect(button('Crop')).toBeVisible();
  await page.screenshot({ path: info.outputPath('properties.png') });
  await button('Crop').click();
  await expect(cropBar(page)).toBeVisible();
  const original = (await frame(page).boundingBox())!;
  await drag(page, grip(page, 'w'), original.width / 2, 0);
  const preview = (await frame(page).boundingBox())!;
  await commit(page, () => page.locator('.oo-pdf-sheet').first().click({ position: { x: 70, y: 80 } }));
  await expect.poll(async () => (await box.boundingBox())!.width).toBeCloseTo(preview.width, 0);
  await box.click();
  const file = await picture(page, 80, 160);
  const chooser = page.waitForEvent('filechooser');
  await button('Replace picture…').click();
  await commit(page, async () => (await chooser).setFiles(file));
  const result = (await box.boundingBox())!;
  expect(result.width).toBeCloseTo(preview.height / 2, 0);
  expect(result.height).toBeCloseTo(preview.height, 0);
  expect(result.x + result.width / 2).toBeCloseTo(preview.x + preview.width / 2, 0);
  await page.screenshot({ path: info.outputPath('replace-after-crop.png') });
  await save(page, info.outputPath('replacement.pdf'));
});

for (const placed of [false, true]) test('Delete cropped areas, undo and redo on ' + (placed ? 'placed' : 'native') + ' RGBA picture', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const target = placed ? page.locator('.oo-pdf-object.type-image') : image(page);
  if (placed) {
    await page.locator('.oo-pdf-shell input[type="file"][accept^="image/"]').first().setInputFiles(await picture(page, 320, 160));
    await expect(page.getByText('Click a page to place the image.', { exact: true })).toBeVisible();
    await commit(page, () => page.locator('.oo-pdf-sheet').first().click({ position: { x: 145, y: 110 } }));
  }
  await enterCrop(page, target);
  await cropBar(page).getByLabel('Aspect ratio').selectOption('1:1');
  await commit(page, () => cropBar(page).getByRole('button', { name: 'Crop', exact: true }).click());
  const r = (await target.boundingBox())!;
  expect(r.width).toBeCloseTo(r.height, 0);
  await target.click({ button: 'right' });
  await page.screenshot({ path: info.outputPath('delete-action.png') });
  await commit(page, () => menu(page, 'Delete cropped areas').click());
  await enterCrop(page, target);
  expect((await page.locator('.oo-picture-crop').boundingBox())!.width).toBeCloseTo(r.width, 0);
  await page.screenshot({ path: info.outputPath('trimmed.png') });
  await page.keyboard.press('Escape');
  await commit(page, () => page.keyboard.press('Control+z'));
  await enterCrop(page, target);
  expect((await page.locator('.oo-picture-crop').boundingBox())!.width).toBeCloseTo(2 * r.width, 0);
  await page.keyboard.press('Escape');
  await commit(page, () => page.keyboard.press('Control+y'));
  const pdf = info.outputPath('trim.pdf');
  await save(page, pdf);
  const images = execFileSync('pdfimages', ['-list', pdf], { encoding: 'utf8' });
  expect(images).toMatch(placed ? /image\s+160\s+160/ : /image\s+240\s+240/);
  const unpacked = execFileSync('qpdf', ['--decrypt', '--qdf', '--preserve-unreferenced', '--object-streams=disable',
    '--decode-level=all', '--stream-data=uncompress', pdf, '-']);
  expect(unpacked.toString('latin1')).not.toMatch(placed ? /\/Width 320\b/ : /\/Width 480\b/);
});

test('Cropping one occurrence inside a shared Form keeps the other occurrence and its mask', async ({ page }, info) => {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  const source = await PDFDocument.create(), inner = source.addPage([180, 90]);
  inner.drawImage(await source.embedPng((await picture(page, 360, 180)).buffer), { x: 0, y: 0, width: 180, height: 90 });
  const doc = await PDFDocument.create(), sheet = doc.addPage([480, 400]);
  const [stamp] = await doc.embedPdf(await source.save());
  for (const x of [40, 260]) sheet.drawPage(stamp, { x, y: 170 });
  const input = info.outputPath('forms.pdf');
  writeFileSync(input, await doc.save({ useObjectStreams: false }));
  await uploadPdf(page, input);
  await selectAllObjects(page);
  const uses = page.locator('.oo-pdf-native-object[data-object-type="form"]');
  await expect(uses).toHaveCount(2);
  const before = (await uses.last().boundingBox())!;
  await enterCrop(page, uses.first());
  await cropBar(page).getByLabel('Aspect ratio').selectOption('1:1');
  await page.screenshot({ path: info.outputPath('form.png') });
  await commit(page, () => cropBar(page).getByRole('button', { name: 'Crop', exact: true }).click());
  await expect.poll(async () => (await image(page).boundingBox())?.width).toBeCloseTo(before.width / 2, 0);
  expect((await uses.last().boundingBox())!.width).toBeCloseTo(before.width, 0);
  const output = info.outputPath('form-cut.pdf');
  await save(page, output);
  execFileSync('pdftoppm', ['-r', '72', '-png', '-singlefile', output, info.outputPath('form-result')]);
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const ctx = createCanvas(480, 400).getContext('2d');
  ctx.drawImage(await loadImage(info.outputPath('form-result.png')), 0, 0);
  expect(Array.from(ctx.getImageData(59, 190, 1, 1).data)).toEqual([255, 255, 255, 255]);
  expect(Array.from(ctx.getImageData(279, 190, 1, 1).data)).toEqual([26, 120, 131, 255]);
});

test('The clipped frame follows moving, resizing, rotation and copying', async ({ page }, info) => {
  await open(page, info.outputPath('sheet.pdf'));
  const box = image(page);
  await enterCrop(page);
  await drag(page, grip(page, 'w'), 73, 0);
  const cut = (await frame(page).boundingBox())!;
  await commit(page, () => page.keyboard.press('Enter'));
  await box.click();
  await commit(page, async () => {
    await drag(page, box, 34, 22, false);
    await page.screenshot({ path: info.outputPath('move-preview.png') });
    await page.mouse.up();
  });
  const moved = (await box.boundingBox())!;
  expect(moved.width).toBeCloseTo(cut.width, 0);
  expect(moved.x - cut.x).toBeCloseTo(34, 0);
  await commit(page, () => drag(page, box.locator('.oo-pdf-resize.se'), 52, 18));
  const resized = (await box.boundingBox())!;
  expect(resized.width).toBeGreaterThan(moved.width);
  expect(resized.width / resized.height).toBeCloseTo(cut.width / cut.height, 2);
  await page.screenshot({ path: info.outputPath('resized.png') });
  await box.dblclick();
  const layer = page.locator('.oo-pdf-layer-item.is-active').first();
  const rotate = layer.getByRole('button', { name: 'Rotate right', exact: true });
  await commit(page, () => rotate.click());
  const rotated = (await box.boundingBox())!;
  expect(rotated.height / rotated.width).toBeCloseTo(cut.width / cut.height, 2);
  await page.screenshot({ path: info.outputPath('rotated.png') });
  await box.click();
  await page.keyboard.press('Control+c');
  await commit(page, () => page.keyboard.press('Control+v'));
  const copies = page.locator('.oo-pdf-imagebox');
  await expect(copies).toHaveCount(2);
  expect((await copies.last().boundingBox())!.height).toBeCloseTo(rotated.height, 0);
  await page.screenshot({ path: info.outputPath('copy.png') });
  await save(page, info.outputPath('copies.pdf'));
});

test.describe('Crop by touch', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  test('finger resizes, pans, applies and cancels without scrolling the page', async ({ page, context }, info) => {
    await open(page, info.outputPath('small.pdf'));
    const touch = await context.newCDPSession(page);
    const swipe = async (target: Locator, delta: number) => {
      const r = (await target.boundingBox())!;
      const point = (fraction: number) => [{ x: r.x + r.width / 2 + fraction * delta, y: r.y + r.height / 2, id: 1 }];
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) });
      for (let i = 1; i <= 8; i++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(i / 8) });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await image(page).tap();
    const openFromCard = async () => {
      await page.locator('.oo-pdf-phone-card').getByRole('button', { name: 'Show properties' }).last().tap();
      const panel = page.locator('.oo-pdf-inspector.is-tab-properties').filter({ visible: true });
      const crop = panel.getByRole('button', { name: 'Crop', exact: true });
      await expect(crop).toBeVisible();
      await crop.tap();
      await expect(cropBar(page)).toBeVisible();
    };
    await openFromCard();
    const original = (await frame(page).boundingBox())!;
    expect((await grip(page, 'w').boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await swipe(grip(page, 'w'), 48);
    const adjusted = (await frame(page).boundingBox())!;
    expect(adjusted.width).toBeCloseTo(original.width - 48, 0);
    await swipe(frame(page), 24);
    expect((await frame(page).boundingBox())!.x).toBeCloseTo(adjusted.x, 0);
    await expect(page.locator('.oo-pdf-phone-card')).not.toBeVisible();
    await expect(page.locator('.oo-pdf-toolbar').first()).not.toBeVisible();
    await page.screenshot({ path: info.outputPath('phone-crop.png') });
    await commit(page, () => cropBar(page).getByRole('button', { name: 'Crop', exact: true }).tap());
    await openFromCard();
    await cropBar(page).getByRole('button', { name: 'Reset crop' }).tap();
    await cropBar(page).getByRole('button', { name: 'Cancel crop' }).tap();
    await expect(cropBar(page)).toHaveCount(0);
    expect((await image(page).boundingBox())!.width).toBeCloseTo(adjusted.width, 0);
    await expect.poll(() => paintedPicture(page, image(page))).toBe(true);
    await page.screenshot({ path: info.outputPath('phone-result.png') });
  });
});

test('A replacement and a crop survive recovery with two separate Undo steps', async ({ page }, info) => {
  await open(page, info.outputPath('recover.pdf'));
  const box = image(page), first = (await box.boundingBox())!;
  await choose(page, box, 300, 300, 'image/png');
  await enterCrop(page);
  await drag(page, grip(page, 'e'), -42, 0);
  const cut = (await frame(page).boundingBox())!;
  await commit(page, () => page.keyboard.press('Enter'));
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await expect.poll(async () => (await box.boundingBox())?.width).toBeCloseTo(cut.width, 0);
  await page.screenshot({ path: info.outputPath('recovered.png') });
  await commit(page, () => page.keyboard.press('Control+z'));
  await expect.poll(async () => (await box.boundingBox())?.width).toBeCloseTo(first.height, 0);
  await commit(page, () => page.keyboard.press('Control+z'));
  await expect.poll(async () => (await box.boundingBox())?.width).toBeCloseTo(first.width, 0);
  await commit(page, () => page.keyboard.press('Control+y'));
  await commit(page, () => page.keyboard.press('Control+y'));
  await expect.poll(async () => (await box.boundingBox())?.width).toBeCloseTo(cut.width, 0);
});

test('A crop with Delete cropped areas checked is one edit even if Save accepts it', async ({ page }, info) => {
  await open(page, info.outputPath('trim-direct.pdf'));
  const first = (await image(page).boundingBox())!;
  await enterCrop(page);
  const remove = cropBar(page).getByRole('checkbox', { name: 'Delete cropped areas' });
  await expect(remove).toBeDisabled();
  await cropBar(page).getByLabel('Aspect ratio').selectOption('1:1');
  await remove.check();
  await expect(cropBar(page)).toContainText('Hidden pixels will be deleted from this picture.');
  await expect(cropBar(page)).toContainText('Other copies keep their pixels.');
  await expect(cropBar(page)).not.toContainText('Cropped areas stay in the PDF.');
  await page.screenshot({ path: info.outputPath('trim-now.png') });
  const result = info.outputPath('saved-trim.pdf');
  const download = page.waitForEvent('download');
  await commit(page, () => page.keyboard.press('Control+s'));
  await (await download).saveAs(result);
  execFileSync('qpdf', ['--check', result]);
  expect(execFileSync('pdfimages', ['-list', result], { encoding: 'utf8' })).toMatch(/image\s+240\s+240/);
  const hidden = Buffer.from([26, 120, 131, 26, 120, 131, 26, 120, 131, 26, 120, 131]);
  const unpack = (file: string) => execFileSync('qpdf', ['--decrypt', '--qdf', '--preserve-unreferenced',
    '--object-streams=disable', '--decode-level=all', '--stream-data=uncompress', file, '-']);
  expect(unpack(info.outputPath('trim-direct.pdf')).includes(hidden)).toBe(true);
  expect(unpack(result).includes(hidden)).toBe(false);
  await commit(page, () => page.keyboard.press('Control+z'));
  await expect.poll(async () => (await image(page).boundingBox())?.width).toBeCloseTo(first.width, 0);
});

test('An existing clip on a reflected image follows its local grips on a rotated page', async ({ page }, info) => {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  const doc = await PDFDocument.create(), sheet = doc.addPage([480, 400]);
  const photo = await doc.embedPng((await picture(page, 360, 180)).buffer);
  sheet.node.set(PDFName.of('Rotate'), doc.context.obj(90));
  sheet.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Photo: photo.ref } }));
  sheet.node.addContentStream(doc.context.register(doc.context.flateStream(
    'q 240 120 90 135 re W n 0 -180 -90 0 330 300 cm /Photo Do Q')));
  const path = info.outputPath('mirror.pdf');
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
  await uploadPdf(page, path);
  await selectAllObjects(page);
  const target = image(page);
  const r = (await target.boundingBox())!;
  expect(r.width / r.height).toBeCloseTo(1.5, 2);
  await enterCrop(page);
  expect((await page.locator('.oo-picture-crop').boundingBox())!.width).toBeCloseTo(r.width * 4 / 3, 0);
  await drag(page, grip(page, 'e'), 21, 0);
  const next = (await frame(page).boundingBox())!;
  expect(next.x).toBeCloseTo(r.x + 21, 0);
  expect(next.width).toBeCloseTo(r.width - 21, 0);
  await page.screenshot({ path: info.outputPath('mirror-crop.png') });
  await commit(page, () => page.keyboard.press('Enter'));
  await expect.poll(async () => (await target.boundingBox())!.x).toBeCloseTo(next.x, 0);
  await page.screenshot({ path: info.outputPath('mirror-result.png') });
  const result = info.outputPath('mirror-result.pdf');
  await save(page, result);
  await uploadPdf(page, result);
  await selectAllObjects(page);
  await expect.poll(async () => (await target.boundingBox())!.width).toBeCloseTo(next.width, 0);
});


// Read the composited view, including the native tiles. A correctly-sized empty selection is not a picture.
async function paintedPicture(page: Page, target: Locator) {
  if (await page.locator('.oo-picture-crop-hold').count()) return false;
  const box = (await target.boundingBox())!;
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const ctx = createCanvas(1, 1).getContext('2d');
  const sample = await page.screenshot({ scale: 'css', clip: {
    x: Math.floor(box.x + box.width * .4), y: Math.floor(box.y + box.height * .6), width: 1, height: 1,
  } });
  ctx.drawImage(await loadImage(sample), 0, 0);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return Math.max(r, g, b) - Math.min(r, g, b) > 85;
}

test('Dark narrow window shows the whole crop bar and the picture after cancelling a second crop', async ({ page }, info) => {
  await page.setViewportSize({ width: 340, height: 660 });
  await open(page, info.outputPath('dark.pdf'), true);
  await enterCrop(page);
  await cropBar(page).getByLabel('Aspect ratio').selectOption('4:3');
  await cropBar(page).getByRole('checkbox', { name: 'Delete cropped areas' }).check();
  const bar = cropBar(page);
  const rect = (await bar.boundingBox())!;
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(340);
  expect(rect.y + rect.height).toBeLessThanOrEqual(660);
  const rgb = await bar.evaluate(node => getComputedStyle(node).backgroundColor.match(/[0-9]+/g)?.slice(0, 3).map(Number));
  expect(Math.max(...rgb!)).toBeLessThan(160);
  await page.screenshot({ path: info.outputPath('dark.png') });
  await bar.getByRole('checkbox', { name: 'Delete cropped areas' }).uncheck();
  await commit(page, () => page.keyboard.press('Enter'));
  await enterCrop(page);
  await drag(page, grip(page, 'w'), 24, 0);
  await page.keyboard.press('Escape');
  await expect.poll(() => paintedPicture(page, image(page))).toBe(true);
  await page.screenshot({ path: info.outputPath('dark-after.png') });
});

test('A second crop uses the same source, and the cut margins no longer receive picture clicks', async ({ page }, info) => {
  await open(page, info.outputPath('two.pdf'));
  const box = image(page);
  await box.dblclick();
  const properties = page.locator('.oo-pdf-layer-item.is-active').first();
  const button = properties.getByRole('button', { name: 'Crop', exact: true });
  await button.click();
  const original = (await frame(page).boundingBox())!;
  await drag(page, grip(page, 'w'), 60, 0);
  await commit(page, () => button.click());
  const first = (await box.boundingBox())!;
  expect(first.width).toBeCloseTo(original.width - 60, 0);
  const removed = { x: first.x - 26, y: first.y + first.height / 2 };
  expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.oo-pdf-imagebox'), removed)).toBe(false);
  await button.click();
  await drag(page, grip(page, 'e'), -60, 0);
  await page.screenshot({ path: info.outputPath('second-crop.png') });
  await commit(page, () => page.keyboard.press('Enter'));
  const width = async () => (await box.boundingBox())!.width;
  await expect.poll(width).toBeCloseTo(first.width - 60, 0);
  await commit(page, () => page.keyboard.press('Control+z'));
  await expect.poll(width).toBeCloseTo(first.width, 0);
  await commit(page, () => page.keyboard.press('Control+y'));
  await expect.poll(width).toBeCloseTo(first.width - 60, 0);
  await enterCrop(page);
  expect((await page.locator('.oo-picture-crop').boundingBox())!.width).toBeCloseTo(original.width, 0);
  await cropBar(page).getByRole('button', { name: 'Reset crop' }).click();
  await commit(page, () => page.keyboard.press('Enter'));
  await expect.poll(width).toBeCloseTo(original.width, 0);
});

test('An irregular clip keeps its exact shape and explains both unavailable commands', async ({ page }, info) => {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  const doc = await PDFDocument.create(), sheet = doc.addPage([480, 400]);
  const photo = await doc.embedPng((await picture(page, 360, 180)).buffer);
  sheet.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Photo: photo.ref } }));
  sheet.node.addContentStream(doc.context.register(doc.context.flateStream(
    'q 100 150 m 340 150 l 220 270 l h W n 240 0 0 120 100 150 cm /Photo Do Q')));
  const path = info.outputPath('triangle.pdf');
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await image(page).click({ button: 'right' });
  for (const name of ['Crop', 'Replace picture…']) {
    await expect(menu(page, name)).toBeDisabled();
    await expect(menu(page, name)).toHaveAttribute('title', /clip/i);
  }
  await expect(page.locator('.oo-pdf-context-menu-note')).toContainText('non-rectangular');
  const panel = page.getByRole('menu', { name: 'Object actions' });
  await expect.poll(() => panel.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight - 7)).toBe(true);
  await page.screenshot({ path: info.outputPath('triangle.png') });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1100, height: 440 });
  await image(page).click({ button: 'right' });
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(panel.getByRole('menuitem').last()).toBeInViewport({ ratio: .95 });
  await page.screenshot({ path: info.outputPath('short-menu.png') });
});

for (const variant of [
  { label: 'a sideways scan', matrix: '0 -120 240 0 120 260' },
  { label: 'a mirrored scan on a rotated page', matrix: '0 -120 -240 0 360 260', pageTurn: 90 },
  { label: 'an upside-down scan', matrix: '-240 0 0 -120 360 260' },
  { label: 'a scan turned again by the user', matrix: '0 -120 240 0 120 260', turn: true },
]) {
  test('Replace picture in ' + variant.label + ' (B13)', async ({ page }, info) => {
    await resetAppState(page);
    await openPdfTools(page, 'document');
    const doc = await PDFDocument.create(), sheet = doc.addPage([480, 400]);
    const photo = await doc.embedPng((await picture(page, 120, 240)).buffer);
    sheet.node.set(PDFName.of('Rotate'), doc.context.obj(variant.pageTurn || 0));
    sheet.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Scan: photo.ref } }));
    sheet.node.addContentStream(doc.context.register(doc.context.flateStream('q ' + variant.matrix + ' cm /Scan Do Q')));
    const original = info.outputPath('scan.pdf');
    writeFileSync(original, await doc.save());
    await uploadPdf(page, original);
    await selectAllObjects(page);
    const box = image(page);
    if (variant.turn) {
      await box.dblclick();
      const layer = page.locator('.oo-pdf-layer-item.is-active').first();
      await commit(page, () => layer.getByRole('button', { name: 'Rotate right', exact: true }).click());
    }
    const before = (await box.boundingBox())!;
    await choose(page, box, 240, 120, 'image/png');
    await expect.poll(async () => {
      const rect = (await box.boundingBox())!;
      return rect.width / rect.height;
    }).toBeCloseTo(variant.turn ? .5 : 2, 1);
    const after = (await box.boundingBox())!;
    expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
    expect(after.y + after.height / 2).toBeCloseTo(before.y + before.height / 2, 0);
    await commit(page, () => page.keyboard.press('Control+z'));
    await commit(page, () => page.keyboard.press('Control+y'));
    const output = info.outputPath('replacement.pdf'), raster = info.outputPath('replacement');
    await save(page, output);
    execFileSync('pdftoppm', ['-r', '72', '-png', '-singlefile', output, raster]);
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const rendered = await loadImage(raster + '.png');
    const ctx = createCanvas(rendered.width, rendered.height).getContext('2d');
    ctx.drawImage(rendered, 0, 0);
    // The source has teal on the left and blue on the right. Check direction, not just aspect ratio.
    const delta = variant.pageTurn ? 45 : 90;
    for (const [distance, colour] of [[-delta, [26, 120, 131]], [delta, [54, 86, 147]]] as const) {
      const x = rendered.width / 2 + (variant.turn ? 0 : distance);
      const y = rendered.height / 2 + (variant.turn ? distance : 0);
      expect(Array.from(ctx.getImageData(x, y, 1, 1).data)).toEqual([...colour, 255]);
    }
  });
}
