// A text box keeps its frame and background in the saved file (text-box-frame-missing-in-saved-pdf). Markup › Text box
// in its Box and Callout styles draws a white box with a coloured border in the editor; other readers draw only the
// annotation's appearance stream (/AP), so that stream must carry the same box. The page is grey, so the white
// background shows. Each step saves and renders the file in MuPDF, Poppler and Ghostscript and compares every text box
// with the editor: the border on all four sides in its colour and width, the background inside, nothing for the
// Typewriter. Steps: right after placing, after Undo/Redo, after a text colour change, and after reopening the saved
// file cold and changing the text size there.
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, openLayers, openPdfTools, openToolbarPopover, selectPdfTool, uploadPdf } from './util';
import { shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 300_000 });

const PAGE = { width: 595, height: 420 };
const SIZE = 16;
const RED = '#e03131'; // the default border
const BLUE = '#1c7ed6'; // a border chosen in the bar before placing
type Pt = { x: number; y: number }; // PDF pt from the page's top left
type Rgb = [number, number, number];
type Img = { width: number; height: number; data: Uint8ClampedArray | Uint8Array };
type Freetext = { obj: string; kind: 'box' | 'callout' | 'typewriter'; rect: number[]; box: number[]; border: Rgb | null;
  background: Rgb | null; width: number; ap: string };

const hex = (value: string): Rgb => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)) as Rgb;
const dist = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function settle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.waitForTimeout(800);
}

async function setColour(input: ReturnType<Page['locator']>, colour: string) {
  await input.evaluate((node: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  }, colour);
}

async function zoomOf(page: Page) {
  return (await surfaceOf(page).boundingBox())!.width / PAGE.width;
}

async function clickAt(page: Page, at: Pt, { plain = false } = {}) {
  const surface = (await surfaceOf(page).boundingBox())!;
  const zoom = surface.width / PAGE.width;
  if (!plain) await page.keyboard.down('Control'); // no snapping
  await page.mouse.click(surface.x + at.x * zoom, surface.y + at.y * zoom);
  if (!plain) await page.keyboard.up('Control');
}

type Look = { border?: string; textColour?: string; size?: number };

async function chooseTextBox(page: Page, style: 'Box' | 'Typewriter' | 'Callout', { border, textColour, size = SIZE }: Look = {}) {
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: style }).click();
  const bar = page.getByLabel('Text box options', { exact: true });
  const field = bar.locator('input[aria-label="Size"]').first();
  await field.fill(String(size));
  await field.press('Enter');
  if (textColour) await setColour(bar.getByLabel('Text color', { exact: true }), textColour);
  if (style !== 'Typewriter' && border) await setColour(bar.getByLabel('Border color', { exact: true }), border);
}

async function placeTextBox(page: Page, style: 'Box' | 'Typewriter', at: Pt, text: string, look: Look = {}) {
  const before = await revision(page);
  await chooseTextBox(page, style, look);
  await clickAt(page, at, { plain: true });
  await page.waitForTimeout(400);
  await page.keyboard.type(text, { delay: 10 });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  await page.keyboard.press('Escape');
}

async function placeCallout(page: Page, tip: Pt, anchor: Pt, text: string) {
  const before = await revision(page);
  await chooseTextBox(page, 'Callout', { border: RED });
  await clickAt(page, tip);
  await clickAt(page, anchor);
  const dialog = page.getByRole('dialog', { name: 'Callout text' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Callout text' }).fill(text);
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
}

async function idle(page: Page) {
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await settle(page);
}

async function openFile(page: Page, file: string) {
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await settle(page);
}

async function greyPage(info: TestInfo) {
  const file = info.outputPath('grey.pdf');
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  page.drawRectangle({ x: 0, y: 0, width: PAGE.width, height: PAGE.height, color: rgb(0.8, 0.8, 0.8) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

async function decode(bytes: Buffer): Promise<Img> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(bytes);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
}

const pixel = (img: Img, x: number, y: number): Rgb => {
  const i = (Math.round(y) * img.width + Math.round(x)) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
};

/**
 * What a reader shows of one text box: for each side the number of border-coloured pixels across the edge (in pt),
 * and the colour just inside two lower corners (the background). `box` is [l, b, r, t] in PDF pt, `scale` px per pt.
 */
function look(img: Img, scale: number, box: number[], border: Rgb | null) {
  const [l, b, r, t] = box;
  const X = (x: number) => x * scale, Y = (y: number) => (PAGE.height - y) * scale;
  const reach = Math.ceil(2.5 * scale) + 1;
  const near = (p: Rgb) => border != null && dist(p, border) <= 70;
  const across = (cx: number, cy: number, horizontal: boolean) => {
    let count = 0;
    for (let d = -reach; d <= reach; d += 1) if (near(horizontal ? pixel(img, cx + d, cy) : pixel(img, cx, cy + d))) count += 1;
    return Math.round(count / scale * 10) / 10;
  };
  const midX = X((l + r) / 2), midY = Y((b + t) / 2);
  return {
    top: across(midX, Y(t), false), bottom: across(midX, Y(b), false),
    left: across(X(l), midY, true), right: across(X(r), midY, true),
    inside: [pixel(img, X(l + 3), Y(b + 3)), pixel(img, X(r - 3), Y(b + 3))],
  };
}

function freetexts(file: string): Freetext[] {
  const json = JSON.parse(execFileSync('qpdf', ['--json', '--json-key=qpdf', file]).toString());
  return Object.entries(json.qpdf[1]).map(([key, entry]: [string, any]) => [key, entry.value || entry.stream?.dict] as const)
    .filter(([, value]: any) => value?.['/Subtype'] === '/FreeText').map(([key, value]: any) => {
      const rect = value['/Rect'].map(Number);
      const rd = (value['/RD'] || [0, 0, 0, 0]).map(Number);
      const box = [rect[0] + rd[0], rect[1] + rd[1], rect[2] - rd[2], rect[3] - rd[3]];
      const kind = value['/IT'] === '/FreeTextCallout' ? 'callout' : value['/IT'] === '/FreeTextTypeWriter' ? 'typewriter' : 'box';
      const colour = (array: number[] | undefined) => array?.length === 3 ? array.map(v => Math.round(Number(v) * 255)) as Rgb : null;
      const apRef = String(value['/AP']?.['/N'] || '').match(/^(\d+) 0 R$/u)?.[1];
      const ap = apRef ? spawnSync('qpdf', [`--show-object=${apRef}`, '--filtered-stream-data', file]).stdout.toString() : '';
      return { obj: key, kind, rect, box, border: colour(value['/IC']), background: colour(value['/C']),
        width: Number(value['/BS']?.['/W'] ?? 1), ap } as Freetext;
    }).sort((a, b) => b.box[3] - a.box[3]);
}

async function renders(file: string, info: TestInfo, stage: string) {
  const scale = 2;
  const out = (name: string) => info.outputPath(`${stage}-${name}.png`);
  spawnSync('mutool', ['draw', '-r', '144', '-o', out('mupdf'), file, '1']);
  spawnSync('pdftoppm', ['-r', '144', '-png', '-singlefile', file, out('poppler').replace(/\.png$/u, '')]);
  spawnSync('gs', ['-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-dPrinted', '-sDEVICE=png16m', '-r144',
    `-sOutputFile=${out('ghostscript')}`, file]);
  const result: Record<string, Img> = {};
  for (const name of ['mupdf', 'poppler', 'ghostscript']) result[name] = await decode(readFileSync(out(name)));
  return { scale, images: result };
}

async function editorImage(page: Page, info: TestInfo, stage: string) {
  const surface = (await surfaceOf(page).boundingBox())!;
  const path = info.outputPath(`${stage}-editor.png`);
  await page.screenshot({ path, clip: { x: surface.x, y: surface.y, width: surface.width, height: surface.height } });
  return { scale: await zoomOf(page), image: await decode(readFileSync(path)) };
}

/**
 * Saves, renders and compares every text box with the editor. Returns the differences (empty when every reader shows
 * what the editor shows) and records the file's entries and appearance programs.
 */
async function saveAndCompare(page: Page, info: TestInfo, stage: string, facts: Record<string, unknown>, expected: string[]) {
  await idle(page);
  const editor = await editorImage(page, info, stage);
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `frame-${stage}`);
  const file = info.outputPath(`${stage}.pdf`);
  writeFileSync(file, download.bytes);
  const items = freetexts(file);
  const { scale, images } = await renders(file, info, stage);
  const problems: string[] = [];
  const record: unknown[] = [];
  expect(items.map(item => item.kind), `${stage}: text boxes in the file`).toEqual(expected);
  const paper = pixel(editor.image, 4 * editor.scale, 4 * editor.scale); // the page itself, top left
  for (const [index, item] of items.entries()) {
    const label = `${stage} #${index + 1} ${item.kind}`;
    const inEditor = look(editor.image, editor.scale, item.box, item.border);
    const viewers: Record<string, ReturnType<typeof look>> = {};
    // The editor itself: a Box or Callout shows its border on every side and a white inside; a Typewriter neither.
    const framed = item.kind !== 'typewriter';
    const sides = (seen: ReturnType<typeof look>) => [seen.top, seen.bottom, seen.left, seen.right];
    if (framed !== sides(inEditor).every(value => value > 0)) problems.push(`${label}: editor frame ${JSON.stringify(inEditor)}`);
    for (const [name, image] of Object.entries(images)) {
      const seen = viewers[name] = look(image, scale, item.box, item.border);
      for (const [side, value] of Object.entries({ top: seen.top, bottom: seen.bottom, left: seen.left, right: seen.right })) {
        // Border width as drawn: within 0.5 pt (and a pixel) of the width in the file.
        // A callout's leader line leaves its box in the border colour, so only a lower bound there.
        const most = item.kind === 'callout' ? Infinity : item.width + 1.1;
        if (framed && !(value >= item.width - 0.6 && value <= most)) problems.push(`${label}: ${name} ${side} border ${value} pt, file says ${item.width}`);
        if (!framed && value > 0) problems.push(`${label}: ${name} ${side} border drawn`);
      }
      for (const [corner, colour] of seen.inside.entries()) {
        const want = inEditor.inside[corner];
        if (dist(colour, want) > 24) problems.push(`${label}: ${name} inside ${JSON.stringify(colour)}, editor ${JSON.stringify(want)}`);
      }
    }
    if (framed && item.background && dist(inEditor.inside[0], item.background) > 24) {
      problems.push(`${label}: editor background ${JSON.stringify(inEditor.inside[0])}, file /C ${JSON.stringify(item.background)}`);
    }
    if (!framed && inEditor.inside.some(colour => dist(colour, paper) > 24)) {
      problems.push(`${label}: typewriter has a background in the editor ${JSON.stringify(inEditor.inside)}`);
    }
    record.push({ ...item, inEditor, viewers });
  }
  facts[stage] = { items: record, problems };
  console.log(`TEXT BOX FRAME ${stage}: ${JSON.stringify(problems)}`);
  return { file, problems };
}

test('a text box keeps its frame and background in the saved PDF (MuPDF, Poppler, Ghostscript)', async ({ page }, info) => {
  const facts: Record<string, unknown> = {};
  const problems: string[] = [];
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await openFile(page, await greyPage(info));

  await placeTextBox(page, 'Box', { x: 60, y: 60 }, 'Rahmen rot Hg 1', { border: RED });
  await placeTextBox(page, 'Box', { x: 60, y: 140 }, 'Rahmen blau Hg 2', { border: BLUE });
  await placeTextBox(page, 'Typewriter', { x: 60, y: 220 }, 'Schreibmaschine 3');
  await placeCallout(page, { x: 480, y: 360 }, { x: 330, y: 300 }, 'Hinweis 4');
  const expected = ['box', 'box', 'typewriter', 'callout'];

  // 1. Right after placing.
  problems.push(...(await saveAndCompare(page, info, 'placed', facts, expected)).problems);

  // 2. Undo the callout and the typewriter, Redo both.
  for (const key of ['Control+z', 'Control+z', 'Control+Shift+z', 'Control+Shift+z']) {
    const before = await revision(page);
    await page.keyboard.press(key);
    await expect.poll(() => revision(page), { timeout: 30_000 }).not.toBe(before);
    await settle(page);
  }
  problems.push(...(await saveAndCompare(page, info, 'undo-redo', facts, expected)).problems);

  // 3. The red box's text colour changes (its appearance is generated again).
  await clickAt(page, { x: 80, y: 60 + SIZE * 0.7 }, { plain: true });
  await page.waitForTimeout(600);
  let panel = await openLayers(page, 'Properties');
  let before = await revision(page);
  await setColour(panel.locator('.oo-pdf-layer-item.is-active').first().getByLabel('Color', { exact: true }).first(), '#2b8a3e');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  const recoloured = await saveAndCompare(page, info, 'text-colour', facts, expected);
  problems.push(...recoloured.problems);

  // 4. Cold reopen of the saved file: as it opens, then the blue box's text size changed. Where the reopened box is
  // offered as a custom appearance (main before the fix, whose Save had rewritten it), it is made editable first: the
  // replacement keeps frame, border and background. With the native appearance kept it is editable right away.
  await openFile(page, recoloured.file);
  problems.push(...(await saveAndCompare(page, info, 'reopened', facts, expected)).problems);
  await clickAt(page, { x: 80, y: 140 + SIZE * 0.7 }, { plain: true });
  await page.waitForTimeout(600);
  panel = await openLayers(page, 'Properties');
  const row = panel.locator('.oo-pdf-layer-item.is-active').first();
  const replace = row.getByRole('button', { name: 'Replace appearance and make editable', exact: true });
  await expect(row.locator('input[aria-label="Size"]').or(replace).first()).toBeVisible({ timeout: 20_000 });
  facts.reopenedCustomAppearance = await replace.isVisible();
  if (facts.reopenedCustomAppearance) {
    before = await revision(page);
    await replace.click();
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
    await settle(page);
    problems.push(...(await saveAndCompare(page, info, 'reopened-editable', facts, expected)).problems);
    await clickAt(page, { x: 80, y: 140 + SIZE * 0.7 }, { plain: true });
    await page.waitForTimeout(600);
    panel = await openLayers(page, 'Properties');
  }
  before = await revision(page);
  const size = panel.locator('.oo-pdf-layer-item.is-active').first().locator('input[aria-label="Size"]').first();
  await size.fill(String(SIZE + 4));
  await size.press('Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  problems.push(...(await saveAndCompare(page, info, 'reopened-size', facts, expected)).problems);

  writeFileSync(info.outputPath('facts.json'), JSON.stringify(facts, null, 2));
  expect(problems).toEqual([]);
});

// What the FreeText probe did (its Box lost frame and background there): a page text first, then a Typewriter, then a
// Box with the same text, both with the bar's text colour black and 24 pt, on a grey page and on a blank white one (no
// content stream); then each of the three selected with Properties open and double-clicked into editing and left
// again. The file is saved and compared after every step. On main the Box lost its frame and background on Save: the
// export repair matched new text boxes by their text and painted the Box with the Typewriter's transparent style.
for (const paper of ['grey', 'blank'] as const) test(`a Box placed after a Typewriter keeps its frame through selection and editing (${paper} page)`, async ({ page }, info) => {
  const facts: Record<string, unknown> = {};
  const problems: string[] = [];
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  if (paper === 'grey') await openFile(page, await greyPage(info));
  else {
    const file = info.outputPath('blank.pdf');
    const doc = await PDFDocument.create();
    doc.addPage([PAGE.width, PAGE.height]);
    writeFileSync(file, await doc.save({ useObjectStreams: false }));
    await openFile(page, file);
  }

  const before = await revision(page);
  await selectPdfTool(page, 'Text');
  const bar = page.getByLabel('Text options', { exact: true });
  await setColour(bar.getByLabel('Color', { exact: true }), '#000000');
  const field = bar.locator('input[aria-label="Size"]').first();
  await field.fill('24');
  await field.press('Enter');
  await clickAt(page, { x: 60, y: 60 }, { plain: true });
  await expect(page.locator('.oo-pdf-inline-textarea').first()).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('Beschriftung Hg 123', { delay: 15 });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  await page.keyboard.press('Escape');
  await placeTextBox(page, 'Typewriter', { x: 60, y: 160 }, 'Beschriftung Hg 123', { textColour: '#000000', size: 24 });
  await placeTextBox(page, 'Box', { x: 60, y: 260 }, 'Beschriftung Hg 123', { textColour: '#000000', size: 24 });
  const expected = ['typewriter', 'box'];
  problems.push(...(await saveAndCompare(page, info, 'placed', facts, expected)).problems);

  for (const [name, y] of [['page-text', 60], ['typewriter', 160], ['box', 260]] as const) {
    await clickAt(page, { x: 90, y: y + 24 * 0.6 }, { plain: true });
    await page.waitForTimeout(800);
    await openLayers(page, 'Properties');
    await page.keyboard.press('Escape');
    problems.push(...(await saveAndCompare(page, info, `selected-${name}`, facts, expected)).problems);
    const surface = (await surfaceOf(page).boundingBox())!;
    const zoom = surface.width / PAGE.width;
    await page.mouse.dblclick(surface.x + 90 * zoom, surface.y + (y + 24 * 0.6) * zoom);
    await page.waitForTimeout(900);
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await settle(page);
    problems.push(...(await saveAndCompare(page, info, `edited-${name}`, facts, expected)).problems);
  }

  writeFileSync(info.outputPath('facts.json'), JSON.stringify(facts, null, 2));
  expect(problems).toEqual([]);
});
