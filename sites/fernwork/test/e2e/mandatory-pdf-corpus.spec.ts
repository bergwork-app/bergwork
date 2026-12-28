import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { extractPdfText } from './util';

type EditTarget = 'text' | 'image' | 'path';
type CorpusEntry = {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
  expectedPages: number;
  editTarget: EditTarget;
  expectedOutcome: 'transform' | 'reject-unsafe-transparency';
};

const CORPUS_DIR = join(process.cwd(), 'test', 'fixtures', 'mandatory-pdf-corpus');
const MANIFEST_PATH = join(CORPUS_DIR, 'manifest.json');
const PDFIUM_WORKER_URL = process.env.FERNWORK_PDFIUM_WORKER_URL ||
  '/tools/vendor/pdf-tools/pdfium-worker.js';
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
  schemaVersion: number;
  source: { revision: string; license: string; licenseUrl: string };
  files: CorpusEntry[];
};

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

function normalizedText(bytes: Buffer | Uint8Array) {
  return extractPdfText(bytes).then(text => text.replace(/\s+/g, ' ').trim());
}

async function largeOpaquePlanPdf() {
  const document = await PDFDocument.create();
  const page = document.addPage([3000, 2000]);
  page.drawRectangle({
    x: 250,
    y: 300,
    width: 900,
    height: 500,
    color: rgb(0.12, 0.45, 0.78),
    borderColor: rgb(0.02, 0.1, 0.2),
    borderWidth: 8,
  });
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

test.describe('mandatory externally sourced native PDF corpus', () => {
  test('has all four byte-for-byte pinned, redistributable fixtures', () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.source.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.source.license).toBe('Apache-2.0');
    expect(manifest.source.licenseUrl).toContain(manifest.source.revision);
    expect(manifest.files).toHaveLength(4);
    expect(new Set(manifest.files.map(entry => entry.editTarget))).toEqual(
      new Set<EditTarget>(['text', 'image', 'path']),
    );

    for (const entry of manifest.files) {
      const path = join(CORPUS_DIR, entry.name);
      expect(
        existsSync(path),
        `Mandatory fixture ${entry.name} is unavailable. Run: node test/fixtures/fetch-mandatory-pdf-corpus.mjs`,
      ).toBe(true);
      const bytes = readFileSync(path);
      expect(bytes.byteLength, `${entry.name} byte length`).toBe(entry.bytes);
      expect(sha256(bytes), `${entry.name} SHA-256`).toBe(entry.sha256);
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(entry.url).toContain(manifest.source.revision);
    }
  });

  for (const entry of manifest.files.filter(entry => entry.expectedOutcome === 'transform')) {
    test(`${entry.name}: native ${entry.editTarget} edit survives conflict, undo, redo, export, and reopen`, async ({ page }) => {
      test.setTimeout(120_000);
      const source = readFileSync(join(CORPUS_DIR, entry.name));
      const sourceText = await normalizedText(source);
      if (entry.editTarget !== 'path') expect(sourceText.length).toBeGreaterThan(0);
      await page.goto('/');

      const result = await page.evaluate(async ({ sourceBytes, config, workerUrl }) => {
        const worker = new Worker(workerUrl, { type: 'module' });
        let sequence = 0;
        const pending = new Map<string, {
          resolve: (value: any) => void;
          reject: (reason: unknown) => void;
        }>();
        worker.onmessage = event => {
          const waiter = pending.get(event.data?.requestId);
          if (!waiter) return;
          pending.delete(event.data.requestId);
          if (event.data.ok) waiter.resolve(event.data);
          else waiter.reject(new Error(`${event.data?.error?.code}: ${event.data?.error?.message}`));
        };
        worker.onerror = event => {
          for (const waiter of pending.values()) waiter.reject(new Error(event.message || 'PDFium worker error'));
          pending.clear();
        };
        const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
          const requestId = `mandatory-corpus-${config.name}-${++sequence}`;
          const timeout = window.setTimeout(() => {
            pending.delete(requestId);
            reject(new Error(`PDFium request timed out: ${message.type}`));
          }, 60_000);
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
        const renderSnapshot = async (
          sessionId: string,
          revision: number,
          pageEpoch: number,
          jobId: string,
        ) => {
          const rendered = await request({
            type: 'render',
            sessionId,
            revision,
            payload: { pageIndex: 0, pageEpoch, scale: 0.5, jobId },
          });
          const pixels = new Uint8Array(rendered.result.pixels);
          const digest = await crypto.subtle.digest('SHA-256', pixels);
          return {
            hash: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''),
            pixels,
          };
        };
        const finiteBounds = (object: any) => object?.bounds &&
          ['left', 'bottom', 'right', 'top'].every(key => Number.isFinite(object.bounds[key]));
        const findTarget = (objects: any[]) => objects
          .filter(object => object.typeName === config.editTarget && object.stableId && finiteBounds(object))
          .sort((left, right) => {
            const leftArea = Math.abs((left.bounds.right - left.bounds.left) * (left.bounds.top - left.bounds.bottom));
            const rightArea = Math.abs((right.bounds.right - right.bounds.left) * (right.bounds.top - right.bounds.bottom));
            return rightArea - leftArea;
          })[0];
        const findStable = (objects: any[], stableId: string) =>
          objects.find(object => object.stableId === stableId);

        try {
          const input = Uint8Array.from(sourceBytes);
          const pageIds = Array.from({ length: config.expectedPages }, (_, index) => `${config.name}-page-${index}`);
          const opened = await request({
            type: 'openSession',
            payload: { bytes: input, pageIds },
          }, [input.buffer]);
          const sessionId = opened.sessionId;
          const inspected = await request({
            type: 'inspectPage',
            sessionId,
            revision: 0,
            payload: { pageId: pageIds[0], pageIndex: 0 },
          });
          const target = findTarget(inspected.result.objects);
          if (!target) throw new Error(`No native ${config.editTarget} object was inspectable in ${config.name}.`);
          const secondaryTarget = config.name === 'blendmode.pdf'
            ? inspected.result.objects.find((object: any) =>
                object.typeName === config.editTarget &&
                object.stableId !== target.stableId &&
                finiteBounds(object))
            : null;
          if (config.name === 'blendmode.pdf' && !secondaryTarget) {
            throw new Error('blendmode.pdf requires two independently editable native images.');
          }

          const original = { ...target.bounds };
          const width = Math.abs(original.right - original.left);
          const height = Math.abs(original.top - original.bottom);
          const dx = Math.max(3, Math.min(12, width * 0.2));
          const dy = Math.max(2, Math.min(8, height * 0.2));
          const shifted = {
            left: original.left + dx,
            right: original.right + dx,
            bottom: original.bottom + dy,
            top: original.top + dy,
          };
          const baselineRender = await renderSnapshot(sessionId, 0, 0, `${config.name}-baseline`);
          const forwardRequest = {
            type: 'applyTransaction',
            sessionId,
            revision: 0,
            transactionId: `${config.name}-forward`,
            payload: {
              commands: [{
                commandId: `${config.name}-forward-command`,
                type: 'object.transform',
                targetId: target.stableId,
                payload: { bounds: shifted },
              }],
              resourceHashes: [],
            },
          };
          const committed = await request(forwardRequest);
          const duplicate = await request(forwardRequest);

          let staleRevisionError = '';
          try {
            await request({
              ...forwardRequest,
              transactionId: `${config.name}-stale`,
              payload: {
                ...forwardRequest.payload,
                commands: [{
                  ...forwardRequest.payload.commands[0],
                  commandId: `${config.name}-stale-command`,
                }],
              },
            });
          } catch (error) {
            staleRevisionError = String(error);
          }

          const afterForward = await request({
            type: 'inspectPage', sessionId, revision: 1, payload: { pageId: pageIds[0], pageIndex: 0 },
          });
          const forwardTarget = findStable(afterForward.result.objects, target.stableId);
          const forwardEpoch = committed.result.pageEpochs[pageIds[0]];
          const forwardRender = await renderSnapshot(sessionId, 1, forwardEpoch, `${config.name}-forward`);

          const undone = await request({
            type: 'applyTransaction',
            sessionId,
            revision: 1,
            transactionId: `${config.name}-undo`,
            payload: {
              commands: [{
                commandId: `${config.name}-undo-command`,
                type: 'object.transform',
                targetId: target.stableId,
                payload: { bounds: original },
              }],
              resourceHashes: [],
            },
          });
          const undoInspect = await request({
            type: 'inspectPage', sessionId, revision: 2, payload: { pageId: pageIds[0], pageIndex: 0 },
          });
          const undoTarget = findStable(undoInspect.result.objects, target.stableId);
          const undoRender = await renderSnapshot(
            sessionId, 2, undone.result.pageEpochs[pageIds[0]], `${config.name}-undo`,
          );

          const redone = await request({
            type: 'applyTransaction',
            sessionId,
            revision: 2,
            transactionId: `${config.name}-redo`,
            payload: {
              commands: [{
                commandId: `${config.name}-redo-command`,
                type: 'object.transform',
                targetId: target.stableId,
                payload: { bounds: shifted },
              }],
              resourceHashes: [],
            },
          });
          const redoRender = await renderSnapshot(
            sessionId, 3, redone.result.pageEpochs[pageIds[0]], `${config.name}-redo`,
          );
          let finalRevision = 3;
          let secondaryForwardRevision: number | null = null;
          let secondaryUndoRevision: number | null = null;
          let secondaryUndoBounds: Record<string, number> | null = null;
          let secondaryUndoHash: string | null = null;
          if (secondaryTarget) {
            const secondaryOriginal = { ...secondaryTarget.bounds };
            const secondaryShifted = {
              left: secondaryOriginal.left - 4,
              right: secondaryOriginal.right - 4,
              bottom: secondaryOriginal.bottom + 3,
              top: secondaryOriginal.top + 3,
            };
            const secondaryForward = await request({
              type: 'applyTransaction',
              sessionId,
              revision: 3,
              transactionId: `${config.name}-secondary-forward`,
              payload: {
                commands: [{
                  commandId: `${config.name}-secondary-forward-command`,
                  type: 'object.transform',
                  targetId: secondaryTarget.stableId,
                  payload: { bounds: secondaryShifted },
                }],
                resourceHashes: [],
              },
            });
            const secondaryUndo = await request({
              type: 'applyTransaction',
              sessionId,
              revision: 4,
              transactionId: `${config.name}-secondary-undo`,
              payload: {
                commands: [{
                  commandId: `${config.name}-secondary-undo-command`,
                  type: 'object.transform',
                  targetId: secondaryTarget.stableId,
                  payload: { bounds: secondaryOriginal },
                }],
                resourceHashes: [],
              },
            });
            const secondaryInspect = await request({
              type: 'inspectPage', sessionId, revision: 5, payload: { pageId: pageIds[0], pageIndex: 0 },
            });
            secondaryForwardRevision = secondaryForward.result.committedRevision;
            secondaryUndoRevision = secondaryUndo.result.committedRevision;
            secondaryUndoBounds = findStable(
              secondaryInspect.result.objects, secondaryTarget.stableId,
            )?.bounds || null;
            secondaryUndoHash = (await renderSnapshot(
              sessionId, 5, secondaryUndo.result.pageEpochs[pageIds[0]], `${config.name}-secondary-undo`,
            )).hash;
            finalRevision = 5;
          }
          const checkpoint = await request({ type: 'checkpoint', sessionId, revision: finalRevision });
          const exported = await request({ type: 'export', sessionId, revision: finalRevision });
          const exportedBytes = (exported.result.bytes as Uint8Array).slice();
          await request({ type: 'closeSession', sessionId, revision: finalRevision });

          const reopenBytes = exportedBytes.slice();
          const reopened = await request({
            type: 'openSession',
            payload: { bytes: reopenBytes, pageIds, bindingSeeds: checkpoint.result.bindings },
          }, [reopenBytes.buffer]);
          const reopenedInspect = await request({
            type: 'inspectPage',
            sessionId: reopened.sessionId,
            revision: 0,
            payload: { pageId: pageIds[0], pageIndex: 0 },
          });
          const reopenedTarget = findStable(reopenedInspect.result.objects, target.stableId);
          const reopenedRender = await renderSnapshot(
            reopened.sessionId, 0, 0, `${config.name}-reopened`,
          );
          await request({ type: 'closeSession', sessionId: reopened.sessionId, revision: 0 });

          return {
            pageCount: opened.result.pageCount,
            reopenedPageCount: reopened.result.pageCount,
            sourceObjectCount: inspected.result.objectCount,
            reopenedObjectCount: reopenedInspect.result.objectCount,
            targetId: target.stableId,
            targetType: target.typeName,
            original,
            shifted,
            forwardBounds: forwardTarget?.bounds,
            undoBounds: undoTarget?.bounds,
            reopenedBounds: reopenedTarget?.bounds,
            committedRevision: committed.result.committedRevision,
            duplicateRevision: duplicate.result.committedRevision,
            undoRevision: undone.result.committedRevision,
            redoRevision: redone.result.committedRevision,
            staleRevisionError,
            forwardEffect: committed.result.effects[0],
            baselineHash: baselineRender.hash,
            forwardHash: forwardRender.hash,
            undoHash: undoRender.hash,
            redoHash: redoRender.hash,
            secondaryTargetId: secondaryTarget?.stableId || null,
            secondaryOriginalBounds: secondaryTarget?.bounds || null,
            secondaryForwardRevision,
            secondaryUndoRevision,
            secondaryUndoBounds,
            secondaryUndoHash,
            reopenedHash: reopenedRender.hash,
            checkpointBindingCount: checkpoint.result.bindings.length,
            exportedBytes: Array.from(exportedBytes),
          };
        } finally {
          worker.terminate();
        }
      }, { sourceBytes: Array.from(source), config: entry, workerUrl: PDFIUM_WORKER_URL });

      expect(result.pageCount).toBe(entry.expectedPages);
      expect(result.reopenedPageCount).toBe(entry.expectedPages);
      expect(result.sourceObjectCount).toBeGreaterThan(0);
      expect(result.reopenedObjectCount).toBe(result.sourceObjectCount);
      expect(result.targetId).toMatch(/^pdf-object-/);
      expect(result.targetType).toBe(entry.editTarget);
      expect(result.committedRevision).toBe(1);
      expect(result.duplicateRevision).toBe(1);
      expect(result.undoRevision).toBe(2);
      expect(result.redoRevision).toBe(3);
      expect(result.staleRevisionError).toContain('revision-conflict');
      expect(result.forwardEffect).toMatchObject({ action: 'object.transform' });
      expect(result.forwardBounds).toEqual(result.shifted);
      expect(result.undoBounds).toEqual(result.original);
      expect(result.reopenedBounds).toEqual(result.shifted);
      expect(result.forwardHash).not.toBe(result.baselineHash);
      expect(result.undoHash).toBe(result.baselineHash);
      expect(result.redoHash).toBe(result.forwardHash);
      expect(result.reopenedHash).toBe(result.redoHash);
      expect(result.checkpointBindingCount).toBeGreaterThan(0);
      if (entry.name === 'blendmode.pdf') {
        expect(result.secondaryTargetId).toMatch(/^pdf-object-/);
        expect(result.secondaryTargetId).not.toBe(result.targetId);
        expect(result.secondaryForwardRevision).toBe(4);
        expect(result.secondaryUndoRevision).toBe(5);
        expect(result.secondaryUndoBounds).toEqual(result.secondaryOriginalBounds);
        expect(result.secondaryUndoHash).toBe(result.redoHash);
      }

      const exported = Buffer.from(result.exportedBytes);
      expect(exported.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(await normalizedText(exported)).toBe(sourceText);
    });
  }

  test('alphatrans.pdf: retained transparency survives text and image move, inverse and reopen', async ({ page }) => {
    test.setTimeout(120_000);
    const entry = manifest.files.find(candidate => candidate.name === 'alphatrans.pdf');
    expect(entry?.expectedOutcome).toBe('transform');
    const source = readFileSync(join(CORPUS_DIR, entry!.name));
    const largeOpaqueSource = await largeOpaquePlanPdf();
    await page.goto('/');

    const result = await page.evaluate(async ({ sourceBytes, largeOpaqueBytes, config, workerUrl }) => {
      const worker = new Worker(workerUrl, { type: 'module' });
      let sequence = 0;
      const pending = new Map<string, {
        resolve: (value: any) => void;
        reject: (reason: any) => void;
      }>();
      worker.onmessage = event => {
        const waiter = pending.get(event.data?.requestId);
        if (!waiter) return;
        pending.delete(event.data.requestId);
        if (event.data.ok) waiter.resolve(event.data);
        else {
          const responseError = event.data?.error || {
            code: 'unknown', message: 'Unknown PDFium worker error.',
          };
          waiter.reject(Object.assign(
            new Error(`${responseError.code}: ${responseError.message}`),
            responseError,
          ));
        }
      };
      worker.onerror = event => {
        for (const waiter of pending.values()) {
          waiter.reject({ code: 'worker-error', message: event.message || 'PDFium worker error' });
        }
        pending.clear();
      };
      const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
        const requestId = `mandatory-alphatrans-${++sequence}`;
        const timeout = window.setTimeout(() => {
          pending.delete(requestId);
          reject({ code: 'timeout', message: `PDFium request timed out: ${message.type}` });
        }, 60_000);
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
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const hash = await crypto.subtle.digest('SHA-256', copy.buffer);
        return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      };
      const renderHash = async (sessionId: string, revision: number, jobId: string) => {
        const rendered = await request({
          type: 'render',
          sessionId,
          revision,
          payload: { pageIndex: 0, pageEpoch: 0, scale: 1, jobId },
        });
        return digest(new Uint8Array(rendered.result.pixels));
      };
      const finiteBounds = (object: any) => object?.bounds &&
        ['left', 'bottom', 'right', 'top'].every(key => Number.isFinite(object.bounds[key]));

      try {
        const input = Uint8Array.from(sourceBytes);
        const pageIds = [`${config.name}-page-0`];
        const opened = await request({
          type: 'openSession',
          payload: { bytes: input, pageIds },
        }, [input.buffer]);
        const sessionId = opened.sessionId;
        const inspected = await request({
          type: 'inspectPage', sessionId, revision: 0, payload: { pageIndex: 0, pageId: pageIds[0] },
        });
        const target = inspected.result.objects
          .filter((object: any) => object.typeName === config.editTarget && object.stableId && finiteBounds(object))
          .sort((left: any, right: any) => {
            const leftArea = Math.abs((left.bounds.right - left.bounds.left) * (left.bounds.top - left.bounds.bottom));
            const rightArea = Math.abs((right.bounds.right - right.bounds.left) * (right.bounds.top - right.bounds.bottom));
            return rightArea - leftArea;
          })[0];
        if (!target) throw new Error('No native image object was inspectable in alphatrans.pdf.');
        const opaqueTarget = inspected.result.objects.find((object: any) =>
          object.typeName === 'text' &&
          object.stableId &&
          object.hasTransparency === false &&
          finiteBounds(object));
        if (!opaqueTarget) throw new Error('No opaque sibling was inspectable in alphatrans.pdf.');

        const baselineRenderHash = await renderHash(sessionId, 0, 'alphatrans-baseline');
        const opaqueOriginal = opaqueTarget.bounds;
        const opaqueShifted = {
          left: opaqueOriginal.left + 3,
          right: opaqueOriginal.right + 3,
          bottom: opaqueOriginal.bottom + 2,
          top: opaqueOriginal.top + 2,
        };
        const opaqueCommitted = await request({
            type: 'applyTransaction',
            sessionId,
            revision: 0,
            transactionId: 'alphatrans-opaque-sibling-rejected',
            payload: {
              commands: [{
                commandId: 'alphatrans-opaque-sibling-rejected-command',
                type: 'object.transform',
                targetId: opaqueTarget.stableId,
                payload: { bounds: opaqueShifted },
              }],
              resourceHashes: [],
            },
          });
        const opaqueForwardRenderHash = await renderHash(sessionId, 1, 'alphatrans-opaque-forward');
        await request({ type: 'applyTransaction', sessionId, revision: 1, transactionId: 'alphatrans-opaque-inverse', payload: { commands: [{ commandId: 'alphatrans-opaque-inverse-command', type: 'object.transform', targetId: opaqueTarget.stableId, payload: { bounds: opaqueOriginal } }], resourceHashes: [] } });
        const opaqueInverseRenderHash = await renderHash(sessionId, 2, 'alphatrans-opaque-inverse');
        const baselineExport = await request({ type: 'export', sessionId, revision: 2 });
        const baselineExportBytes = new Uint8Array(baselineExport.result.bytes).slice();
        const original = target.bounds;
        const shifted = {
          left: original.left + 6,
          right: original.right + 6,
          bottom: original.bottom + 4,
          top: original.top + 4,
        };
        const attempt = async (transactionId: string) => {
          try {
            return await request({
              type: 'applyTransaction',
              sessionId,
              revision: transactionId.endsWith('first') ? 2 : 3,
              transactionId,
              payload: {
                commands: [{
                  commandId: `${transactionId}-command`,
                  type: 'object.transform',
                  targetId: target.stableId,
                  payload: { bounds: shifted },
                }],
                resourceHashes: [],
              },
            });
          } catch (error) {
            const failure = error as { code?: string; message?: string; details?: Record<string, unknown> };
            return { code: failure.code, message: failure.message, details: failure.details };
          }
        };
        const imageForward = await attempt('alphatrans-rejected-first');
        const imageInverse = await request({ type: 'applyTransaction', sessionId, revision: 3, transactionId: 'alphatrans-image-inverse', payload: { commands: [{ commandId: 'alphatrans-image-inverse-command', type: 'object.transform', targetId: target.stableId, payload: { bounds: original } }], resourceHashes: [] } });

        const afterInspect = await request({
          type: 'inspectPage', sessionId, revision: 4, payload: { pageIndex: 0, pageId: pageIds[0] },
        });
        const afterTarget = afterInspect.result.objects.find((object: any) => object.stableId === target.stableId);
        const afterRenderHash = await renderHash(sessionId, 4, 'alphatrans-after-inverse');
        const afterExport = await request({ type: 'export', sessionId, revision: 4 });
        const afterExportBytes = new Uint8Array(afterExport.result.bytes).slice();
        await request({ type: 'closeSession', sessionId, revision: 4 });

        const reopenBytes = afterExportBytes.slice();
        const reopened = await request({
          type: 'openSession', payload: { bytes: reopenBytes, pageIds },
        }, [reopenBytes.buffer]);
        const reopenedRenderHash = await renderHash(reopened.sessionId, 0, 'alphatrans-reopened');
        const reopenedInspect = await request({
          type: 'inspectPage',
          sessionId: reopened.sessionId,
          revision: 0,
          payload: { pageIndex: 0, pageId: pageIds[0] },
        });
        await request({ type: 'closeSession', sessionId: reopened.sessionId, revision: 0 });

        // A large opaque engineering page must remain editable without paying
        // the transparency guard's isolated rewrite-and-render cost.
        const largeInput = Uint8Array.from(largeOpaqueBytes);
        const largeOpened = await request({
          type: 'openSession',
          payload: { bytes: largeInput, pageIds: ['large-opaque-plan-page-0'] },
        }, [largeInput.buffer]);
        const largeInspect = await request({
          type: 'inspectPage',
          sessionId: largeOpened.sessionId,
          revision: 0,
          payload: { pageIndex: 0, pageId: 'large-opaque-plan-page-0' },
        });
        const largeTarget = largeInspect.result.objects.find(
          (object: any) => object.typeName === 'path' && object.stableId && finiteBounds(object),
        );
        if (!largeTarget) throw new Error('Large opaque plan has no editable native path.');
        const largeBounds = largeTarget.bounds;
        const largeAlphaCommitted = await request({
          type: 'applyTransaction',
          sessionId: largeOpened.sessionId,
          revision: 0,
          transactionId: 'large-opaque-plan-alpha',
          payload: {
            commands: [{
              commandId: 'large-opaque-plan-alpha-command',
              type: 'object.set-properties',
              targetId: largeTarget.stableId,
              payload: { opacity: 0.5 },
            }],
            resourceHashes: [],
          },
        });
        const largeAlphaUndone = await request({
          type: 'applyTransaction',
          sessionId: largeOpened.sessionId,
          revision: 1,
          transactionId: 'large-opaque-plan-alpha-undo',
          payload: {
            commands: [{
              commandId: 'large-opaque-plan-alpha-undo-command',
              type: 'object.set-properties',
              targetId: largeTarget.stableId,
              payload: { opacity: 1 },
            }],
            resourceHashes: [],
          },
        });
        const largeCommitted = await request({
          type: 'applyTransaction',
          sessionId: largeOpened.sessionId,
          revision: 2,
          transactionId: 'large-opaque-plan-transform',
          payload: {
            commands: [{
              commandId: 'large-opaque-plan-transform-command',
              type: 'object.transform',
              targetId: largeTarget.stableId,
              payload: { bounds: {
                left: largeBounds.left + 10,
                right: largeBounds.right + 10,
                bottom: largeBounds.bottom + 5,
                top: largeBounds.top + 5,
              } },
            }],
            resourceHashes: [],
          },
        });
        await request({
          type: 'closeSession', sessionId: largeOpened.sessionId, revision: 3,
        });

        return {
          opaqueCommittedRevision: opaqueCommitted.result.committedRevision,
          imageForwardRevision: imageForward.result.committedRevision,
          imageInverseRevision: imageInverse.result.committedRevision,
          pageCount: opened.result.pageCount,
          reopenedPageCount: reopened.result.pageCount,
          baselineRenderHash,
          opaqueForwardRenderHash,
          opaqueInverseRenderHash,
          afterRenderHash,
          reopenedRenderHash,
          baselineExportHash: await digest(baselineExportBytes),
          afterExportHash: await digest(afterExportBytes),
          baselineExportLength: baselineExportBytes.byteLength,
          afterExportLength: afterExportBytes.byteLength,
          originalBounds: original,
          afterBounds: afterTarget?.bounds,
          sourceObjectCount: inspected.result.objectCount,
          afterObjectCount: afterInspect.result.objectCount,
          reopenedObjectCount: reopenedInspect.result.objectCount,
          largeOpaqueCommittedRevision: largeCommitted.result.committedRevision,
          largeOpaqueEffect: largeCommitted.result.effects[0],
          largeAlphaCommittedRevision: largeAlphaCommitted.result.committedRevision,
          largeAlphaUndoRevision: largeAlphaUndone.result.committedRevision,
        };
      } finally {
        worker.terminate();
      }
    }, {
      sourceBytes: Array.from(source),
      largeOpaqueBytes: Array.from(largeOpaqueSource),
      config: entry!,
      workerUrl: PDFIUM_WORKER_URL,
    });

    expect(result.opaqueCommittedRevision).toBe(1);
    expect(result.imageForwardRevision).toBe(3);
    expect(result.imageInverseRevision).toBe(4);
    expect(result.pageCount).toBe(1);
    expect(result.reopenedPageCount).toBe(1);
    expect(result.opaqueForwardRenderHash).not.toBe(result.baselineRenderHash);
    expect(result.opaqueInverseRenderHash).toBe(result.baselineRenderHash);
    expect(result.afterBounds).toEqual(result.originalBounds);
    expect(result.afterObjectCount).toBe(result.sourceObjectCount);
    expect(result.reopenedObjectCount).toBe(result.sourceObjectCount);
    expect(result.afterRenderHash).toBe(result.baselineRenderHash);
    expect(result.reopenedRenderHash).toBe(result.baselineRenderHash);
    expect(result.afterExportLength).toBeGreaterThan(0);
    expect(result.afterExportHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.largeAlphaCommittedRevision).toBe(1);
    expect(result.largeAlphaUndoRevision).toBe(2);
    expect(result.largeOpaqueCommittedRevision).toBe(3);
    expect(result.largeOpaqueEffect).toMatchObject({ action: 'object.transform', typeName: 'path' });
  });
});
