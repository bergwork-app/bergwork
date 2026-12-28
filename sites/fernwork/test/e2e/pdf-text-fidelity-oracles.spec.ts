import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

// Fidelity oracles (PDF-T8, PDF-F1): opening the inline text editor must not change a single pixel of the line. PDFium
// draws the line while it is edited, so "editor open" is the page itself; Esc gives the page back unchanged. Typical
// lines on one page: Helvetica (Base-14), Times 9 pt, a non-embedded CAD Arial turned 301° on a grey fill ("Neubau
// Rampe", the user's CAD plan label), and a label set with horizontal scaling (Tz 66.6 %).
// FIDELITY_RENDERER=dom runs the same oracles against the DOM editor (red: it draws with other fonts and metrics).

const RENDERER = process.env.FIDELITY_RENDERER === 'dom' ? 'dom' : 'pdfium';

async function oraclePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([320, 220]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const times = await pdf.embedFont(StandardFonts.TimesRoman);
  const context = pdf.context;
  const widths: number[] = [];
  for (let code = 32; code <= 126; code += 1) widths.push(Math.round(helvetica.widthOfTextAtSize(String.fromCharCode(code), 1000)));
  const arial = context.register(context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
    Widths: widths, FontDescriptor: context.register(context.obj({
      Type: 'FontDescriptor', FontName: 'Arial', Flags: 32, FontBBox: [-665, -325, 2000, 1040],
      ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: 80,
    })),
  }));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: helvetica.ref, F2: times.ref, F3: arial } }));
  const radians = 301 * Math.PI / 180;
  const [cos, sin, minusSin] = [Math.cos(radians), Math.sin(radians), -Math.sin(radians)].map(value => value.toFixed(6));
  const ops = [
    'q 0.85 g 200 40 110 170 re f Q',
    'BT /F1 14 Tf 0 g 1 0 0 1 20 190 Tm (Helvetica Zeile 2026) Tj ET',
    'BT /F2 9 Tf 0.1 0.1 0.5 rg 1 0 0 1 20 160 Tm (Times am Rand, neun Punkt) Tj ET',
    'BT /F1 20 Tf 66.632 Tz 0 g 1 0 0 1 20 110 Tm (788.70) Tj ET',
    `BT /F3 9 Tf 0 g ${cos} ${sin} ${minusSin} ${cos} 225 190 Tm (Neubau Rampe) Tj ET`,
  ].join('\n');
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(ops)));
  return pdf.save({ useObjectStreams: false });
}

// Only the page and the text drawn on it: no frame, handles, caret or selection.
const TEXT_ONLY_CSS = `
.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, [role="tooltip"], .oo-pdf-hit-cycle-hint, .oo-pdf-stack-chip, .oo-pdf-mini-stat { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
.oo-pdf-textbox.is-selected::before { display: none !important; }
.oo-pdf-oriented-hit-surface { opacity: 0 !important; }
.oo-pdf-textbox textarea { border-color: transparent !important; caret-color: transparent !important; box-shadow: none !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection { display: none !important; }
`;

// Pixels that differ by more than 24 in any channel.
async function differingPixels(page: Page, before: Buffer, after: Buffer) {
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
    let differing = 0;
    for (let index = 0; index < pa.length; index += 4) {
      if (Math.max(Math.abs(pa[index] - pb[index]), Math.abs(pa[index + 1] - pb[index + 1]),
        Math.abs(pa[index + 2] - pb[index + 2])) > 24) differing += 1;
    }
    return differing;
  }, [before.toString('base64'), after.toString('base64')]);
}

const CASES = [
  { text: 'Helvetica Zeile 2026', selector: '.oo-pdf-textbox[data-source-text="Helvetica Zeile 2026"]' },
  { text: 'Times am Rand, neun Punkt', selector: '.oo-pdf-textbox[data-source-text="Times am Rand, neun Punkt"]' },
  { text: '788.70', selector: '.oo-pdf-textbox[data-source-text="788.70"]' },
  { text: 'Neubau Rampe', selector: '.oo-pdf-textbox.has-oriented-hit-surface[data-source-text="Neubau Rampe"]', turned: true },
];

test('fidelity oracles: the open text editor is the page, pixel for pixel (PDF-T8)', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const fixture = testInfo.outputPath('fidelity-oracles.pdf');
  writeFileSync(fixture, await oraclePdf());
  await page.goto('/');
  await page.evaluate(renderer => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-pdf-text-edit-renderer', renderer);
      sessionStorage.clear(); } catch {}
  }, RENDERER);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 30_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.addStyleTag({ content: TEXT_ONLY_CSS });
  const results: Record<string, number> = {};
  for (const sample of CASES) {
    const line = page.locator(sample.selector);
    await line.scrollIntoViewIfNeeded();
    const box = (await line.boundingBox())!;
    const grow = sample.turned ? 1.4 : 1.15;
    const clip = { x: box.x - 8, y: box.y - 8, width: box.width * grow + 16, height: box.height * (sample.turned ? grow : 1) + 16 };
    await page.mouse.move(2, 2);
    await page.waitForTimeout(150);
    const pageShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    const logged = await page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []).length);
    await line.dblclick();
    const field = page.locator('.oo-pdf-textbox textarea');
    await expect(field).toBeFocused({ timeout: 10_000 });
    if (RENDERER === 'pdfium') {
      await expect.poll(() => page.evaluate(([from, text]) => ((window as any).__fernworkTextEditPreviewLog || []).slice(from as number)
        .some((entry: any) => entry.text === text && entry.supported && entry.paintedAt), [logged, sample.text]), { timeout: 15_000 }).toBe(true);
    } else {
      await page.waitForTimeout(500);
    }
    await page.mouse.move(2, 2);
    await page.waitForTimeout(150);
    const editorShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath(`${sample.text.replace(/\W+/gu, '-')}-page.png`), pageShot);
    writeFileSync(testInfo.outputPath(`${sample.text.replace(/\W+/gu, '-')}-editor.png`), editorShot);
    results[sample.text] = await differingPixels(page, pageShot, editorShot);
    await page.keyboard.press('Escape');
    await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 10_000 });
  }
  testInfo.annotations.push({ type: 'differing-pixels', description: JSON.stringify(results) });
  expect(results).toEqual(Object.fromEntries(CASES.map(sample => [sample.text, 0])));
});
