import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('    const renderBand = (layer, top, rows, destination, ');
const end = source.indexOf('\n    const startedAt = performance.now();', start);
assert.ok(start >= 0 && end > start, 'native drag band must remain directly testable');
const loadBand = new Function('pdfium', 'session', 'count', 'active', 'targetMin', 'targetMax', 'memberIndexes',
  'pageHandle', 'cropLeft', 'cropTop', 'fullWidth', 'fullHeight', 'rotation', 'width',
  'PDFIUM_RENDER_FLAGS', 'copyBgraBitmapToRgba', 'pdfEngineError', 'EngineErrorCode',
  `${source.slice(start, end)}; return renderBand;`);

function fixture({ failRender = false, failRestore = false, members = [1], extra = [] } = {}) {
  const states = new Map([[1, true], [2, true], [3, true], [4, false], ...extra]);
  const dirty = new Map([[1, 7], [2, 13], [3, 19], [4, 23]]);
  const expectedDirty = new Map(dirty);
  const painted = [];
  const session = { tainted: false };
  const pdfium = {
    pdfium: { HEAPU8: new Uint8Array(64) },
    FPDFBitmap_Create: () => 101,
    FPDFBitmap_FillRect: () => {},
    FPDF_RenderPageBitmap() {
      painted.push([...states.values()]);
      if (failRender) throw new Error('render failed');
    },
    FPDFBitmap_GetStride: () => 8,
    FPDFBitmap_GetBuffer: () => 0,
    FPDFBitmap_Destroy: () => {},
    PDFiumExt_SetIsActivePreservingDirty(handle, value) {
      if (failRestore && value === 1 && handle === 1) return 0;
      states.set(handle, Boolean(value));
      return 1;
    },
  };
  const active = [...states].map(([handle, value]) => ({ handle, active: value }));
  const sorted = [...members].sort((a, b) => a - b);
  const renderBand = loadBand(pdfium, session, active.length, active, sorted[0], sorted.at(-1), new Set(sorted),
    201, 0, 0, 2, 2, 0, 2, { lcdText: 1 }, () => new Uint8Array(16),
    (code, message) => Object.assign(new Error(message), { code }),
    { PDFIUM_FAILURE: 'pdfium', SESSION_TAINTED: 'session-tainted' });
  return { renderBand, states, dirty, expectedDirty, painted, session };
}

test('each native B/S/U call paints only its paint-order group and restores active and dirty state', () => {
  const f = fixture();
  for (const layer of ['below', 'sprite', 'upper']) {
    f.renderBand(layer, 0, 2, new Uint8Array(16));
    assert.deepEqual([...f.states.values()], [true, true, true, false]);
    assert.deepEqual(f.dirty, f.expectedDirty);
  }
  assert.deepEqual(f.painted, [
    [true, false, false, false],
    [false, true, false, false],
    [false, false, true, false],
  ]);
});

test('native render failure restores every active state before propagating', () => {
  const f = fixture({ failRender: true });
  assert.throws(() => f.renderBand('sprite', 0, 2, new Uint8Array(16)), /render failed/);
  assert.deepEqual([...f.states.values()], [true, true, true, false]);
  assert.deepEqual(f.dirty, f.expectedDirty);
  assert.equal(f.session.tainted, false);
});

test('a failed restore taints the session and aborts the preview', () => {
  const f = fixture({ failRestore: true });
  assert.throws(() => f.renderBand('sprite', 0, 2, new Uint8Array(16)), error =>
    error.code === 'session-tainted' && /could not restore native object state/.test(error.message));
  assert.equal(f.session.tainted, true);
  assert.deepEqual(f.dirty, f.expectedDirty);
});

test('an interleaved gap object stays below the sprite; members move together', () => {
  // Indexes 0..4: 0 and 2 are line members, 1 is an admitted (inkless) gap,
  // 3 is inactive and 4 paints above the line.
  const f = fixture({ members: [0, 2], extra: [[5, true]] });
  for (const layer of ['below', 'sprite', 'upper']) f.renderBand(layer, 0, 2, new Uint8Array(16));
  assert.deepEqual(f.painted, [
    [false, true, false, false, false],
    [true, false, true, false, false],
    [false, false, false, false, true],
  ]);
  assert.deepEqual([...f.states.values()], [true, true, true, false, true]);
});
