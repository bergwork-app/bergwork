// The drawing tools start with the last look used, also after a reload (Rückmeldung 2026-12-22, like the measure tools).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShapeStyle, saveShapeStyle } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-tool-style.js';

const DEFAULTS = { stroke: '#000000', strokeEnabled: true, fill: '#ffffff', fillEnabled: false, strokeWidth: 2, opacity: 1, fontSize: 18,
  markupColors: { highlight: '#ffff00', underline: '#0000ff' } };
const memory = () => { const map = new Map(); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), map }; };

test('colour, width, fill and opacity come back, the font stays with the session', () => {
  const storage = memory();
  saveShapeStyle({ ...DEFAULTS, stroke: '#cc0000', strokeWidth: 6, fillEnabled: true, fontSize: 40, markupColors: { highlight: '#00ff00' } }, storage);
  assert.deepEqual(loadShapeStyle(DEFAULTS, storage), { ...DEFAULTS, stroke: '#cc0000', strokeWidth: 6, fillEnabled: true,
    markupColors: { highlight: '#00ff00', underline: '#0000ff' } });
});

test('unreadable storage gives the defaults', () => {
  assert.deepEqual(loadShapeStyle(DEFAULTS, { getItem: () => '{broken' }), DEFAULTS);
  assert.deepEqual(loadShapeStyle(DEFAULTS, { getItem: () => JSON.stringify({ stroke: 'url(x)', strokeWidth: -4, opacity: 0, fillEnabled: 'yes' }) }), DEFAULTS);
  assert.deepEqual(loadShapeStyle(DEFAULTS, { getItem: () => { throw new Error('denied'); } }), DEFAULTS);
});
