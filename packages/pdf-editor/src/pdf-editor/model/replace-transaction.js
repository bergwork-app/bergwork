import { t as tr } from '../i18n.js';
import { uid } from '../../../../web-kit/src/utils.js';
import { createPdfTransaction, CommandType } from './commands.js';
import { DOES_NOT_FIT, replacementCommand, replacementGroups, tryReplacementGroups } from './find-replace.js';
import { PdfEngineSessionOrchestrator } from '../engine/session-orchestrator.js';
import { pageDimensions, textDisplayAngleRadians } from './source-edit-commands.js';
import { transformRectForRotation } from './live-commit-runtime.js';
import { measuredTextMetrics } from '../text/font-preview.js';
import { layoutTextBlock } from './text-layout.js';
import { physicalTextAxisMetrics, textWidthPatchForEdit } from './text-frame-geometry.js';
import { normalizedShapeText, shapeTextFrame, SHAPE_TEXT_LINE_HEIGHT } from './shape-text.js';
import { lineOverflowIntoNeighbours } from '../text/line-overflow.js';
import { userFacingError } from './user-facing-error.js';

// Compare in the reading direction, even on a turned sheet. As in the inline overflow warning,
// scale the PDF width by the preview ratio. The final pass checks the width actually written.
function checkWidth(target, width, page) {
  const size = pageDimensions(page);
  const angle = textDisplayAngleRadians(target.item);
  const turn = Math.round(angle / (Math.PI / 2));
  if (Math.abs(angle - turn * Math.PI / 2) > 0.01) {
    if (width > target.item.inlineSize + 1) throw new Error(DOES_NOT_FIT);
    return;
  }
  const upright = rect => transformRectForRotation(rect, size.width, size.height, -90 * turn);
  const line = upright(target.item);
  if (!(width > line.w)) return;
  if (lineOverflowIntoNeighbours({ line, width, neighbours: turn ? target.obstacles.map(upright) : target.obstacles,
    pageWidth: turn % 2 ? size.height : size.width })) throw new Error(DOES_NOT_FIT);
}

// A fixed frame may wrap, but replacement should never ask the writer to shrink or clip a new line.
function checkFrame(item, before, after) {
  if (!after.trim() || !item.fontSize) return;
  const { inlineSize, blockSize } = physicalTextAxisMetrics(item);
  const measureText = value => measuredTextMetrics(value, item)?.width;
  if (!Number.isFinite(measureText('n'))) return;
  const layout = text => layoutTextBlock({ text, width: inlineSize, height: blockSize,
    fontSize: item.fontSize, lineHeight: item.lineHeight || 1.2, measureText });
  const result = layout(after);
  if (!result.overflowed) return;
  const existing = layout(before);
  if (!existing.overflowed || result.blockHeight > existing.blockHeight) throw new Error(DOES_NOT_FIT);
}

async function prepare(change, doc, runtime, helpers) {
  const { target, next } = change;
  const { item, kind, pageIndex } = target;
  const page = doc.pages[pageIndex];
  if (kind === 'source') {
    if (item.logicalObjectCount > 1) {
      const bound = await runtime.engine.bindSemanticText({
        pageIndex, pageId: target.pageId, carrierStableId: item.liveStableId,
        memberStableIds: item.textLineMemberStableIds, semanticText: true, sourceText: target.text,
        sourceX: item.sourceX, sourceY: item.sourceY, sourceW: item.sourceW, sourceH: item.sourceH,
      });
      if (bound.stableId !== item.liveStableId || !bound.descriptor) throw new Error('The pieces of this line cannot be joined safely.');
      change.target = { ...target, object: bound.descriptor };
    }
    if (item.textFrame || item.textBlock) checkFrame(item, target.text, next.text);
    else if (next.text) {
      const before = measuredTextMetrics(target.text, item)?.width;
      const after = measuredTextMetrics(next.text, item)?.width;
      if (before > 0 && after > 0) checkWidth(target, item.inlineSize * after / before, page);
    }
    return { commands: [replacementCommand(change, uid())] };
  }
  const shape = kind === 'shape';
  const remove = !next.text.trim() && item.type === 'text';
  const updated = shape ? { ...item, shapeText: normalizedShapeText({ ...item.shapeText, text: next.text }, item) || undefined }
    : { ...item, ...next };
  if (shape && updated.shapeText) {
    const layout = helpers.shapeTextLayout(updated);
    if (updated.shapeText.text !== next.text || layout.lines.length * layout.text.fontSize * SHAPE_TEXT_LINE_HEIGHT > shapeTextFrame(updated).h + 1) {
      throw new Error(DOES_NOT_FIT);
    }
  }
  if (item.type === 'text' && item.autoWidth && !remove && !item.angle) {
    const measured = textWidthPatchForEdit(next.text, { ...item, textFrame: false, textBlock: false }, item.text);
    checkWidth(target, measured.w, page);
    if (measured.w > item.w) updated.w = updated.inlineSize = measured.w;
  }
  if (item.type === 'text' && !remove) checkFrame(updated, item.text, next.text);
  const action = remove ? 'delete' : 'update';
  const built = item.freeTextHost
    ? await helpers.prepareTextBoxFreeText(runtime, doc, page, item, updated, action, helpers.bounds(page, updated))
    : await helpers.commitLiveAnnotation(runtime, doc, item, updated, action, { prepareOnly: true });
  return { ...built, updated: remove ? null : updated };
}

function projectChanges(doc, changes) {
  const annotations = new Map(), textEdits = { ...doc.textEdits };
  for (const change of changes) {
    const { target, prepared } = change;
    if (target.kind === 'source') {
      // The inspection of the changed page now owns this line, including an earlier inline edit on it.
      delete textEdits[target.sourceId];
      continue;
    }
    const updated = prepared.updated;
    annotations.set(target.item.id, updated && { ...updated, ...prepared.patchFor?.(change.result) });
  }
  return { ...doc, textEdits, annotations: doc.annotations.map(item =>
    annotations.has(item.id) ? annotations.get(item.id) : item).filter(Boolean) };
}

// Only the private worker sees intermediate revisions. Cancelling, including while a worker request is pending,
// leaves the open PDF and its journal untouched. Commit the verified bytes and the UI together, like Resize pages.
export async function planReplacement(input) {
  const { hits, signal } = input;
  try {
    const plan = await trial(input);
    if (!plan.retry) return plan;
    // A changed font may be wider than its preview. Rebuild once from the original, dropping every failed
    // object. Even the second trial must pass the same checks before it can become a single journal step.
    const checked = await trial({ ...input, hits: plan.retry });
    if (checked.retry) throw new Error('The remaining lines could not be verified.');
    checked.value.left.push(...plan.value.left);
    return checked;
  } catch (error) {
    signal.throwIfAborted();
    const reason = userFacingError(error, tr("The replacement could not be verified. Nothing changed."));
    return { value: { count: 0, fonts: [], left: hits.map(hit => ({ ...hit, reason: hit.reason || reason })) } };
  }
}

async function trial({ doc, live, hits, replacement, signal, progress, helpers }) {
  const { changes, left } = replacementGroups(hits, replacement);
  const value = { left, count: 0, fonts: [] };
  if (!changes.length) return { value };
  const before = await helpers.snapshot(live.engine);
  signal.throwIfAborted();
  const transport = helpers.transport();
  const engine = new PdfEngineSessionOrchestrator({ transport, inspectFontNames: true });
  const resources = new Map();
  const registerResource = async resource => {
    if (!resources.has(resource.hash)) await engine.putResource(resource);
    resources.set(resource.hash, resource);
    return resource.hash;
  };
  const runtime = { engine, documentId: doc.id, kernel: { registerResource }, pageInspections: new Map() };
  const cancel = () => transport.close();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await engine.open(before.bytes.slice(), { pageIds: doc.pages.map(page => page.id), bindingSeeds: before.bindings,
      restoredCheckpoint: true, warmFidelityBaseline: false, wasmUrl: '/tools/vendor/pdf-tools/pdfium.wasm' });
    const ready = [];
    let preparedCount = 0;
    for (const change of changes) {
      signal.throwIfAborted();
      const { pageId, pageIndex, item, object } = change.target;
      if (!runtime.pageInspections.has(pageId)) runtime.pageInspections.set(pageId, await engine.inspectPage({ pageId, pageIndex }));
      const inspection = runtime.pageInspections.get(pageId);
      try {
        if (object && !inspection.objects.some(candidate => candidate.stableId === object.stableId && candidate.text === object.text)) {
          throw new Error('The original line could not be identified.');
        }
        for (const hash of new Set([item.fontResourceHash, ...(item.fontResourceHashes || []),
          ...(item.richTextDocument?.fontResources || []).filter(face => face.kind === 'embedded').map(face => face.resourceId)])) {
          if (hash && !resources.has(hash)) {
            const resource = await live.kernel.copyResource(hash).catch(() => null);
            if (resource) await registerResource(resource);
          }
        }
        change.prepared = await prepare(change, doc, runtime, helpers);
        ready.push(change);
      } catch (error) {
        left.push(...change.hits.map(hit => ({ ...hit, reason: userFacingError(error, tr("Cannot edit this object.")) })));
      }
      preparedCount += change.hits.length;
      progress('Preparing', preparedCount, hits.length);
    }
    const apply = commands => engine.applyTransaction(createPdfTransaction({ commands, resourceHashes: [...resources.keys()],
      createdAt: Date.now(), baseRevision: engine.revision, sessionId: engine.sessionId, transactionId: uid() }));
    const write = async batch => {
      const revision = engine.revision;
      const commands = batch.flatMap(change => change.prepared.commands);
      let result;
      try {
        result = await apply(commands);
      } catch (first) {
        const failed = helpers.fontFailure(first);
        const change = batch[0];
        let error = first;
        if (batch.length === 1 && failed && change.target.kind === 'source' && engine.state === 'open') {
          try {
            const face = await helpers.substitute(runtime, failed.fontName, change.target.item.fontWeight, failed.fontTraits);
            const attempts = [];
            if (face?.supplement) attempts.push({ fontSupplement: face.supplement });
            if (face?.hash) attempts.push({ fontResourceHashes: [face.hash], fontResourceHash: face.hash,
              fontOverride: true, fontWeight: face.fontWeight, fontStyle: face.fontStyle, embeddedFontFamily: face.family });
            for (const extra of attempts) {
              signal.throwIfAborted();
              const retry = replacementCommand({ ...change, next: { ...change.next, ...extra } }, uid());
              try {
                result = await apply([retry]);
                value.fonts.push(failed.fontName);
                break;
              } catch (cause) {
                error = cause;
                if (engine.state !== 'open' || engine.revision !== revision) break;
              }
            }
          } catch (cause) { error = cause; }
        }
        if (!result) {
          if (engine.state !== 'open' || engine.revision !== revision) throw error;
          throw Object.assign(new Error(failed?.reason || userFacingError(error, tr("The PDF cannot write this text."))), { rejected: true });
        }
      }
      for (const effect of result.effects || []) {
        if (effect.fontWarning && /missing-glyph|unavailable/iu.test(effect.fontWarning)) {
          throw new Error('The font cannot display the replacement. Nothing changed.');
        }
        if (effect.fontWarning) value.fonts.push(effect.fontName || 'this text');
      }
      for (const change of batch) change.result = result;
    };
    const accepted = await tryReplacementGroups(ready, write, signal, n => progress('Replacing', n, hits.length));
    left.push(...accepted.left);
    if (!accepted.done.length) return { value };
    const checked = new Map(), invalid = new Set();
    for (const change of accepted.done) {
      const { target, next } = change;
      signal.throwIfAborted();
      if (target.kind !== 'source') continue;
      const { pageIndex, pageId, object, item } = target;
      if (!checked.has(pageIndex)) {
        checked.set(pageIndex, await engine.inspectPage({ pageId, pageIndex }));
        progress('Checking', checked.size, runtime.pageInspections.size);
      }
      const page = checked.get(pageIndex);
      const written = page.objects.find(entry => entry.stableId === object.stableId);
      if (!next.text.trim()) {
        if (written) throw new Error('The empty text was not removed. Nothing changed.');
        continue;
      }
      const line = page.textLines?.find(entry => entry.stableId === object.stableId);
      const actual = written?.richTextDocument?.text ?? line?.text ?? written?.text;
      try {
        if (![actual, written?.text].includes(next.text)) throw new Error('The new text could not be verified.');
        const box = line?.pageBounds || written?.pageBounds || written?.bounds;
        const quad = line?.pageQuad;
        const width = quad?.length === 4 ? Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y)
          : Math.abs(Math.sin(item.sourceAngle || 0)) > 0.7 ? box?.top - box?.bottom : box?.right - box?.left;
        checkWidth(target, width, doc.pages[pageIndex]);
      } catch (error) {
        invalid.add(change);
        left.push(...change.hits.map(hit => ({ ...hit, reason: error.message })));
      }
    }
    if (invalid.size) return { value, retry: accepted.done.filter(change => !invalid.has(change)).flatMap(change => change.hits) };
    const after = await helpers.finalize(await helpers.snapshot(engine), accepted.done.flatMap(change => change.prepared.commands));
    signal.throwIfAborted();
    value.count = accepted.done.reduce((n, change) => n + change.hits.length, 0);
    const restore = resource => ({ type: CommandType.DOCUMENT_RESTORE_SNAPSHOT, targetId: doc.id, payload: { resourceHash: resource.hash } });
    return { commands: [restore(after)], inverseCommands: [restore(before)], resources: [before, after, ...resources.values()], value,
      project: current => projectChanges(current, accepted.done) };
  } finally {
    signal.removeEventListener('abort', cancel);
    await engine.close().catch(() => {});
  }
}
