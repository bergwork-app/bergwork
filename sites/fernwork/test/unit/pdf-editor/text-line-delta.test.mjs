// Umbau U5e S3: the line list keeps its unchanged line objects from one worker answer to the next
// (session-orchestrator.js textLinesWithPreservedIdentity); the text items and text layers are kept per line object
// and item (`itemCache`, `layerCache`). Over random sequences of changed, moved, inserted and deleted lines, a member
// that leaves its line, excluded ids, frame lines, edits and carriers: the cached build equals a whole build, and an
// unchanged line keeps its item and layer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  textItemsFromInspection, textLinesAfterObjectChange,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-items-from-inspection.js';
import { textLineLayers } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-line-layers.js';
import { textLinesWithPreservedIdentity } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';

const PAGE = { id: 'page-a', rotation: 0, width: 600, height: 800 };
const BOX = { left: 0, bottom: 0, right: 600, top: 800 };
const helpers = {
  closestFontKey: style => (style.bold ? 'helveticaBold' : 'helvetica'),
  fontTraits: style => ({ fontWeight: style.bold ? '700' : '400', fontStyle: 'normal' }),
  fontFamilyForKey: key => `family:${key}`,
  pdfiumColorToHex: color => `#${[color.r, color.g, color.b].map(v => v.toString(16).padStart(2, '0')).join('')}`,
  displayRectForSourceRect: rect => ({ ...rect }),
};

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

let serial = 0;
function makeLine(random, stableId = `s${serial += 1}`) {
  const left = Math.round(random() * 500);
  const bottom = Math.round(random() * 700);
  const size = 8 + Math.round(random() * 6);
  const memberCount = random() < 0.2 ? 2 : 1;
  const members = Array.from({ length: memberCount }, (_, index) => ({
    stableId: index === 0 ? stableId : `${stableId}-m${index}`,
    locator: { objectId: `p0:o${serial += 1}`, objectIndex: serial },
  }));
  return {
    kind: random() < 0.05 ? 'frame' : 'text',
    stableId,
    carrierObjectId: members[0].locator.objectId,
    bindingStatus: random() < 0.1 ? 'ambiguous' : 'bound',
    members,
    text: ['Weg', 'dense plan A', 'B 245', '  ', 'Feld 3'][Math.floor(random() * 5)],
    pageQuad: [{ x: left, y: bottom }, { x: left + 40, y: bottom }, { x: left + 40, y: bottom + size }, { x: left, y: bottom + size }],
    pageBounds: { left, bottom, right: left + 40, top: bottom + size },
    baseline: { x: left, y: bottom + 2 },
    angle: 0,
    fontSize: size,
    font: { name: 'F', family: 'F', bold: random() < 0.3, italic: false, serif: false },
    renderMode: 0,
  };
}

const textObject = (line, fill) => ({
  stableId: line.stableId, objectId: line.carrierObjectId, objectIndex: 1, typeName: 'text', text: line.text, fillColor: fill,
});

// The worker's next answer: a structured clone (every line a new object) with some lines changed.
function nextAnswer(random, lines) {
  const next = structuredClone(lines);
  const count = 1 + Math.floor(random() * 3);
  for (let step = 0; step < count; step += 1) {
    const roll = random();
    const index = Math.floor(random() * next.length);
    if (roll < 0.35 && next.length) {
      next[index] = { ...next[index], text: `${next[index].text} N` };
    } else if (roll < 0.55 && next.length) {
      const line = next[index];
      next[index] = { ...line, pageQuad: line.pageQuad.map(point => ({ x: point.x + 5, y: point.y })),
        pageBounds: { ...line.pageBounds, left: line.pageBounds.left + 5, right: line.pageBounds.right + 5 },
        baseline: { ...line.baseline, x: line.baseline.x + 5 } };
    } else if (roll < 0.7) {
      next.splice(index, 0, makeLine(random));
    } else if (roll < 0.85 && next.length > 1) {
      next.splice(index, 1);
    } else if (next.length > 1) {
      const [moved] = next.splice(index, 1);
      next.splice(Math.floor(random() * next.length), 0, moved);
    }
  }
  return next;
}

const layerHelpers = (allowedIds) => ({
  sourceIdFor: item => `${PAGE.id}:txt:${item.id}`,
  layerKey: sourceId => `text:${sourceId}`,
  targetAllowed: object => !allowedIds.has(object.stableId),
  targetFields: (object, edit) => ({ objectId: object.objectId, stableId: object.stableId,
    liveStableId: edit?.liveStableId || object.stableId, nativeLayerTarget: true, fill: object.fillColor }),
  originalText: (item, edit) => edit?.text || item.text,
});

test('S3: cached text items and layers equal a whole build over random worker answers, edits and carriers', () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const random = seeded(seed);
    const itemCache = new WeakMap();
    const layerCache = new WeakMap();
    let lines = Array.from({ length: 40 }, () => makeLine(random));
    let fills = new Map(lines.map(line => [line.stableId, { r: 1, g: 2, b: 3, a: 255 }]));
    let textEdits = {};
    let previousItems = null;
    let previousLayers = null;
    for (let step = 0; step < 12; step += 1) {
      const answer = step === 0 ? lines : nextAnswer(random, lines);
      const preserved = step === 0 ? answer : textLinesWithPreservedIdentity(lines, answer);
      assert.deepEqual(preserved, answer, `seed ${seed} step ${step}: same content`);
      // A preserved line object is equal to the answer's line at its place; a changed one is the answer's.
      for (let index = 0; index < preserved.length; index += 1) {
        if (preserved[index] !== answer[index]) assert.ok(lines.includes(preserved[index]));
      }
      lines = preserved;
      if (random() < 0.3 && lines.length) {
        fills = new Map(fills);
        fills.set(lines[Math.floor(random() * lines.length)].stableId, { r: 9, g: 9, b: 9, a: 255 });
      }
      if (random() < 0.4 && lines.length) {
        const line = lines[Math.floor(random() * lines.length)];
        textEdits = { ...textEdits, [`${PAGE.id}:txt:native:${line.stableId}`]: { text: `edit ${step}`, liveStableId: line.stableId } };
      }
      const excluded = new Set(random() < 0.3 && lines.length ? [lines[Math.floor(random() * lines.length)].stableId] : []);
      const disallowed = new Set(random() < 0.3 && lines.length ? [lines[Math.floor(random() * lines.length)].stableId] : []);
      const objects = lines.map(line => {
        const fill = fills.get(line.stableId) || { r: 0, g: 0, b: 0, a: 255 };
        return textObject(line, fill);
      });
      // Carrier objects keep their identity while their fill is unchanged (as the worker delta does).
      const objectCache = (test.objectCache ||= new Map());
      const stableObjects = objects.map(object => {
        const key = `${seed}:${object.stableId}`;
        const old = objectCache.get(key);
        if (old && old.fillColor === object.fillColor && old.text === object.text && old.objectId === object.objectId) return old;
        objectCache.set(key, object);
        return object;
      });
      const inspection = { textLines: lines, pageBox: BOX, objects: stableObjects };
      const cachedItems = textItemsFromInspection(PAGE, inspection, { excludedStableIds: excluded, helpers, itemCache });
      const wholeItems = textItemsFromInspection(PAGE, inspection, { excludedStableIds: excluded, helpers });
      assert.deepEqual(cachedItems, wholeItems, `seed ${seed} step ${step}: items`);
      const cachedLayers = textLineLayers({ page: PAGE, items: cachedItems, textEdits, nativeObjects: stableObjects,
        helpers: layerHelpers(disallowed), layerCache });
      const wholeLayers = textLineLayers({ page: PAGE, items: wholeItems, textEdits, nativeObjects: stableObjects,
        helpers: layerHelpers(disallowed) });
      assert.deepEqual(cachedLayers, wholeLayers, `seed ${seed} step ${step}: layers`);
      // An unchanged line keeps its item and (with the same edit, carrier and permission) its layer.
      if (previousItems) {
        const before = new Map(previousItems.map(item => [item.id, item]));
        const kept = cachedItems.filter(item => before.get(item.id) === item).length;
        assert.ok(kept >= cachedItems.length - 12, `seed ${seed} step ${step}: most items kept (${kept}/${cachedItems.length})`);
        const layerBefore = new Set(previousLayers);
        assert.ok(cachedLayers.some(layer => layerBefore.has(layer)), 'layers kept');
      }
      previousItems = cachedItems;
      previousLayers = cachedLayers;
    }
  }
});

test('S3: a line list equal to the previous answer is that list; changed lines are the new objects', () => {
  const random = seeded(7);
  const lines = Array.from({ length: 5 }, () => makeLine(random));
  assert.equal(textLinesWithPreservedIdentity(lines, structuredClone(lines)), lines);
  const changed = structuredClone(lines);
  changed[2] = { ...changed[2], text: 'other' };
  const preserved = textLinesWithPreservedIdentity(lines, changed);
  assert.notEqual(preserved, lines);
  assert.equal(preserved[0], lines[0]);
  assert.equal(preserved[2], changed[2]);
  // Reordered: matched by stable id.
  const reordered = structuredClone([lines[1], lines[0], ...lines.slice(2)]);
  const matched = textLinesWithPreservedIdentity(lines, reordered);
  assert.equal(matched[0], lines[1]);
  assert.equal(matched[1], lines[0]);
  // No previous list: the answer as it is.
  assert.equal(textLinesWithPreservedIdentity(null, changed), changed);
});

test('S3: a local line patch (textLinesAfterObjectChange) keeps every other item and layer', () => {
  const random = seeded(11);
  const lines = Array.from({ length: 10 }, () => makeLine(random)).map(line => ({ ...line, kind: 'text', bindingStatus: 'bound' }));
  const objects = lines.map(line => textObject(line, { r: 0, g: 0, b: 0, a: 255 }));
  const itemCache = new WeakMap();
  const layerCache = new WeakMap();
  const first = textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects }, { helpers, itemCache });
  const firstLayers = textLineLayers({ page: PAGE, items: first, nativeObjects: objects, helpers: layerHelpers(new Set()), layerCache });
  const target = lines[3];
  const before = { stableId: target.stableId, pageMatrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } };
  const after = { ...before, pageMatrix: { ...before.pageMatrix, e: 10 } };
  const patched = textLinesAfterObjectChange(lines, target.stableId, before, after);
  const second = textItemsFromInspection(PAGE, { textLines: patched, pageBox: BOX, objects }, { helpers, itemCache });
  const secondLayers = textLineLayers({ page: PAGE, items: second, nativeObjects: objects, helpers: layerHelpers(new Set()), layerCache });
  const index = first.findIndex(item => item.stableId === target.stableId);
  second.forEach((item, at) => (at === index ? assert.notEqual(item, first[at]) : assert.equal(item, first[at])));
  secondLayers.forEach((layer, at) => (at === index ? assert.notEqual(layer, firstLayers[at]) : assert.equal(layer, firstLayers[at])));
});

test('S3: a deleted member leaves its line; the other lines keep their items and layers', () => {
  const random = seeded(23);
  const lines = Array.from({ length: 6 }, () => makeLine(random)).map(line => ({ ...line, kind: 'text', bindingStatus: 'bound' }));
  // Line 2 has two members; its second member is deleted.
  const member = { stableId: `${lines[2].stableId}-m1`, locator: { objectId: 'p0:o999', objectIndex: 999 } };
  lines[2] = { ...lines[2], members: [lines[2].members[0], member] };
  const objects = lines.map(line => textObject(line, { r: 0, g: 0, b: 0, a: 255 }));
  const itemCache = new WeakMap();
  const layerCache = new WeakMap();
  const first = textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects }, { helpers, itemCache });
  const firstLayers = textLineLayers({ page: PAGE, items: first, nativeObjects: objects, helpers: layerHelpers(new Set()), layerCache });
  const patched = textLinesAfterObjectChange(lines, member.stableId, { stableId: member.stableId }, null);
  assert.equal(patched[2].members.length, 1);
  const second = textItemsFromInspection(PAGE, { textLines: patched, pageBox: BOX, objects }, { helpers, itemCache });
  const secondLayers = textLineLayers({ page: PAGE, items: second, nativeObjects: objects, helpers: layerHelpers(new Set()), layerCache });
  assert.deepEqual(second, textItemsFromInspection(PAGE, { textLines: patched, pageBox: BOX, objects }, { helpers }));
  second.forEach((item, at) => (at === 2 ? assert.notEqual(item, first[at]) : assert.equal(item, first[at])));
  secondLayers.forEach((layer, at) => (at === 2 ? assert.notEqual(layer, firstLayers[at]) : assert.equal(layer, firstLayers[at])));
  // Its only member deleted, a line goes; the other items stay the same objects.
  const single = patched.findIndex((line, at) => at !== 2 && line.members.length === 1 && line.text.trim());
  const gone = textLinesAfterObjectChange(patched, patched[single].stableId, { stableId: patched[single].stableId }, null);
  assert.equal(gone.length, patched.length - 1);
  const third = textItemsFromInspection(PAGE, { textLines: gone, pageBox: BOX, objects }, { helpers, itemCache });
  assert.deepEqual(third, textItemsFromInspection(PAGE, { textLines: gone, pageBox: BOX, objects }, { helpers }));
  assert.ok(!third.some(item => item.stableId === patched[single].stableId));
  third.forEach(item => assert.ok(second.includes(item)));
});

test('S3: two callers with different carrier objects of the same fill share the items (worker descriptions, scene objects)', () => {
  const random = seeded(31);
  const lines = Array.from({ length: 8 }, () => makeLine(random)).map(line => ({ ...line, kind: 'text', bindingStatus: 'bound' }));
  const fill = { r: 10, g: 20, b: 30, a: 255 };
  const workerObjects = lines.map(line => textObject(line, fill));
  const sceneObjects = lines.map(line => ({ ...textObject(line, { ...fill }), scene: true }));
  const itemCache = new WeakMap();
  const fromWorker = textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects: workerObjects }, { helpers, itemCache });
  const fromScene = textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects: sceneObjects }, { helpers, itemCache });
  fromScene.forEach((item, at) => assert.equal(item, fromWorker[at]));
  // Another fill is another item, equal to a whole build.
  const recoloured = sceneObjects.map((object, at) => (at === 1 ? { ...object, fillColor: { r: 200, g: 0, b: 0, a: 255 } } : object));
  const after = textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects: recoloured }, { helpers, itemCache });
  assert.deepEqual(after, textItemsFromInspection(PAGE, { textLines: lines, pageBox: BOX, objects: recoloured }, { helpers }));
  const changedAt = after.findIndex(item => item.stableId === lines[1].stableId);
  after.forEach((item, at) => (at === changedAt ? assert.notEqual(item, fromWorker[at]) : assert.equal(item, fromWorker[at])));
});

// A line of three pieces changed twice: the first change wrote it as one object, the next one named the pieces that were gone and was
// refused ("the page changed", Word files, random runs of 2026-12-25).
test('a line written anew is made of what the commit left, and its twin stays', async () => {
  const { inspectionAfterCommittedEffects, inspectionAfterCommittedEffectsForIds } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js');
  const member = id => ({ stableId: id, locator: { objectId: `p0:${id}` } });
  const lineOf = (id, y) => ({ kind: 'text', stableId: id, members: [member(id), member(`${id}2`), member(`${id}3`)], text: 'folgt der letzten', pageQuad: [], pageBounds: {}, baseline: { x: 0, y } });
  const matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const object = id => ({ stableId: id, typeName: 'text', text: 'folgt der letzten', matrix, objectIndex: 0 });
  const inspection = { pageId: 'p', objects: [object('a'), object('b')], textLines: [lineOf('a', 1), lineOf('b', 2)] };
  const effect = (extra, group) => ({ stableId: 'a', action: 'text.replace', afterMatrix: matrix, ...extra,
    afterBinding: { pageId: 'p', page: {}, descriptor: { ...object('a'), text: 'folgt der letzten neu', ...(group ? { logicalTextGroup: { members: group } } : {}) } } });
  const ids = result => result.textLines.map(line => line.members.map(each => each.stableId));
  for (const apply of [effects => inspectionAfterCommittedEffects(inspection, 'a', effects), effects => inspectionAfterCommittedEffectsForIds(inspection, ['a'], effects)]) {
    const one = apply([effect({ structuralReplacement: true })]);
    assert.deepEqual(ids(one), [['a'], ['b', 'b2', 'b3']]);
    assert.equal(one.textLines[0].text, 'folgt der letzten neu');
    assert.equal(one.textLines[1], inspection.textLines[1]);
    assert.deepEqual(ids(apply([effect({ structuralReplacement: true }, [member('a'), member('n')])]))[0], ['a', 'n']);
    // Pieces whose ids the commit does not say, and a change that rewrote nothing: the page's inspection tells.
    assert.deepEqual(ids(apply([effect({ structuralReplacement: true }, [member('a'), { locator: {} }])]))[0], ['a', 'a2', 'a3']);
    assert.deepEqual(ids(apply([effect({})]))[0], ['a', 'a2', 'a3']);
  }
});

test('a line of several pieces takes the new size, box and place with it when its pieces are scaled', async () => {
  // The list kept the old size: the next move of the smaller line sent it along, and the line was large again.
  const { inspectionAfterCommittedEffects } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js');
  const quad = right => [{ x: 72, y: 690 }, { x: right, y: 690 }, { x: right, y: 702 }, { x: 72, y: 702 }];
  const line = { kind: 'text', stableId: 'a', members: [{ stableId: 'a' }, { stableId: 'b' }], text: 'folgt der 240 Ausgabe', fontSize: 18,
    pageQuad: quad(315), pageBounds: { left: 72, right: 315, bottom: 690, top: 702 }, baseline: { x: 72, y: 690 } };
  const matrix = scale => ({ a: scale, b: 0, c: 0, d: scale, e: 72, f: 690 });
  const object = { stableId: 'a', typeName: 'text', text: line.text, matrix: matrix(1), fontSize: 18, logicalObjectCount: 2, objectIndex: 0 };
  const result = logicalObjectCount => inspectionAfterCommittedEffects({ pageId: 'p', objects: [object], textLines: [line] }, 'a', [{ stableId: 'a',
    action: 'text.replace', afterMatrix: matrix(0.5), afterBinding: { pageId: 'p', page: {}, descriptor: { ...object, matrix: matrix(0.5), fontSize: 9,
      logicalObjectCount, pageQuad: quad(193), pageBounds: { left: 72, right: 193, bottom: 690, top: 696 } } } }]).textLines[0];
  const smaller = result(2);
  assert.equal(smaller.fontSize, 9);
  assert.equal(smaller.pageBounds.right, 193);
  assert.deepEqual(smaller.members, line.members);
  // The object of one piece says nothing about the whole line.
  assert.equal(result(1).fontSize, 18);
  assert.equal(result(1).pageBounds.right, 315);
});

test('a committed change forgets how the changed line was bound, and keeps the other lines\' bindings', async () => {
  const { publishCommittedInspection } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/committed-inspection.js');
  const objects = [{ stableId: 'a', objectId: 'p0:o0' }, { stableId: 'b', objectId: 'p0:o1' }];
  const bound = new Map([['a', { descriptor: { fontSize: 18 } }], ['b', { descriptor: { fontSize: 18 } }]]);
  let published = null;
  const runtime = { semanticTextBindingDescriptors: new Map([['p', bound]]), publishPageInspection: (pageId, inspection) => { published = [pageId, inspection, [...bound.keys()]]; } };
  const base = { pageId: 'p', pageEpoch: 0, objects };
  const inspection = { ...base, objects: [{ ...objects[0], fontSize: 17 }, objects[1]] };
  publishCommittedInspection(runtime, 'p', inspection, { base, changedStableIds: new Set(['a']) });
  assert.deepEqual(published, ['p', inspection, ['b']]);
  // A page read in batches names no changed ids: the commit's effects do.
  publishCommittedInspection(runtime, 'p', inspection, { base, effects: [{ stableId: 'b' }] });
  assert.deepEqual(published[2], []);
});
