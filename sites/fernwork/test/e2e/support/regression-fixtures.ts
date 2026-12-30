import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { privatePdf, REPO_ROOT } from '../util';

type Sample = 'site-plan' | 'chart-page' | 'processing-report' | 'questionnaire' | 'schedule';

// Always run the generated case. A locally configured document adds a second
// run of the same assertions, without changing which file the first run uses.
export function pdfVariants(sample: Sample) {
  const local = privatePdf(sample);
  const variants = [{
    suffix: '', generated: true,
    open: (page: Page, info: TestInfo) => generate(sample, page, info.outputPath(sample + '.pdf')),
  }];
  if (existsSync(local)) variants.push({ suffix: ' (local)', generated: false, open: async () => local });
  return variants;
}

async function generate(sample: Sample, browserPage: Page, path: string) {
  if (sample === 'processing-report') {
    // Use Chromium's own subsetting and CID mapping. The body provides all
    // letters of the replacement word without including a second title.
    const font = readFileSync(join(REPO_ROOT, '../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf'));
    await browserPage.setContent(`<style>
      @font-face { font-family: Report; src: url(data:font/ttf;base64,${font.toString('base64')}); }
      body { font: 16px Report; margin: 60px; } h1 { font-weight: normal; }
    </style><h1>Annual Review Project</h1><p>Results and revised estimates for the next cycle.</p>`);
    await browserPage.evaluate(async () => { await document.fonts.ready; });
    const pdf = await PDFDocument.load(await browserPage.pdf({ path, format: 'A4' }));
    const dictionaries = pdf.context.enumerateIndirectObjects().map(([, object]) => object)
      .filter((object): object is PDFDict => object instanceof PDFDict);
    if (!dictionaries.some(dict => String(dict.get(PDFName.of('Subtype'))) === '/CIDFontType2')
      || !dictionaries.some(dict => dict.has(PDFName.of('FontFile2')))) {
      throw new Error('Expected a Chromium report with an embedded CID TrueType font.');
    }
    return path;
  }

  const pdf = await PDFDocument.create();
  const page = pdf.addPage(sample === 'site-plan' ? [595, 842] : [540, 400]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const context = pdf.context;
  const resources = context.obj({ Font: { F: font.ref } });
  page.node.set(PDFName.of('Resources'), resources);
  const commands: string[] = [];
  if (sample === 'chart-page') {
    // Two independent, asymmetric image XObjects. Both are large enough for
    // an un-restored rotation to change more than 0.2% of the page.
    const images = context.obj({});
    resources.set(PDFName.of('XObject'), images);
    commands.push('BT /F 20 Tf 40 340 Td (Weekly totals) Tj ET');
    for (const [index, bars] of [[15, 30, 8, 24], [29, 11, 25, 16]].entries()) {
      const pixels = Buffer.alloc(64 * 40 * 3, 240);
      for (let x = 0; x < 64; x++) {
        if (x % 16 < 3) continue;
        for (let y = 40 - bars[Math.floor(x / 16)]; y < 40; y++) {
          pixels.set(index ? [40, 100, 160] : [140, 50, 80], (64 * y + x) * 3);
        }
      }
      images.set(PDFName.of('Bars' + index), context.register(context.flateStream(pixels, {
        Type: 'XObject', Subtype: 'Image', Width: 64, Height: 40, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
      })));
      commands.push(`q 192 0 0 120 ${40 + index * 260} 150 cm /Bars${index} Do Q`);
    }
  } else if (sample === 'site-plan') {
    // Seating plan with per-letter positioning and a wide gap after the label.
    commands.push('BT /F 12 Tf 40 760 Td [(R) 20 (o) -15 (o) 12 (m) -20 (:) -2500 (A) 25 (m) -15 (b) 12 (e) -12 (r)] TJ ET',
      '40 400 500 300 re S', 'BT /F 18 Tf 245 660 Td (Stage) Tj ET');
    for (let y = 440; y <= 600; y += 40) {
      for (let x = 80; x < 520; x += 40) commands.push(`${x} ${y} 20 16 re S`);
    }
  } else if (sample === 'questionnaire') {
    commands.push('BT /F 24 Tf 40 315 Td [(Which ) -20 (option ) 15 (fits?)] TJ ET',
      '40 230 20 20 re S 40 180 20 20 re S', 'BT /F 16 Tf 80 235 Td (First) Tj 0 -50 Td (Second) Tj ET');
  } else {
    commands.push('40 140 460 180 re S 40 230 m 500 230 l S 150 140 m 150 320 l S',
      'BT /F 18 Tf 60 270 Td (10:00) Tj 0 -90 Td (11:00) Tj ET',
      'BT /F 24 Tf 175 270 Td (Opening session) Tj ET', 'BT /F 24 Tf 175 180 Td (Break) Tj ET');
  }
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(commands.join('\n'))));
  writeFileSync(path, await pdf.save());
  return path;
}
