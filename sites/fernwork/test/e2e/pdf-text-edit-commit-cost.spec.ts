import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, rgb, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

// CPU-independent guards for the cost of committing a one-line text retype
// (2026-09-24 perf round): the exact-Undo snapshot must not be shipped back to
// the worker, and a page edited once must be re-verified at idle so the next
// edit on it does not pay the whole fidelity probe inside its commit.

const LINES = [
  'First line of the commit cost fixture',
  'Second line of the commit cost fixture',
  'Third line of the commit cost fixture',
];

async function transparentTextPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([612, 792]);
  // Real transparency puts the page under the content-regeneration probe.
  page.drawRectangle({ x: 60, y: 520, width: 300, height: 180, color: rgb(0.2, 0.4, 0.9), opacity: 0.5 });
  LINES.forEach((line, index) => page.drawText(line, { x: 72, y: 700 - index * 40, size: 14, font }));
  return document.save({ useObjectStreams: false });
}

const GLYPH_LINES = ['Alpha line with glyphs', 'Bravo line with glyphs', 'Charlie line with glyphs', 'Delta line with glyphs'];

// Chrome/Skia writes one Text object per glyph. Retyping one line replaces
// its run of glyph objects by one object, which shifts every later index.
async function perGlyphPdf() {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const alpha = document.context.register(document.context.obj({ Type: 'ExtGState', ca: 0.5, CA: 0.5 }));
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F1: font.ref }, ExtGState: { GS1: alpha } }));
  const size = 16;
  const glyphs: string[] = [];
  GLYPH_LINES.forEach((line, lineIndex) => {
    let x = 72;
    for (const char of line) {
      glyphs.push(`1 0 0 1 ${x.toFixed(3)} ${700 - lineIndex * 40} Tm (${char}) Tj`);
      x += font.widthOfTextAtSize(char, size);
    }
  });
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.flateStream([
    'q /GS1 gs 0.2 0.4 0.9 rg 60 420 300 120 re f Q',
    `BT 0 g /F1 ${size} Tf ${glyphs.join(' ')} ET`,
  ].join('\n'))));
  return document.save({ useObjectStreams: false });
}

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

async function openFixture(page: Page, path: string) {
  // Count engine requests per type (and document-sized payloads) on the page.
  await page.addInitScript(() => {
    const log: Array<{ type: string; bytes: number }> = [];
    (window as any).__commitCostRequests = log;
    const NativeWorker = window.Worker;
    (window as any).Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        const post = this.postMessage.bind(this);
        (this as any).postMessage = (message: any, transfer?: any) => {
          if (typeof message?.requestId === 'string') {
            const bytes = message.payload?.bytes;
            log.push({ type: String(message.type), bytes: bytes?.byteLength || 0 });
          }
          return post(message, transfer);
        };
      }
    };
  });
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    await new Promise<void>(done => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = request.onerror = request.onblocked = () => done();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 60_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function retype(page: Page, sourceText: string, prefix: string) {
  const before = await revision(page);
  const firstRequest = await page.evaluate(() => (window as any).__commitCostRequests.length);
  const box = page.locator(`.oo-pdf-textbox[data-source-text="${sourceText}"]`).first();
  await box.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await editor.evaluate((node: HTMLTextAreaElement, text: string) => {
    node.setSelectionRange(0, 0);
    document.execCommand('insertText', false, text);
  }, prefix);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  return page.evaluate(({ firstRequest }) => {
    const log = (window as any).__fernworkPdfSession?.transactionLog || [];
    return {
      requests: (window as any).__commitCostRequests.slice(firstRequest),
      timing: log[log.length - 1]?.diagnostics?.timing || null,
      effects: (log[log.length - 1]?.effects || []).map((effect: any) => effect.action),
    };
  }, { firstRequest });
}

async function exportText(page: Page, path: string) {
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  await (await download).saveAs(path);
  return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
}

test('a native text retype keeps its exact-Undo snapshot in the worker and re-verifies the page at idle', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('commit-cost.pdf');
  writeFileSync(fixture, await transparentTextPdf());
  await openFixture(page, fixture);

  const first = await retype(page, LINES[0], 'Neu ');
  const firstTypes = first.requests.map((request: any) => request.type);
  expect(firstTypes, JSON.stringify(first.requests)).toContain('checkpoint');
  expect(firstTypes, JSON.stringify(first.requests)).toContain('applyTransaction');
  // The worker registered its own checkpoint as the Undo resource: the
  // document is not sent back through putResource.
  expect(first.requests.filter((request: any) => request.type === 'putResource'),
    JSON.stringify(first.requests)).toEqual([]);
  expect(first.timing?.fidelityProbes?.length, JSON.stringify(first.timing)).toBeGreaterThan(0);

  // Leave the worker idle like a user reading the next line. The commit
  // invalidated the page verdict; the warm-up re-establishes it meanwhile.
  await page.waitForTimeout(8_000);
  const second = await retype(page, LINES[1], 'Neu ');
  expect(second.requests.filter((request: any) => request.type === 'putResource'),
    JSON.stringify(second.requests)).toEqual([]);
  expect(second.timing?.fidelityProbes?.[0]?.cacheHit, JSON.stringify(second.timing)).toBe(true);

  // Immediate Undo right after the commit: the Undo snapshot of the second
  // edit was released in the background and must be re-sent, not lost.
  const beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(beforeUndo);
  const undone = await page.evaluate(() => {
    const log = (window as any).__fernworkPdfSession?.transactionLog || [];
    return (log[log.length - 1]?.effects || []).map((effect: any) => effect.action);
  });
  expect(undone).toContain('document.restore-snapshot');

  const text = await exportText(page, testInfo.outputPath('commit-cost-export.pdf'));
  expect(text).toContain(`Neu ${LINES[0]}`);
  expect(text).toContain(LINES[1]);
  expect(text).not.toContain(`Neu ${LINES[1]}`);
  expect(text).toContain(LINES[2]);
});

test('retyping a per-glyph line keeps the untouched objects described and bound', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('per-glyph.pdf');
  writeFileSync(fixture, await perGlyphPdf());
  const objectCount = GLYPH_LINES.join('').length + 1;
  await openFixture(page, fixture);

  for (const [index, line] of [GLYPH_LINES[0], GLYPH_LINES[2]].entries()) {
    const edit = await retype(page, line, 'Neu ');
    const stats = edit.timing?.descriptorCacheStats;
    expect(stats, JSON.stringify(edit.timing)).toBeTruthy();
    expect(stats.hits + stats.misses, JSON.stringify(stats)).toBeGreaterThan(objectCount / 2);
    // Only the replacement object (plus at most a neighbour) is described
    // again; before, every one of the page's glyph objects was a miss.
    expect(stats.misses, `edit ${index}: ${JSON.stringify(stats)}`).toBeLessThanOrEqual(3);
  }
  // Both runs and every untouched line still resolve to the right objects.
  const text = await exportText(page, testInfo.outputPath('per-glyph-export.pdf'));
  const compact = text.replace(/\s+/gu, ' ');
  expect(compact).toContain(`Neu ${GLYPH_LINES[0]}`);
  expect(compact).toContain(GLYPH_LINES[1]);
  expect(compact).toContain(`Neu ${GLYPH_LINES[2]}`);
  expect(compact).toContain(GLYPH_LINES[3]);
  expect(compact).not.toContain(`Neu ${GLYPH_LINES[1]}`);
  // A third edit on a line that only moved index still binds exactly.
  await retype(page, GLYPH_LINES[3], 'Neu ');
  const final = (await exportText(page, testInfo.outputPath('per-glyph-export-2.pdf'))).replace(/\s+/gu, ' ');
  expect(final).toContain(`Neu ${GLYPH_LINES[3]}`);
  expect(final).toContain(GLYPH_LINES[1]);
  expect(final).not.toContain(`Neu ${GLYPH_LINES[1]}`);
});

// Many lines on two pages plus AcroForm fields: a one-line retype must re-render
// that line's text box, not every text box, form field and page layer map.
async function manyLinesPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const form = document.getForm();
  for (let pageNumber = 1; pageNumber <= 2; pageNumber += 1) {
    const page = document.addPage([612, 792]);
    for (let line = 0; line < 30; line += 1) {
      page.drawText(`Page ${pageNumber} line ${line + 1} of the render budget fixture`, { x: 60, y: 740 - line * 20, size: 11, font });
    }
    for (let field = 0; field < 4; field += 1) {
      form.createTextField(`field-${pageNumber}-${field}`).addToPage(page, { x: 380, y: 700 - field * 40, width: 160, height: 22 });
    }
  }
  return document.save({ useObjectStreams: false });
}

test('a one-line retype re-renders only that line, not every text box and form field', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('many-lines.pdf');
  writeFileSync(fixture, await manyLinesPdf());
  // A DevTools-style hook: per React commit, count function components that
  // rendered. A subtree React skipped keeps the same fiber objects (stale
  // flags), a re-rendered fiber is the alternate object. A memo() with its own
  // comparison (MemoTextItem) is a wrapper fiber (tag 14) above the component's
  // own fiber; counting both counted every TextItem render twice, so only the
  // component's own fiber counts. Which text boxes rendered is kept by key.
  await page.addInitScript(() => {
    const commits: Array<{ at: number; byName: Record<string, number>; textItems: string[] }> = [];
    (window as any).__renderCommits = commits;
    let previous = new WeakSet<object>();
    const nameOf = (type: any) => (type && (type.displayName || type.name)) ||
      (type?.type && (type.type.displayName || type.type.name)) || '';
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject() { return 1; },
      checkDCE() {},
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot(_id: number, root: any) {
        const byName: Record<string, number> = {};
        const textItems: string[] = [];
        const current = new WeakSet<object>();
        const stack = [root.current];
        while (stack.length) {
          const fiber = stack.pop();
          current.add(fiber);
          if ([0, 11, 15].includes(fiber.tag) && (fiber.flags & 1) === 1 && !previous.has(fiber)) {
            const name = nameOf(fiber.type) || nameOf(fiber.elementType);
            byName[name] = (byName[name] || 0) + 1;
            if (name === 'TextItem') textItems.push(String(fiber.key ?? fiber.return?.key ?? ''));
          }
          if (fiber.sibling) stack.push(fiber.sibling);
          if (fiber.child) stack.push(fiber.child);
        }
        previous = current;
        commits.push({ at: performance.now(), byName, textItems });
      },
    };
  });
  await openFixture(page, fixture);
  await expect(page.locator('.oo-pdf-textbox')).toHaveCount(60, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-form-input')).toHaveCount(8, { timeout: 30_000 });
  await page.waitForTimeout(3_000);

  const line = 'Page 1 line 3 of the render budget fixture';
  const startedAt = await page.evaluate(() => performance.now());
  await retype(page, line, 'Neu ');
  // Include the post-commit inspection and binding refresh.
  await page.waitForTimeout(3_000);
  const { renders, textItems } = await page.evaluate((since: number) => {
    const totals: Record<string, number> = {};
    const keys = new Set<string>();
    for (const commit of (window as any).__renderCommits) {
      if (commit.at < since) continue;
      for (const [name, count] of Object.entries(commit.byName)) totals[name] = (totals[name] || 0) + (count as number);
      for (const key of commit.textItems) keys.add(key);
    }
    return { renders: totals, textItems: [...keys] };
  }, startedAt);
  const summary = JSON.stringify({ renders, textItems });
  // 60 text boxes and 8 form fields exist; only the retyped line renders, a few
  // times (editor close, optimistic value, confirmed commit, inspection).
  expect(textItems, summary).toHaveLength(1);
  expect(renders.TextItem || 0, summary).toBeLessThanOrEqual(10);
  expect(renders.PdfFormTextField || 0, summary).toBe(0);
  expect(renders.TextItem || 0, summary).toBeGreaterThan(0);

  const text = (await exportText(page, testInfo.outputPath('many-lines-export.pdf'))).replace(/\s+/gu, ' ');
  expect(text).toContain(`Neu ${line}`);
  expect(text).toContain('Page 2 line 30 of the render budget fixture');
});
