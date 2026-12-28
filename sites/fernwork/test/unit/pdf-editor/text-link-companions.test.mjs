import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../packages/pdf-editor/src');
const {
  linkLiesOnText, linkMoveCommandInputs, linksOnText, pureTranslation, rememberSourcePageLinkCount, sourcePageLinkCount,
} = await import(path.join(src, 'pdf-editor/model/text-link-companions.js'));

// "Open the website", Helvetica 14 pt at (40, 420): its box and the link area a producer puts around it.
const line = { left: 40, bottom: 417, right: 152, top: 430 };

test('a link area around the line belongs to it, the link of the next line does not', () => {
  assert.equal(linkLiesOnText([38, 414, 160, 434], line), true);
  assert.equal(linkLiesOnText([38, 294, 180, 314], line), false);
  // A link on one word of the line still goes along.
  assert.equal(linkLiesOnText([90, 415, 120, 431], line), true);
});

test('a link that spans two lines or only touches the line stays', () => {
  assert.equal(linkLiesOnText([38, 395, 160, 434], line), false);
  assert.equal(linkLiesOnText([38, 431, 160, 450], line), false);
  assert.equal(linkLiesOnText([38, 414, 38, 434], line), false, 'an empty area');
  assert.equal(linkLiesOnText(null, line), false);
});

test('only a pure move shifts a link area', () => {
  assert.deepEqual(pureTranslation([14, 0, 0, 14, 40, 420], [14, 0, 0, 14, 75.5, 380]), { dx: 35.5, dy: -40 });
  assert.equal(pureTranslation([14, 0, 0, 14, 40, 420], [0, 14, -14, 0, 40, 420]), null, 'turned');
  assert.equal(pureTranslation([14, 0, 0, 14, 40, 420], [15, 0, 0, 15, 40, 420]), null, 'scaled');
  assert.equal(pureTranslation([14, 0, 0, 14, 40, 420], [14, 0, 0, 14, 40, 420]), null, 'not moved');
});

test('the links of a page that lie on the line, by subtype', () => {
  const read = { annotations: [
    { index: 0, subtype: 2, objectNumber: 9, rect: [38, 414, 160, 434] },
    { index: 1, subtype: 2, objectNumber: 10, rect: [38, 294, 180, 314] },
    { index: 2, subtype: 9, objectNumber: 11, rect: [38, 414, 160, 434] },
  ] };
  assert.deepEqual(linksOnText(read, line).map(link => link.objectNumber), [9]);
  assert.deepEqual(linksOnText(null, line), []);
});

test('each link moves by object number (index when it has none) and its inverse moves it back', () => {
  const { commands, inverseCommands } = linkMoveCommandInputs([
    { index: 0, objectNumber: 9 },
    { index: 3 },
  ], 2, { dx: 10, dy: -5 }, 'live-x');
  assert.deepEqual(commands, [
    { commandId: 'live-x:link-1', targetId: 'annotation-object-9',
      payload: { pageIndex: 2, annotationObjectNumber: 9, translate: { dx: 10, dy: -5 } } },
    { commandId: 'live-x:link-2', targetId: 'annotation-page-2-index-3',
      payload: { pageIndex: 2, annotationIndex: 3, translate: { dx: 10, dy: -5 } } },
  ]);
  assert.deepEqual(inverseCommands.map(command => [command.targetId, command.payload.translate]), [
    ['annotation-page-2-index-3', { dx: -10, dy: 5 }],
    ['annotation-object-9', { dx: -10, dy: 5 }],
  ]);
});

test('a page known to have no links is told apart from one not read yet', () => {
  const pdf = {};
  const doc = { sources: [{ id: 'a', pdf }] };
  assert.equal(sourcePageLinkCount(doc, { sourceId: 'a', sourceIndex: 0 }), undefined);
  rememberSourcePageLinkCount(doc, { sourceId: 'a', sourceIndex: 0 }, 0);
  rememberSourcePageLinkCount(doc, { sourceId: 'a', sourceIndex: 1, pdfSourceIndex: 4 }, 2);
  assert.equal(sourcePageLinkCount(doc, { sourceId: 'a', sourceIndex: 0 }), 0);
  assert.equal(sourcePageLinkCount(doc, { sourceId: 'a', sourceIndex: 7, pdfSourceIndex: 4 }), 2);
  assert.equal(sourcePageLinkCount({ sources: [{ id: 'a', pdf: {} }] }, { sourceId: 'a', sourceIndex: 0 }), undefined,
    'another file');
});
