// Style queue, two ends that went wrong (notes substitute-face-load-not-marked-busy, style-queue-failed-step-lives-on):
// a click made while the substitute face of a failed font loads, and a queued size whose step is refused without the
// object ever being busy. Generated PDFs, Properties, real mouse and keyboard.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { clickAndDownload, openLayers, openPdfTools, selectAllObjects, uploadPdf } from './util';
import { busyWithin, gateNextCommit } from './support/everyday';
import { recordToasts } from './support/editor';

test.use({ viewport: { width: 1440, height: 900 } });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const sizeField = (row: Locator) => row.locator('input[aria-label="Size"], input[aria-label="Rich text size"]').first();
const toasts = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"], .oo-toast')]
  .map(node => (node.textContent || '').trim()).filter(Boolean));

async function settled(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-inspector[data-native-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
}

/** Selects the text that reads `text` and opens its row in Properties (with the size field). */
async function rowOf(page: Page, text: string) {
  await selectAllObjects(page);
  const handle = page.locator(`.oo-pdf-textbox[data-source-text*="${text}"], .oo-pdf-textbox[data-current-text*="${text}"]`).first();
  await expect(handle).toBeVisible({ timeout: 30_000 });
  if (await handle.getAttribute('aria-pressed') !== 'true') await handle.click();
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active');
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await expect(sizeField(row)).toBeVisible();
  return row;
}

async function typeInto(page: Page, field: Locator, value: string) {
  await field.scrollIntoViewIfNeeded();
  const box = (await field.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

// A line in a subset Georgia that has no "ä": the commit of "… ä" fails on the font, and the shell loads Gelasio (the
// substitute of the same widths) and commits again in it. The size typed while that face loads waited for it and
// lands on the line in Gelasio, once; before, it was handed on at once while the object did not count as busy.
async function georgiaSubsetFixture(path: string, text: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([520, 320]);
  const context = document.context;
  const full = new Uint8Array(readFileSync(join(process.cwd(), 'tools/vendor/pdf-tools/fallback-fonts/latin/Gelasio-Regular.ttf')));
  const program = subsetTrueTypeFont(full, [...text].map(char => char.codePointAt(0)!)).bytes;
  const measure = createAdvanceMeasurer(program);
  const descriptor = context.obj({
    Type: 'FontDescriptor', FontName: 'AAAAAA+Georgia', Flags: 32, FontBBox: [-700, -400, 2100, 1200], ItalicAngle: 0,
    Ascent: 1000, Descent: -400, CapHeight: 700, StemV: 80,
    FontFile2: context.register(context.flateStream(program, { Length1: program.byteLength })),
  });
  const font = context.register(context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'AAAAAA+Georgia', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) => Math.round(measure(String.fromCharCode(32 + index)) * 1000)),
    FontDescriptor: context.register(descriptor),
  }));
  sheet.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
  sheet.node.set(PDFName.of('Contents'), context.register(context.flateStream(`BT /F1 22 Tf 60 220 Td (${text}) Tj ET`)));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

test('a size typed while the substitute face of a failed font loads waits for it and lands once, in that face', async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const text = 'Georgia body';
  const fixture = info.outputPath('georgia-subset.pdf');
  await georgiaSubsetFixture(fixture, text);
  // The substitute face comes only when the spec says so: the window in which a click used to run past it.
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let faceRequested = 0;
  await page.route(/Gelasio-Regular\.ttf/u, async route => { faceRequested += 1; await held; await route.continue(); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 30_000 }).toBe('open');
  let row = await rowOf(page, text);
  await expect(sizeField(row)).toHaveValue('22');
  const before = await revision(page);

  const object = page.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();
  await object.dblclick();
  const editor = object.locator('textarea');
  await expect(editor).toBeVisible();
  await editor.press('End');
  await editor.type(' ä');
  await editor.press('Control+Enter');
  await expect.poll(() => faceRequested, { timeout: 30_000, message: 'the font failed and its substitute is loading' }).toBeGreaterThan(0);
  expect(await revision(page), 'nothing written yet').toBe(before);

  // A person, while the face loads: the size one larger, in Properties.
  row = page.locator('.oo-pdf-layer-item.is-active');
  await expect(sizeField(row)).toBeVisible();
  await expect(page.locator('.oo-pdf-inspector'), 'Properties waits for the change that loads its face')
    .toHaveAttribute('data-native-busy', 'true');
  await typeInto(page, sizeField(row), '23');
  await page.waitForTimeout(400);
  release();

  await expect(page.getByText(/uses Gelasio for Georgia \(same widths\)/u)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 2);
  await settled(page);
  await page.waitForTimeout(1500);
  expect(await revision(page), 'the text and the size, each once').toBe(before + 2);
  row = await rowOf(page, text);
  await expect(sizeField(row)).toHaveValue('23');
  expect((await toasts(page)).filter(t => /could not|failed|not applied/iu.test(t)), 'no error notice').toEqual([]);

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'substitute-then-size');
  expect(execFileSync('pdffonts', [exported.path], { encoding: 'utf8' })).toMatch(/Gelasio-Regular/u);
  expect(execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' })).toContain(`${text} ä`);
  const sizes = execFileSync(process.execPath, ['-e', `
    const { execFileSync } = require('node:child_process');
    const out = execFileSync('mutool', ['draw', '-F', 'stext', '-o', '-', process.argv[1]], { encoding: 'utf8' });
    console.log(JSON.stringify([...out.matchAll(/<font name="[^"]*" size="([0-9.]+)"/g)].map(m => Number(m[1]))));
  `, exported.path], { encoding: 'utf8' });
  expect(JSON.parse(sizes).every((size: number) => Math.abs(size - 23) < 0.05), sizes).toBe(true);
});

// The substitute's retry refused too: a worker test hook refuses the next commit that writes with a registered font
// for "★", as the worker refused the source font (it does not do that on its own for a registered font, so this end
// was not reachable). Before, the shell's fallback (showTextFontFailure) then loaded Gelasio once more outside the
// commit queue and uploaded it while nothing counted as busy: a click meanwhile ran at once, and the late upload wrote
// the line from the state before it. Substitution is the queue's job: the banner asks for a font at once, the typed
// text stays in the editor, and no second commit runs behind it (note substitute-face-load-not-marked-busy).
test('when the substitute of a failed font is refused too, the banner asks for a font at once and nothing is committed behind it', async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    (window as any).__fernworkPdfDebug = true;
  });
  const text = 'Georgia body';
  const fixture = info.outputPath('georgia-subset-star.pdf');
  await georgiaSubsetFixture(fixture, text);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 30_000 }).toBe('open');
  await rowOf(page, text);
  const before = await revision(page);
  const workers = page.workers().filter(worker => /pdfium-worker/u.test(worker.url()));
  expect(workers.length, 'the PDFium worker runs').toBeGreaterThan(0);
  for (const worker of workers) {
    await worker.evaluate(() => {
      (globalThis as any).__fernworkPdfTestRefuseFontResourceCommits = {
        remaining: 1, refused: 0, seen: 0, fontName: 'AAAAAA+Georgia', missingCharacters: ['★'],
      };
    });
  }
  // Commits that write the line in a registered (substitute) face, and how many of them the hook refused.
  const fontCommits = async (key: 'seen' | 'refused') => {
    let count = 0;
    for (const worker of workers) {
      count += await worker.evaluate(name => Number((globalThis as any).__fernworkPdfTestRefuseFontResourceCommits?.[name] || 0), key)
        .catch(() => 0);
    }
    return count;
  };

  const object = page.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();
  await object.dblclick();
  const editor = object.locator('textarea');
  await expect(editor).toBeVisible();
  await editor.press('End');
  await editor.type(' ★');
  await editor.press('Control+Enter');
  await expect.poll(() => fontCommits('refused'), { timeout: 30_000, message: 'the retry in the substitute face was refused' })
    .toBe(1);
  await expect(page.getByRole('alert', { name: 'Font choice required' }), 'the banner asks for a font at once')
    .toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.oo-pdf-textbox textarea').first(), 'the typed text is kept in the editor')
    .toHaveValue(`${text} ★`);
  // Longer than the fallback took to load its face again and upload it. (The reopened editor's preview may load the
  // face to draw the draft; that writes nothing.)
  await page.waitForTimeout(2500);
  expect(await fontCommits('seen'), 'no second commit in a substitute face behind the banner').toBe(1);
  expect(await revision(page), 'nothing is written behind the banner').toBe(before);
});

// A size queued behind a running move; the layer is locked before it runs. The row ends the size (it never reaches
// the commit), the field shows the size the text has, and after Unlock a step up counts from that. (Review U2c0: a
// step that fails without being seen busy must not live on in the field; the commit side of that is
// endTextValueWithStep, unit-tested.)
test('a queued size that cannot run any more leaves the field at the written size, and a step up counts from that', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    (window as any).__fernworkPdfDebug = true;
  });
  const text = 'STYLE QUEUE LINE';
  const source = info.outputPath('style-queue-refused.pdf');
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([612, 792]);
  sheet.drawText(text, { x: 72, y: 640, size: 18, font: await pdf.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(source, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document'); await uploadPdf(page, source);
  const row = await rowOf(page, text);
  const size = sizeField(row);
  const x = row.getByRole('textbox', { name: 'X', exact: true }).first();
  await expect(size).toHaveValue('18');
  const x0 = Number(await x.inputValue());
  const before = await revision(page);

  const gate = await gateNextCommit(page);
  await typeInto(page, x, String(x0 + 10));
  expect(await busyWithin(page, 3000), 'the move is landing').not.toBe('');
  await typeInto(page, size, '19');
  await expect(size, 'the queued size shows while it waits').toHaveValue('19');
  await row.getByRole('button', { name: 'Lock layer' }).first().click();
  expect(await gate.open(), 'the gate held the move').toBe(1);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await settled(page);
  const waits = await page.evaluate(() => (window as any).__fernworkTextWaits || []);
  const sizeSteps = await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
    .filter((t: any) => t.step === 'click-property' && t.name === 'size'));
  const sizeEnd = JSON.stringify({ waits, sizeSteps, notices: await toasts(page) });
  info.annotations.push({ type: 'size-end', description: sizeEnd });
  console.log(`size-end ${sizeEnd}`);
  // Past the 1.5 s limit, with nothing else happening.
  await page.waitForTimeout(2500);
  expect(await size.inputValue(), 'the field shows the size the text has').toBe('18');
  expect(await revision(page), 'the refused size wrote nothing').toBe(before + 1);

  await row.getByRole('button', { name: /^Unlock( layer)?$/u }).first().click();
  await expect(size).toBeEnabled();
  // The field's own step (ArrowUp commits after its short pause), from the value it shows.
  await size.focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 2);
  await settled(page);
  await expect(size, 'one step up from the written 18').toHaveValue('19');
});

// Text-loss fix leftovers (3) (interne Notiz text-loss-fix-leftovers): after the retry in Gelasio, the same queue
// entry loads Gelasio's Bold/Italic faces for the bar. Here Bold is missing (404) and Italic never arrives. Before, the
// queue waited for Italic without a limit (the size typed next never ran, nor would saving) and the missing faces went
// only to the console. Now the faces have a time limit, the size lands after it, and a notice names both faces.
test('a missing and a hanging Bold/Italic face of the substitute: the next step lands, a notice names them', async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const recorder = await recordToasts(page);
  const text = 'Georgia body';
  const fixture = info.outputPath('georgia-subset.pdf');
  await georgiaSubsetFixture(fixture, text);
  let italicRequested = 0;
  await page.route(/Gelasio-Bold\.ttf/u, route => route.fulfill({ status: 404, body: '' }));
  // Never answered: the request stays open as on a stalled connection.
  await page.route(/Gelasio-Italic\.ttf/u, () => { italicRequested += 1; });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 30_000 }).toBe('open');
  let row = await rowOf(page, text);
  const before = await revision(page);

  const object = page.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();
  await object.dblclick();
  const editor = object.locator('textarea');
  await expect(editor).toBeVisible();
  await editor.press('End');
  await editor.type(' ä');
  await editor.press('Control+Enter');
  await expect(page.getByText(/uses Gelasio for Georgia \(same widths\)/u)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await settled(page);
  // Typing completes the line from the upright faces and asks for no other; a style makes it a frame in Gelasio, which
  // brings the faces for the bar.
  await page.waitForTimeout(1500);
  expect(italicRequested, 'typing loads no face it does not need').toBe(0);
  await page.locator('.oo-pdf-textbox[data-current-text="Georgia body ä"]').first().click();
  await page.locator('.oo-pdf-inspector').filter({ visible: true }).first().locator('[aria-label="Underline"]').filter({ visible: true }).first().click();
  await expect.poll(() => italicRequested, { timeout: 30_000, message: 'the Italic face was asked for' }).toBeGreaterThan(0);
  await expect.poll(() => revision(page), { timeout: 40_000 }).toBe(before + 2);

  // While Italic hangs: the size one larger, in Properties.
  row = page.locator('.oo-pdf-layer-item.is-active');
  await expect(sizeField(row)).toBeVisible();
  const typedAt = Date.now();
  await typeInto(page, sizeField(row), '23');
  await expect.poll(() => revision(page), { timeout: 40_000, message: 'the size is written although Italic never came' })
    .toBe(before + 3);
  info.annotations.push({ type: 'size written after (ms)', description: String(Date.now() - typedAt) });
  await settled(page);
  await expect.poll(() => recorder.toasts.filter(t => t.type === 'warning' && /Gelasio (Bold|Italic), Gelasio (Bold|Italic) could not be loaded/u.test(t.text)).length,
    { timeout: 10_000, message: 'a notice names the faces' }).toBe(1);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
  row = await rowOf(page, text);
  await expect(sizeField(row)).toHaveValue('23');
});
