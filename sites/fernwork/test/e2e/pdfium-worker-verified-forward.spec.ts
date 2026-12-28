import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { fixturePath } from './util';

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
  page.drawImage(image, { x: 90, y: 210, width: 72, height: 54 });
  page.drawImage(image, { x: 210, y: 210, width: 96, height: 48 });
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

test('safe transparent transforms retain distinct bindings, idempotent revisions, Undo and reopened PDF state', async ({ page }) => {
  const source = await buildSafeTransparentFixture();
  await page.goto('/');

  const result = await page.evaluate(async sourceBytes => {
    const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
    const pending = new Map<string, {
      resolve: (value: any) => void;
      reject: (reason: unknown) => void;
    }>();
    let sequence = 0;
    worker.onmessage = event => {
      const waiter = pending.get(event.data?.requestId);
      if (!waiter) return;
      pending.delete(event.data.requestId);
      if (event.data.ok) waiter.resolve(event.data);
      else waiter.reject(event.data.error);
    };
    worker.onerror = event => {
      for (const waiter of pending.values()) waiter.reject(new Error(event.message));
      pending.clear();
    };
    const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
      const requestId = `verified-forward-${++sequence}`;
      const timeout = window.setTimeout(() => reject(new Error(`Timed out: ${message.type}`)), 30_000);
      pending.set(requestId, {
        resolve: value => {
          window.clearTimeout(timeout);
          resolve(value);
        },
        reject: reason => {
          window.clearTimeout(timeout);
          reject(reason);
        },
      });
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
      const hash = await crypto.subtle.digest('SHA-256', copy.buffer);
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
    const shifted = (bounds: any, dx: number, dy: number) => ({
      left: bounds.left + dx,
      right: bounds.right + dx,
      bottom: bounds.bottom + dy,
      top: bounds.top + dy,
    });

    try {
      const bytes = Uint8Array.from(sourceBytes);
      const opened = await request({
        type: 'openSession',
        payload: { bytes, pageIds: ['safe-transparent-page'] },
      }, [bytes.buffer]);
      const sessionId = opened.sessionId;
      const inspected = await request({
        type: 'inspectPage',
        sessionId,
        revision: 0,
        payload: { pageIndex: 0, pageId: 'safe-transparent-page' },
      });
      const images = inspected.result.objects.filter((object: any) =>
        object.typeName === 'image' && object.stableId && object.bounds);
      const path = inspected.result.objects.find((object: any) =>
        object.typeName === 'path' &&
        object.stableId &&
        object.bounds?.right - object.bounds?.left > 180 &&
        object.bounds?.right - object.bounds?.left < 220);
      if (images.length !== 2 || !path) throw new Error('The deterministic native targets were not found.');
      const [firstImage, secondImage] = images;
      const firstOriginal = { ...firstImage.bounds };
      const secondOriginal = { ...secondImage.bounds };
      const pathOriginal = { ...path.bounds };
      const firstMoved = shifted(firstOriginal, 8, 5);
      const secondMoved = shifted(secondOriginal, -6, 4);
      const pathMoved = shifted(pathOriginal, 5, -3);
      const transaction = (
        revision: number,
        transactionId: string,
        targetId: string,
        bounds: any,
      ) => ({
        type: 'applyTransaction',
        sessionId,
        revision,
        transactionId,
        payload: {
          commands: [{
            commandId: `${transactionId}-command`,
            type: 'object.transform',
            targetId,
            payload: { bounds },
          }],
          resourceHashes: [],
        },
      });

      const firstRequest = transaction(0, 'move-first-image', firstImage.stableId, firstMoved);
      const first = await request(firstRequest);
      const replay = await request(firstRequest);
      const second = await request(transaction(
        1,
        'move-second-image',
        secondImage.stableId,
        secondMoved,
      ));
      const returned = await request(transaction(
        2,
        'return-first-image',
        firstImage.stableId,
        firstOriginal,
      ));
      const beforePathHash = await renderHash(sessionId, 3, 'before-path');
      const pathForward = await request(transaction(3, 'move-path', path.stableId, pathMoved));
      const movedPathHash = await renderHash(sessionId, 4, 'moved-path');
      const pathUndo = await request(transaction(4, 'undo-path', path.stableId, pathOriginal));
      const undoHash = await renderHash(sessionId, 5, 'undo-path');
      const finalInspect = await request({
        type: 'inspectPage',
        sessionId,
        revision: 5,
        payload: { pageIndex: 0, pageId: 'safe-transparent-page' },
      });
      const exported = await request({ type: 'export', sessionId, revision: 5 });
      const exportedBytes = new Uint8Array(exported.result.bytes).slice();
      await request({ type: 'closeSession', sessionId, revision: 5 });

      const reopenBytes = exportedBytes.slice();
      const reopened = await request({
        type: 'openSession',
        payload: { bytes: reopenBytes, pageIds: ['reopened-page'] },
      }, [reopenBytes.buffer]);
      const reopenedInspect = await request({
        type: 'inspectPage',
        sessionId: reopened.sessionId,
        revision: 0,
        payload: { pageIndex: 0, pageId: 'reopened-page' },
      });
      const reopenedHash = await renderHash(reopened.sessionId, 0, 'reopened');
      await request({ type: 'closeSession', sessionId: reopened.sessionId, revision: 0 });

      const byStableId = (stableId: string) => finalInspect.result.objects.find(
        (object: any) => object.stableId === stableId,
      );
      const byNativeGeometry = (source: any, bounds: any) => reopenedInspect.result.objects.find(
        (object: any) => object.typeName === source.typeName &&
          object.bounds &&
          Math.abs(
            (object.bounds.right - object.bounds.left) - (bounds.right - bounds.left),
          ) < 0.01 &&
          Math.abs(
            (object.bounds.top - object.bounds.bottom) - (bounds.top - bounds.bottom),
          ) < 0.01,
      );
      return {
        sourceObjectCount: inspected.result.objectCount,
        finalObjectCount: finalInspect.result.objectCount,
        reopenedObjectCount: reopenedInspect.result.objectCount,
        first: first.result,
        replay: replay.result,
        second: second.result,
        returned: returned.result,
        pathForward: pathForward.result,
        pathUndo: pathUndo.result,
        firstOriginal,
        secondMoved,
        pathOriginal,
        finalFirst: byStableId(firstImage.stableId)?.bounds,
        finalSecond: byStableId(secondImage.stableId)?.bounds,
        finalPath: byStableId(path.stableId)?.bounds,
        reopenedFirst: byNativeGeometry(firstImage, firstOriginal)?.bounds,
        reopenedSecond: byNativeGeometry(secondImage, secondMoved)?.bounds,
        reopenedPath: byNativeGeometry(path, pathOriginal)?.bounds,
        beforePathHash,
        movedPathHash,
        undoHash,
        reopenedHash,
      };
    } finally {
      worker.terminate();
    }
  }, Array.from(source));

  expect(result.first).toMatchObject({
    transactionId: 'move-first-image',
    baseRevision: 0,
    committedRevision: 1,
    effects: [expect.objectContaining({
      commandId: 'move-first-image-command',
      action: 'object.transform',
      typeName: 'image',
    })],
  });
  expect(result.replay).toEqual(result.first);
  expect(result.second).toMatchObject({ transactionId: 'move-second-image', committedRevision: 2 });
  expect(result.returned).toMatchObject({ transactionId: 'return-first-image', committedRevision: 3 });
  expect(result.pathForward).toMatchObject({
    transactionId: 'move-path',
    committedRevision: 4,
    effects: [expect.objectContaining({
      commandId: 'move-path-command',
      action: 'object.transform',
      typeName: 'path',
    })],
  });
  expect(result.pathUndo).toMatchObject({ transactionId: 'undo-path', committedRevision: 5 });
  expect(result.sourceObjectCount).toBe(5);
  expect(result.finalObjectCount).toBe(result.sourceObjectCount);
  expect(result.reopenedObjectCount).toBe(result.sourceObjectCount);
  for (const [actual, expected] of [
    [result.finalFirst, result.firstOriginal],
    [result.reopenedFirst, result.firstOriginal],
    [result.finalSecond, result.secondMoved],
    [result.reopenedSecond, result.secondMoved],
    [result.finalPath, result.pathOriginal],
    [result.reopenedPath, result.pathOriginal],
  ] as const) {
    for (const key of ['left', 'right', 'bottom', 'top'] as const) {
      expect(actual?.[key]).toBeCloseTo(expected[key], 3);
    }
  }
  expect(result.movedPathHash).not.toBe(result.beforePathHash);
  expect(result.undoHash).toBe(result.beforePathHash);
  expect(result.reopenedHash).toBe(result.undoHash);
});
