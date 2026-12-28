// U1a (Umbau "eine Identität, ein Zustand"): the page inspection lists the page's text lines from PDFium (`textLines`,
// pdfium-worker.js inspectionTextLines), so the clickable texts can come from PDFium in U1b. Oracle: today's list of
// clickable texts on the page (the `.oo-pdf-textbox` rows: PDF.js runs merged by normalizePdfTextItems, native runs
// collapsed, validated frames as one row). Each row and each line is matched by its text and place:
//   same      - one row and one line with the same text at the same place
//   finer     - one row that PDFium splits into several lines (PDFium would offer fragments)
//   coarser   - one PDFium line that the page shows as several rows
//   otherText - a row and a line at the same place with different text
//   rowOnly / lineOnly - only one side has it
// The generated files must show exactly the deviations listed in KNOWN (each with its reason), nothing else; the
// private dense map only reports its counts (no text leaves the machine).
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { appendReport, DENSE_PLAN_A } from './support/editor';
import { open } from './support/office-drag';
import { wordLikeFixture, skiaType3Fixture, rotatedFixture, textFrameFixture } from '../helpers/text-line-fixtures.mjs';
import { inspectionWorker } from '../helpers/inspection-worker.mjs';

test.use({ trace: 'off', video: 'off' });

type Box = { left: number; right: number; bottom: number; top: number };
type Entry = { text: string; box: Box };
type Deviation = { kind: 'finer' | 'coarser' | 'otherText' | 'rowOnly' | 'lineOnly'; rows: string[]; lines: string[] };

const compact = (text: string) => String(text || '').replace(/\s+/gu, '');
const center = (box: Box) => ({ x: (box.left + box.right) / 2, y: (box.bottom + box.top) / 2 });
const inside = (point: { x: number; y: number }, box: Box, pad = 2) =>
  point.x >= box.left - pad && point.x <= box.right + pad && point.y >= box.bottom - pad && point.y <= box.top + pad;
const overlapRatio = (a: Box, b: Box) => {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom));
  const smaller = Math.max(1e-6, Math.min((a.right - a.left) * (a.top - a.bottom), (b.right - b.left) * (b.top - b.bottom)));
  return (w * h) / smaller;
};

/** The comparison (pure): rows of the page against PDFium lines, in PDF user space. */
export function compareLines(rows: Entry[], lines: Entry[]) {
  const freeRows = new Set(rows.map((_, index) => index));
  const freeLines = new Set(lines.map((_, index) => index));
  let same = 0;
  for (const [rowIndex, row] of rows.entries()) {
    const at = center(row.box);
    const match = [...freeLines].find(lineIndex => compact(lines[lineIndex].text) === compact(row.text) &&
      (inside(center(lines[lineIndex].box), row.box, 3) || inside(at, lines[lineIndex].box, 3)));
    if (match == null) continue;
    freeRows.delete(rowIndex);
    freeLines.delete(match);
    same += 1;
  }
  const deviations: Deviation[] = [];
  const pieces = (whole: Entry, parts: Set<number>, list: Entry[]) => [...parts]
    .filter(index => inside(center(list[index].box), whole.box) && compact(list[index].text) &&
      compact(whole.text).includes(compact(list[index].text)))
    .sort((a, b) => compact(whole.text).indexOf(compact(list[a].text)) - compact(whole.text).indexOf(compact(list[b].text)));
  for (const rowIndex of [...freeRows]) {
    const parts = pieces(rows[rowIndex], freeLines, lines);
    if (parts.length < 2 || parts.map(index => compact(lines[index].text)).join('') !== compact(rows[rowIndex].text)) continue;
    deviations.push({ kind: 'finer', rows: [rows[rowIndex].text], lines: parts.map(index => lines[index].text) });
    freeRows.delete(rowIndex);
    parts.forEach(index => freeLines.delete(index));
  }
  for (const lineIndex of [...freeLines]) {
    const parts = pieces(lines[lineIndex], freeRows, rows);
    if (parts.length < 2 || parts.map(index => compact(rows[index].text)).join('') !== compact(lines[lineIndex].text)) continue;
    deviations.push({ kind: 'coarser', rows: parts.map(index => rows[index].text), lines: [lines[lineIndex].text] });
    freeLines.delete(lineIndex);
    parts.forEach(index => freeRows.delete(index));
  }
  for (const rowIndex of [...freeRows]) {
    const lineIndex = [...freeLines].find(index => overlapRatio(rows[rowIndex].box, lines[index].box) > 0.5);
    if (lineIndex == null) continue;
    deviations.push({ kind: 'otherText', rows: [rows[rowIndex].text], lines: [lines[lineIndex].text] });
    freeRows.delete(rowIndex);
    freeLines.delete(lineIndex);
  }
  for (const rowIndex of freeRows) deviations.push({ kind: 'rowOnly', rows: [rows[rowIndex].text], lines: [] });
  for (const lineIndex of freeLines) deviations.push({ kind: 'lineOnly', rows: [], lines: [lines[lineIndex].text] });
  return { rows: rows.length, lines: lines.length, same, deviations };
}

/** The page's rows (`.oo-pdf-textbox`) and the inspection's lines of page `pageIndex`, both in PDF user space. */
async function pageLines(page: Page, pageIndex = 0) {
  // The rows come after the page's inspection; wait until their number has settled.
  let previous = -1;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await page.locator('.oo-pdf-sheet').nth(pageIndex).locator('.oo-pdf-textbox').count();
    if (count > 0 && count === previous) break;
    previous = count;
    await page.waitForTimeout(500);
  }
  return page.evaluate(async index => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine) throw new Error('PDFium debug runtime is required');
    const inspection = await engine.inspectPage({ pageIndex: index });
    if (Number(inspection.rotation || 0) !== 0) throw new Error('the oracle reads upright pages only');
    const sheet = document.querySelectorAll('.oo-pdf-sheet')[index];
    const surface = sheet.querySelector('.oo-pdf-page-surface')!.getBoundingClientRect();
    const box = inspection.pageBox || { left: 0, top: inspection.height };
    const scale = surface.width / inspection.width;
    const rows = [...sheet.querySelectorAll('.oo-pdf-textbox')].map((node: any) => {
      const r = node.getBoundingClientRect();
      return {
        text: String(node.dataset.sourceText || ''),
        box: {
          left: box.left + (r.left - surface.left) / scale, right: box.left + (r.right - surface.left) / scale,
          top: box.top - (r.top - surface.top) / scale, bottom: box.top - (r.bottom - surface.top) / scale,
        },
      };
    }).filter(row => row.text.trim());
    const lines = (inspection.textLines || []).map((line: any) => ({ text: String(line.text || ''), box: line.pageBounds }));
    // U1c: with textSource=pdfium the rows are the PDFium lines themselves (keys `<page>:txt:native:<stableId>`).
    const pdfiumRows = [...sheet.querySelectorAll('.oo-pdf-textbox')]
      .some((node: any) => String(node.dataset.sourceId || '').includes(':txt:native:'));
    return { rows, lines, hasLines: Array.isArray(inspection.textLines), objectCount: inspection.objectCount, pdfiumRows };
  }, pageIndex);
}

const describe = (deviation: Deviation) => `${deviation.kind}: ${JSON.stringify(deviation.rows)} -> ${JSON.stringify(deviation.lines)}`;

// The deviations each generated file keeps, with the reason. Anything else fails the oracle.
// `pdfJsRowsOnly`: a deviation of the PDF.js rows; with textSource=pdfium the rows are the PDFium lines and it is gone
// (U1c: the slanted line is one slanted entry, which is the right reading).
const KNOWN: Record<string, { deviation: string; reason: string; pdfJsRowsOnly?: boolean }[]> = {
  'office-report': [],
  'writer-office-letter': [],
  'word-like': [],
  'skia-type3': [],
  rotated: [{
    deviation: 'coarser: ["Schraege","Beschriftung","am","Hang"] -> ["Schraege Beschriftung am Hang"]',
    // The page measures a slanted PDF.js run by its axis-aligned box (textItemAxisMetrics on x/y/w/h): along a 30°
    // baseline that box is longer than the word and overlaps the next one by more than 0.16 · size, so
    // canMergePdfTextItems keeps the four words apart. The worker measures each object by its own quad, so the
    // slanted line is one line, as upright and vertical (90°) lines are on both sides.
    reason: 'PDF.js rows of slanted text overlap by their axis-aligned boxes; PDFium uses the run\'s quad',
    pdfJsRowsOnly: true,
  }],
  'text-frame': [],
};

async function fixtureBytes(name: string): Promise<Uint8Array> {
  if (name === 'office-report' || name === 'writer-office-letter') {
    return new Uint8Array(Buffer.from(readFileSync(`test/fixtures/${name}.pdf.base64`, 'utf8'), 'base64'));
  }
  if (name === 'word-like') return wordLikeFixture();
  if (name === 'skia-type3') return skiaType3Fixture();
  if (name === 'rotated') return rotatedFixture();
  const worker = await inspectionWorker();
  try {
    return await textFrameFixture(worker);
  } finally {
    worker.close();
  }
}

test.describe('PDFium text lines against the page\'s text rows (U1a oracle)', () => {
  test.setTimeout(120_000);
  for (const name of Object.keys(KNOWN)) {
    test(`${name}: every row is one PDFium line, apart from the listed deviations`, async ({ page }, info) => {
      const file = info.outputPath(`${name}.pdf`);
      writeFileSync(file, await fixtureBytes(name));
      await open(page, file);
      await page.keyboard.press('Escape');
      const { rows, lines, hasLines, pdfiumRows } = await pageLines(page);
      expect(hasLines, 'the whole-page inspection carries textLines').toBe(true);
      const result = compareLines(rows, lines);
      const found = result.deviations.map(describe);
      writeFileSync(info.outputPath('lines.json'), JSON.stringify({ rows, lines, result }, null, 2));
      appendReport('pdf-text-lines-oracle', [
        `### ${name}`,
        `rows ${result.rows}, PDFium lines ${result.lines}, same ${result.same}, ` +
          ['finer', 'coarser', 'otherText', 'rowOnly', 'lineOnly'].map(kind =>
            `${kind} ${result.deviations.filter(deviation => deviation.kind === kind).length}`).join(', '),
        ...found.map(line => `- ${line}`),
      ].join('\n'));
      expect(found).toEqual(KNOWN[name].filter(known => !(pdfiumRows && known.pdfJsRowsOnly)).map(known => known.deviation));
    });
  }

  // dense plan A page 2: the map with 43 518 objects (dense plan B's map has 71 886, more than one inspection
  // describes at once, so its inspection comes in batches and carries no lines).
  test('dense map (private): counts only', { tag: '@private-slow' }, async ({ page }, info) => {
    test.skip(!existsSync(DENSE_PLAN_A), 'private plan not on this machine');
    test.setTimeout(600_000);
    await open(page, DENSE_PLAN_A);
    await page.keyboard.press('Escape');
    await page.locator('.oo-pdf-sheet').nth(1).scrollIntoViewIfNeeded();
    await page.waitForTimeout(3000);
    const { rows, lines, objectCount } = await pageLines(page, 1);
    const result = compareLines(rows, lines);
    const counts = Object.fromEntries(['finer', 'coarser', 'otherText', 'rowOnly', 'lineOnly'].map(kind =>
      [kind, result.deviations.filter(deviation => deviation.kind === kind).length]));
    // Counts and sizes only: the plan's text stays on this machine.
    writeFileSync(info.outputPath('dense-counts.json'), JSON.stringify({ objectCount, ...result, deviations: undefined, counts,
      shapes: result.deviations.slice(0, 30).map(deviation => ({ kind: deviation.kind,
        rows: deviation.rows.map(text => compact(text).length), lines: deviation.lines.map(text => compact(text).length) })) }, null, 2));
    appendReport('pdf-text-lines-oracle', `### dense map (private)\nobjects ${objectCount}, rows ${result.rows}, PDFium lines ${result.lines}, same ${result.same}, ${JSON.stringify(counts)}`);
  });
});
