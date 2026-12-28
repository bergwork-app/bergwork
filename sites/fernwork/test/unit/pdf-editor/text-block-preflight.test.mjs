import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { layoutTextBlock } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-layout.js';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function paragraphsOf(');
const end = source.indexOf('function configureTextFrameImportBounds(', start);
assert.ok(start >= 0 && end > start);

function harness(measure = (text, fontSize) => text.length * fontSize / 2) {
  const calls = { opened: 0, closed: 0, blocks: [] };
  const prepare = new Function('readTextObjectCharacterOrigins', 'readPageObjectMatrix',
    'createStandardTextLayoutMeasurer', 'requestedFontResourceHashes', 'layoutTextBlock',
    'importedStandardTextFrameFont', 'sourceKeptLine', 'lineFrameKeepsItsLines',
    `${source.slice(start, end)}; return prepareTextBlockLayout;`)(
    () => ({ fontSize: 20, characterSpacing: 2, wordSpacing: 4 }),
    () => ({ a: 0.8, b: 0, c: 0, d: 1, e: 90, f: 650 }),
    (_pdfium, _document, _edit, _fontSize, block) => {
      calls.opened += 1;
      calls.blocks.push(block);
      return { measureText: measure, close: () => { calls.closed += 1; } };
    }, () => [], layoutTextBlock, () => 0, () => null, () => false);
  return { prepare, calls };
}

test('preflight layout releases the native font measurer even on a rejected dimension', () => {
  const { prepare, calls } = harness();
  const session = { documentHandle: 1, complexTexts: new Map() };
  assert.throws(() => prepare({}, session, 2, { targetId: 'text' }, { typeName: 'text' },
    { text: 'TEXT', block: { width: 1e100, height: 40, fontSize: 20 } }), TypeError);
  assert.equal(calls.opened, 1);
  assert.equal(calls.closed, 1);
});

test('unexpected measurement errors still release the native font measurer and propagate unchanged', () => {
  const fault = new Error('native metrics failure');
  const { prepare, calls } = harness(() => { throw fault; });
  assert.throws(() => prepare({}, { documentHandle: 1, complexTexts: new Map() }, 2,
    { targetId: 'text' }, { typeName: 'text' },
    { text: 'TEXT', block: { width: 120, height: 40, fontSize: 20 } }), error => error === fault);
  assert.equal(calls.opened, 1);
  assert.equal(calls.closed, 1);
});

test('each layout call reads current validated frame state rather than caching a preflight block', () => {
  const { prepare, calls } = harness();
  const session = { documentHandle: 1, complexTexts: new Map([
    ['frame', { standardTextFrame: true, block: { width: 100, height: 40, fontSize: 20, characterSpacing: 2 } }],
  ]) };
  const command = { targetId: 'frame' };
  const match = { typeName: 'form' };
  const edit = { text: 'TEXT', block: { height: 60 } };
  const first = prepare({}, session, 2, command, match, edit);
  session.complexTexts.set('frame', { standardTextFrame: true,
    block: { width: 150, height: 45, fontSize: 22, characterSpacing: 3 } });
  const second = prepare({}, session, 2, command, match, edit);
  assert.equal(first.block.width, 100);
  assert.equal(second.block.width, 150);
  assert.equal(second.block.height, 60);
  assert.equal(second.block.characterSpacing, 3);
  assert.equal(second.layout.fontSize, 22);
  assert.deepEqual(edit, { text: 'TEXT', block: { height: 60 } });
  assert.equal(calls.opened, 2);
  assert.equal(calls.closed, 2);
});

test('first-frame geometry preserves an existing line but never masks a font-format change', () => {
  const { prepare, calls } = harness((text, fontSize) => text === 'KEEP LINE'
    ? 110 * fontSize / 20
    : text.length * 10 * fontSize / 20);
  const session = { documentHandle: 1, complexTexts: new Map() };
  const command = { targetId: 'text' };
  const match = { typeName: 'text', nativeTypeName: 'text', text: 'KEEP LINE' };
  const base = {
    text: 'KEEP LINE', sourceText: 'KEEP LINE', sourceW: 100,
    block: { width: 100, height: 60, fontSize: 20, overflow: 'visible' },
  };
  const geometryOnly = prepare({}, session, 2, command, match, base);
  assert.equal(geometryOnly.layout.lines.length, 1);
  assert.equal(geometryOnly.layout.lines[0].text, 'KEEP LINE');

  const changedFontSize = prepare({}, session, 2, command, match, {
    ...base, fontSizeOverride: true,
    block: { ...base.block, fontSize: 40 },
  });
  assert.equal(changedFontSize.layout.lines.length, 2);
  assert.deepEqual(changedFontSize.layout.lines.map(line => line.text), ['KEEP', 'LINE']);
  const unflaggedFontSize = prepare({}, session, 2, command, match, {
    ...base,
    block: { ...base.block, fontSize: 40 },
  });
  assert.equal(unflaggedFontSize.layout.lines.length, 2);
  assert.deepEqual(unflaggedFontSize.layout.lines.map(line => line.text), ['KEEP', 'LINE']);
  assert.equal(calls.opened, 3);
  assert.equal(calls.closed, 3);
});

test('sub-point frame dimensions retain their exact layout alignment and validation', () => {
  const { prepare } = harness(() => 0.1);
  const session = { documentHandle: 1, complexTexts: new Map() };
  const result = prepare({}, session, 2, { targetId: 'tiny' }, { typeName: 'text' }, {
    text: 'x', block: { width: 0.25, height: 0.75, fontSize: 0.5,
      align: 'right', verticalAlign: 'middle', overflow: 'visible' },
  });
  assert.equal(result.layout.fontSize, 0.5);
  assert.equal(result.layout.lines[0].x, 0.15);
  assert.equal(result.layout.lines[0].baselineY, 0.575);
  assert.throws(() => prepare({}, session, 2, { targetId: 'tiny' }, { typeName: 'text' }, {
    text: 'x', block: { width: -0.25, height: 0.75, fontSize: 0.5, overflow: 'visible' },
  }), TypeError);
});
