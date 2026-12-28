import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { tempo } from '../support/tempo';

const PDFIUM_WORKER_URL = process.env.FERNWORK_PDFIUM_WORKER_URL ||
  '/tools/vendor/pdf-tools/pdfium-worker.js';

async function tenMegabyteDeleteFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([720, 900]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('Fernwork snapshot pressure sentinel', {
    x: 36,
    y: 850,
    size: 16,
    font,
  });
  for (let index = 0; index < 30; index += 1) {
    const column = index % 5;
    const row = Math.floor(index / 5);
    page.drawRectangle({
      x: 45 + column * 128,
      y: 700 - row * 105,
      width: 92,
      height: 62,
      color: rgb((index % 7) / 7, ((index * 3) % 11) / 11, ((index * 5) % 13) / 13),
    });
  }
  const padding = new Uint8Array(10 * 1024 * 1024);
  let state = 0x8f3a2c19;
  for (let index = 0; index < padding.length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    padding[index] = state & 0xff;
  }
  await document.attach(padding, 'snapshot-pressure.bin', {
    mimeType: 'application/octet-stream',
    description: 'Deterministic incompressible payload for snapshot resource pressure testing',
  });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('thirty 10 MiB destructive edits hydrate exact Undo snapshots one at a time', async ({ page }, testInfo) => {
  test.setTimeout(600_000);
  const source = await tenMegabyteDeleteFixture();
  expect(source.byteLength).toBeGreaterThan(9 * 1024 * 1024);
  const fixturePath = testInfo.outputPath('snapshot-pressure.pdf');
  writeFileSync(fixturePath, source);
  // Serve the fixture through a route: the test output directory need not
  // live below the static server's root (e.g. --output=/tmp/...).
  const fixtureUrl = '/__e2e-fixtures/snapshot-pressure.pdf';
  await page.route(`**${fixtureUrl}`, route => route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    body: Buffer.from(source),
  }));
  await page.goto('/');

  const messung = tempo.start();
  const result = await page.evaluate(async ({ fixtureUrl, workerUrl }) => {
    const importBrowserModule = (url: string) => import(/* webpackIgnore: true */ url);
    const [transportModule, sessionModule, kernelModule, storeModule, commandModule] = await Promise.all([
      importBrowserModule('/packages/pdf-editor/src/pdf-editor/engine/worker-transport.js'),
      importBrowserModule('/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js'),
      importBrowserModule('/packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js'),
      importBrowserModule('/packages/pdf-editor/src/pdf-editor/model/journal-store.js'),
      importBrowserModule('/packages/pdf-editor/src/pdf-editor/model/commands.js'),
    ]);
    const response = await fetch(fixtureUrl);
    if (!response.ok) throw new Error(`Fixture fetch failed: ${response.status}`);
    const sourceBytes = new Uint8Array(await response.arrayBuffer());
    const rawTransport = new transportModule.PdfEngineWorkerTransport({
      timeoutMs: 120_000,
      workerUrl,
    });
    const residentSnapshots = new Map<string, number>();
    let peakResidentBytes = 0;
    let peakResidentCount = 0;
    let snapshotPuts = 0;
    let snapshotReleases = 0;
    const transport = {
      async request(request: any, transfer: Transferable[] = []) {
        const isSnapshotPut = request.type === 'putResource' && request.payload.kind === 'pdf-snapshot';
        const snapshotByteLength = isSnapshotPut ? request.payload.bytes.byteLength : 0;
        const response = await rawTransport.request(request, transfer);
        if (isSnapshotPut) {
          snapshotPuts += 1;
          residentSnapshots.set(request.payload.hash, snapshotByteLength);
          peakResidentBytes = Math.max(
            peakResidentBytes,
            [...residentSnapshots.values()].reduce((sum, size) => sum + size, 0),
          );
          peakResidentCount = Math.max(peakResidentCount, residentSnapshots.size);
        }
        if (request.type === 'releaseResource' && (response as any)?.result?.released) {
          snapshotReleases += 1;
          residentSnapshots.delete(request.payload.hash);
        }
        return response;
      },
      close() { rawTransport.close(); },
    };
    const engine = new sessionModule.PdfEngineSessionOrchestrator({ transport });
    const documentKey = `snapshot-pressure-${crypto.randomUUID()}`;
    const store = new storeModule.IndexedDbCommandJournalStore({
      dbName: `snapshot-pressure-${crypto.randomUUID()}`,
    });
    const durations: number[] = [];
    try {
      await engine.open(sourceBytes, { pageIds: ['snapshot-pressure-page'] });
      const kernel = new kernelModule.PdfSemanticKernel({
        engine,
        store,
        documentKey,
        checkpointEvery: 0,
      });
      const initial = await engine.inspectPage({ pageIndex: 0, pageId: 'snapshot-pressure-page' });
      const initialPathCount = initial.objects.filter((object: any) => object.typeName === 'path').length;
      if (initialPathCount < 30) throw new Error(`Expected 30 paths, found ${initialPathCount}.`);

      for (let index = 0; index < 30; index += 1) {
        const startedAt = performance.now();
        const checkpoint = await engine.checkpoint();
        const snapshotBytes = new Uint8Array(checkpoint.bytes);
        const digest = await crypto.subtle.digest('SHA-256', snapshotBytes);
        const hash = Array.from(new Uint8Array(digest), byte =>
          byte.toString(16).padStart(2, '0')).join('');
        await kernel.registerResource({
          hash,
          kind: 'pdf-snapshot',
          bindings: checkpoint.bindings || [],
          bytes: snapshotBytes,
        });
        const inspected = await engine.inspectPage({ pageIndex: 0, pageId: 'snapshot-pressure-page' });
        const target = inspected.objects.find((object: any) =>
          object.typeName === 'path' && object.stableId);
        if (!target) throw new Error(`Delete ${index + 1} has no native path target.`);
        await kernel.execute({
          label: `Delete path ${index + 1}`,
          commands: [commandModule.createPdfCommand({
            commandId: `delete-${index + 1}`,
            type: commandModule.CommandType.OBJECT_DELETE,
            targetId: target.stableId,
            payload: {},
          })],
          inverseCommands: [commandModule.createPdfCommand({
            commandId: `restore-${index + 1}`,
            type: commandModule.CommandType.DOCUMENT_RESTORE_SNAPSHOT,
            targetId: target.stableId,
            payload: { resourceHash: hash },
          })],
        });
        durations.push(performance.now() - startedAt);
        // The snapshot of the last step stays in the worker, so that its Undo
        // need not send it again. The one before is released in the background
        // once the commit is shown: it must go promptly and never accumulate.
        const releaseDeadline = performance.now() + 10_000;
        while (residentSnapshots.size > 1 && performance.now() < releaseDeadline) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (residentSnapshots.size > 1) {
          throw new Error(`Delete ${index + 1} left ${residentSnapshots.size} snapshot(s) resident.`);
        }
      }

      const afterDeletes = await engine.inspectPage({ pageIndex: 0, pageId: 'snapshot-pressure-page' });
      const deletedPathCount = afterDeletes.objects.filter((object: any) => object.typeName === 'path').length;
      const undoCounts: number[] = [];
      for (let index = 0; index < 5; index += 1) {
        await kernel.undo();
        const inspected = await engine.inspectPage({ pageIndex: 0, pageId: 'snapshot-pressure-page' });
        undoCounts.push(inspected.objects.filter((object: any) => object.typeName === 'path').length);
      }
      const exported = await engine.export();
      const exportBytes = new Uint8Array(exported.bytes).slice();
      const recovery = await kernel.loadRecoveryRecord();
      const committedRevision = kernel.revision;
      await engine.close();

      const reopenTransport = new transportModule.PdfEngineWorkerTransport({
        timeoutMs: 120_000,
        workerUrl,
      });
      const reopenedEngine = new sessionModule.PdfEngineSessionOrchestrator({ transport: reopenTransport });
      await reopenedEngine.open(exportBytes, { pageIds: ['snapshot-pressure-page'] });
      const reopened = await reopenedEngine.inspectPage({ pageIndex: 0, pageId: 'snapshot-pressure-page' });
      const reopenedPathCount = reopened.objects.filter((object: any) => object.typeName === 'path').length;
      const textObjects = reopened.objects.filter((object: any) => object.typeName === 'text');
      await reopenedEngine.close();
      await store.deleteDocument(documentKey);
      return {
        sourceBytes: sourceBytes.byteLength,
        initialPathCount,
        deletedPathCount,
        undoCounts,
        reopenedPathCount,
        reopenedText: textObjects.map((object: any) => object.text).join(' '),
        revision: committedRevision,
        resourceCount: recovery.resources.length,
        metadataOnly: recovery.resources.every((resource: any) => resource.bytes == null),
        externallyStored: recovery.resources.every((resource: any) =>
          Boolean(resource.fileName || resource.indexedDbKey)),
        peakResidentBytes,
        peakResidentCount,
        residentAtEnd: residentSnapshots.size,
        snapshotPuts,
        snapshotReleases,
        maxDeleteMs: Math.max(...durations),
        totalDeleteMs: durations.reduce((sum, duration) => sum + duration, 0),
      };
    } finally {
      try { await engine.close(); } catch { /* already closed */ }
      rawTransport.close();
    }
  }, { fixtureUrl, workerUrl: PDFIUM_WORKER_URL });

  expect(result.sourceBytes).toBeGreaterThan(9 * 1024 * 1024);
  expect(result.initialPathCount).toBeGreaterThanOrEqual(30);
  expect(result.deletedPathCount).toBe(result.initialPathCount - 30);
  expect(result.undoCounts).toEqual(Array.from(
    { length: 5 },
    (_, index) => result.deletedPathCount + index + 1,
  ));
  expect(result.reopenedPathCount).toBe(result.deletedPathCount + 5);
  expect(result.reopenedText).toContain('Fernwork snapshot pressure sentinel');
  expect(result.revision).toBe(35);
  expect(result.resourceCount).toBe(30);
  expect(result.metadataOnly).toBe(true);
  expect(result.externallyStored).toBe(true);
  // Two for the moment in which one replaces the other, never a third.
  expect(result.peakResidentCount).toBeLessThanOrEqual(2);
  expect(result.peakResidentBytes).toBeLessThan(24 * 1024 * 1024);
  expect(result.residentAtEnd).toBeLessThanOrEqual(1);
  // Each delete and each Undo sends its snapshot at most once.
  expect(result.snapshotPuts).toBeGreaterThanOrEqual(30);
  expect(result.snapshotPuts).toBeLessThanOrEqual(35);
  expect(result.snapshotPuts - result.snapshotReleases).toBe(result.residentAtEnd);
  messung.unter('slowest delete', result.maxDeleteMs, 20_000);
  messung.unter('all deletes', result.totalDeleteMs, 240_000);
  await testInfo.attach('snapshot-resource-pressure-metrics', {
    body: Buffer.from(JSON.stringify(result, null, 2)),
    contentType: 'application/json',
  });
});
