import { pdfVariants } from './support/regression-fixtures';
import { expect, Page, test } from '@playwright/test';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';

const imageSamples = ['first image sample', 'midpoint image sample'];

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

test.describe('Image transform history', () => {
  for (const variant of pdfVariants('chart-page')) for (const [sampleIndex, sampleName] of imageSamples.entries()) {
    test(`undo restores the ${sampleName} to the exported pixel baseline${variant.suffix}`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await page.addInitScript(() => {
        localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
        sessionStorage.clear();
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      });
      await openPdfTools(page, 'document');
      await uploadPdf(page, await variant.open(page, info));
      await selectAllObjects(page);

      await expect(page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-imagebox[data-selection-key]').nth(1)).toBeVisible();
      const imageKeys = await page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-imagebox[data-selection-key]')
        .evaluateAll(nodes => [...new Set(nodes.filter(node => {
          const rect = node.getBoundingClientRect();
          return !node.classList.contains('is-full-page-object') && Math.max(rect.width, rect.height) >= 4;
        }).map(node => node.getAttribute('data-selection-key')).filter(Boolean))]);
      expect(imageKeys.length).toBeGreaterThan(1);
      const imageKey = imageKeys[Math.floor(sampleIndex * imageKeys.length / imageSamples.length)];
      expect(imageKey).toBeTruthy();
      const target = page.locator(`.oo-pdf-imagebox[data-selection-key="${imageKey}"]`).first();
      await expect(target).toBeVisible();
      await target.focus();
      await target.click({ force: true });
      const baseline = await exportPdf(page, `image-undo-baseline-${sampleIndex}`);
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
      const steps = (await historyDepth(page)) - startDepth;
      if (variant.generated) {
        const rotated = await exportPdf(page, `image-undo-rotated-${sampleIndex}`);
        expect(await changedPixelRatio(page, baseline, rotated)).toBeGreaterThan(0.002);
      }
      const undo = page.getByRole('button', { name: 'Undo', exact: true });
      for (let index = 0; index < steps; index += 1) {
        await committed(page, () => undo.click());
      }
      expect(await historyDepth(page)).toBe(startDepth);

      const restored = await exportPdf(page, `image-undo-restored-${sampleIndex}`);
      expect(await changedPixelRatio(page, baseline, restored)).toBeLessThanOrEqual(0.002);
    });
  }
});
