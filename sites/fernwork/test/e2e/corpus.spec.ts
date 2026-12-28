import { privateAlias } from '../support/private-docs.mjs';
import { test, expect, Page } from '@playwright/test';
import { readFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openPdfTools,
  uploadPdf,
  switchTab,
  clickAndDownload,
  parsePdf,
  clearToasts,
  resetWorkbench,
  ARTIFACTS, chooseOptimizationMode } from './util';
import { collectCorpusReports } from './corpus-report.mjs';

/**
 * Corpus breadth smoke.
 *
 * For each PDF in test/fixtures/corpus/manifest.json, run the core of the most
 * important PDF-tools sub-tabs:
 *   - open         (workbench renders, thumbnails appear)
 *   - organize     (no-op re-export, page count preserved)
 *   - watermark    (apply + page count preserved)
 *   - optimize     (lossless profile, valid PDF out)
 *   - metadata     (load + strip, fields clear)
 *   - split        (extract page 1, output has 1 page)
 *   - merge-pair   (open same PDF as 2nd tab + export, 2×N pages)
 *
 * Each step is wrapped in a try/catch so one corrupt PDF does not abort the
 * whole suite. Per-file, per-op results are aggregated into
 * test/artifacts/corpus-report.{json,md}.
 *
 * Gated by RUN_CORPUS=1 so the default `npm test` stays fast.
 */

type OpName =
  | 'open'
  | 'organize'
  | 'watermark'
  | 'optimize'
  | 'metadata'
  | 'split'
  | 'mergePair';

interface OpResult {
  op: OpName;
  ok: boolean;
  ms: number;
  message?: string;
  expected?: boolean;  // true when failure is in the allow-list
  note?: string;
}

interface FileReport {
  name: string;
  size: number;
  sha256: string;
  results: OpResult[];
}

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, '..', '..');
const CORPUS_DIR = join(REPO_ROOT, 'test', 'fixtures', 'corpus');
const REPO_PDF_DIR = join(REPO_ROOT, 'test', 'pdfs');
const MANIFEST = join(CORPUS_DIR, 'manifest.json');
const ALLOWLIST_PATH = join(REPO_ROOT, 'test', 'fixtures', 'corpus-allowlist.json');

const RUN = process.env.RUN_CORPUS === '1';

type ManifestFile = { name: string; size: number; sha256: string };
const corpusFiles: ManifestFile[] = (() => {
  if (!RUN) return [];
  if (existsSync(MANIFEST)) {
    try {
      const m = JSON.parse(readFileSync(MANIFEST, 'utf8'));
      if (Array.isArray(m.files) && m.files.length) return m.files;
    } catch {
      // Fall through to the repository corpus below.
    }
  }
  if (!existsSync(REPO_PDF_DIR)) return [];
  return readdirSync(REPO_PDF_DIR)
    .filter(name => /\.pdf$/i.test(name) && statSync(join(REPO_PDF_DIR, name)).isFile())
    .sort((a, b) => a.localeCompare(b))
    .map(name => {
      const bytes = readFileSync(join(REPO_PDF_DIR, name));
      return {
        name,
        size: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    });
})();

const fetchedCorpusAvailable = corpusFiles.length > 0 && corpusFiles.every(file => existsSync(join(CORPUS_DIR, file.name)));
const corpusPath = (name: string) => join(fetchedCorpusAvailable ? CORPUS_DIR : REPO_PDF_DIR, name);

const allowlist: Record<string, string[]> = (() => {
  if (!existsSync(ALLOWLIST_PATH)) return {};
  try {
    const raw = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith('_') || k === '$schema') continue;
      if (Array.isArray(v)) out[k] = v as string[];
    }
    return out;
  } catch { return {}; }
})();

function isExpectedFailure(file: string, op: OpName): boolean {
  const ops = allowlist[file];
  if (!ops) return false;
  return ops.includes('*') || ops.includes(op);
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ok: true; ms: number; value: T } | { ok: false; ms: number; message: string }> {
  const t0 = Date.now();
  try {
    const value = await fn();
    return { ok: true, ms: Date.now() - t0, value };
  } catch (e: any) {
    return { ok: false, ms: Date.now() - t0, message: e?.message ? String(e.message).slice(0, 400) : String(e).slice(0, 400) };
  }
}

async function runOp(
  page: Page,
  report: FileReport,
  op: OpName,
  fn: () => Promise<void>
) {
  const r = await timed(fn);
  if (r.ok) {
    report.results.push({ op, ok: true, ms: r.ms });
  } else {
    report.results.push({
      op, ok: false, ms: r.ms, message: r.message,
      expected: isExpectedFailure(report.name, op),
    });
  }
  // Always clear toasts to keep subsequent clicks unblocked.
  try { await clearToasts(page); } catch { /* ignore */ }
}

async function firstPageInkRatioFromCanvas(page: Page): Promise<number> {
  await page.locator('.oo-pdf-sheet canvas').first().waitFor({ state: 'visible' });
  return page.locator('.oo-pdf-sheet canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context || !canvas.width || !canvas.height) return 0;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let index = 0; index < pixels.length; index += 16) {
      const alpha = pixels[index + 3];
      const brightness = (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
      if (alpha > 24 && brightness < 242) ink += 1;
    }
    return ink / Math.max(1, pixels.length / 16);
  });
}

async function firstPageInkRatioFromBytes(page: Page, bytes: Uint8Array): Promise<number> {
  // Playwright serializes number arrays as one protocol object per element.
  // Keep large PDFs as one string across the protocol boundary instead.
  const payload = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).toString('base64');
  return page.evaluate(async (encoded: string) => {
    const binary = atob(encoded);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) data[index] = binary.charCodeAt(index);
    const pdfjs = (window as any).pdfjsLib;
    const pdf = await pdfjs.getDocument({
      data,
      cMapUrl: '/tools/vendor/pdf-runtime/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/tools/vendor/pdf-runtime/standard_fonts/',
    }).promise;
    try {
      const pdfPage = await pdf.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 0.45 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return 0;
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let ink = 0;
      for (let index = 0; index < pixels.length; index += 16) {
        const alpha = pixels[index + 3];
        const brightness = (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
        if (alpha > 24 && brightness < 242) ink += 1;
      }
      return ink / Math.max(1, pixels.length / 16);
    } finally {
      await pdf.destroy?.();
    }
  }, payload);
}

function expectVisibleContentPreserved(sourceInkRatio: number, exportedInkRatio: number) {
  if (sourceInkRatio < 0.002) return;
  expect(exportedInkRatio).toBeGreaterThanOrEqual(sourceInkRatio * 0.2);
}

function writeReports(aggregation: ReturnType<typeof collectCorpusReports>) {
  const reports = aggregation.reports as FileReport[];
  const passCount: Record<string, number> = {};
  const failCount: Record<string, number> = {};
  const expectedFailCount: Record<string, number> = {};
  let totalOps = 0;
  let totalFails = 0;
  let totalExpectedFails = 0;
  for (const f of reports) {
    for (const r of f.results) {
      totalOps++;
      passCount[r.op] = passCount[r.op] || 0;
      failCount[r.op] = failCount[r.op] || 0;
      expectedFailCount[r.op] = expectedFailCount[r.op] || 0;
      if (r.ok) passCount[r.op]++;
      else {
        failCount[r.op]++;
        totalFails++;
        if (r.expected) { expectedFailCount[r.op]++; totalExpectedFails++; }
      }
    }
  }
  const unexpectedFails = totalFails - totalExpectedFails;

  const summary = {
    generatedAt: new Date().toISOString(),
    complete: aggregation.complete,
    expectedFileCount: aggregation.expectedFileCount,
    fileCount: reports.length,
    missingFiles: aggregation.missingFiles,
    invalidResultFiles: aggregation.invalidResultFiles,
    totalOps,
    totalFails,
    totalExpectedFails,
    unexpectedFails,
    passRate: totalOps ? (1 - totalFails / totalOps) : 0,
    perOp: Object.keys(passCount).map(op => ({
      op,
      pass: passCount[op],
      fail: failCount[op],
      expectedFail: expectedFailCount[op],
    })),
    files: reports,
  };
  writeFileSync(join(ARTIFACTS, 'corpus-report.json'), JSON.stringify(summary, null, 2));

  const lines: string[] = [];
  lines.push('# PDF Corpus Test Report');
  lines.push('');
  lines.push(`- **Generated:** ${summary.generatedAt}`);
  lines.push(`- **Status:** ${summary.complete ? 'complete' : 'INCOMPLETE'}`);
  lines.push(`- **Files tested:** ${summary.fileCount} / ${summary.expectedFileCount}`);
  if (summary.missingFiles.length) lines.push(`- **Missing result files:** ${summary.missingFiles.join(', ')}`);
  if (summary.invalidResultFiles.length) lines.push(`- **Invalid result records:** ${summary.invalidResultFiles.length}`);
  lines.push(`- **Operations run:** ${summary.totalOps}`);
  lines.push(`- **Failures:** ${summary.totalFails} (of which ${summary.totalExpectedFails} are in the allow-list)`);
  lines.push(`- **Unexpected failures:** ${summary.unexpectedFails}`);
  lines.push(`- **Pass rate:** ${(summary.passRate * 100).toFixed(2)}%`);
  lines.push('');
  lines.push('## Per-operation summary');
  lines.push('');
  lines.push('| Operation | Pass | Fail | Expected-fail |');
  lines.push('|-----------|-----:|-----:|--------------:|');
  for (const row of summary.perOp) {
    lines.push(`| ${row.op} | ${row.pass} | ${row.fail} | ${row.expectedFail} |`);
  }
  lines.push('');
  const failing = reports.filter(f => f.results.some(r => !r.ok));
  if (failing.length) {
    lines.push(`## Files with failures (${failing.length})`);
    lines.push('');
    for (const f of failing) {
      lines.push(`### ${f.name}`);
      lines.push('');
      lines.push(`- size: ${f.size} bytes`);
      lines.push(`- sha256: \`${f.sha256.slice(0, 16)}…\``);
      for (const r of f.results.filter(x => !x.ok)) {
        const tag = r.expected ? '⚠️ expected' : '❌';
        lines.push(`- ${tag} **${r.op}** (${r.ms}ms): ${r.message ?? '(no message)'}`);
      }
      lines.push('');
    }
  } else {
    lines.push('## No failures 🎉');
  }
  writeFileSync(join(ARTIFACTS, 'corpus-report.md'), lines.join('\n'));
}

// -----------------------------------------------------------------------------

test.describe('Real-world PDF corpus', () => {
  test.skip(!RUN, 'Set RUN_CORPUS=1 to run the corpus tier.');
  test.skip(RUN && corpusFiles.length === 0,
    'No fetched manifest corpus or repository PDFs are available.');

  // The corpus spec drives a lot of heavy work per file; give it a generous cap.
  test.setTimeout(180_000);

  for (const [index, file] of corpusFiles.entries()) {
    test(`corpus: ${privateAlias(file.name, index)}`, async ({ page }, testInfo) => {
      page.setDefaultTimeout(15_000);
      const report: FileReport = {
        name: file.name,
        size: file.size,
        sha256: file.sha256,
        results: [],
      };
      const absPath = corpusPath(file.name);

      // Start fresh: clear storage before navigating so session restore doesn't
      // cross-contaminate from a previous file.
      await page.addInitScript(() => {
        try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {}
      });

      // -- open ----------------------------------------------------------------
      await runOp(page, report, 'open', async () => {
        await openPdfTools(page, 'document');
        await uploadPdf(page, absPath);
      });

      const openOk = report.results.find(r => r.op === 'open')?.ok === true;
      if (!openOk) {
        // If the file can't even open, skip the rest — they would all fail for
        // the same reason and flood the report. Inherit the open entry's
        // expected-ness so allow-listed files don't light up as regressions.
        const openExpected = !!report.results.find(r => r.op === 'open')?.expected;
        for (const op of ['organize', 'watermark', 'optimize', 'metadata', 'split', 'mergePair'] as OpName[]) {
          report.results.push({
            op,
            ok: false,
            ms: 0,
            message: 'skipped: open failed',
            expected: openExpected || isExpectedFailure(report.name, op),
          });
        }
        // Continue to the afterAll soft-assert block below (skip the rest).
      } else {

      // Determine page count once (used by several ops).
      let originalPageCount = 0;
      let originalInkRatio = 0;
      try {
        originalPageCount = await page.evaluate(() => {
          return document.querySelectorAll('.oo-pdf-sheet').length;
        });
        originalInkRatio = await firstPageInkRatioFromCanvas(page);
      } catch { /* leave at 0 */ }

      // -- organize (no-op re-export) -----------------------------------------
      await runOp(page, report, 'organize', async () => {
        await switchTab(page, 'document');
        await clearToasts(page);
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), `corpus-org-${basename(file.name)}`);
        const doc = await parsePdf(bytes);
        if (originalPageCount > 0) {
          expect(doc.getPageCount()).toBe(originalPageCount);
        } else {
          expect(doc.getPageCount()).toBeGreaterThan(0);
        }
        expectVisibleContentPreserved(
          originalInkRatio,
          await firstPageInkRatioFromBytes(page, bytes),
        );
      });

      // -- watermark ----------------------------------------------------------
      await runOp(page, report, 'watermark', async () => {
        await switchTab(page, 'watermark');
        await clearToasts(page);
        await page.getByPlaceholder('Draft').fill('CORPUS-WM');
        await page.getByRole('button', { name: 'Add watermark' }).click();
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), `corpus-wm-${basename(file.name)}`);
        const doc = await parsePdf(bytes);
        if (originalPageCount > 0) {
          expect(doc.getPageCount()).toBe(originalPageCount);
        } else {
          expect(doc.getPageCount()).toBeGreaterThan(0);
        }
        expectVisibleContentPreserved(
          originalInkRatio,
          await firstPageInkRatioFromBytes(page, bytes),
        );
      });

      // -- optimize (lossless) -------------------------------------------------
      await runOp(page, report, 'optimize', async () => {
        await switchTab(page, 'optimize');
        await clearToasts(page);
        await chooseOptimizationMode(page, 'vector');
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Optimize copy' }).click(), `corpus-opt-${basename(file.name)}`);
        const doc = await parsePdf(bytes);
        expect(doc.getPageCount()).toBeGreaterThan(0);
      });

      // -- metadata (load + strip) --------------------------------------------
      await runOp(page, report, 'metadata', async () => {
        await switchTab(page, 'metadata');
        await clearToasts(page);
        await expect(page.getByLabel('Title')).toBeEnabled();
        await page.getByRole('button', { name: 'Strip metadata' }).click();
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), `corpus-meta-${basename(file.name)}`);
        const doc = await parsePdf(bytes);
        expect(doc.getTitle() ?? '').toBe('');
        expect(doc.getAuthor() ?? '').toBe('');
      });

      // -- split (page 1) -----------------------------------------------------
      await runOp(page, report, 'split', async () => {
        await switchTab(page, 'document');
        await clearToasts(page);
        await page.getByLabel('Range', { exact: true }).fill('1');
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Export range' }).click(), `corpus-split-${basename(file.name)}`);
        const doc = await parsePdf(bytes);
        expect(doc.getPageCount()).toBe(1);
      });

      // -- merge-pair (append same PDF into active doc, export merged) --------
      await runOp(page, report, 'mergePair', async () => {
        await switchTab(page, 'document');
        await clearToasts(page);
        const beforeCount = await page.locator('.oo-pdf-sheet').count();
        // Append the same PDF via the Organize tab's append dropzone.
        const appendInput = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"][accept*=".png"]:not([accept*=".bwpdf"])');
        await appendInput.waitFor({ state: 'attached' });
        await appendInput.setInputFiles(absPath);
        await expect.poll(
          () => page.locator('.oo-pdf-sheet').count(),
          { timeout: 30_000 }
        ).toBe(beforeCount * 2);
        await clearToasts(page);
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), `corpus-merge-${basename(file.name)}`);
        const doc = await parsePdf(bytes);
        if (originalPageCount > 0) {
          expect(doc.getPageCount()).toBe(originalPageCount * 2);
        } else {
          expect(doc.getPageCount()).toBeGreaterThan(0);
        }
      });
      } // end of `if (!openOk) { … } else { …`

      // Clean up for the next test — close everything before teardown.
      try { await resetWorkbench(page); } catch { /* best effort */ }

      // A worker restart loses module globals. Persist this file's complete
      // report inside the current run's clean Playwright output directory so
      // the final worker can aggregate every earlier result.
      writeFileSync(testInfo.outputPath('corpus-result.json'), JSON.stringify({
        schemaVersion: 1,
        retry: testInfo.retry,
        report,
      }, null, 2));

      // Surface per-file failures in the Playwright report too. Soft expect so
      // we still process the rest of the corpus. Allow-listed (expected) failures
      // are reported but do NOT fail the test.
      const unexpected = report.results.filter(r => !r.ok && !r.expected);
      if (unexpected.length > 0) {
        const summary = unexpected.map(r => `${r.op}: ${r.message ?? ''}`.slice(0, 160)).join('\n');
        expect.soft(unexpected, `Corpus file ${file.name} had ${unexpected.length} unexpected failing op(s):\n${summary}`).toEqual([]);
      }
    });
  }

  test.afterAll(({}, testInfo) => {
    if (!RUN || !corpusFiles.length) return;
    writeReports(collectCorpusReports(
      testInfo.project.outputDir,
      corpusFiles.map(file => file.name),
    ));
  });
});
