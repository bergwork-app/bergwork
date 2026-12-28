import { test, expect } from '@playwright/test';
import {
  degrees,
  PDFDocument,
  PDFPage,
  PDFFont,
  StandardFonts,
} from 'pdf-lib';
import { extractPdfText } from './util';

const ROTATIONS = [0, 90, 180, 270] as const;
const FONT_SIZE = 18;
type Rotation = typeof ROTATIONS[number];

function drawFragments(
  page: PDFPage,
  font: PDFFont,
  fragments: readonly string[],
  x: number,
  y: number,
  rotation: Rotation,
) {
  const inline = {
    0: { x: 1, y: 0 },
    90: { x: 0, y: 1 },
    180: { x: -1, y: 0 },
    270: { x: 0, y: -1 },
  }[rotation];
  let cursorX = x;
  let cursorY = y;
  for (const fragment of fragments) {
    page.drawText(fragment, {
      x: cursorX,
      y: cursorY,
      size: FONT_SIZE,
      font,
      rotate: degrees(rotation),
    });
    const advance = font.widthOfTextAtSize(fragment, FONT_SIZE);
    cursorX += inline.x * advance;
    cursorY += inline.y * advance;
  }
}

async function fragmentedRotationFixture() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.TimesRoman);
  const origins: Record<Rotation, { x: number; y: number }> = {
    0: { x: 72, y: 690 },
    90: { x: 72, y: 72 },
    180: { x: 540, y: 690 },
    270: { x: 72, y: 720 },
  };
  const cases = ROTATIONS.map(rotation => ({
    rotation,
    // The embedded-font regression fixture emits the earlier edit as one
    // native text object per glyph. In particular, `_` has disjoint ink bounds
    // despite sharing the exact native baseline with both adjacent letters.
    fragments: rotation === 0
      ? [...'EARLIER_EDIT_SURVIVES']
      : ['ROT ', `${rotation} `, 'FULL ', 'GROUP'],
    replacement: `REPLACED-${rotation}`,
    ...origins[rotation],
  }));
  for (const item of cases) {
    const page = document.addPage([612, 792]);
    drawFragments(page, font, item.fragments, item.x, item.y, item.rotation);
  }
  return {
    bytes: await document.save({ useObjectStreams: false }),
    cases: cases.map(item => ({
      ...item,
      sourceText: item.fragments.join(''),
      anchorText: item.fragments[0],
    })),
  };
}

async function overlappingIdentityFixture() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);

  const wholeObjects = document.addPage([420, 260]);
  for (const text of ['SAFE A', 'SAFE B', 'SAFE C', 'SAFE D']) {
    wholeObjects.drawText(text, { x: 72, y: 190, size: FONT_SIZE, font });
  }

  const branchedFragments = document.addPage([420, 260]);
  const anchor = 'AMBIG ';
  const x = 72;
  const y = 190;
  branchedFragments.drawText(anchor, { x, y, size: FONT_SIZE, font });
  const suffixX = x + font.widthOfTextAtSize(anchor, FONT_SIZE);
  // Both continuations paint the same word at nearly the same place, but split
  // it at different native-object boundaries. The 3pt baseline delta clears
  // PDFium's FONT_SIZE / 8 glyph-deduplication threshold while remaining inside
  // the logical-line tolerance exercised by the matcher.
  drawFragments(branchedFragments, font, ['BRA', 'NCH'], suffixX, y, 0);
  drawFragments(branchedFragments, font, ['BR', 'ANCH'], suffixX, y + 3, 0);

  return {
    bytes: await document.save({ useObjectStreams: false }),
    whole: { targetObjectIndex: 1, sourceText: 'SAFE B', replacement: 'SAFE B EDITED' },
    ambiguous: { sourceText: 'AMBIG BRANCH', anchorText: anchor },
  };
}

test('bound fragmented text replaces completely at every native text rotation, undoes exactly, and survives export/reopen', async ({ page }) => {
  const fixture = await fragmentedRotationFixture();
  await page.goto('/');
  const result = await page.evaluate(async ({ sourceBytes, cases }) => {
    const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
    const pending = new Map<string, any>();
    let sequence = 0;
    worker.onmessage = event => {
      const waiter = pending.get(event.data?.requestId);
      if (!waiter) return;
      pending.delete(event.data.requestId);
      window.clearTimeout(waiter.timeout);
      if (event.data.ok) {
        waiter.resolve(event.data);
      } else {
        const responseError = event.data.error || {};
        const details = responseError.details === undefined
          ? ''
          : ` details=${JSON.stringify(responseError.details)}`;
        const error: any = new Error(
          `${responseError.message || 'PDFium worker request failed.'}` +
          `${responseError.code ? ` [${responseError.code}]` : ''}${details}`,
        );
        error.code = responseError.code;
        error.details = responseError.details;
        waiter.reject(error);
      }
    };
    worker.onerror = event => {
      for (const waiter of pending.values()) {
        window.clearTimeout(waiter.timeout);
        waiter.reject(new Error(event.message));
      }
      pending.clear();
    };
    const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
      const requestId = `fragmented-rotation-${++sequence}`;
      const timeout = window.setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out: ${message.type}`));
      }, 30_000);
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
    const textRect = (objects: any[], pageHeight: number) => {
      const bounds = objects.reduce((union, object) => ({
        left: Math.min(union.left, object.bounds.left),
        bottom: Math.min(union.bottom, object.bounds.bottom),
        right: Math.max(union.right, object.bounds.right),
        top: Math.max(union.top, object.bounds.top),
      }), { ...objects[0].bounds });
      return {
        sourceX: bounds.left,
        sourceY: pageHeight - bounds.top,
        sourceW: bounds.right - bounds.left,
        sourceH: bounds.top - bounds.bottom,
      };
    };
    const bytesToBase64 = (bytes: Uint8Array) => {
      let binary = '';
      for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return btoa(binary);
    };
    const digest = async (bytes: Uint8Array) => {
      const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    try {
      const input = Uint8Array.from(sourceBytes);
      const pageIds = cases.map((item: any) => `rotation-${item.rotation}`);
      const opened = await request({
        type: 'openSession',
        payload: { bytes: input, pageIds },
      }, [input.buffer]);
      let revision = 0;
      const outcomes: Array<{
        rotation: number;
        sourceMatrices: Array<Record<string, number>>;
        firstEffect: Record<string, any>;
        undoEffect: Record<string, any>;
        restoredTextObjects: string[];
        secondEffect: Record<string, any>;
      }> = [];

      for (const [pageIndex, item] of cases.entries()) {
        const inspected = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision,
          payload: { pageIndex, pageId: pageIds[pageIndex] },
        });
        const fragmentIndexes = new Set(item.fragments.map((_: string, objectIndex: number) => objectIndex));
        const objects = inspected.result.objects
          .filter((object: any) =>
            object.typeName === 'text' && !object.nested && fragmentIndexes.has(object.objectIndex))
          .sort((left: any, right: any) => left.objectIndex - right.objectIndex);
        if (objects.length !== item.fragments.length) {
          const inventory = inspected.result.objects
            .filter((object: any) => object.typeName === 'text' && !object.nested)
            .slice(0, 12)
            .map((object: any) => ({
              objectIndex: object.objectIndex,
              text: object.text,
              matrix: object.matrix,
            }));
          throw new Error(
            `Rotation ${item.rotation} exposed ${objects.length} of ${item.fragments.length} native fragments: ${JSON.stringify(inventory)}`,
          );
        }
        for (const [fragmentIndex, object] of objects.entries()) {
          if (object.text.trim() !== item.fragments[fragmentIndex].trim()) {
            throw new Error(
              `Rotation ${item.rotation} object ${object.objectIndex} text ${JSON.stringify(object.text)} does not match fragment ${JSON.stringify(item.fragments[fragmentIndex])}.`,
            );
          }
        }
        const anchor = objects.find((object: any) => object.objectIndex === 0);
        if (!anchor?.stableId) throw new Error(`Rotation ${item.rotation} has no bound anchor.`);
        const sourceRect = textRect(objects, inspected.result.unrotatedHeight || inspected.result.height);

        const checkpoint = await request({
          type: 'checkpoint',
          sessionId: opened.sessionId,
          revision,
        });
        const snapshot = new Uint8Array(checkpoint.result.bytes).slice();
        const snapshotHash = await digest(snapshot);
        await request({
          type: 'putResource',
          sessionId: opened.sessionId,
          revision,
          payload: {
            hash: snapshotHash,
            kind: 'pdf-snapshot',
            bindings: checkpoint.result.bindings,
            bytes: snapshot,
          },
        }, [snapshot.buffer]);

        const replacementCommand = (suffix: string) => ({
          commandId: `replace-${item.rotation}-${suffix}`,
          type: 'text.replace',
          targetId: anchor.stableId,
          payload: {
            semanticText: true,
            sourceText: item.sourceText,
            text: item.replacement,
            ...sourceRect,
          },
        });
        const replaced = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision,
          transactionId: `replace-${item.rotation}-first`,
          payload: { commands: [replacementCommand('first')], resourceHashes: [] },
        });
        revision += 1;
        const firstEffect = replaced.result.effects[0];

        const restored = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision,
          transactionId: `undo-${item.rotation}`,
          payload: {
            commands: [{
              commandId: `undo-${item.rotation}-snapshot`,
              type: 'document.restore-snapshot',
              targetId: `document-${item.rotation}`,
              payload: { resourceHash: snapshotHash },
            }],
            resourceHashes: [snapshotHash],
          },
        });
        revision += 1;
        const restoredInspection = await request({
          type: 'inspectPage',
          sessionId: opened.sessionId,
          revision,
          payload: { pageIndex, pageId: pageIds[pageIndex] },
        });
        const restoredAnchor = restoredInspection.result.objects.find(
          (object: any) => object.stableId === anchor.stableId,
        );
        if (!restoredAnchor) throw new Error(`Rotation ${item.rotation} lost its Stable ID after Undo.`);

        const replacedAgain = await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision,
          transactionId: `replace-${item.rotation}-after-undo`,
          payload: { commands: [replacementCommand('after-undo')], resourceHashes: [] },
        });
        revision += 1;
        outcomes.push({
          rotation: item.rotation,
          sourceMatrices: objects.map((object: any) => object.matrix),
          firstEffect,
          undoEffect: restored.result.effects[0],
          restoredTextObjects: restoredInspection.result.objects
            .filter((object: any) => object.typeName === 'text' && !object.nested)
            .map((object: any) => object.text),
          secondEffect: replacedAgain.result.effects[0],
        });
      }

      const exported = await request({ type: 'export', sessionId: opened.sessionId, revision });
      const exportedBytes = new Uint8Array(exported.result.bytes).slice();
      await request({ type: 'closeSession', sessionId: opened.sessionId, revision });

      const reopenInput = exportedBytes.slice();
      const reopened = await request({
        type: 'openSession',
        payload: { bytes: reopenInput, pageIds: cases.map((item: any) => `reopened-${item.rotation}`) },
      }, [reopenInput.buffer]);
      const reopenedTexts: Array<{
        rotation: number;
        rotationQuarterTurns: number;
        texts: string[];
        replacementMatrix?: Record<string, number>;
      }> = [];
      for (const [pageIndex, item] of cases.entries()) {
        const inspected = await request({
          type: 'inspectPage',
          sessionId: reopened.sessionId,
          revision: 0,
          payload: { pageIndex },
        });
        reopenedTexts.push({
          rotation: item.rotation,
          rotationQuarterTurns: inspected.result.rotation,
          texts: inspected.result.objects
            .filter((object: any) => object.typeName === 'text' && !object.nested)
            .map((object: any) => object.text),
          replacementMatrix: inspected.result.objects.find(
            (object: any) => object.typeName === 'text' && !object.nested && object.text === item.replacement,
          )?.matrix,
        });
      }
      await request({ type: 'closeSession', sessionId: reopened.sessionId, revision: 0 });
      return { outcomes, reopenedTexts, exportedBase64: bytesToBase64(exportedBytes) };
    } finally {
      worker.terminate();
    }
  }, { sourceBytes: Array.from(fixture.bytes), cases: fixture.cases });

  for (const [index, item] of fixture.cases.entries()) {
    const outcome = result.outcomes[index];
    expect(outcome.rotation).toBe(item.rotation);
    const expectedInline = {
      0: { x: 1, y: 0 },
      90: { x: 0, y: 1 },
      180: { x: -1, y: 0 },
      270: { x: 0, y: -1 },
    }[item.rotation];
    const expectInlineRotation = (matrix: any) => {
      const scale = Math.hypot(Number(matrix?.a), Number(matrix?.b));
      expect(scale).toBeGreaterThan(0);
      expect(Number(matrix.a) / scale).toBeCloseTo(expectedInline.x, 5);
      expect(Number(matrix.b) / scale).toBeCloseTo(expectedInline.y, 5);
    };
    expect(outcome.sourceMatrices).toHaveLength(item.fragments.length);
    for (const matrix of outcome.sourceMatrices) expectInlineRotation(matrix);
    for (const effect of [outcome.firstEffect, outcome.secondEffect]) {
      expect(effect).toMatchObject({
        action: 'text.replace',
        logicalObjectCount: item.fragments.length,
        removedObjectCount: item.fragments.length,
        structuralReplacement: true,
      });
      expectInlineRotation(effect.afterMatrix);
    }
    expect(outcome.undoEffect).toMatchObject({ action: 'document.restore-snapshot' });
    expect(outcome.restoredTextObjects.map((text: string) => text.trim()).join(' ')).toBe(
      item.fragments.map(fragment => fragment.trim()).join(' '),
    );
    const reopened = result.reopenedTexts[index];
    expect(reopened.rotationQuarterTurns).toBe(0);
    expect(reopened.texts).toContain(item.replacement);
    expectInlineRotation(reopened.replacementMatrix);
    expect(reopened.texts.join('').replace(/\s+/g, '')).not.toContain(
      item.sourceText.replace(/\s+/g, ''),
    );
  }

  const exportedText = (await extractPdfText(Buffer.from(result.exportedBase64, 'base64')))
    .replace(/\s+/g, ' ');
  for (const item of fixture.cases) {
    expect(exportedText).toContain(item.replacement);
    expect(exportedText.replace(/\s+/g, '')).not.toContain(item.sourceText.replace(/\s+/g, ''));
  }
});

test('Stable ID edits one coincident whole object but rejects two fragment continuations without mutation', async ({ page }) => {
  const fixture = await overlappingIdentityFixture();
  await page.goto('/');
  const result = await page.evaluate(async ({ sourceBytes, whole, ambiguous }) => {
    const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
    const pending = new Map<string, any>();
    let sequence = 0;
    worker.onmessage = event => {
      const waiter = pending.get(event.data?.requestId);
      if (!waiter) return;
      pending.delete(event.data.requestId);
      window.clearTimeout(waiter.timeout);
      event.data.ok ? waiter.resolve(event.data) : waiter.reject(event.data.error);
    };
    worker.onerror = event => {
      for (const waiter of pending.values()) {
        window.clearTimeout(waiter.timeout);
        waiter.reject(new Error(event.message));
      }
      pending.clear();
    };
    const request = (message: any, transfer: Transferable[] = []) => new Promise<any>((resolve, reject) => {
      const requestId = `fragmented-identity-${++sequence}`;
      const timeout = window.setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out: ${message.type}`));
      }, 30_000);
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
    const textRect = (objects: any[], pageHeight: number) => {
      const bounds = objects.reduce((union, object) => ({
        left: Math.min(union.left, object.bounds.left),
        bottom: Math.min(union.bottom, object.bounds.bottom),
        right: Math.max(union.right, object.bounds.right),
        top: Math.max(union.top, object.bounds.top),
      }), { ...objects[0].bounds });
      return {
        sourceX: bounds.left,
        sourceY: pageHeight - bounds.top,
        sourceW: bounds.right - bounds.left,
        sourceH: bounds.top - bounds.bottom,
      };
    };
    const digest = async (bytes: Uint8Array) => {
      const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    try {
      const input = Uint8Array.from(sourceBytes);
      const opened = await request({
        type: 'openSession',
        payload: { bytes: input, pageIds: ['coincident-whole', 'ambiguous-fragments'] },
      }, [input.buffer]);
      let revision = 0;
      const wholeBefore = await request({
        type: 'inspectPage', sessionId: opened.sessionId, revision, payload: { pageIndex: 0 },
      });
      const wholeObjects = wholeBefore.result.objects.filter(
        (object: any) => object.typeName === 'text' && !object.nested,
      );
      const wholeTarget = wholeObjects.find((object: any) =>
        object.objectIndex === whole.targetObjectIndex && object.stableId);
      if (!wholeTarget) throw new Error('The exact coincident whole-object target was not exposed.');
      const wholeBindings = wholeObjects
        .map((object: any) => ({ objectIndex: object.objectIndex, stableId: object.stableId }))
        .sort((left: any, right: any) => left.objectIndex - right.objectIndex);
      if (wholeBindings.some((binding: any) => !binding.stableId)) {
        throw new Error('Every coincident whole object must have its own Stable ID.');
      }
      const neighborBindings = wholeBindings.filter(
        (binding: any) => binding.stableId !== wholeTarget.stableId,
      );
      const bindingSnapshot = (inspection: any) => inspection.result.objects
        .filter((object: any) => object.typeName === 'text' && !object.nested)
        .map((object: any) => ({ objectIndex: object.objectIndex, stableId: object.stableId }))
        .filter((binding: any) => neighborBindings.some(
          (neighbor: any) => neighbor.stableId === binding.stableId,
        ))
        .sort((left: any, right: any) => left.objectIndex - right.objectIndex);
      const wholeTextCount = wholeObjects.length;
      const wholeBounds = textRect([wholeTarget], wholeBefore.result.unrotatedHeight || wholeBefore.result.height);
      const wholeCheckpoint = await request({
        type: 'checkpoint', sessionId: opened.sessionId, revision,
      });
      const wholeSnapshot = new Uint8Array(wholeCheckpoint.result.bytes).slice();
      const wholeSnapshotHash = await digest(wholeSnapshot);
      await request({
        type: 'putResource',
        sessionId: opened.sessionId,
        revision,
        payload: {
          hash: wholeSnapshotHash,
          kind: 'pdf-snapshot',
          bindings: wholeCheckpoint.result.bindings,
          bytes: wholeSnapshot,
        },
      }, [wholeSnapshot.buffer]);
      const wholeReplace = await request({
        type: 'applyTransaction',
        sessionId: opened.sessionId,
        revision,
        transactionId: 'replace-one-coincident-whole-object',
        payload: {
          commands: [{
            commandId: 'replace-safe-b',
            type: 'text.replace',
            targetId: wholeTarget.stableId,
            payload: {
              semanticText: true,
              sourceText: whole.sourceText,
              text: whole.replacement,
              ...wholeBounds,
            },
          }],
          resourceHashes: [],
        },
      });
      revision += 1;
      const wholeAfter = await request({
        type: 'inspectPage', sessionId: opened.sessionId, revision, payload: { pageIndex: 0 },
      });
      const editedWhole = wholeAfter.result.objects.find(
        (object: any) => object.stableId === wholeTarget.stableId,
      );
      const wholeUndo = await request({
        type: 'applyTransaction',
        sessionId: opened.sessionId,
        revision,
        transactionId: 'undo-one-coincident-whole-object',
        payload: {
          commands: [{
            commandId: 'restore-coincident-whole-object',
            type: 'document.restore-snapshot',
            targetId: 'coincident-document',
            payload: { resourceHash: wholeSnapshotHash },
          }],
          resourceHashes: [wholeSnapshotHash],
        },
      });
      revision += 1;
      const wholeRestored = await request({
        type: 'inspectPage', sessionId: opened.sessionId, revision, payload: { pageIndex: 0 },
      });
      const restoredWhole = wholeRestored.result.objects.find(
        (object: any) => object.stableId === wholeTarget.stableId,
      );

      const ambiguousBefore = await request({
        type: 'checkpoint', sessionId: opened.sessionId, revision,
      });
      const ambiguousBeforeBytes = new Uint8Array(ambiguousBefore.result.bytes).slice();
      const ambiguousInspection = await request({
        type: 'inspectPage', sessionId: opened.sessionId, revision, payload: { pageIndex: 1 },
      });
      const ambiguousObjects = ambiguousInspection.result.objects.filter(
        (object: any) => object.typeName === 'text' && !object.nested,
      );
      const ambiguousAnchor = ambiguousObjects.find(
        (object: any) => object.text === ambiguous.anchorText && object.stableId,
      );
      if (!ambiguousAnchor) throw new Error('The ambiguous fixture has no bound common anchor.');
      const ambiguousRect = textRect(
        ambiguousObjects,
        ambiguousInspection.result.unrotatedHeight || ambiguousInspection.result.height,
      );
      let ambiguityError: any = null;
      try {
        await request({
          type: 'applyTransaction',
          sessionId: opened.sessionId,
          revision,
          transactionId: 'reject-ambiguous-fragment-paths',
          payload: {
            commands: [{
              commandId: 'replace-ambiguous-fragment-paths',
              type: 'text.replace',
              targetId: ambiguousAnchor.stableId,
              payload: {
                semanticText: true,
                sourceText: ambiguous.sourceText,
                text: 'MUST NOT APPEAR',
                ...ambiguousRect,
              },
            }],
            resourceHashes: [],
          },
        });
      } catch (error) {
        ambiguityError = error;
      }
      const ambiguousAfter = await request({
        type: 'checkpoint', sessionId: opened.sessionId, revision,
      });
      const ambiguousAfterBytes = new Uint8Array(ambiguousAfter.result.bytes).slice();
      const ambiguousAfterInspection = await request({
        type: 'inspectPage', sessionId: opened.sessionId, revision, payload: { pageIndex: 1 },
      });
      await request({ type: 'closeSession', sessionId: opened.sessionId, revision });
      return {
        wholeTextCount,
        initialWholeText: wholeTarget.text,
        wholeAfterCount: wholeAfter.result.objects.filter(
          (object: any) => object.typeName === 'text' && !object.nested,
        ).length,
        neighborBindings,
        wholeAfterNeighborBindings: bindingSnapshot(wholeAfter),
        wholeEffect: wholeReplace.result.effects[0],
        editedWholeText: editedWhole?.text,
        wholeUndoEffect: wholeUndo.result.effects[0],
        restoredWholeText: restoredWhole?.text,
        wholeRestoredNeighborBindings: bindingSnapshot(wholeRestored),
        ambiguityError,
        ambiguityRevision: ambiguousAfter.revision,
        ambiguityBeforeHash: await digest(ambiguousBeforeBytes),
        ambiguityAfterHash: await digest(ambiguousAfterBytes),
        ambiguityBeforeTexts: ambiguousObjects.map((object: any) => object.text),
        ambiguityAfterTexts: ambiguousAfterInspection.result.objects
          .filter((object: any) => object.typeName === 'text' && !object.nested)
          .map((object: any) => object.text),
      };
    } finally {
      worker.terminate();
    }
  }, {
    sourceBytes: Array.from(fixture.bytes),
    whole: fixture.whole,
    ambiguous: fixture.ambiguous,
  });

  expect(result.wholeTextCount).toBe(4);
  expect(result.wholeAfterCount).toBe(result.wholeTextCount);
  expect(result.neighborBindings).toHaveLength(3);
  expect(result.wholeAfterNeighborBindings).toEqual(result.neighborBindings);
  expect(result.wholeEffect).toMatchObject({ action: 'text.replace', typeName: 'text' });
  expect(result.wholeEffect.logicalObjectCount ?? 1).toBe(1);
  expect(result.editedWholeText).toContain('B EDITED');
  expect(result.wholeUndoEffect).toMatchObject({ action: 'document.restore-snapshot' });
  expect(result.restoredWholeText).toBe(result.initialWholeText);
  expect(result.wholeRestoredNeighborBindings).toEqual(result.neighborBindings);

  expect(result.ambiguityError?.code).toBe('transaction-rejected');
  expect(result.ambiguityRevision).toBe(2);
  expect(result.ambiguityAfterHash).toBe(result.ambiguityBeforeHash);
  expect(result.ambiguityAfterTexts).toEqual(result.ambiguityBeforeTexts);
  expect(result.ambiguityAfterTexts.join('')).not.toContain('MUST NOT APPEAR');
});
