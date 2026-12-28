// ladestale (2026-12-13, interne Notiz pdf-dense-load-more-during-commit-stale): on a page over the inspection ceiling
// (inspected in batches the user loads with "Load more editable objects"), Load more asked while an edit of that page was
// being committed failed with "Progressive page inspection batches are stale or non-contiguous. Reload this page before
// continuing." and the count stayed: the next batch was asked for at the old revision, answered at the new one, and could
// not be joined to the batches published before the commit (dense plan B's map: 5 of 5 moves with Load more 1 s later).
// Here with a gate instead of timing: the move's transaction is held in the worker, Load more is asked meanwhile, then the
// gate opens. The batch must come (2,000 of 50,050), the move must stay, no error toast; and Load more afterwards loads the
// next batch as usual.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';
import { gateNextCommit } from './support/everyday';

const OBJECT_COUNT = 50_050;
// A target in each of the first three batches (1,000 objects each), isolated on the left; the rest are specks on the right.
const TARGETS = [5, 1_200, 2_200];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

async function createFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 420]);
  const operators: string[] = [];
  for (let index = 0; index < OBJECT_COUNT; index += 1) {
    const target = TARGETS.indexOf(index);
    if (target >= 0) {
      operators.push(`q 0.88 0.16 0.12 rg 55 ${60 + target * 110} 48 28 re f Q`);
      continue;
    }
    const x = 300 + (index % 280);
    const y = 10 + (Math.floor(index / 280) % 390);
    operators.push(`q 0.12 0.28 0.46 rg ${x} ${y} .2 .2 re f Q`);
  }
  page.node.addContentStream(document.context.register(document.context.flateStream(operators.join('\n'))));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
const toasts = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.toast')]
  .map(node => (node.textContent || '').trim().slice(0, 140)));

test('Load more while an edit of the page is committed loads the next batch; the edit stays (ladestale)', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const source = testInfo.outputPath('load-more-during-commit.pdf');
  await createFixture(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  const surface = page.locator('.oo-pdf-page-surface').first();
  const notice = page.locator('.oo-pdf-job-dock .oo-pdf-progressive-inspection');
  await expect(notice).toContainText(/1(?:,|\.)000 of 50(?:,|\.)050 page objects/u, { timeout: 60_000 });
  const object = (index: number) => surface.locator(`.oo-pdf-native-object[data-object-type="path"][data-object-index="${index}"]`);
  await expect(object(TARGETS[0])).toHaveCount(1);
  await expect(object(TARGETS[1])).toHaveCount(0);
  // Let the opening's own requests settle, so the gate catches the move's transaction.
  await page.waitForTimeout(1500);

  // A record for a failure: every banner text with its time, and the page's published object count per frame.
  await page.evaluate(() => {
    const log: string[] = [];
    (window as any).__ladestale = log;
    const t0 = performance.now();
    let last = '';
    const tick = () => {
      const banner = document.querySelector('.oo-pdf-job-dock .oo-pdf-progressive-inspection')?.textContent || '';
      const count = ((window as any).__fernworkPdfInspectionSummary?.pages || [])[0]?.objectCount;
      const revision = Number((window as any).__fernworkPdfSession?.revision);
      const line = `${banner.replace(/\s+/g, ' ').slice(0, 60)} | objects ${count} | rev ${revision}`;
      if (line !== last) { log.push(`+${Math.round(performance.now() - t0)} ${line}`); last = line; }
      if (log.length < 400) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const record = async () => {
    const data = await page.evaluate(() => ({ frames: (window as any).__ladestale || [],
      answers: ((globalThis as any).__fernworkDebugLog?.entries || [])
        .filter((entry: any) => /engine\.(response|timeout)/.test(entry.event) && /inspectPage|applyTransaction/.test(String(entry.data?.type)))
        .slice(-40).map((entry: any) => `${entry.data?.type} ok=${entry.data?.ok} rev=${entry.data?.resultRevision ?? ''} ` +
          `objects=${entry.data?.inspectionStats?.objects ?? ''} ms=${entry.data?.ms}`) }));
    console.log(`[ladestale] ${JSON.stringify(data)}`);
    await testInfo.attach('ladestale.json', { body: JSON.stringify(data, null, 1), contentType: 'application/json' });
  };
  test.info().annotations.push({ type: 'record', description: 'see [ladestale] on failure' });
  const before = await revision(page);
  const box = (await object(TARGETS[0]).boundingBox())!;
  const gate = await gateNextCommit(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 32, box.y + box.height / 2 + 18, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => gate.held(), { timeout: 30_000, message: 'the move is held at the gate' }).toBeGreaterThan(0);

  // Load more while the move's transaction waits in the worker.
  await notice.getByRole('button', { name: 'Load more editable objects' }).click();
  await page.waitForTimeout(500);
  expect(await gate.open(), 'one transaction was held').toBe(1);

  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(notice).toContainText(/2(?:,|\.)000 of 50(?:,|\.)050 page objects/u, { timeout: 30_000 }).catch(async error => {
    await record();
    throw error;
  });
  await expect(notice, 'the batch asked for during the commit comes').toContainText(/2(?:,|\.)000 of 50(?:,|\.)050 page objects/u, { timeout: 30_000 });
  await expect(object(TARGETS[1]), 'an object of the second batch').toHaveCount(1, { timeout: 30_000 });
  await expect.poll(async () => {
    const moved = await object(TARGETS[0]).boundingBox();
    return moved ? [Math.round(moved.x - box.x), Math.round(moved.y - box.y)] : null;
  }, { timeout: 30_000, message: 'the move stays' }).toEqual([32, 18]);
  expect((await toasts(page)).filter(text => /could not be loaded|could not be read completely|stale|non-contiguous/i.test(text)), 'no error toast').toEqual([]);

  // Afterwards Load more goes on from there.
  await notice.getByRole('button', { name: 'Load more editable objects' }).click();
  await expect(notice).toContainText(/3(?:,|\.)000 of 50(?:,|\.)050 page objects/u, { timeout: 30_000 }).catch(async error => {
    await record();
    throw error;
  });
  await expect(object(TARGETS[2]), 'an object of the third batch').toHaveCount(1, { timeout: 30_000 });
  expect((await toasts(page)).filter(text => /could not be loaded|could not be read completely|stale|non-contiguous/i.test(text)), 'no error toast').toEqual([]);
});
