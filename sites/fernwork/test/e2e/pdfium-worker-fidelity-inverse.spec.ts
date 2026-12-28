import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { fixturePath, validatePdfWithRequiredQpdf } from './util';

const PDFIUM_WORKER_URL = '/tools/vendor/pdf-tools/pdfium-worker.js';
const PAGE_ID = 'fidelity-inverse-page';
async function buildSafeTransparentFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 400]);
  const image = await document.embedPng(readFileSync(fixturePath('images/img-blue.png')));
  page.drawRectangle({ x: 0, y: 0, width: 600, height: 400, color: rgb(1, 1, 1) });
  page.drawRectangle({
    x: 30,
    y: 330,
    width: 70,
    height: 30,
    color: rgb(0.1, 0.2, 0.9),
    opacity: 0.45,
  });
  page.drawImage(image, { x: 90, y: 210, width: 116, height: 48 });
  page.drawRectangle({
    x: 175,
    y: 75,
    width: 190,
    height: 85,
    color: rgb(0.9, 0.1, 0.1),
    borderColor: rgb(0.1, 0.1, 0.1),
    borderWidth: 6,
  });
  return document.save({ useObjectStreams: false });
}

async function runWorkerScenario(
  page: Page,
  source: Uint8Array,
  scenario: 'safe-affine' | 'unsafe-alpha',
): Promise<any> {
  return page.evaluate(async ({ sourceBytes, scenarioName, workerUrl, pageId }) => {
    const worker = new Worker(workerUrl, { type: 'module' });
    const pending = new Map<string, {
      resolve: (value: any) => void;
      reject: (reason: any) => void;
      timeout: number;
    }>();
    let sequence = 0;
    worker.onmessage = event => {
      const waiter = pending.get(event.data?.requestId);
      if (!waiter) return;
      pending.delete(event.data.requestId);
      window.clearTimeout(waiter.timeout);
      if (event.data.ok) waiter.resolve(event.data);
      else waiter.reject(event.data.error || { code: 'unknown', message: 'Unknown PDFium error.' });
    };
    worker.onerror = event => {
      for (const waiter of pending.values()) {
        window.clearTimeout(waiter.timeout);
        waiter.reject({ code: 'worker-error', message: event.message || 'PDFium worker error.' });
      }
      pending.clear();
    };
    const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
      const requestId = `fidelity-inverse-${scenarioName}-${++sequence}`;
      const timeout = window.setTimeout(() => {
        pending.delete(requestId);
        reject({ code: 'timeout', message: `Timed out: ${message.type}` });
      }, 60_000);
      pending.set(requestId, { resolve, reject, timeout });
      worker.postMessage({
        protocolVersion: 1,
        requestId,
        sessionId: null,
        revision: null,
        transactionId: null,
        payload: {},
        ...message,
      }, transfer);
    });
    const digest = async (bytes: Uint8Array) => {
      const copy = bytes.slice();
      const hash = await crypto.subtle.digest('SHA-256', copy.buffer as ArrayBuffer);
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const renderHash = async (sessionId: string, revision: number, jobId: string) => {
      const rendered = await request({
        type: 'render',
        sessionId,
        revision,
        payload: { pageIndex: 0, pageEpoch: 0, scale: 2, jobId },
      });
      return digest(new Uint8Array(rendered.result.pixels));
    };
    const matrixArray = (matrix: any) =>
      ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(matrix[key]));
    const multiply = (left: any, right: any) => ({
      a: left.a * right.a + left.c * right.b,
      b: left.b * right.a + left.d * right.b,
      c: left.a * right.c + left.c * right.d,
      d: left.b * right.c + left.d * right.d,
      e: left.a * right.e + left.c * right.f + left.e,
      f: left.b * right.e + left.d * right.f + left.f,
    });
    const affineTarget = (matrix: any) => {
      const angle = Math.PI / 6;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const shear = 0.23;
      return multiply({
        a: cosine,
        b: sine,
        c: cosine * shear - sine,
        d: sine * shear + cosine,
        e: 34,
        f: -11,
      }, matrix);
    };
    const finiteBounds = (object: any) => object?.bounds &&
      ['left', 'bottom', 'right', 'top'].every(key => Number.isFinite(Number(object.bounds[key])));
    const inspect = (sessionId: string, revision: number) => request({
      type: 'inspectPage',
      sessionId,
      revision,
      payload: { pageIndex: 0, pageId },
    });
    const applyMatrix = (
      sessionId: string,
      revision: number,
      transactionId: string,
      targetId: string,
      matrix: any,
    ) => request({
      type: 'applyTransaction',
      sessionId,
      revision,
      transactionId,
      payload: {
        commands: [{
          commandId: `${transactionId}-command`,
          type: 'object.transform',
          targetId,
          payload: { matrix: matrixArray(matrix) },
        }],
        resourceHashes: [],
      },
    });
    let cleanupSession: { id: string; revision: number } | null = null;
    try {
      const input = Uint8Array.from(sourceBytes);
      const opened = await request({
        type: 'openSession',
        payload: { bytes: input, pageIds: [pageId] },
      }, [input.buffer]);
      const sessionId = opened.sessionId;
      cleanupSession = { id: sessionId, revision: 0 };
      const initial = await inspect(sessionId, 0);
      const objects = initial.result.objects || [];
      const baselineHash = await renderHash(sessionId, 0, `${scenarioName}-baseline`);
      const baselineExport = await request({ type: 'export', sessionId, revision: 0 });
      const baselineExportBytes = new Uint8Array(baselineExport.result.bytes).slice();

      if (scenarioName === 'unsafe-alpha') {
        const transparentTarget = objects
          .filter((object: any) => object.typeName === 'image' && object.stableId && finiteBounds(object))
          .sort((left: any, right: any) => {
            const leftArea = (left.bounds.right - left.bounds.left) * (left.bounds.top - left.bounds.bottom);
            const rightArea = (right.bounds.right - right.bounds.left) * (right.bounds.top - right.bounds.bottom);
            return rightArea - leftArea;
          })[0];
        const opaqueTarget = objects.find((object: any) =>
          object.typeName === 'text' && object.stableId && object.hasTransparency === false && finiteBounds(object));
        if (!transparentTarget?.matrix || !opaqueTarget?.matrix) {
          throw new Error('alphatrans.pdf did not expose both required matrix targets.');
        }
        const attempt = async (target: any, transactionId: string) => {
          try {
            await applyMatrix(sessionId, 0, transactionId, target.stableId, affineTarget(target.matrix));
            return null;
          } catch (error) {
            const failure = error as { code?: string; message?: string };
            return { code: failure.code, message: failure.message };
          }
        };
        const opaqueError = await attempt(opaqueTarget, 'unsafe-alpha-opaque-matrix');
        const transparentError = await attempt(transparentTarget, 'unsafe-alpha-image-matrix');
        const final = await inspect(sessionId, 0);
        const afterHash = await renderHash(sessionId, 0, 'unsafe-alpha-after-rejections');
        const afterExport = await request({ type: 'export', sessionId, revision: 0 });
        const afterExportBytes = new Uint8Array(afterExport.result.bytes).slice();
        const finalObject = (stableId: string) => final.result.objects.find(
          (object: any) => object.stableId === stableId,
        );
        cleanupSession.revision = 0;
        await request({ type: 'closeSession', sessionId, revision: 0 });
        cleanupSession = null;
        return {
          opaqueError,
          transparentError,
          baselineHash,
          afterHash,
          baselineExportHash: await digest(baselineExportBytes),
          afterExportHash: await digest(afterExportBytes),
          baselineExportLength: baselineExportBytes.byteLength,
          afterExportLength: afterExportBytes.byteLength,
          opaqueOriginalMatrix: opaqueTarget.matrix,
          opaqueFinalMatrix: finalObject(opaqueTarget.stableId)?.matrix,
          transparentOriginalMatrix: transparentTarget.matrix,
          transparentFinalMatrix: finalObject(transparentTarget.stableId)?.matrix,
          exportedBytes: Array.from(afterExportBytes),
        };
      }

      const image = objects.find((object: any) =>
        object.typeName === 'image' && !object.nested && object.stableId && object.matrix && finiteBounds(object) &&
        Math.abs(
          (object.bounds.right - object.bounds.left) - (object.bounds.top - object.bounds.bottom),
        ) > 30);
      const path = objects.find((object: any) =>
        object.typeName === 'path' && !object.nested && object.stableId && object.matrix && finiteBounds(object) &&
        object.bounds.right - object.bounds.left > 180 && object.bounds.right - object.bounds.left < 220);
      if (!image || !path || !objects.some((object: any) => object.hasTransparency === true)) {
        throw new Error('Safe transparent affine targets were not found.');
      }
      const runTarget = async (target: any, label: string, revision: number) => {
        const originalMatrix = { ...target.matrix };
        const originalBounds = { ...target.bounds };
        const targetMatrix = affineTarget(originalMatrix);
        const forward = await applyMatrix(
          sessionId, revision, `${label}-affine-forward`, target.stableId, targetMatrix,
        );
        const forwardInspect = await inspect(sessionId, revision + 1);
        const forwardObject = forwardInspect.result.objects.find(
          (object: any) => object.stableId === target.stableId,
        );
        const forwardHash = await renderHash(sessionId, revision + 1, `${label}-affine-forward`);
        const undo = await applyMatrix(
          sessionId, revision + 1, `${label}-exact-matrix-undo`, target.stableId, originalMatrix,
        );
        const undoInspect = await inspect(sessionId, revision + 2);
        const undoObject = undoInspect.result.objects.find(
          (object: any) => object.stableId === target.stableId,
        );
        const undoHash = await renderHash(sessionId, revision + 2, `${label}-exact-matrix-undo`);
        return {
          stableId: target.stableId,
          typeName: target.typeName,
          originalMatrix,
          originalBounds,
          targetMatrix,
          forwardResult: forward.result,
          forwardMatrix: forwardObject?.matrix,
          forwardBounds: forwardObject?.bounds,
          forwardHash,
          undoResult: undo.result,
          undoMatrix: undoObject?.matrix,
          undoBounds: undoObject?.bounds,
          undoHash,
        };
      };
      const imageResult = await runTarget(image, 'image', 0);
      cleanupSession.revision = 2;
      const pathAtRevisionTwo = (await inspect(sessionId, 2)).result.objects.find(
        (object: any) => object.stableId === path.stableId,
      );
      const pathResult = await runTarget(pathAtRevisionTwo, 'path', 2);
      cleanupSession.revision = 4;
      const exported = await request({ type: 'export', sessionId, revision: 4 });
      const exportedBytes = new Uint8Array(exported.result.bytes).slice();
      await request({ type: 'closeSession', sessionId, revision: 4 });
      cleanupSession = null;

      const reopenBytes = exportedBytes.slice();
      const reopened = await request({
        type: 'openSession',
        payload: { bytes: reopenBytes, pageIds: ['fidelity-inverse-reopened-page'] },
      }, [reopenBytes.buffer]);
      cleanupSession = { id: reopened.sessionId, revision: 0 };
      const reopenedInspect = await request({
        type: 'inspectPage',
        sessionId: reopened.sessionId,
        revision: 0,
        payload: { pageIndex: 0, pageId: 'fidelity-inverse-reopened-page' },
      });
      const reopenedHash = await renderHash(reopened.sessionId, 0, 'fidelity-inverse-reopened');
      const closest = (target: any) => reopenedInspect.result.objects
        .filter((object: any) => object.typeName === target.typeName && finiteBounds(object))
        .sort((left: any, right: any) => {
          const distance = (object: any) => ['left', 'bottom', 'right', 'top']
            .reduce((sum, key) => sum + Math.abs(object.bounds[key] - target.originalBounds[key]), 0);
          return distance(left) - distance(right);
        })[0];
      const reopenedImage = closest(imageResult);
      const reopenedPath = closest(pathResult);
      await request({ type: 'closeSession', sessionId: reopened.sessionId, revision: 0 });
      cleanupSession = null;
      return {
        baselineHash,
        image: imageResult,
        path: pathResult,
        reopenedHash,
        reopenedImageMatrix: reopenedImage?.matrix,
        reopenedImageBounds: reopenedImage?.bounds,
        reopenedPathMatrix: reopenedPath?.matrix,
        reopenedPathBounds: reopenedPath?.bounds,
        exportedBytes: Array.from(exportedBytes),
      };
    } finally {
      if (cleanupSession) {
        try {
          await request({
            type: 'closeSession',
            sessionId: cleanupSession.id,
            revision: cleanupSession.revision,
          });
        } catch {}
      }
      for (const waiter of pending.values()) window.clearTimeout(waiter.timeout);
      pending.clear();
      worker.terminate();
    }
  }, {
    sourceBytes: Array.from(source),
    scenarioName: scenario,
    workerUrl: PDFIUM_WORKER_URL,
    pageId: PAGE_ID,
  });
}

function expectBoundsClose(actual: any, expected: any) {
  expect(actual).toBeTruthy();
  for (const key of ['left', 'bottom', 'right', 'top']) {
    expect(actual[key], key).toBeCloseTo(expected[key], 4);
  }
}

function expectMatrixClose(actual: any, expected: any) {
  expect(actual).toBeTruthy();
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
    expect(actual[key], key).toBe(Math.fround(expected[key]));
  }
}

test('safe transparent page preserves affine image/path matrices through exact inverse and reopen', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const source = await buildSafeTransparentFixture();
  await page.goto('/');
  const result = await runWorkerScenario(page, source, 'safe-affine');

  for (const target of [result.image, result.path]) {
    expect(target.forwardResult).toMatchObject({
      committedRevision: target.typeName === 'image' ? 1 : 3,
      effects: [expect.objectContaining({ action: 'object.transform', typeName: target.typeName })],
    });
    expect(target.undoResult).toMatchObject({
      committedRevision: target.typeName === 'image' ? 2 : 4,
      effects: [expect.objectContaining({ action: 'object.transform', typeName: target.typeName })],
    });
    expectMatrixClose(target.forwardMatrix, target.targetMatrix);
    expect(target.forwardMatrix.b).not.toBeCloseTo(0, 5);
    expect(target.forwardMatrix.c).not.toBeCloseTo(0, 5);
    expect(target.forwardBounds).not.toEqual(target.originalBounds);
    expect(target.forwardHash).not.toBe(result.baselineHash);
    expect(target.undoMatrix).toEqual(target.originalMatrix);
    expectBoundsClose(target.undoBounds, target.originalBounds);
    expect(target.undoHash).toBe(result.baselineHash);
  }
  expect(result.reopenedHash).toBe(result.baselineHash);
  expect(result.reopenedImageMatrix).toEqual(result.image.originalMatrix);
  expect(result.reopenedPathMatrix).toEqual(result.path.originalMatrix);
  expectBoundsClose(result.reopenedImageBounds, result.image.originalBounds);
  expectBoundsClose(result.reopenedPathBounds, result.path.originalBounds);

  const output = testInfo.outputPath('safe-transparent-affine-undone.pdf');
  writeFileSync(output, Buffer.from(result.exportedBytes));
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
});
