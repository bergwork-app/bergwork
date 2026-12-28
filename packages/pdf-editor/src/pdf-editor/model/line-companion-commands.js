// The commands that take a line's underlines, marks, links, buttons and the parts behind it along when its text changes, from the engine's
// plan (worker lineCompanions). They go into the text's own transaction, so one Undo takes everything back.
// Only place and size change: a link keeps its target, a button its name, value and action.

import { linkAnnotationTarget } from './text-link-companions.js';
import { markupWithAbsoluteQuads, sameMarkupGeometry } from './text-markup-binding.js';

/** Whether a flat path or a box of the line's height lies at `bounds` (page space): only then the engine is asked. */
export function pathsNearLine(objects, bounds) {
  const height = bounds ? bounds.top - bounds.bottom : 0;
  if (!(height > 0)) return false;
  const reach = height * 0.5;
  return (objects || []).some(object => {
    if (object?.typeName !== 'path' || object.nested || object.pageQuad?.length !== 4) return false;
    const xs = object.pageQuad.map(point => Number(point.x));
    const ys = object.pageQuad.map(point => Number(point.y));
    const [left, right, bottom, top] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return left <= bounds.right + reach && right >= bounds.left - reach && bottom <= bounds.top + reach &&
      top >= bounds.bottom - reach && Math.min(top - bottom, right - left) <= height * 2.4;
  });
}

/**
 * Whether text stands right at an end of the line at `bounds` (page space) or between its letters: a part of the same line in
 * another font, a raised digit ("13²)"). `own`: the objects the line itself is made of.
 */
export function textNearLine(objects, bounds, own = new Set()) {
  if (!bounds) return false;
  const upright = bounds.top - bounds.bottom > bounds.right - bounds.left;
  const [near, far, low, high] = upright ? ['bottom', 'top', 'left', 'right'] : ['left', 'right', 'bottom', 'top'];
  const height = bounds[high] - bounds[low];
  if (!(height > 0)) return false;
  return (objects || []).some(object => {
    if (object?.typeName !== 'text' || object.nested || object.pageQuad?.length !== 4 || own.has(object.stableId)) return false;
    const xs = object.pageQuad.map(point => Number(point.x));
    const ys = object.pageQuad.map(point => Number(point.y));
    const box = { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
    const shared = Math.min(box[high], bounds[high]) - Math.max(box[low], bounds[low]);
    if (shared < Math.min(height, box[high] - box[low]) * 0.3) return false;
    if (box[near] >= bounds[near] - 0.5 && box[far] <= bounds[far] + 0.5) return true;
    return (box[far] > bounds[far] + 0.5 && box[near] < bounds[far] + height) ||
      (box[near] < bounds[near] - 0.5 && box[far] > bounds[near] - height);
  });
}

/**
 * @param {{ paths?: object[], annotations?: object[] }} plan
 * @param {object} context
 * @param {number} context.pageIndex
 * @param {string} context.prefix
 * @param {(annotation: object) => boolean} [context.skip] annotations another step already changes (marks the editor
 *   shows and carries along itself, locked ones)
 * @returns {{ commandId: string, type: 'object.transform' | 'object.delete' | 'annotation.set', targetId: string, payload: object }[]}
 */
export function lineCompanionCommandInputs(plan, { pageIndex, prefix, skip = () => false }) {
  const inputs = [];
  const add = (type, targetId, payload) =>
    inputs.push({ commandId: `${prefix}:companion-${inputs.length + 1}`, type, targetId, payload });
  for (const { stableId, removed, matrix } of plan?.paths || []) {
    if (removed) add('object.delete', stableId, { pageIndex });
    else add('object.transform', stableId, { matrix: ['a', 'b', 'c', 'd', 'e', 'f'].map(key => matrix[key]) });
  }
  // From the last to the first: removing one changes the index of those behind it.
  for (const annotation of [...(plan?.annotations || [])].sort((left, right) => right.index - left.index)) {
    if (skip(annotation)) continue;
    const locator = annotation.objectNumber > 0
      ? { pageIndex, annotationObjectNumber: annotation.objectNumber }
      : { pageIndex, annotationIndex: annotation.index };
    const targetId = linkAnnotationTarget(annotation, pageIndex);
    if (annotation.removed) { add('annotation.set', targetId, { ...locator, deleted: true }); continue; }
    const [left, bottom, right, top] = annotation.rect;
    add('annotation.set', targetId, { ...locator, bounds: { left, bottom, right, top },
      ...(annotation.quadPoints ? { quadPoints: annotation.quadPoints } : {}),
      ...(annotation.redraw ? { redrawAppearance: true } : { keepAppearance: true }),
      ...(annotation.reflow ? { reflow: annotation.reflow } : {}) });
  }
  return inputs;
}

/**
 * A mark the editor shows and carries along itself, written with the engine's exact place instead of the estimate the
 * UI starts from. Its colour is not written again, so a picture another program gave it stays.
 */
export function exactMarkCommandInput(command, plan) {
  const { annotationObjectNumber, pageIndex, semanticSourceId, deleted } = command.payload || {};
  const exact = !deleted && annotationObjectNumber > 0
    ? (plan?.annotations || []).find(annotation => annotation.objectNumber === annotationObjectNumber) : null;
  if (command.type !== 'annotation.set' || !exact) return command;
  const [input] = lineCompanionCommandInputs({ annotations: [exact] }, { pageIndex, prefix: command.commandId });
  return { ...input, targetId: command.targetId, payload: { ...input.payload, ...(semanticSourceId ? { semanticSourceId } : {}) } };
}

/**
 * The editor's own marks on the parts behind a line: they lie on text the change does not name, so the UI leaves them where
 * they are, and only the engine's plan says that they move.
 *
 * @param {{ paths?: object[], annotations?: object[] }} plan
 * @param {Iterable<number>} taken object numbers of the marks the change carries along already
 * @param {(objectNumber: number) => boolean} [locked]
 */
export function marksOnParts(plan, taken, locked = () => false) {
  if (!plan?.paths?.some(path => path.kind === 'text')) return [];
  const carried = new Set(taken);
  return (plan.annotations || []).filter(({ subtype, objectNumber, quadPoints }) => [9, 10, 12].includes(subtype) &&
    quadPoints && objectNumber > 0 && !carried.has(objectNumber) && !locked(objectNumber));
}

/**
 * The page's marks as the engine wrote them. Until the commit the UI shows an estimate from the width of the line;
 * kept, it would become the mark's real place with the next move.
 *
 * @param {object[]} annotations the editor's annotations after the change
 * @param {{ annotations?: object[] }} plan
 * @param {(point: { x: number, y: number }) => { x: number, y: number }} toDisplay page point -> display page units
 * @param {object[]} [estimated] take over only marks that still are where these have them (not moved meanwhile)
 */
export function withExactMarks(annotations, plan, pageId, toDisplay, estimated = null) {
  const exact = new Map((plan?.annotations || []).filter(item => item.quadPoints && item.objectNumber > 0)
    .map(item => [item.objectNumber, item]));
  if (!exact.size || !annotations?.length) return annotations;
  const expected = estimated && new Map(estimated.map(annotation => [annotation.id, annotation]));
  let changed = false;
  const next = annotations.map(annotation => {
    const written = annotation.pageId === pageId && Array.isArray(annotation.quads)
      ? exact.get(annotation.annotationObjectNumber) : null;
    if (!written || (expected && !sameMarkupGeometry(annotation, expected.get(annotation.id)))) return annotation;
    const quads = [];
    for (let at = 0; at + 8 <= written.quadPoints.length; at += 8) {
      const corners = [0, 2, 4, 6].map(step => toDisplay({ x: written.quadPoints[at + step], y: written.quadPoints[at + step + 1] }));
      const x = Math.min(...corners.map(corner => corner.x));
      const y = Math.min(...corners.map(corner => corner.y));
      quads.push({ x, y, w: Math.max(...corners.map(corner => corner.x)) - x, h: Math.max(...corners.map(corner => corner.y)) - y });
    }
    // A slanted mark keeps its corners in the UI's own form.
    if (annotation.quads.some(quad => quad?.points)) return annotation;
    const placed = markupWithAbsoluteQuads(annotation, quads);
    if (!placed) return annotation;
    changed = true;
    return placed;
  });
  return changed ? next : annotations;
}

/**
 * The changes the user made before to the parts behind a line (doc.textEdits), at the place the engine moved them to. An
 * edit holds its own place: without this its field stayed behind, and the next change of it jumped back there.
 *
 * @param {Record<string, any>} textEdits
 * @param {{ paths?: object[] }} plan
 * @param {(point: { x: number, y: number }) => { x: number, y: number }} toDisplay page point -> display page units
 * @param {(point: { x: number, y: number }) => { x: number, y: number }} toSource page point -> unrotated page, top left
 */
export function withPartsMoved(textEdits, plan, pageId, toDisplay, toSource) {
  const shifts = new Map((plan?.paths || []).filter(path => path.kind === 'text').map(path => [path.stableId, path.shift]));
  if (!shifts.size || !textEdits) return textEdits;
  const by = (convert, shift) => {
    const [from, to] = [convert({ x: 0, y: 0 }), convert(shift)];
    return { x: to.x - from.x, y: to.y - from.y };
  };
  const plus = (record, delta, xKey, yKey) => (Number.isFinite(record?.[xKey]) && Number.isFinite(record[yKey])
    ? { [xKey]: record[xKey] + delta.x, [yKey]: record[yKey] + delta.y } : {});
  let changed = false;
  const next = Object.fromEntries(Object.entries(textEdits).map(([sourceId, edit]) => {
    const shift = edit?.pageId === pageId && !edit.deleted ? shifts.get(edit.liveStableId) : null;
    if (!shift) return [sourceId, edit];
    changed = true;
    const source = by(toSource, shift);
    return [sourceId, { ...edit, ...plus(edit, by(toDisplay, shift), 'x', 'y'), ...plus(edit, source, 'targetSourceX', 'targetSourceY'),
      ...plus(edit, source, 'targetSourceBaselineX', 'targetSourceBaselineY'),
      ...(edit.liveCommitted ? { liveCommitted: { ...edit.liveCommitted, ...plus(edit.liveCommitted, source, 'x', 'y') } } : {}) }];
  }));
  return changed ? next : textEdits;
}
