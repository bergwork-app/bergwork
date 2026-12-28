import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { PdfEngineSessionOrchestrator } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { CommandType, createPdfCommand } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { MemoryCommandJournalStore } from '../../../../../packages/pdf-editor/src/pdf-editor/model/journal-store.js';
import { PdfSemanticKernel } from '../../../../../packages/pdf-editor/src/pdf-editor/model/semantic-kernel.js';
import { sourceRectForDisplayRect, topLeftEditToPdfBounds, translatedPdfObjectMatrix } from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';
import { normalizedDelta, transformRectForRotation } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';
import { displayRectForSourceRect, transformPointForRotation, sourcePointForDisplayPoint, physicalTextAxisMetrics } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';
import { lineEndingsReach, lineEndingsForTips } from '../../../../../packages/pdf-editor/src/pdf-editor/model/arrow-tips.js';
import { shapeWrite, measurementWrite, calloutWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { scaleFromRatio } from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';
import { transformMarkupQuad } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-markup-binding.js';
import { annotationRotationPayload } from '../../../../../packages/pdf-editor/src/pdf-editor/model/freetext-appearance-policy.js';
import { textBoxFreeTextName, textBoxFreeTextRecord, parseTextBoxFreeTextRecord } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-box-free-text.js';
import { pdfTextSyntax } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/pdf-syntax.js';

// Use the shell's actual page turn, gesture and writer, without a DOM.
const shell = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const section = (start, end) => shell.slice(shell.indexOf('function ' + start + '('), shell.indexOf('function ' + end + '('));
const dependencies = { displayRectForSourceRect, textBoxFreeTextName, textBoxFreeTextRecord, pdfTextSyntax,
  TEXT_MARKUP_TYPES: new Set(['highlight', 'underline', 'strikeout']), TEXT_MARKUP_DEFAULT_COLOR: {},
  LINEAR_ANNOTATION_SUBTYPES: ['line', 'ink', 'highlight', 'underline', 'strikeout'],
  normalizedDelta, transformRectForRotation, transformPointForRotation, sourcePointForDisplayPoint,
  sourceRectForDisplayRect, lineEndingsReach, lineEndingsForTips, transformMarkupQuad,
  isTextMarkup: ann => ['highlight', 'underline', 'strikeout'].includes(ann.type) };
const { transformPageContentForRotation, semanticPdfAnnotationGeometry, arrowGeometryForEndpoints, twoFingerAnnotationPatch,
  annotationForPdfPage, textBoxToolOwnText, reopenedTextBoxToolFreeText, pdfBoundsToDisplayRect, pdfiumCommentAnnotationsToModel } = new Function(...Object.keys(dependencies), `
  ${section('textBoxToolNeedsOwnText', 'createdTextFramePayload')}
  ${section('reopenedTextBoxToolFreeText', 'calloutAnnotationModel')}
  ${section('pdfBoundsToDisplayRect', 'loadLivePageGlyphs')}
  ${section('textMarkupQuads', 'textMarkupQuadLine')}
  ${section('semanticPdfAnnotationGeometry', 'usesNativePdfAnnotation')}
  ${section('sourceAngleForDisplayAngle', 'textItemId')}
  return { transformPageContentForRotation, semanticPdfAnnotationGeometry, arrowGeometryForEndpoints, twoFingerAnnotationPatch,
    annotationForPdfPage, textBoxToolOwnText, reopenedTextBoxToolFreeText, pdfBoundsToDisplayRect, pdfiumCommentAnnotationsToModel };
`)(...Object.values(dependencies));

const page = { id: 'a', sourceIndex: 0, width: 600, height: 400, rotation: 0 };
const turn = (ann, degrees) => transformPageContentForRotation({ pages: [page], annotations: [ann] }, page.id, 600, 400, degrees).annotations[0];
let worker;
test.before(async () => { worker = await inspectionWorker({ extraExports: ['executeEngineSessionRequest'] }); });
test.after(() => worker?.close());

let sequence = 0;
const command = (type, targetId, payload) => createPdfCommand({ commandId: `step-${++sequence}`, type, targetId, payload: { pageIndex: 0, ...payload } });
async function open(t) {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 400]);
  pdf.getForm(); // Keep a valid /Fields array when the FreeText writer adds the font to /AcroForm.
  const engine = new PdfEngineSessionOrchestrator({ transport: {
    async request(request) { return (await worker.api.executeEngineSessionRequest(worker.pdfium, request)).response; },
    close() {},
  } });
  await engine.open(await pdf.save(), { pageIds: [page.id], warmFidelityBaseline: false });
  t.after(() => engine.close());
  const kernel = new PdfSemanticKernel({ engine, store: new MemoryCommandJournalStore(), documentKey: 'doc', checkpointEvery: 0 });
  const execute = (edit, undo) => kernel.execute({ label: edit.type, commands: [edit], inverseCommands: [undo] });
  const saved = async () => {
    const pdf = await PDFDocument.load((await engine.export()).bytes);
    const sheet = pdf.getPage(0);
    const ann = sheet.node.Annots().lookup(0, PDFDict);
    const values = key => ann.lookupMaybe(PDFName.of(key), PDFArray)?.asArray().flatMap(value =>
      value instanceof PDFArray ? value.asArray().map(n => n.asNumber()) : value.asNumber());
    return { rotation: sheet.getRotation().angle, rect: values('Rect'), line: values('L'), ink: values('InkList'),
      quads: values('QuadPoints'), vertices: values('Vertices'), leader: values('CL'), inset: values('RD'), color: values('C') };
  };
  return { kernel, execute, saved, engine };
}

const arrow = { type: 'arrow', strokeWidth: 2, arrowTipStart: 'none', arrowTipEnd: 'filled',
  ...arrowGeometryForEndpoints({ strokeWidth: 2 }, { x: 85, y: 120 }, { x: 255, y: 120 }) };
const cases = {
  arrow,
  line: { ...arrow, arrowTipEnd: 'none', x1: 180, y1: 20, x2: 10, y2: 8 },
  ink: { type: 'draw', x: 60, y: 80, w: 130, h: 40, points: [{ x: 60, y: 80 }, { x: 85, y: 120 }, { x: 190, y: 90 }] },
  highlight: { type: 'highlight', x: 80, y: 60, w: 120, h: 50, quads: [
    { x: 0, y: 0, w: 120, h: 14 }, { x: 10, y: 26, w: 80, h: 24, points: [[10, 26], [90, 34], [10, 42], [90, 50]] },
  ] },
};

for (const rotation of [0, 90, 180, 270]) {
  const turned = { ...page, rotation };
  for (const [kind, shape] of Object.entries(cases)) test(`${kind} after a ${rotation}° page turn: colour, move, resize and history`, async t => {
    const { kernel, execute, saved, engine } = await open(t);
    const original = { pageId: page.id, ...shape, stroke: '#0000ff' };
    const set = (p, ann) => command(CommandType.ANNOTATION_SET, kind, {
      subtypeName: ann.type === 'arrow' ? 'line' : kind, annotationObjectNumber: ann.number,
      bounds: topLeftEditToPdfBounds(p, ann), color: ann.stroke, borderWidth: 2, ...semanticPdfAnnotationGeometry(p, ann),
    });
    const first = await execute(set(page, original), command(CommandType.ANNOTATION_SET, kind, { deleted: true, annotationIndex: 0 }));
    const number = first.effects.find(effect => effect.stableId === kind).objectNumber;
    const before = await saved();
    const rotate = angle => command(CommandType.PAGE_ROTATE, page.id, { rotation: angle / 90 });
    if (rotation) await execute(rotate(rotation), rotate(0));
    const rotated = await saved();
    assert.deepEqual(rotated, { ...before, rotation });
    const print = async () => raster((await engine.export()).bytes, true);
    const turnedInk = havePoppler && await print();
    const current = { ...turn(original, rotation), number };
    const coloured = { ...current, stroke: '#ff0000' };
    await execute(set(turned, coloured), set(turned, current));
    const painted = await saved();
    assert.notDeepEqual(painted.color, before.color);
    assert.deepEqual(painted, { ...rotated, color: painted.color });
    // Blue and red have the same green channel. Its entire coverage must survive the change.
    if (turnedInk) {
      assert.equal(turnedInk.color, 'blue');
      assert.deepEqual(await print(), { ...turnedInk, color: 'red' });
    }
    const move = ann => ({ ...ann, x: ann.x + 12, y: ann.y + 16,
      ...(ann.points ? { points: ann.points.map(point => ({ x: point.x + 12, y: point.y + 16 })) } : {}) });
    const shifted = move(coloured);
    await execute(set(turned, shifted), set(turned, coloured));
    const moved = await saved();
    const scaled = twoFingerAnnotationPatch(shifted, 1.5, 0);
    await execute(set(turned, scaled), set(turned, shifted));
    const resized = await saved();
    // In PDF coordinates the display move turns back, and the scale about the box centre is independent of page turn.
    const [dx, dy] = { 0: [12, -16], 90: [16, 12], 180: [-12, 16], 270: [-16, -12] }[rotation];
    const [l, b, r, h] = before.rect;
    for (const key of ['rect', 'line', 'ink', 'quads']) {
      if (!before[key]) continue;
      // PDFium adds half a stroke on each side of the ink. Its thickness stays fixed on a resize.
      if (key === 'rect' && kind === 'ink') {
        assert.deepEqual(resized.rect, [l + dx - 32.5, b + dy - 10, r + dx + 32.5, h + dy + 10]);
        continue;
      }
      assert.deepEqual(moved[key], before[key].map((n, i) => n + (i % 2 ? dy : dx)), key);
      assert.deepEqual(resized[key], moved[key].map((n, i) => n + (n - (i % 2 ? (b + h) / 2 + dy : (l + r) / 2 + dx)) / 2), key);
    }
    // Import the saved PDF coordinates into a fresh annotation and check the next write.
    const [left, bottom, right, top] = resized.rect;
    const ink = resized.ink;
    const [imported] = pdfiumCommentAnnotationsToModel([{
      pageIndex: 0, annotIndex: 0, subtypeName: shape.type === 'arrow' ? 'line' : kind,
      rect: { x: left, y: page.height - top, w: right - left, h: top - bottom },
      line: resized.line, quadPoints: resized.quads,
      inkPaths: ink && [Array.from({ length: ink.length / 2 }, (_, i) => ink.slice(i * 2, i * 2 + 2))],
    }], [turned]);
    const written = semanticPdfAnnotationGeometry(turned, imported);
    assert.deepEqual(written.line || written.inkPoints?.flat() || written.quadPoints, resized.line || resized.ink || resized.quads);
    for (const state of [moved, painted, ...(rotation ? [rotated] : []), before]) { await kernel.undo(); assert.deepEqual(await saved(), state); }
    for (const state of [...(rotation ? [rotated] : []), painted, moved, resized]) { await kernel.redo(); assert.deepEqual(await saved(), state); }
  });

  test(`a ${rotation}° page turn keeps the box and angle in PDF space`, () => {
    for (const type of ['rect', 'ellipse', 'image', 'signature', 'text']) {
      const ann = { type, pageId: page.id, x: 68, y: 50, w: 60, h: 140, angle: 0 };
      const next = turn(ann, rotation);
      assert.equal(next.angle, ['rect', 'ellipse'].includes(type) ? 0 : rotation * Math.PI / 180);
      assert.deepEqual(topLeftEditToPdfBounds(turned, next), topLeftEditToPdfBounds(page, ann));
      assert.deepEqual(annotationForPdfPage(turned, next), ann);
    }
  });
}

// The measure layer stores its points in PDF space. Exercise both directions of the display mapping.
const layer = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/measure-layer.jsx', import.meta.url), 'utf8');
const { pdfToDisplay, displayToPdf } = new Function(
  layer.slice(layer.indexOf('function viewBoxOf('), layer.indexOf('function shapeSegments(')).replaceAll('export function ', 'function ') +
  '\nreturn { pdfToDisplay, displayToPdf };')();

for (const rotation of [0, 90, 180, 270]) {
  const turned = { ...page, rotation };
  for (const kind of ['polygon', 'polyline', 'cloud', 'distance', 'chain', 'area', 'perimeter']) {
    test(`${kind} retains its vertices on the ${rotation}° page`, async t => {
      const { kernel, execute, saved } = await open(t);
      const points = [{ x: 82, y: 145 }, { x: 222, y: 151 }, { x: 180, y: 235 }].slice(0, kind === 'distance' ? 2 : 3);
      const measure = !['polygon', 'polyline', 'cloud'].includes(kind);
      const write = (p, points, color, existing) => (measure ? measurementWrite : shapeWrite)({
        kind, points, scale: scaleFromRatio(100), rotation: p.rotation, locale: 'en', style: { color, width: 2 }, existing,
      });
      const first = write(page, points, '#0000ff');
      const set = (write, annotationObjectNumber) => command(CommandType.ANNOTATION_SET, kind, { ...write.payload, annotationObjectNumber });
      const insert = await execute(set(first), command(CommandType.ANNOTATION_SET, kind, { deleted: true, annotationIndex: 0 }));
      const number = insert.effects.find(effect => effect.stableId === kind).objectNumber;
      const before = await saved();
      const rotate = angle => command(CommandType.PAGE_ROTATE, page.id, { rotation: angle / 90 });
      if (rotation) await execute(rotate(rotation), rotate(0));
      const after = await saved();
      assert.deepEqual(after, { ...before, rotation });
      const display = points.map(point => pdfToDisplay(turned, point));
      const states = rotation ? [before, after] : [before];
      let previous = first;
      for (const [scale, move] of [[1, 0], [1, 12], [1.5, 12]]) {
        const nextPoints = display.map(({ x, y }) => displayToPdf(turned, {
          x: display[0].x + (x - display[0].x) * scale + move,
          y: display[0].y + (y - display[0].y) * scale + move,
        }));
        const next = write(turned, nextPoints, '#ff0000', previous.item);
        await execute(set(next, number), set(previous, number));
        const result = await saved();
        const [dx, dy] = { 0: [move, -move], 90: [move, move], 180: [-move, move], 270: [-move, -move] }[rotation];
        assert.deepEqual(result.line || result.vertices, points.flatMap(({ x, y }) => [
          points[0].x + (x - points[0].x) * scale + dx, points[0].y + (y - points[0].y) * scale + dy,
        ]));
        assert.deepEqual(result.color, [1, 0, 0]);
        states.push(result);
        previous = next;
      }
      for (const state of states.slice(0, -1).reverse()) { await kernel.undo(); assert.deepEqual(await saved(), state); }
      for (const state of states.slice(1)) { await kernel.redo(); assert.deepEqual(await saved(), state); }
    });
  }

  test(`callout leader follows its box after a ${rotation}° turn`, async t => {
    const { kernel, execute, saved } = await open(t);
    const { payload } = calloutWrite({ tip: { x: 105, y: 130 }, anchor: { x: 183, y: 190 }, value: 'Plan' });
    const first = await execute(command(CommandType.ANNOTATION_SET, 'callout', payload),
      command(CommandType.ANNOTATION_SET, 'callout', { deleted: true, annotationIndex: 0 }));
    const number = first.effects.find(effect => effect.stableId === 'callout').objectNumber;
    const before = await saved();
    const rotate = angle => command(CommandType.PAGE_ROTATE, page.id, { rotation: angle / 90 });
    if (rotation) await execute(rotate(rotation), rotate(0));
    const after = await saved();
    assert.deepEqual(after, { ...before, rotation });
    const [l, b, r, h] = before.rect;
    const [dx, dy] = { 0: [12, -16], 90: [16, 12], 180: [-12, 16], 270: [-16, -12] }[rotation];
    const callout = turn({ type: 'text', pageId: page.id, imported: true, sourceSubtype: 'freetext',
      createdFreeText: 'callout', ...pdfBoundsToDisplayRect(page, payload.bounds) }, rotation);
    const set = (bounds, borderColor) => command(CommandType.ANNOTATION_SET, 'callout', {
      ...annotationRotationPayload(callout.angle),
      subtypeName: 'freetext', annotationObjectNumber: number, borderColor, bounds,
    });
    let previous = set(payload.bounds, payload.borderColor);
    // PDFium stores coordinates as floats. A resize and its inverse can differ by one last bit.
    const close = (values, target) => values.forEach((value, i) => assert.ok(Math.abs(value - target[i]) < 0.0001, `${value} != ${target[i]}`));
    const verify = async state => {
      const current = await saved();
      close(current.inset, state.inset);
      close(current.leader, state.leader);
      assert.deepEqual({ ...current, inset: state.inset, leader: state.leader }, state);
    };
    const states = rotation ? [before, after] : [before];
    for (const [scale, x, y] of [[1, 0, 0], [1, dx, dy], [1.5, dx, dy]]) {
      const next = set({ left: l + x, bottom: b + y, right: l + (r - l) * scale + x, top: b + (h - b) * scale + y }, '#0000ff');
      await execute(next, previous);
      const result = await saved();
      close(result.leader, before.leader.map((v, i) => i % 2 ? b + (v - b) * scale + y : l + (v - l) * scale + x));
      close(result.inset, before.inset.map(v => v * scale));
      previous = next;
      states.push(result);
    }
    for (const state of states.slice(0, -1).reverse()) { await kernel.undo(); await verify(state); }
    for (const state of states.slice(1)) { await kernel.redo(); await verify(state); }
  });
}

// Poppler rounds the limits of an image outwards. A native text object reflowed as a frame
// can also move an anti-aliased edge by a pixel. Test every edge and both colours.
const nearInk = (actual, wanted) => {
  assert.equal(actual.color, wanted.color);
  for (const edge of ['minX', 'minY', 'maxX', 'maxY']) {
    assert.ok(Math.abs(actual[edge] - wanted[edge]) <= 1, `${edge}: ${actual[edge]} instead of ${wanted[edge]}`);
  }
};
const havePoppler = spawnSync('pdftoppm', ['-v']).status === 0;
const raster = (bytes, compareCoverage = false) => {
  const { status, stderr, stdout } = spawnSync('pdftoppm', ['-singlefile', '-r', '72', '-'], { input: bytes });
  assert.equal(status, 0);
  assert.equal(String(stderr), '');
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(stdout.toString('latin1', 0, 40));
  const width = Number(header[1]), height = Number(header[2]);
  const pixels = stdout.subarray(header[0].length);
  let minX = width, minY = height, maxX = -1, maxY = -1, red = 0, blue = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    if (pixels[i + 1] > 170) continue;
    const x = i / 3 % width, y = Math.floor(i / (3 * width));
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    if (pixels[i] > pixels[i + 2]) red++;
    if (pixels[i] < pixels[i + 2]) blue++;
  }
  assert.ok(maxX > minX && maxY > minY);
  const coverage = compareCoverage && createHash('sha256').update(pixels.filter((_, i) => i % 3 === 1)).digest('hex');
  const lit = (fx, fy) => pixels[1 + 3 * (Math.round(minX + (maxX - minX) * fx) + width * Math.round(minY + (maxY - minY) * fy))] > 170;
  const corners = [lit(0.75, 0.25), lit(0.75, 0.75), lit(0.25, 0.75), lit(0.25, 0.25)];
  return { minX, minY, maxX, maxY, corners, color: red > blue ? 'red' : 'blue', coverage };
};

for (const rotation of [0, 90, 180, 270]) for (const kind of ['image', 'signature', 'text']) {
  test(`${kind}: print on a ${rotation}° page, colour, move, resize and history`, { skip: !havePoppler && 'needs Poppler' }, async t => {
    const { kernel, execute, engine } = await open(t);
    const print = async () => raster((await engine.export()).bytes);
    const original = { type: kind, pageId: page.id, x: 100, y: 80, w: 150, h: 42, angle: 0 };
    const bounds = topLeftEditToPdfBounds(page, original);
    const image = async rgb => {
      // The top right quarter is white, so a second rotation or reflection is visible.
      const bytes = new Uint8Array([...rgb, 255, 255, 255, 255, 255, ...rgb, 255, ...rgb, 255]);
      const hash = createHash('sha256').update(bytes).digest('hex');
      await kernel.registerResource({ hash, kind: 'rgba8', width: 2, height: 2, bytes });
      return hash;
    };
    const blue = [0, 0, 255], red = [255, 0, 0], text = 'Plan';
    const hashes = kind === 'image' ? [await image(blue), await image(red)] : [];
    const block = { width: 150, height: 42, fontSize: 14, lineHeight: 1.2, align: 'left', verticalAlign: 'top', overflow: 'visible' };
    const insert = kind === 'image' ? { kind, bounds, resourceHash: hashes[0] } :
      { kind: 'text', bounds, text, fontSize: 14, fontName: kind === 'signature' ? 'Helvetica-Oblique' : 'Helvetica',
        fillColor: [...blue, 255], ...(kind === 'text' ? { textBlock: true, block } : {}) };
    await execute(command(CommandType.OBJECT_INSERT, kind, insert), command(CommandType.OBJECT_DELETE, kind, {}));
    const states = [await print()];
    const rotate = angle => command(CommandType.PAGE_ROTATE, page.id, { rotation: angle / 90 });
    if (rotation) await execute(rotate(rotation), rotate(0));
    const turned = { ...page, rotation };
    const ann = turn(original, rotation);
    const prev = await print();
    if (rotation) states.push(prev);
    const change = (a, color) => {
      if (kind === 'image') return command(CommandType.IMAGE_REPLACE, kind, { resourceHash: hashes[color === '#ff0000' ? 1 : 0] });
      const target = sourceRectForDisplayRect(turned, a);
      const axis = physicalTextAxisMetrics(a);
      return command(CommandType.TEXT_BLOCK_REPLACE, kind, {
        text, fontSize: 14, fontOverride: false, fontStyle: kind === 'signature' ? 'italic' : 'normal',
        colorOverride: true, color, textFrame: true,
        targetSourceX: target.x, targetSourceY: target.y, targetSourceW: target.w, targetSourceH: target.h,
        block: { ...block, width: axis.inlineSize, height: axis.blockSize },
      });
    };
    await execute(change(ann, '#ff0000'), change(ann, '#0000ff'));
    const painted = await print();
    assert.equal(prev.color, 'blue');
    assert.equal(painted.color, 'red');
    nearInk(painted, { ...prev, color: 'red' });
    states.push(painted);
    const shifted = { ...ann, x: ann.x + 12, y: ann.y + 16 };
    const movedBox = topLeftEditToPdfBounds(turned, shifted);
    const { descriptor } = await engine.inspectBinding(kind);
    const matrix = translatedPdfObjectMatrix(descriptor, bounds, movedBox);
    const move = bounds => command(CommandType.OBJECT_TRANSFORM, kind, { bounds });
    if (kind === 'image') await execute(move(movedBox), move(bounds));
    else await execute(command(CommandType.OBJECT_TRANSFORM, kind, { matrix }),
      command(CommandType.OBJECT_TRANSFORM, kind, { matrix: ['a','b','c','d','e','f'].map(key => descriptor.matrix[key]) }));
    const moved = await print();
    nearInk(moved, { minX: painted.minX + 12, minY: painted.minY + 16, maxX: painted.maxX + 12, maxY: painted.maxY + 16, color: 'red' });
    states.push(moved);
    const bigger = twoFingerAnnotationPatch(shifted, 1.5, 0);
    if (kind === 'image') await execute(move(topLeftEditToPdfBounds(turned, bigger)), move(movedBox));
    else await execute(change(bigger, '#ff0000'), change(shifted, '#ff0000'));
    const resized = await print();
    assert.notDeepEqual([resized.minX, resized.minY, resized.maxX, resized.maxY], [moved.minX, moved.minY, moved.maxX, moved.maxY]);
    if (kind === 'image') {
      for (const state of [prev, painted, moved, resized]) assert.deepEqual(state.corners, [0, 90, 180, 270].map(x => x === rotation));
    }
    states.push(resized);
    for (const state of states.slice(0, -1).reverse()) { await kernel.undo(); nearInk(await print(), state); }
    for (const state of states.slice(1)) { await kernel.redo(); nearInk(await print(), state); }
  });
}

for (const rotation of [0, 90, 180, 270]) {
  test(`native text box: keep its writing direction on a ${rotation}° page, also after reopening`, { skip: !havePoppler && 'needs Poppler' }, async t => {
    const { kernel, execute, engine } = await open(t);
    const original = { type: 'text', pageId: page.id, id: 'box', imported: true, sourceSubtype: 'freetext',
      createdFreeText: 'box', x: 100, y: 80, w: 166, h: 42, text: 'Plan 1250 EUR', fontSize: 14, color: '#0000ff' };
    const set = async (p, value, annotationObjectNumber) => {
      const bounds = topLeftEditToPdfBounds(p, value);
      return command(CommandType.ANNOTATION_SET, 'box', {
        bounds, subtypeName: 'freetext', annotationObjectNumber, contents: value.text, fontSize: 14, fontFamily: 4,
        fontColor: value.color, borderWidth: 0, ...annotationRotationPayload(value.angle),
        ...await textBoxToolOwnText(null, p, value, bounds),
      });
    };
    const first = await execute(await set(page, original), command(CommandType.ANNOTATION_SET, 'box', { deleted: true, annotationIndex: 0 }));
    const number = first.effects.find(effect => effect.stableId === 'box').objectNumber;
    const print = async () => raster((await engine.export()).bytes);
    const states = [await print()];
    const rotate = angle => command(CommandType.PAGE_ROTATE, page.id, { rotation: angle / 90 });
    if (rotation) { await execute(rotate(rotation), rotate(0)); states.push(await print()); }
    const turned = { ...page, rotation };
    const before = turn(original, rotation);
    const painted = { ...before, color: '#ff0000' };
    const write = value => set(turned, value, number);
    await execute(await write(painted), await write(before));
    nearInk(await print(), { ...states.at(-1), color: 'red' });
    states.push(await print());

    const pdf = await PDFDocument.load((await engine.export()).bytes);
    const dict = pdf.getPage(0).node.Annots().lookup(0, PDFDict);
    const value = key => dict.lookup(PDFName.of(key)).decodeText();
    const record = parseTextBoxFreeTextRecord({ name: value('NM'), record: value('FWTextBox'), contents: value('Contents'),
      rect: topLeftEditToPdfBounds(turned, painted) });
    const reopened = reopenedTextBoxToolFreeText(turned, {}, 'box', record);
    const moved = { ...reopened, x: reopened.x + 12, y: reopened.y + 16 };
    await execute(await write(moved), await write(reopened));
    const ink = states.at(-1);
    nearInk(await print(), { minX: ink.minX + 12, minY: ink.minY + 16, maxX: ink.maxX + 12, maxY: ink.maxY + 16, color: 'red' });
    states.push(await print());
    const bigger = twoFingerAnnotationPatch(moved, 1.5, 0);
    await execute(await write(bigger), await write(moved));
    const resized = await print();
    assert.ok(Math.abs((resized.maxX - resized.minX) - (ink.maxX - ink.minX)) <= 1);
    assert.ok(Math.abs((resized.maxY - resized.minY) - (ink.maxY - ink.minY)) <= 1);
    states.push(resized);
    for (const state of states.slice(0, -1).reverse()) { await kernel.undo(); nearInk(await print(), state); }
    for (const state of states.slice(1)) { await kernel.redo(); nearInk(await print(), state); }
  });
}

test('a box made on a turned page keeps the writing direction it was made with through further turns', async () => {
  for (const rotation of [0, 90, 180, 270]) {
    const start = { ...page, rotation };
    const box = { type: 'text', pageId: page.id, id: 'box', imported: true, sourceSubtype: 'freetext',
      createdFreeText: 'typewriter', x: 120, y: 90, w: 160, h: 36, text: 'Plan' };
    const bounds = topLeftEditToPdfBounds(start, box);
    let doc = { pages: [start], annotations: [box] };
    for (let i = 0; i < 4; i++) {
      const current = doc.pages[0];
      const sideways = current.rotation % 180;
      doc = transformPageContentForRotation(doc, page.id, sideways ? 400 : 600, sideways ? 600 : 400, 90);
      const next = { ...page, rotation: normalizedDelta(current.rotation + 90) };
      doc.pages = [next];
      const [moved] = doc.annotations;
      assert.deepEqual(topLeftEditToPdfBounds(next, moved), bounds);
      assert.equal((await textBoxToolOwnText(null, next, moved, bounds)).textTurn || 0, rotation);
      assert.deepEqual(annotationRotationPayload(moved.angle), {});
    }
  }
});
