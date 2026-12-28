// Umbau U5a2: the command a live source edit sends, per gesture (model/source-edit-commands.js,
// buildSourceEditCommands). The input is what commitLiveSourceEdit binds before it builds; the steps that need the
// engine are stand-ins that record their calls. A gesture that needs no engine step is built synchronously (the commit
// then awaits nothing, as before the move).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandType } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import {
  buildSourceEditCommands, canonicalSemanticSourceText, GestureKind, textCommandForEdit, characterStyleOnText, textCommitSourceTexts, topLeftEditToPdfBounds,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js';
import { firstFinite } from '../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js';

const PAGE = Object.freeze({ id: 'p1', sourceIndex: 0, width: 600, height: 800, rotation: 0, viewBox: [0, 0, 600, 800] });
const PAGE_2 = Object.freeze({ ...PAGE, id: 'p2', sourceIndex: 1 });
const box = { x: 100, y: 88, w: 40, h: 12 };
const placed = (extra = {}) => ({
  ...box, sourceX: box.x, sourceY: box.y, sourceW: box.w, sourceH: box.h,
  liveCommitted: { ...box }, pageId: 'p1', ...extra,
});
const textObject = (extra = {}) => ({
  stableId: 's1', typeName: 'text', text: 'Alpha', fontSize: 12, objectIndex: 3,
  matrix: { a: 1, b: 0, c: 0, d: 1, e: 100, f: 700 }, ...extra,
});
const pathObject = (extra = {}) => ({
  stableId: 's1', typeName: 'path', objectIndex: 3, fillOpacity: 1, strokeOpacity: 1,
  matrix: { a: 1, b: 0, c: 0, d: 1, e: 100, f: 700 },
  bounds: topLeftEditToPdfBounds(PAGE, { targetSourceX: box.x, targetSourceY: box.y, targetSourceW: box.w, targetSourceH: box.h }),
  ...extra,
});

function steps() {
  const calls = [];
  return {
    calls,
    checkpointToPdfSnapshotResource: async () => { calls.push('snapshot'); return { hash: 'a'.repeat(64) }; },
    imageDataUrlToRgbaResource: async url => { calls.push(`image:${url}`); return { hash: `rgba:${url}` }; },
    paragraphLineDeletionCommands: async () => [],
    textMarkupChangeCommands: async () => [],
    textMarkupTransitionChanges: () => [],
  };
}

// The same derivation commitLiveSourceEdit does before it builds (semantic texts and locators).
function input(kind, { previous, nextEdit, options = {}, currentObject, sourcePage = PAGE, page = PAGE }) {
  const semanticNextText = kind === 'text'
    ? canonicalSemanticSourceText(nextEdit, false, nextEdit.currentText, nextEdit.text, previous.currentText,
      previous.liveCommitted?.text, previous.richTextDocument?.text)
    : '';
  const texts = kind === 'text'
    ? textCommitSourceTexts({ previous, nextEdit, currentObject, semanticNextText })
    : { uiPreviousText: '', previousText: '', semanticNativeNextText: '', beforeLocator: {} };
  const after = kind === 'text' ? {
    ...texts.beforeLocator,
    sourceText: texts.semanticNativeNextText,
    sourceX: firstFinite(nextEdit.targetSourceX, nextEdit.sourceX, nextEdit.x, 0),
    sourceY: firstFinite(nextEdit.targetSourceY, nextEdit.sourceY, nextEdit.y, 0),
    sourceW: firstFinite(nextEdit.targetSourceW, nextEdit.sourceW, nextEdit.w, 1),
    sourceH: firstFinite(nextEdit.targetSourceH, nextEdit.sourceH, nextEdit.h, 1),
  } : {};
  return {
    runtime: { engine: {}, kernel: { registerResource: async () => {} }, confirmedUiStates: new Map() },
    doc: { id: 'doc', pages: [PAGE, PAGE_2] },
    kind, sourceId: 'src-1', previous, nextEdit, options, gestureKey: `${kind}:src-1`,
    pageId: page.id, page, sourcePage, crossesPages: sourcePage.id !== page.id,
    stableId: 's1', currentObject, sourceInspection: { objects: [currentObject] },
    legacyTextCommit: false, semanticNextText,
    uiPreviousText: texts.uiPreviousText, previousText: texts.previousText,
    semanticNativeNextText: texts.semanticNativeNextText,
    liveBeforeSemanticLocator: texts.beforeLocator, liveAfterSemanticLocator: after,
  };
}

async function build(kind, spec) {
  const built = {};
  const engine = steps();
  const promise = buildSourceEditCommands(input(kind, spec), built, engine);
  const synchronous = built.complete === true;
  await promise;
  return {
    ...built,
    synchronous,
    engineSteps: engine.calls,
    types: built.commands.map(command => command.type),
    inverseTypes: built.inverseCommands.map(command => command.type),
  };
}

test('delete: one OBJECT_DELETE, built without an engine step', async () => {
  const previous = placed({ text: 'Alpha' });
  const result = await build('text', { previous, nextEdit: { ...previous, deleted: true }, currentObject: textObject() });
  assert.deepEqual(result.types, [CommandType.OBJECT_DELETE]);
  assert.equal(result.commands[0].targetId, 's1');
  assert.equal(result.commands[0].payload.semanticSourceId, 'src-1');
  assert.equal(result.synchronous, true);
});

test('retyping a native run: TEXT_REPLACE, undone by the exact pre-edit document', async () => {
  const previous = placed({ text: 'Alpha' });
  const result = await build('text', {
    previous, nextEdit: { ...previous, text: 'Alpha Beta' }, currentObject: textObject(),
    options: { gestureKind: GestureKind.TEXT_COMMIT, gestureReason: 'text-commit' },
  });
  assert.deepEqual(result.types, [CommandType.TEXT_REPLACE]);
  assert.equal(result.commands[0].payload.text, 'Alpha Beta');
  assert.deepEqual(result.inverseTypes, [CommandType.DOCUMENT_RESTORE_SNAPSHOT]);
  assert.deepEqual(result.engineSteps, ['snapshot']);
  assert.equal(result.synchronous, false);
});

test('retyping a line takes its underline and link along in the same transaction', async () => {
  const previous = placed({ text: 'Alpha' });
  const spec = input('text', {
    previous, nextEdit: { ...previous, text: 'Alpha Beta' }, currentObject: textObject(),
    options: { gestureKind: GestureKind.TEXT_COMMIT, gestureReason: 'text-commit' },
  });
  const asked = [];
  spec.runtime.engine.lineCompanions = async request => {
    asked.push(request);
    return {
      paths: [{ stableId: 'line', matrix: { a: 2, b: 0, c: 0, d: 1, e: -100, f: 0 } }, { stableId: 'gone', removed: true }],
      annotations: [{ index: 0, objectNumber: 7, subtype: 2, rect: [1, 2, 3, 4] }, { index: 1, objectNumber: 8, subtype: 9, rect: [1, 2, 3, 4] }],
    };
  };
  const built = {};
  await buildSourceEditCommands(spec, built, steps());
  assert.deepEqual([asked[0].stableId, asked[0].sourceText, asked[0].text, asked[0].pageIndex], ['s1', 'Alpha', 'Alpha Beta', 0]);
  assert.deepEqual(built.commands.map(command => [command.type, command.targetId]), [
    [CommandType.TEXT_REPLACE, 's1'], [CommandType.OBJECT_TRANSFORM, 'line'], [CommandType.OBJECT_DELETE, 'gone'],
    // The highlight (subtype 9) is the editor's own mark and comes with the UI transition.
    [CommandType.ANNOTATION_SET, 'annotation-object-7'],
  ]);
  // Only the place of the link: nothing of its target is written.
  assert.deepEqual(Object.keys(built.commands[3].payload).sort(), ['annotationObjectNumber', 'bounds', 'keepAppearance', 'pageIndex']);
  // One step back for all of it.
  assert.deepEqual(built.inverseCommands.map(command => command.type), [CommandType.DOCUMENT_RESTORE_SNAPSHOT]);
});

test('moving a line with something drawn beside it: the engine names what goes along, each with its way back', async () => {
  const previous = placed({ text: 'Alpha' });
  const line = { stableId: 'line', typeName: 'path', objectIndex: 4, matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    pageQuad: [{ x: 100, y: 699 }, { x: 120, y: 699 }, { x: 120, y: 699.6 }, { x: 100, y: 699.6 }] };
  const build = async objects => {
    const spec = input('text', {
      previous, nextEdit: { ...previous, x: 110, targetSourceX: 110, targetSourceY: 88, targetSourceW: 40, targetSourceH: 12 },
      currentObject: textObject(), options: { gestureKind: GestureKind.MOVE },
    });
    spec.sourceInspection = { objects: [textObject(), ...objects] };
    const asked = [];
    spec.runtime.engine.lineCompanions = async request => {
      asked.push(request);
      return { paths: [{ stableId: 'line', matrix: { a: 1, b: 0, c: 0, d: 1, e: 10, f: 0 } }], annotations: [
        { index: 0, objectNumber: 7, subtype: 2, before: [100, 698, 120, 710], rect: [110, 698, 130, 710] }] };
    };
    const built = {};
    await buildSourceEditCommands(spec, built, steps());
    return { built, asked };
  };
  const { built, asked } = await build([line]);
  assert.deepEqual(asked[0].motion, [1, 0, 0, 1, 10, 0]);
  assert.deepEqual(built.commands.map(command => command.targetId), ['s1', 'line', 'annotation-object-7']);
  assert.deepEqual(new Set(built.inverseCommands.map(command => command.targetId)), new Set(['s1', 'line', 'annotation-object-7']));
  assert.deepEqual(built.inverseCommands.find(command => command.targetId === 'line').payload.matrix, [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(built.inverseCommands.find(command => command.targetId === 'annotation-object-7').payload.bounds,
    { left: 100, bottom: 698, right: 120, top: 710 });
  // Nothing beside the line: a move costs no question.
  const far = { ...line, pageQuad: line.pageQuad.map(point => ({ x: point.x, y: point.y - 300 })) };
  assert.equal((await build([far])).asked.length, 0);
});

test('text frame: TEXT_BLOCK_REPLACE with its block', async () => {
  const previous = placed({ text: 'Alpha', textBlock: true });
  const result = await build('text', {
    previous, nextEdit: { ...previous, text: 'Alpha\nBeta', textBlock: true, fontSize: 12, textAlign: 'center' },
    currentObject: textObject({ textFrame: true, textBlock: true, block: { width: 40, height: 12, align: 'left' } }),
    options: { gestureKind: GestureKind.TEXT_COMMIT },
  });
  assert.deepEqual(result.types, [CommandType.TEXT_BLOCK_REPLACE]);
  assert.equal(result.commands[0].payload.block.align, 'center');
  assert.equal(result.commands[0].payload.text, 'Alpha\nBeta');
});

test('move: OBJECT_TRANSFORM by the moved distance, inverse back to the old matrix, synchronous', async () => {
  const previous = placed({ text: 'Alpha' });
  const result = await build('text', {
    previous, nextEdit: { ...previous, x: 150, sourceX: 150, targetSourceX: 150, targetSourceY: 88, targetSourceW: 40, targetSourceH: 12 },
    currentObject: textObject(), options: { gestureKind: GestureKind.MOVE },
  });
  assert.deepEqual(result.types, [CommandType.OBJECT_TRANSFORM]);
  assert.deepEqual(result.commands[0].payload.matrix, [1, 0, 0, 1, 150, 700]);
  assert.deepEqual(result.inverseCommands[0].payload.matrix, [1, 0, 0, 1, 100, 700]);
  assert.deepEqual(result.canonicalTextBaseline, { x: 150, y: 100 });
  assert.equal(result.synchronous, true);
});

test('resize and rotate of a path: one OBJECT_TRANSFORM each', async () => {
  const previous = placed();
  const resized = await build('object', {
    previous, nextEdit: { ...previous, resizeScale: 2, resizeAnchorPdf: { x: 100, y: 700 } },
    currentObject: pathObject(), options: { gestureKind: GestureKind.RESIZE },
  });
  assert.deepEqual(resized.types, [CommandType.OBJECT_TRANSFORM]);
  assert.deepEqual(resized.commands[0].payload.matrix.slice(0, 4), [2, 0, 0, 2]);
  const rotated = await build('object', {
    previous, nextEdit: { ...previous, pendingRotationDegrees: 90 },
    currentObject: pathObject(), options: { gestureKind: GestureKind.ROTATE },
  });
  assert.deepEqual(rotated.types, [CommandType.OBJECT_TRANSFORM]);
  assert.notDeepEqual(rotated.commands[0].payload.matrix.slice(0, 4), [1, 0, 0, 1]);
  assert.equal(rotated.synchronous, true);
});

test('text colour: OBJECT_SET_PROPERTIES, undone by the pre-edit document', async () => {
  const previous = placed({ text: 'Alpha', color: '#000000' });
  const result = await build('text', {
    previous, nextEdit: { ...previous, color: '#ff0000', colorOverride: true },
    currentObject: textObject({ fillColor: { r: 0, g: 0, b: 0 } }), options: { gestureKind: GestureKind.STYLE },
  });
  assert.deepEqual(result.types, [CommandType.OBJECT_SET_PROPERTIES]);
  assert.equal(result.commands[0].payload.fillColor, '#ff0000');
  assert.equal(result.commands[0].payload.preserveOpacityChannels, true);
  assert.deepEqual(result.inverseTypes, [CommandType.DOCUMENT_RESTORE_SNAPSHOT]);
});

test('path opacity: OBJECT_SET_PROPERTIES with both channels as the inverse', async () => {
  const previous = placed();
  const result = await build('object', {
    previous, nextEdit: { ...previous, opacity: 0.5 },
    currentObject: pathObject({ fillOpacity: 1, strokeOpacity: 0.8 }),
    options: { gestureKind: GestureKind.STYLE, gestureReason: 'native-object-opacity' },
  });
  assert.deepEqual(result.types, [CommandType.OBJECT_SET_PROPERTIES]);
  assert.equal(result.commands[0].payload.opacity, 0.5);
  assert.ok(result.inverseCommands[0].payload.opacityChannels, 'the inverse restores the channel pair');
  assert.equal(result.synchronous, true);
});

test('moving to another page: OBJECT_DELETE on the source page and OBJECT_INSERT on the target', async () => {
  const previous = placed();
  const result = await build('object', {
    previous, nextEdit: { ...previous, pageId: 'p2', x: 120, sourceX: 120, targetSourceX: 120, targetSourceY: 88, targetSourceW: 40, targetSourceH: 12 },
    currentObject: pathObject(), options: { gestureKind: GestureKind.MOVE }, page: PAGE_2,
  });
  assert.deepEqual(result.types, [CommandType.OBJECT_DELETE, CommandType.OBJECT_INSERT]);
  assert.equal(result.commands[0].payload.pageId, 'p1');
  assert.equal(result.commands[1].payload.pageId, 'p2');
  assert.deepEqual(result.inverseTypes, [CommandType.OBJECT_DELETE, CommandType.OBJECT_INSERT]);
});

test('Form-local text: every change is undone by one snapshot of the whole document', async () => {
  const previous = placed({ text: 'Alpha' });
  const result = await build('text', {
    previous, nextEdit: { ...previous, x: 150, sourceX: 150, targetSourceX: 150, targetSourceY: 88, targetSourceW: 40, targetSourceH: 12 },
    currentObject: textObject({ nested: true, formPath: [2] }), options: { gestureKind: GestureKind.MOVE },
  });
  assert.deepEqual(result.types, [CommandType.OBJECT_TRANSFORM]);
  assert.deepEqual(result.inverseTypes, [CommandType.DOCUMENT_RESTORE_SNAPSHOT]);
  assert.match(result.inverseCommands[0].commandId, /:inverse-nested-snapshot$/u);
  assert.equal(result.synchronous, false);
});

test('a gesture that changes nothing native is refused as "no native change"', async () => {
  const previous = placed({ text: 'Alpha' });
  const built = {};
  await assert.rejects(
    buildSourceEditCommands(input('text', {
      previous, nextEdit: { ...previous }, currentObject: textObject(), options: { gestureKind: GestureKind.STYLE },
    }), built, steps()),
    error => error.noNativeChange === true && error.code === 'transaction-rejected',
  );
  assert.equal(built.complete, undefined);
});

// Rahmenlage: a frame is placed by its axis-aligned hull. Typing in a line turned 93° (a frame since Bold) sent the
// edit's unturned size (82 × 12 pt) as the target while its hull is 22 × 117 pt: the frame jumped ~105 pt up.
test('typing in a turned frame keeps its committed hull as the target; an upright frame keeps only its top and height', () => {
  const hull = { sourceX: 285.5, sourceY: 268.2, sourceW: 21.6, sourceH: 117.4 };
  const nextEdit = { text: 'Stand: 1. xy 2026', x: 285.5, y: 268.2, w: 82.3, h: 12,
    targetSourceX: 285.5, targetSourceY: 268.2, targetSourceW: 82.3, targetSourceH: 12 };
  const turn = Math.PI * 93 / 180;
  const turned = { textFrame: true, matrix: { a: Math.cos(turn), b: -Math.sin(turn), c: Math.sin(turn), d: Math.cos(turn), e: 291.6, f: 573 } };
  const typed = currentObject => textCommandForEdit({ nextEdit, previous: {}, currentObject, beforeLocator: hull,
    previousText: 'Stand: 1. November 2026', nextText: nextEdit.text, keepFrameRect: true }).textPayload;
  const target = payload => [payload.targetSourceX, payload.targetSourceY, payload.targetSourceW, payload.targetSourceH];
  assert.deepEqual(target(typed(turned)), [285.5, 268.2, 21.6, 117.4]);
  const upright = { textFrame: true, matrix: { a: 1, b: 0, c: 0, d: 1, e: 285.5, f: 520 } };
  assert.deepEqual(target(typed(upright)), [285.5, 268.2, 82.3, 117.4]);
  // Without keepFrameRect (a resize, a move) the edit's rectangle goes out as before.
  assert.deepEqual(target(textCommandForEdit({ nextEdit, previous: {}, currentObject: turned, beforeLocator: hull,
    previousText: 'x', nextText: nextEdit.text }).textPayload), [285.5, 268.2, 82.3, 12]);
});

test('a stroke width the edit only carries along is no change of colour; another one is', async () => {
  const previous = placed({ text: 'Alpha', color: '#000000' });
  const types = async (before, width, object) => (await build('text', { previous: { ...previous, ...before },
    nextEdit: { ...previous, ...before, text: 'Alpha b', currentText: 'Alpha b', strokeWidth: width }, currentObject: textObject(object) })).types;
  assert.deepEqual(await types({}, 1, { strokeWidth: 1 }), [CommandType.TEXT_REPLACE]);
  assert.deepEqual(await types({ strokeWidth: 1 }, 1), [CommandType.TEXT_REPLACE]);
  assert.deepEqual(await types({}, 2, { strokeWidth: 1 }), [CommandType.TEXT_REPLACE, CommandType.OBJECT_SET_PROPERTIES]);
});

// The answer to "Choose a font" sent a line typed below with Enter as one line: the break was a "ÿ" in it (2026-12-24, 12 of 179).
test('a text with a line break is written as a frame, whatever way it came; a frame stays what it is', () => {
  const nextEdit = { text: 'Alpha\nBeta', fontSize: 12, fontOverride: true, inlineSize: 40, blockSize: 12, lineSpacing: 1.4 };
  const send = (edit, currentObject) => textCommandForEdit({ nextEdit: edit, previous: {}, currentObject, beforeLocator: { sourceX: 100, sourceY: 88, sourceW: 40, sourceH: 12 },
    previousText: 'Alpha', nextText: edit.text });
  const line = send(nextEdit, textObject());
  assert.equal(line.textCommandType, CommandType.TEXT_BLOCK_REPLACE);
  assert.deepEqual([line.textPayload.textBlock, line.textPayload.block.lineHeight, line.textPayload.block.width], [true, 1.4, 40]);
  assert.equal(send({ ...nextEdit, text: 'Alpha Beta' }, textObject()).textCommandType, CommandType.TEXT_REPLACE);
  assert.equal(send(nextEdit, textObject({ textFrame: true })).textCommandType, CommandType.TEXT_REPLACE);
});

// acme_invoice-42_ZUGFeRD.pdf: its spaces read "\t\r  ". Another font put "IBAN:", "DE34", "5019" … each on a line of its own.
test('the breaks a line of the file reads as are its spaces, for a new font and for typed text; a break typed since stays one', () => {
  const lineText = 'IBAN:\t\r  DE34\t\r  5019';
  const send = text => textCommandForEdit({ nextEdit: { text, fontSize: 12, fontOverride: true, inlineSize: 40, blockSize: 12 }, previous: {}, currentObject: textObject({ text: lineText }),
    beforeLocator: { sourceX: 100, sourceY: 88, sourceW: 40, sourceH: 12 }, previousText: lineText, nextText: text });
  for (const text of [lineText, lineText.replace(/\r/gu, '\n'), 'IBAN: DE34 5019']) {
    const { textCommandType, textPayload } = send(text);
    assert.deepEqual([textCommandType, textPayload.text, textPayload.sourceText], [CommandType.TEXT_REPLACE, 'IBAN: DE34 5019', lineText]);
  }
  assert.deepEqual([send('IBAN:\t\n  DE34\n5019')].map(each => [each.textCommandType, each.textPayload.text]), [[CommandType.TEXT_BLOCK_REPLACE, 'IBAN: DE34\n5019']]);
});


// moved-text-leaves-link-behind: the link areas on a moved line go along in the same transaction and Undo step.
async function buildMoveWithLinks({ links, doc }) {
  const previous = placed({ text: 'Alpha' });
  const spec = {
    previous, nextEdit: { ...previous, x: 150, sourceX: 150, targetSourceX: 150, targetSourceY: 88, targetSourceW: 40, targetSourceH: 12 },
    currentObject: textObject(), options: { gestureKind: GestureKind.MOVE },
  };
  const reads = [];
  const built = {};
  const prepared = input('text', spec);
  prepared.runtime = { ...prepared.runtime, engine: { readAnnotations: async request => {
    reads.push(request);
    return { pages: [{ pageIndex: 0, annotations: links }] };
  } } };
  if (doc) prepared.doc = doc;
  const promise = buildSourceEditCommands(prepared, built, steps());
  const synchronous = built.complete === true;
  await promise;
  return { ...built, synchronous, reads, types: built.commands.map(command => command.type) };
}

test('move: the link area on the line goes along, the link of another line stays, Undo shifts it back', async () => {
  // The line's box in PDF space: 100–140 × 700–712.
  const result = await buildMoveWithLinks({ links: [
    { index: 0, subtype: 2, objectNumber: 9, rect: [98, 697, 145, 715] },
    { index: 1, subtype: 2, objectNumber: 10, rect: [98, 600, 145, 615] },
  ] });
  assert.deepEqual(result.types, [CommandType.OBJECT_TRANSFORM, CommandType.ANNOTATION_SET]);
  assert.deepEqual(result.reads, [{ pageIndexes: [0], subtypes: [2] }]);
  assert.equal(result.commands[1].targetId, 'annotation-object-9');
  assert.deepEqual(result.commands[1].payload, { pageIndex: 0, annotationObjectNumber: 9, translate: { dx: 50, dy: 0 } });
  assert.deepEqual(result.inverseCommands.map(command => command.type), [CommandType.ANNOTATION_SET, CommandType.OBJECT_TRANSFORM]);
  assert.deepEqual(result.inverseCommands[0].payload.translate, { dx: -50, dy: -0 });
  assert.deepEqual(result.inverseCommands[1].payload.matrix, [1, 0, 0, 1, 100, 700]);
});

test('move on a page known to have no links: no engine read, built synchronously', async () => {
  const { rememberSourcePageLinkCount } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/text-link-companions.js');
  const doc = { id: 'doc', pages: [PAGE, PAGE_2], sources: [{ id: 'source', pdf: {} }] };
  rememberSourcePageLinkCount(doc, PAGE, 0);
  const result = await buildMoveWithLinks({ links: [{ index: 0, subtype: 2, objectNumber: 9, rect: [98, 697, 145, 715] }], doc });
  assert.deepEqual(result.types, [CommandType.OBJECT_TRANSFORM]);
  assert.deepEqual(result.reads, []);
  assert.equal(result.synchronous, true);
});

test('the marked characters are found on the text that is written, not on the one with the breaks of the file in it', () => {
  const written = 'IBAN: DE34 5019';
  assert.deepEqual(characterStyleOnText({ start: 10, end: 14, text: 'DE34', fontWeight: '700' }, written), { fontWeight: '700', start: 6, end: 10 });
  assert.deepEqual(characterStyleOnText({ start: 6, end: 10, text: 'DE34', fontWeight: '700' }, written), { fontWeight: '700', start: 6, end: 10 });
});
