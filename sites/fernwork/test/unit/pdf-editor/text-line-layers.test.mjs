// U1c part 1: one line is one object everywhere. Layers/Properties take their text entries from the same PDFium line
// list as the page (packages/pdf-editor/src/pdf-editor/model/text-line-layers.js), behind `textSource=pdfium`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  sceneTextLineFields,
  textLineLayerItem,
  textLineLayers,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-line-layers.js';
import { textItemsFromInspection } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-items-from-inspection.js';

const PAGE = { id: 'page-a', rotation: 0, width: 595, height: 842 };
const BOX = { left: 0, bottom: 0, right: 595, top: 842 };
const FONT = { name: 'ABCDEF+LiberationSans', family: 'Liberation Sans', bold: false, italic: false, serif: false };

function textLine(stableId, text, { left = 505, bottom = 36, width = 24, size = 8, members = null, font = FONT, status = 'bound' } = {}) {
  return {
    kind: 'text', stableId, bindingStatus: status, carrierObjectId: `p0:${stableId}`,
    members: members || [{ stableId, locator: { objectId: `p0:${stableId}`, objectIndex: 4 } }],
    text, pageQuad: [{ x: left, y: bottom }, { x: left + width, y: bottom }, { x: left + width, y: bottom + size },
      { x: left, y: bottom + size }],
    pageBounds: { left, bottom, right: left + width, top: bottom + size },
    baseline: { x: left, y: bottom + 1 }, angle: 0, fontSize: size, ...(font ? { font } : {}), renderMode: 0,
  };
}
const textObject = (stableId, text, fill = { r: 122, g: 127, b: 135, a: 255 }, extra = {}) => ({
  stableId, objectId: `p0:${stableId}`, objectIndex: 4, typeName: 'text', text, fillColor: fill, fontSize: 8, ...extra,
});
const itemHelpers = {
  closestFontKey: () => 'helvetica', fontTraits: () => ({ fontWeight: '400', fontStyle: 'normal' }),
  fontFamilyForKey: key => key, pdfiumColorToHex: c => `#${[c.r, c.g, c.b].map(v => v.toString(16).padStart(2, '0')).join('')}`,
};
const layerHelpers = {
  sourceIdFor: item => `${PAGE.id}:txt:${item.id}`,
  layerKey: sourceId => `text:${sourceId}`,
  targetFields: (object, edit) => ({
    objectId: object.objectId, objectIndex: object.objectIndex, stableId: object.stableId,
    liveStableId: edit?.liveStableId || object.stableId, fontSize: object.fontSize,
    logicalObjectCount: Number(object.logicalObjectCount || 1), nativeLayerTarget: true, textFrame: object.textFrame === true,
  }),
};

function pageItems(lines, objects, textEdits = {}) {
  return textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects }, { textEdits, helpers: itemHelpers });
}

test('a line of two PDF objects ("Seite" + "1") is one layer, keyed like the page item, with the line\'s text and box', () => {
  const objects = [textObject('s-seite', 'Seite '), textObject('s-one', '1')];
  const lines = [textLine('s-seite', 'Seite 1', {
    members: [{ stableId: 's-seite', locator: { objectIndex: 4 } }, { stableId: 's-one', locator: { objectIndex: 5 } }],
  })];
  const items = pageItems(lines, objects);
  const layers = textLineLayers({ page: PAGE, items, nativeObjects: objects, helpers: layerHelpers });
  assert.equal(layers.length, 1);
  const [layer] = layers;
  assert.equal(layer.key, `text:${PAGE.id}:txt:${items[0].id}`);
  assert.equal(layer.key, 'text:page-a:txt:native:s-seite');
  assert.equal(layer.label, 'Text: Seite 1');
  assert.equal(layer.item.text, 'Seite 1');
  assert.equal(layer.item.sourceId, 'page-a:txt:native:s-seite');
  assert.equal(layer.item.logicalObjectCount, 2);
  assert.deepEqual(layer.item.textLineMemberStableIds, ['s-seite', 's-one']);
  assert.equal(layer.item.nativeLayerTarget, true);
  // The line's box, not the carrier's part of it.
  assert.equal(layer.item.x, items[0].x);
  assert.equal(layer.item.w, items[0].w);
  // Colour from the carrier's PDFium fill, as on the page.
  assert.equal(layer.item.color, '#7a7f87');
});

test('a key the list gives twice is listed once', () => {
  const objects = [textObject('a', 'Erledigt')];
  const items = pageItems([textLine('a', 'Erledigt')], objects);
  const layers = textLineLayers({ page: PAGE, items: [...items, { ...items[0] }], nativeObjects: objects, helpers: layerHelpers });
  assert.equal(layers.length, 1);
});

test('two lines with the same text stay two layers with their own keys', () => {
  const objects = [textObject('a', 'Erledigt'), textObject('b', 'Erledigt')];
  const items = pageItems([textLine('a', 'Erledigt', { bottom: 500 }), textLine('b', 'Erledigt', { bottom: 480 })], objects);
  const layers = textLineLayers({ page: PAGE, items, nativeObjects: objects, helpers: layerHelpers });
  assert.deepEqual(layers.map(layer => layer.key), ['text:page-a:txt:native:a', 'text:page-a:txt:native:b']);
  assert.deepEqual(layers.map(layer => layer.item.stableId), ['a', 'b']);
});

test('the edit and the live object: the edit\'s place, the object\'s live fields', () => {
  const objects = [textObject('a', 'Teilnehmer', { r: 31, g: 95, b: 191, a: 255 }, { fontSize: 13 })];
  const items = pageItems([textLine('a', 'Teilnehmer')], objects);
  const sourceId = 'page-a:txt:native:a';
  const textEdits = { [sourceId]: { pageId: 'page-a', liveStableId: 'a', x: 99, sourceX: 120, underline: true } };
  const [layer] = textLineLayers({ page: PAGE, items, textEdits, nativeObjects: objects, helpers: layerHelpers });
  assert.equal(layer.item.x, 99);
  assert.equal(layer.item.sourceX, 120);
  assert.equal(layer.item.underline, true);
  assert.equal(layer.item.fontSize, 13);
  assert.equal(layer.item.color, '#1f5fbf');
});

test('a committed edit that names the new object finds it (the line was rewritten under its key)', () => {
  const objects = [textObject('new-id', 'Teilnehmer')];
  const item = { id: 'native:old-id', text: 'Teilnehmer', str: 'Teilnehmer', stableId: 'old-id', liveStableId: 'old-id', x: 1, y: 2, w: 3, h: 4 };
  const textEdits = { 'page-a:txt:native:old-id': { pageId: 'page-a', liveStableId: 'new-id' } };
  const [layer] = textLineLayers({ page: PAGE, items: [item], textEdits, nativeObjects: objects, helpers: layerHelpers });
  assert.equal(layer.item.stableId, 'new-id');
  assert.equal(layer.item.liveStableId, 'new-id');
  assert.equal(layer.key, 'text:page-a:txt:native:old-id');
});

test('a locked line has no live target; a line whose object is gone neither', () => {
  const objects = [textObject('a', 'Twin')];
  const locked = pageItems([textLine('a', 'Twin', { status: 'ambiguous' })], objects);
  const [lockedLayer] = textLineLayers({ page: PAGE, items: locked, nativeObjects: objects, helpers: layerHelpers });
  assert.equal(lockedLayer.item.nativeLayerTarget, false);
  assert.equal(lockedLayer.item.identityLocked, true);
  const gone = pageItems([textLine('b', 'Gone')], [textObject('b', 'Gone')]);
  const [goneLayer] = textLineLayers({ page: PAGE, items: gone, nativeObjects: [], helpers: layerHelpers });
  assert.equal(goneLayer.item.nativeLayerTarget, false);
});

test('a frame shows its edited text; a plain line its original text projection', () => {
  const frame = { id: 'native:f', text: 'Old', str: 'Old', stableId: 'f', textFrame: true, x: 0, y: 0, w: 1, h: 1 };
  const objects = [textObject('f', 'Old', null, { textFrame: true })];
  const textEdits = { 'page-a:txt:native:f': { pageId: 'page-a', text: 'New text' } };
  const [layer] = textLineLayers({ page: PAGE, items: [frame], textEdits, nativeObjects: objects, helpers: layerHelpers });
  assert.equal(layer.item.text, 'New text');
  const line = { id: 'native:l', text: 'Line', str: 'Line', stableId: 'l', x: 0, y: 0, w: 1, h: 1 };
  const [plain] = textLineLayers({
    page: PAGE, items: [line], nativeObjects: [textObject('l', 'Line')],
    helpers: { ...layerHelpers, originalText: () => 'Projected' },
  });
  assert.equal(plain.item.text, 'Projected');
  assert.equal(plain.label, 'Text: Projected');
});

test('textLineLayerItem keeps the line\'s members over an older carrier group', () => {
  const item = textLineLayerItem({
    item: { id: 'native:a', text: 'Seite 1', logicalObjectCount: 2, textLineMemberStableIds: ['a', 'b'], x: 5, y: 6, w: 7, h: 8 },
    edit: { textLineMemberStableIds: ['stale'] }, pageId: 'page-a', sourceId: 'page-a:txt:native:a',
    target: { logicalObjectCount: 1, nativeLayerTarget: true },
  });
  assert.deepEqual(item.textLineMemberStableIds, ['a', 'b']);
  assert.equal(item.logicalObjectCount, 2);
});

test('sceneTextLineFields: the same array; a batch keeps the last list; a whole inspection without one clears it', () => {
  const lines = [textLine('a', 'A')];
  const whole = sceneTextLineFields({ textLines: lines, pageBox: BOX });
  assert.equal(whole.textLines, lines);
  assert.deepEqual(whole.textLinePageBox, BOX);
  const current = { textLines: lines, textLinePageBox: BOX };
  assert.equal(sceneTextLineFields({ inspectionBatch: { complete: false } }, current).textLines, lines);
  assert.equal(sceneTextLineFields({ hitInspection: true, textLines: [] }, current).textLines, lines);
  assert.equal(sceneTextLineFields({ objects: [] }, current).textLines, null);
  assert.deepEqual(sceneTextLineFields(null, {}), {});
});

test('a line without PDFium font data gets no invented face (no fontKey, weight or style)', () => {
  const [item] = pageItems([textLine('a', 'Unknown face', { font: null })], [textObject('a', 'Unknown face')]);
  assert.equal('fontKey' in item, false);
  assert.equal('fontWeight' in item, false);
  assert.equal('fontStyle' in item, false);
  const [known] = pageItems([textLine('b', 'Known face')], [textObject('b', 'Known face')]);
  assert.equal(known.fontKey, 'helvetica');
  assert.equal(known.fontWeight, '400');
});
