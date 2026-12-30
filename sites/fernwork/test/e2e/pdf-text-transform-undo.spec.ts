import { readFileSync } from 'node:fs';
import { pdfVariants } from './support/regression-fixtures';
import { expect, Page, test } from '@playwright/test';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';

const cases = [
  { file: 'questionnaire', text: 'Which option fits?', items: [64, 65, 66] },
  { file: 'schedule', text: 'Opening session', items: [24] },
] as const;

// The local cases identified their line by PDF.js item indices. The DOM now
// uses PDFium stable IDs, so read that line from the optional file at runtime.
async function localLine(page: Page, path: string, indices: readonly number[]): Promise<string> {
  return page.evaluate(async ({ data, indices }) => {
    const pdf = await (window as any).pdfjsLib.getDocument({
      data: Uint8Array.from(atob(data), c => c.charCodeAt(0)),
    }).promise;
    try {
      const first = await pdf.getPage(1);
      const content = await first.getTextContent({ wholeRuns: true });
      return indices.map(index => content.items[index].str).join('').replace(/\s+/gu, '');
    } finally {
      await pdf.destroy();
    }
  }, { data: readFileSync(path).toString('base64'), indices });
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const historyDepth = async (page: Page) => Number(await page.locator('.oo-pdf-shell').getAttribute('data-history-depth'));

async function committed(page: Page, action: () => Promise<void>) {
  const before = await revision(page);
  await action();
  await expect.poll(() => revision(page), { timeout: 15_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await page.waitForTimeout(150);
}

async function exportPdf(page: Page, prefix: string) {
  return (await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    prefix,
  )).bytes;
}

async function changedPixelRatio(page: Page, baseline: Buffer, candidate: Buffer) {
  return page.evaluate(async ({ baselineBase64, candidateBase64 }) => {
    const pdfjs = (globalThis as any).pdfjsLib;
    const decode = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0));
    const [baselineDocument, candidateDocument] = await Promise.all(
      [baselineBase64, candidateBase64].map(value => pdfjs.getDocument({ data: decode(value) }).promise),
    );
    const render = async (pdfDocument: any) => {
      const pdfPage = await pdfDocument.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      return context.getImageData(0, 0, canvas.width, canvas.height);
    };
    const [before, after] = await Promise.all([render(baselineDocument), render(candidateDocument)]);
    let changed = 0;
    for (let offset = 0; offset < before.data.length; offset += 4) {
      const delta = Math.max(
        Math.abs(before.data[offset] - after.data[offset]),
        Math.abs(before.data[offset + 1] - after.data[offset + 1]),
        Math.abs(before.data[offset + 2] - after.data[offset + 2]),
      );
      if (delta > 40) changed += 1;
    }
    await Promise.all([baselineDocument.destroy(), candidateDocument.destroy()]);
    return changed / (before.width * before.height);
  }, {
    baselineBase64: baseline.toString('base64'),
    candidateBase64: candidate.toString('base64'),
  });
}

test.describe('Text transform history', () => {
  for (const { file, text, items } of cases) for (const variant of pdfVariants(file)) {
    test(`undo restores the reported text object in ${file}${variant.suffix}`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await page.addInitScript(() => {
        localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
        sessionStorage.clear();
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      });
      await openPdfTools(page, 'document');
      const path = await variant.open(page, info);
      await uploadPdf(page, path);
      await selectAllObjects(page);

      const boxes = page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-textbox');
      let selector = `[data-current-text="${text}"]`;
      if (!variant.generated) {
        const packed = await localLine(page, path, items);
        expect(packed).not.toBe('');
        const findKey = () => boxes.evaluateAll((nodes, value) =>
          nodes.find(node => node.getAttribute('data-current-text')?.replace(/\s+/gu, '') === value)
            ?.getAttribute('data-selection-key'), packed);
        await expect.poll(findKey, { timeout: 30_000 }).toBeTruthy();
        selector = `[data-selection-key="${await findKey()}"]`;
      }
      const target = boxes.and(page.locator(selector)).first();
      await expect(target).toBeVisible({ timeout: 30_000 });
      await target.focus();
      await target.click({ force: true });
      const baseline = await exportPdf(page, `text-undo-baseline-${file}`);
      const startDepth = await historyDepth(page);
      await target.focus();
      await target.click({ force: true });

      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft']) {
        await committed(page, () => page.keyboard.press(key));
      }
      const rotateHandle = target.locator('.oo-pdf-rotate-handle');
      await rotateHandle.focus();
      await committed(page, () => page.keyboard.press('Shift+ArrowRight'));
      await committed(page, () => page.keyboard.press('Shift+ArrowRight'));

      await expect.poll(() => historyDepth(page)).toBe(startDepth + 8);
      if (variant.generated) {
        const rotated = await exportPdf(page, `text-undo-rotated-${file}`);
        expect(await changedPixelRatio(page, baseline, rotated)).toBeGreaterThan(0.002);
      }
      const undo = page.getByRole('button', { name: 'Undo', exact: true });
      for (let index = 0; index < 8; index += 1) {
        await committed(page, () => undo.click());
      }
      expect(await historyDepth(page)).toBe(startDepth);

      const restored = await exportPdf(page, `text-undo-restored-${file}`);
      expect(await changedPixelRatio(page, baseline, restored)).toBeLessThanOrEqual(0.002);
    });
  }
});
