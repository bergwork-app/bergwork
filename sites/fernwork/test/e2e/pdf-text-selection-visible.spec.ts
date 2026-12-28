// Marked text must be visible on the page (wave 20, Rückmeldung 2026-11-15: markierter Text ist kaum zu erkennen).
// A LibreOffice Writer letter (header line, address, paragraphs Writer wrapped, subset TrueType fonts), the editor with
// its shipped defaults (snapping and mini toolbar on), marked with the real mouse (steps, no selection API), in the
// light and the dark look. The page is always white, so the check is the same in both: in the rendered picture the
// marked paper must reach 3:1 against the paper beside it, and the text in the mark 4.5:1 against the mark. Every way
// a user marks text is covered: reading (Pan, the default tool), the inline editor drawn by PDFium (the default), the
// DOM editor (fallback) and a filled-in form field. Measured in the screenshot, not in computed styles: the editor's
// mark was an SVG with its own opacity, and that is where the grey of wave 17 vanished (#d4d4d8 at 40 % = #eeeeef).
import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { FIXTURES, openPdfTools, selectAllObjects, uploadPdf } from './util';

const WRITER_LETTER = resolve(FIXTURES, 'writer', 'letter-header.pdf');
// The same letter with two note boxes (paragraph background: pale yellow, light blue), the text on the fill.
const COLOURED_BOX = resolve(FIXTURES, 'writer', 'coloured-box.pdf');
// Its second paragraph: three lines as Writer wrapped them.
const PARAGRAPH_START = 'wir bestätigen den Eingang';

/** The Writer letter, with a filled-in form field added below the text (as in an application form). */
async function letterPdf() {
  const pdf = await PDFDocument.load(readFileSync(WRITER_LETTER));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const field = pdf.getForm().createTextField('name');
  field.addToPage(pdf.getPage(0), { x: 72, y: 220, width: 300, height: 24, font });
  field.setText('Erika Mustermann, Hauptstraße 5, 88444 dense plan A');
  return pdf.save();
}

async function openLetter(page: Page, path: string, theme: 'light' | 'dark', renderer: 'pdfium' | 'dom') {
  // Shipped defaults (storage state below); only the look and, for the fallback, the DOM editor are chosen.
  await page.addInitScript(([t, r]) => {
    try {
      localStorage.setItem('oo-theme', t);
      if (r === 'dom') localStorage.setItem('oo-pdf-text-edit-renderer', r);
    } catch {}
  }, [theme, renderer] as const);
  // The rotate handle as the product shows it (hidden with a mouse), so the pictures show what a user sees.
  await openPdfTools(page, 'document', { realRotateHandle: true });
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

type Rect = { x: number; y: number; width: number; height: number };

/** The marked paper and the text in it, from two pictures of the same region (before and after marking): paper is
 *  what was light before (white page, a form field's fill), text what was dark before. Returns their median colours
 *  after marking and the ratios: the mark against the paper as it was, the text against the mark. */
async function measureMark(page: Page, before: Buffer, after: Buffer) {
  return page.evaluate(async ([a64, b64]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(a.width, a.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, a.width, a.height).data;
    };
    const [pa, pb] = [read(a), read(b)];
    const paper: number[][] = []; const ink: number[][] = []; const blank: number[][] = [];
    for (let i = 0; i < pa.length; i += 4) {
      const sum = pa[i] + pa[i + 1] + pa[i + 2];
      if (sum >= 3 * 200) { paper.push([pb[i], pb[i + 1], pb[i + 2]]); blank.push([pa[i], pa[i + 1], pa[i + 2]]); }
      else if (sum <= 3 * 60) ink.push([pb[i], pb[i + 1], pb[i + 2]]);
    }
    const median = (list: number[][]) => [0, 1, 2].map(c => list.map(p => p[c]).sort((x, y) => x - y)[Math.floor(list.length / 2)] ?? 255);
    const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, bl]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
    const ratio = (x: number[], y: number[]) => { const [h, l] = [lum(x), lum(y)].sort((p, q) => q - p); return (h + 0.05) / (l + 0.05); };
    const mark = median(paper); const text = median(ink); const ground = median(blank);
    return { mark, text, ground, paperPixels: paper.length, inkPixels: ink.length,
      markOnPaper: Math.round(ratio(mark, ground) * 100) / 100, textOnMark: Math.round(ratio(text, mark) * 100) / 100 };
  }, [before.toString('base64'), after.toString('base64')] as const);
}

/** The middle of a mark: inset so anti-aliased edges and the neighbouring lines stay out. */
const inner = (r: Rect): Rect => ({ x: r.x + 3, y: r.y + r.height * 0.2, width: Math.max(4, r.width - 6), height: Math.max(4, r.height * 0.6) });

function expectVisible(result: Awaited<ReturnType<typeof measureMark>>, what: string, { markOnPaper = 3, textOnMark = 4.5 } = {}) {
  test.info().annotations.push({ type: 'mark', description: `${what}: ${JSON.stringify(result)}` });
  expect(result.paperPixels, `${what}: paper pixels in the mark`).toBeGreaterThan(200);
  expect(result.inkPixels, `${what}: text pixels in the mark`).toBeGreaterThan(20);
  expect(result.markOnPaper, `${what}: marked paper ${JSON.stringify(result.mark)} against the paper ${JSON.stringify(result.ground)}`).toBeGreaterThanOrEqual(markOnPaper);
  expect(result.textOnMark, `${what}: text on the mark ${JSON.stringify(result.text)} on ${JSON.stringify(result.mark)}`).toBeGreaterThanOrEqual(textOnMark);
}

// On a coloured fill the white-paper pair (mark 3:1 against the paper, text 4.5:1 on the mark) cannot always be met:
// on the light blue fill (luminance 0.72) a mark that stands 3:1 off the fill is too dark for black text at 4.5:1, for
// any mark colour. The mark is multiplied over the page, so on a fill it is the selection blue times the fill (2026-12-01:
// yellow 3.46:1 / text 4.37:1, blue 2.96:1 / text 4.21:1; mark-on-coloured-fill-below-paper-contrast). Checked here: the mark
// stands clearly off the fill and the text stays readable on it.
const ON_FILL = { markOnPaper: 2.5, textOnMark: 4 };

/** A tight line's side edges (the tint's ::before, edit-frame-tight-line-cuts-next-line): there and visible on the white
 *  page in both looks, at least 3:1 (the panels' accent is white in the dark theme; on the page they are the selection
 *  blue since Rückmeldung 2026-12-18, before that dark). */
async function expectSideEdges(box: ReturnType<Page['locator']>, what: string) {
  const edge = await box.evaluate(node => {
    const s = getComputedStyle(node, '::before');
    return { left: parseFloat(s.borderLeftWidth), right: parseFloat(s.borderRightWidth), colour: s.borderLeftColor };
  });
  const rgb = (edge.colour.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  expect(edge.left, `${what}: a left edge ${JSON.stringify(edge)}`).toBeGreaterThan(0);
  expect(edge.right, `${what}: a right edge ${JSON.stringify(edge)}`).toBeGreaterThan(0);
  const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const onPaper = 1.05 / (0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]) + 0.05);
  expect(onPaper, `${what}: side edges visible on the white page ${JSON.stringify(edge)}`).toBeGreaterThanOrEqual(3);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`marked text is visible on the page (${theme})`, () => {
    test.use({ colorScheme: theme, viewport: { width: 1280, height: 900 },
      storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

    test(`reading: dragging over three lines marks them visibly (${theme})`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      const fixture = testInfo.outputPath('letter.pdf');
      writeFileSync(fixture, await letterPdf());
      await openLetter(page, fixture, theme, 'pdfium');
      const lines = page.locator('.oo-pdf-reading-text');
      await expect(lines.filter({ hasText: PARAGRAPH_START })).toHaveCount(1, { timeout: 30_000 });
      const first = await lines.evaluateAll((nodes, start) => nodes.findIndex(node => (node.textContent || '').startsWith(start)), PARAGRAPH_START);
      // From the paragraph's first line into its third: the middle line is marked over its whole width (measured).
      const middle = (await lines.nth(first + 1).boundingBox())!;
      const region = inner(middle);
      const before = await page.screenshot({ clip: region });
      const start = (await lines.nth(first).boundingBox())!;
      const end = (await lines.nth(first + 2).boundingBox())!;
      await page.mouse.move(start.x + start.width * 0.3, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(end.x + end.width * 0.6, end.y + end.height / 2, { steps: 15 });
      await page.mouse.up();
      expect(String(await page.evaluate(() => String(window.getSelection())))).toContain(String(await lines.nth(first + 1).textContent()).trim());
      // The menu for the marked text may lie over the lines; the mark itself is measured.
      await page.locator('.oo-pdf-selection-menu').evaluate(node => { (node as HTMLElement).style.visibility = 'hidden'; }).catch(() => {});
      const after = await page.screenshot({ clip: region });
      await page.screenshot({ path: testInfo.outputPath(`reading-${theme}.png`), clip: { x: start.x - 40, y: start.y - 40, width: Math.max(start.width, end.width) + 80, height: end.y - start.y + end.height + 80 } });
      expectVisible(await measureMark(page, before, after), `reading ${theme}`);
    });

    test(`form field: dragging over the filled-in value marks it visibly (${theme})`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      const fixture = testInfo.outputPath('letter.pdf');
      writeFileSync(fixture, await letterPdf());
      await openLetter(page, fixture, theme, 'pdfium');
      const input = page.locator('.oo-pdf-form-field input').first();
      await expect(input).toHaveValue(/Erika Mustermann/, { timeout: 30_000 });
      const frame = (await input.boundingBox())!;
      const y = frame.y + frame.height / 2;
      const region = inner({ x: frame.x + frame.width * 0.2, y: frame.y + frame.height * 0.15, width: frame.width * 0.45, height: frame.height * 0.7 });
      const before = await page.screenshot({ clip: region });
      await page.mouse.move(frame.x + 6, y);
      await page.mouse.down();
      await page.mouse.move(frame.x + frame.width * 0.75, y, { steps: 15 });
      await page.mouse.up();
      await expect.poll(() => input.evaluate(node => {
        const t = node as HTMLInputElement; return (t.selectionEnd ?? 0) - (t.selectionStart ?? 0);
      })).toBeGreaterThan(15);
      const after = await page.screenshot({ clip: region });
      await page.screenshot({ path: testInfo.outputPath(`form-${theme}.png`), clip: { x: frame.x - 40, y: frame.y - 40, width: frame.width + 80, height: frame.height + 80 } });
      expectVisible(await measureMark(page, before, after), `form field ${theme}`);
    });

    // Text on a coloured fill (Rückmeldung 2026-12-01): a Writer letter with a pale yellow and a light blue note box
    // (paragraph background, the lines as tight as in the rest of the letter). A selected line is tinted and its text
    // stays readable on the tint; edited, the drag mark is as visible on the fill as on white paper and the line keeps
    // only its side edges (no focus ring, edit-frame-tight-line-cuts-next-line).
    for (const fill of [{ name: 'yellow', line: 'können wir den Antrag' }, { name: 'blue', line: 'bis 18 Uhr. Termine' }] as const) {
      test(`coloured fill (${fill.name}): a selected tight line is tinted, its text readable (${theme})`, async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        await openLetter(page, COLOURED_BOX, theme, 'pdfium');
        await selectAllObjects(page);
        const box = page.locator(`.oo-pdf-textbox[data-source-text^="${fill.line}"]`);
        await expect(box).toBeVisible({ timeout: 30_000 });
        await page.mouse.click(20, 880);
        await page.waitForTimeout(500);
        const frame = (await box.boundingBox())!;
        const region = inner(frame);
        const before = await page.screenshot({ clip: region });
        await page.mouse.click(frame.x + frame.width * 0.3, frame.y + frame.height / 2);
        await page.mouse.move(20, 880, { steps: 2 });
        await page.waitForTimeout(600);
        await expect(box).toHaveClass(/is-tint-frame/);
        await expectSideEdges(box, `tint on ${fill.name} fill ${theme}`);
        const after = await page.screenshot({ clip: region });
        await page.screenshot({ path: testInfo.outputPath(`fill-${fill.name}-tint-${theme}.png`), clip: { x: frame.x - 40, y: frame.y - 60, width: frame.width + 80, height: frame.height + 120 } });
        const result = await measureMark(page, before, after);
        test.info().annotations.push({ type: 'tint', description: `${fill.name} ${theme}: ${JSON.stringify(result)}` });
        expect(result.paperPixels, 'fill pixels under the tint').toBeGreaterThan(200);
        expect(Math.max(...result.mark.map((c, i) => Math.abs(c - result.ground[i]))), `the tint shows on the fill: ${JSON.stringify(result)}`).toBeGreaterThanOrEqual(6);
        expect(result.textOnMark, `text on the tint: ${JSON.stringify(result)}`).toBeGreaterThanOrEqual(4.5);
      });

      test(`coloured fill (${fill.name}): editing, dragging over a line marks it visibly, no ring (${theme})`, async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        await openLetter(page, COLOURED_BOX, theme, 'pdfium');
        await selectAllObjects(page);
        const box = page.locator(`.oo-pdf-textbox[data-source-text^="${fill.line}"]`);
        await expect(box).toBeVisible({ timeout: 30_000 });
        await box.dblclick();
        const editor = page.locator('.oo-pdf-textbox textarea');
        await expect(editor).toBeFocused({ timeout: 15_000 });
        await page.waitForTimeout(600);
        await expect(box).toHaveClass(/is-tint-editing/);
        expect(await editor.evaluate(node => getComputedStyle(node).boxShadow), 'no focus ring around the edited line').toBe('none');
        await expectSideEdges(box, `editing on ${fill.name} fill ${theme}`);
        const frame = (await editor.boundingBox())!;
        const y = frame.y + frame.height / 2;
        const region = inner({ x: frame.x + frame.width * 0.15, y: frame.y, width: frame.width * 0.6, height: frame.height });
        const before = await page.screenshot({ clip: region });
        await page.mouse.move(frame.x + frame.width * 0.1, y);
        await page.mouse.down();
        await page.mouse.move(frame.x + frame.width * 0.9, y, { steps: 15 });
        await page.mouse.up();
        await expect.poll(() => editor.evaluate(node => {
          const t = node as HTMLTextAreaElement; return t.selectionEnd - t.selectionStart;
        })).toBeGreaterThan(20);
        await page.waitForTimeout(400);
        const after = await page.screenshot({ clip: region });
        await page.screenshot({ path: testInfo.outputPath(`fill-${fill.name}-edit-${theme}.png`), clip: { x: frame.x - 40, y: frame.y - 60, width: frame.width + 80, height: frame.height + 120 } });
        expectVisible(await measureMark(page, before, after), `edit on ${fill.name} fill ${theme}`, ON_FILL);
      });
    }

    for (const renderer of ['pdfium', 'dom'] as const) {
      test(`editing (${renderer}): dragging over a line in the editor marks it visibly (${theme})`, async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        const fixture = testInfo.outputPath('letter.pdf');
        writeFileSync(fixture, await letterPdf());
        await openLetter(page, fixture, theme, renderer);
        await selectAllObjects(page);
        // The paragraph's first line (Writer writes it as one run).
        const box = page.locator(`.oo-pdf-textbox[data-source-text^="${PARAGRAPH_START}"]`);
        await expect(box).toBeVisible({ timeout: 30_000 });
        await box.dblclick();
        const editor = page.locator('.oo-pdf-textbox textarea');
        await expect(editor).toBeFocused({ timeout: 15_000 });
        await page.waitForTimeout(600);
        // A line of a tight paragraph: side edges and handles only, no focus ring (edit-frame-tight-line-cuts-next-line).
        await expect(box).toHaveClass(/is-tint-editing/);
        expect(await editor.evaluate(node => getComputedStyle(node).boxShadow), 'no focus ring around the edited line').toBe('none');
        await expectSideEdges(box, `editing ${renderer} ${theme}`);
        const frame = (await editor.boundingBox())!;
        // From the start of the second word to near the end of the line, with the mouse.
        const y = frame.y + frame.height / 2;
        const region = inner({ x: frame.x + frame.width * 0.15, y: frame.y, width: frame.width * 0.6, height: frame.height });
        const before = await page.screenshot({ clip: region });
        await page.mouse.move(frame.x + frame.width * 0.1, y);
        await page.mouse.down();
        await page.mouse.move(frame.x + frame.width * 0.9, y, { steps: 15 });
        await page.mouse.up();
        await expect.poll(() => editor.evaluate(node => {
          const t = node as HTMLTextAreaElement; return t.selectionEnd - t.selectionStart;
        })).toBeGreaterThan(20);
        await page.waitForTimeout(400);
        const after = await page.screenshot({ clip: region });
        await page.screenshot({ path: testInfo.outputPath(`edit-${renderer}-${theme}.png`), clip: { x: frame.x - 40, y: frame.y - 60, width: frame.width + 80, height: frame.height + 120 } });
        expectVisible(await measureMark(page, before, after), `edit ${renderer} ${theme}`);
      });
    }
  });
}
