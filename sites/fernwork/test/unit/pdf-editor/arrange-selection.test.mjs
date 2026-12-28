import test from 'node:test';
import assert from 'node:assert/strict';
import { arrangeSelection } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/arrange-selection.js';

const pageSize = { width: 200, height: 100 };

const selection = [
  { key: 'a', rect: { x: -10, y: 5, w: 10, h: 10 } },
  { key: 'b', rect: { x: 20, y: -5, w: 20, h: 20 } },
  { key: 'c', rect: { x: 5, y: 20, w: 5, h: 5 } },
];

test('align commands use the complete selection bounds and omit no-op objects', () => {
  const expected = {
    'align-left': [
      { key: 'b', dx: -30, dy: 0 },
      { key: 'c', dx: -15, dy: 0 },
    ],
    'align-center': [
      { key: 'a', dx: 20, dy: 0 },
      { key: 'b', dx: -15, dy: 0 },
      { key: 'c', dx: 7.5, dy: 0 },
    ],
    'align-right': [
      { key: 'a', dx: 40, dy: 0 },
      { key: 'c', dx: 30, dy: 0 },
    ],
    'align-top': [
      { key: 'a', dx: 0, dy: -10 },
      { key: 'c', dx: 0, dy: -25 },
    ],
    'align-middle': [
      { key: 'b', dx: 0, dy: 5 },
      { key: 'c', dx: 0, dy: -12.5 },
    ],
    'align-bottom': [
      { key: 'a', dx: 0, dy: 10 },
      { key: 'b', dx: 0, dy: 10 },
    ],
  };
  for (const [command, translations] of Object.entries(expected)) {
    assert.deepEqual(arrangeSelection(selection, command, pageSize), translations, command);
  }
});

test('horizontal distribution creates equal edge gaps while retaining input result order', () => {
  const items = [
    { key: 'right', rect: { x: 100, y: 0, w: 20, h: 10 } },
    { key: 'second-middle', rect: { x: 80, y: 0, w: 10, h: 10 } },
    { key: 'left', rect: { x: 0, y: 0, w: 10, h: 10 } },
    { key: 'first-middle', rect: { x: 20, y: 0, w: 20, h: 10 } },
  ];
  assert.deepEqual(arrangeSelection(items, 'distribute-horizontal', pageSize), [
    { key: 'second-middle', dx: -10, dy: 0 },
    { key: 'first-middle', dx: 10, dy: 0 },
  ]);
});

test('vertical distribution supports overlaps by using equal negative edge gaps', () => {
  const items = [
    { key: 'bottom', rect: { x: 0, y: 20, w: 10, h: 50 } },
    { key: 'top', rect: { x: 0, y: 0, w: 10, h: 50 } },
    { key: 'middle', rect: { x: 0, y: 5, w: 10, h: 50 } },
  ];
  assert.deepEqual(arrangeSelection(items, 'distribute-vertical', pageSize), [
    { key: 'middle', dx: 0, dy: 5 },
  ]);
});

test('page commands translate the selection as one group, including from negative coordinates', () => {
  const items = [
    { key: 'a', rect: { x: -10, y: 20, w: 10, h: 10 } },
    { key: 'b', rect: { x: 20, y: 50, w: 20, h: 20 } },
  ];
  const expectedDelta = {
    'page-left': { dx: 10, dy: 0 },
    'page-center': { dx: 85, dy: 0 },
    'page-right': { dx: 160, dy: 0 },
    'page-top': { dx: 0, dy: -20 },
    'page-middle': { dx: 0, dy: 5 },
    'page-bottom': { dx: 0, dy: 30 },
  };
  for (const [command, delta] of Object.entries(expectedDelta)) {
    assert.deepEqual(arrangeSelection(items, command, pageSize), [
      { key: 'a', ...delta },
      { key: 'b', ...delta },
    ], command);
  }
});

test('arrangement never mutates item rectangles or input order', () => {
  const items = structuredClone(selection);
  const before = structuredClone(items);
  arrangeSelection(items, 'align-center', pageSize);
  arrangeSelection(items, 'distribute-horizontal', pageSize);
  arrangeSelection(items, 'page-bottom', pageSize);
  assert.deepEqual(items, before);
});

test('invalid, insufficient and effectively no-op operations return no writes', () => {
  const one = [{ key: 'only', rect: { x: 0, y: 0, w: 10, h: 10 } }];
  const two = [...one, { key: 'second', rect: { x: 20, y: 0, w: 10, h: 10 } }];
  assert.deepEqual(arrangeSelection(one, 'align-left', pageSize), []);
  assert.deepEqual(arrangeSelection(two, 'distribute-horizontal', pageSize), []);
  assert.deepEqual(arrangeSelection([], 'page-center', pageSize), []);
  assert.deepEqual(arrangeSelection(two, 'not-a-command', pageSize), []);
  assert.deepEqual(arrangeSelection(two, 'page-left', { width: Infinity, height: 100 }), []);
  assert.deepEqual(arrangeSelection([
    ...one,
    { key: 'bad', rect: { x: Number.NaN, y: 0, w: 10, h: 10 } },
  ], 'align-left', pageSize), []);
  assert.deepEqual(arrangeSelection([
    ...one,
    { key: 'infinite', rect: { x: 20, y: 0, w: Infinity, h: 10 } },
  ], 'align-left', pageSize), []);
  assert.deepEqual(arrangeSelection([
    ...one,
    { key: 'bad-size', rect: { x: 20, y: 0, w: -1, h: 10 } },
  ], 'align-left', pageSize), []);
  assert.deepEqual(arrangeSelection([
    { key: 'a', rect: { x: 0, y: 0, w: 10, h: 10 } },
    { key: 'b', rect: { x: 5e-8, y: 20, w: 10, h: 10 } },
  ], 'align-left', pageSize), []);
});
