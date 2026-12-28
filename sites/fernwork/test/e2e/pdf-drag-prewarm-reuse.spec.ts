import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openLayers, openPdfTools, selectAllObjects, uploadPdf, pickFromStack } from './util';

// The selection gesture prepares one decoded native compositor. A subsequent
// real pointer drag must use that exact job; mere native-overlay visibility
// would miss a synchronous duplicate render on pointerdown.
const cases = [
  { name: 'image-over-raster', targetKind: 'image',
    selector: '.oo-pdf-imagebox,.oo-pdf-native-object.type-image' },
  { name: 'path-under-translucent', targetKind: 'path',
    selector: '.oo-pdf-native-object.type-path' },
] as const;

async function installRecorder(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    (window as any).__fernworkPdfDebug = true;
    const state = { posts: [] as Array<{ at: number; type: string; jobId: string }> };
    const original = Worker.prototype.postMessage;
    (Worker.prototype as any).postMessage = function(this: Worker, message: any, ...rest: any[]) {
      if (message?.type === 'renderDragComposition') state.posts.push({
        at: performance.now(), type: message.type, jobId: String(message.payload?.jobId || ''),
      });
      return (original as any).call(this, message, ...rest);
    };
    (window as any).__dragPrewarmReuse = state;
  });
}

async function targetFor(page: Page, selector: string,
  sourceBounds: { x: number; y: number; width: number; height: number },
  pageSize: { width: number; height: number }): Promise<Locator> {
  const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  expect(surfaceBox).toBeTruthy();
  const expected = {
    x: surfaceBox!.x + (sourceBounds.x + sourceBounds.width / 2) * surfaceBox!.width / pageSize.width,
    y: surfaceBox!.y + (pageSize.height - sourceBounds.y - sourceBounds.height / 2)
      * surfaceBox!.height / pageSize.height,
  };
  const candidates = page.locator(selector);
  await expect(candidates.first()).toBeAttached();
  let best = -1, distance = Infinity;
  for (let index = 0; index < await candidates.count(); index += 1) {
    const box = await candidates.nth(index).boundingBox();
    if (!box) continue;
    const next = Math.hypot(box.x + box.width / 2 - expected.x,
      box.y + box.height / 2 - expected.y);
    if (next < distance) { best = index; distance = next; }
  }
  expect(best).toBeGreaterThanOrEqual(0);
  expect(distance).toBeLessThan(35);
  return candidates.nth(best);
}

for (const scenario of cases) {
  test(`${scenario.targetKind} click-selection raster is reused by its next real drag`,
    async ({ page }, info) => {
      test.setTimeout(90_000);
      const dir = info.outputPath(`fixture-${scenario.name}`);
      mkdirSync(dir, { recursive: true });
      execFileSync(process.execPath,
        ['test/helpers/create-drag-composition-fixture.mjs', dir, scenario.name]);
      const metadata = JSON.parse(readFileSync(path.join(dir, 'metadata.json'), 'utf8')) as {
        page: { width: number; height: number };
        cases: Record<string, { references: { p0: string };
          sourceBounds: { x: number; y: number; width: number; height: number } }>;
      };
      const fixture = metadata.cases[scenario.name];
      await installRecorder(page);
      await openPdfTools(page, 'document');
      await uploadPdf(page, fixture.references.p0);
      await expect(page.locator('.oo-pdf-viewport'))
        .toHaveAttribute('data-pdf-session-status', 'open');
      await selectAllObjects(page);
      const surface = page.locator('.oo-pdf-page-surface').first();
      await expect(surface.locator('.oo-pdf-page-canvas'))
        .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
      await expect.poll(() => surface.locator('.oo-pdf-page-canvas').evaluate(node =>
        (node as HTMLCanvasElement).width * (node as HTMLCanvasElement).height))
        .toBeGreaterThan(0);
      const target = await targetFor(page, scenario.selector, fixture.sourceBounds, metadata.page);
      const box = await target.boundingBox();
      expect(box).toBeTruthy();
      const hit = { x: box!.x + box!.width * 0.4, y: box!.y + box!.height * 0.5 };
      await page.mouse.click(hit.x, hit.y);
      for (let attempt = 0; attempt < 5 && await target.getAttribute('aria-pressed') !== 'true'; attempt += 1) {
        // Objects stacked at the point: pick the target from the stack chip's list (PDF-A17).
        if (!await pickFromStack(page, target)) break;
      }
      await expect(target).toHaveAttribute('aria-pressed', 'true');
      const sourceId = await target.getAttribute('data-source-id');
      expect(sourceId).toBeTruthy();
      await expect.poll(() => page.evaluate(id => {
        const preview = (window as any).__fernworkPdfDragPreview;
        return preview?.sourceId === id && preview.previewKind === 'raster' && preview.ready === true;
      }, sourceId), { timeout: 30_000 }).toBe(true);
      const prepared = await page.evaluate(() => ({
        preview: (window as any).__fernworkPdfDragPreview,
        posts: [...(window as any).__dragPrewarmReuse.posts],
      }));
      const preparedJobId = String(prepared.preview.jobId || '');
      expect(preparedJobId).not.toBe('');
      expect(prepared.posts.filter((post: any) => post.jobId === preparedJobId))
        .toHaveLength(1);
      // The tap's hit-cycle marker may own the pointer for 450 ms. Keep the
      // next gesture a real hit on the selected source after that marker ends.
      await page.waitForTimeout(500);
      const dragBox = await target.boundingBox();
      expect(dragBox).toBeTruthy();
      const start = { x: dragBox!.x + dragBox!.width * 0.4,
        y: dragBox!.y + dragBox!.height * 0.5 };
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 32, start.y + 12, { steps: 10 });
      const overlay = page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]');
      await expect(overlay).toBeVisible();
      await expect(overlay).toHaveAttribute('data-target-kind', scenario.targetKind);
      const during = await page.evaluate(() => ({
        preview: (window as any).__fernworkPdfDragPreview,
        posts: [...(window as any).__dragPrewarmReuse.posts],
      }));
      writeFileSync(info.outputPath(`${scenario.name}-prewarm-reuse.json`), JSON.stringify({
        sourceId, prepared, during,
      }, null, 2));
      expect(during.preview?.jobId, 'the active drag must keep the prepared raster identity')
        .toBe(preparedJobId);
      expect(during.posts, 'pointerdown and pointermove may not prepare a duplicate raster')
        .toEqual(prepared.posts);
      await page.keyboard.press('Escape');
      await page.mouse.up();
    });
}
