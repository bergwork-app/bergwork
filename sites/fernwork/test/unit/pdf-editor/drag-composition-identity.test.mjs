import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { dragCrossesPage, dragOriginPageId, dragTextSourceId, hasLivePdfCompositionRuntime, textDragPaintOwner } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-identity.js';
import { createHeldTextDestinationGuard } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/cold-text-destination-mask.js';

test('move-shaped source text uses pointerdown page and native composition identity without edit', () => {
  const drag = { pageId: 'source', item: { pageId: 'source' },
    compositionTarget: { sourceId: 'text:37', edit: { pageId: 'source' } },
    latest: { pageId: 'destination' } };
  assert.equal(dragOriginPageId(drag), 'source');
  assert.equal(dragTextSourceId(drag), 'text:37');
  assert.equal(dragCrossesPage(drag), true);
  assert.equal(dragCrossesPage(drag, { pageId: 'source' }), false);
});

test('native composition is armed only for a live PDF engine, not a present loader', () => {
  const surface = { pdfDragCompositionLoader() {}, pdfReleaseRuntime: null };
  assert.equal(hasLivePdfCompositionRuntime({ releaseRuntime: null }, surface), false);
  surface.pdfReleaseRuntime = { engine: {} };
  assert.equal(hasLivePdfCompositionRuntime({ releaseRuntime: null }, surface), true);
  surface.pdfReleaseRuntime = null;
  assert.equal(hasLivePdfCompositionRuntime({ releaseRuntime: { engine: {} } }, surface), true);
});

test('non-live text drag keeps the actual paint owner across source/edit states', () => {
  assert.equal(textDragPaintOwner({ edit: null, liveCommitted: false, previewBacked: false }), 'canvas');
  assert.equal(textDragPaintOwner({ edit: { text: 'New' }, liveCommitted: false, previewBacked: false }), 'dom');
  assert.equal(textDragPaintOwner({ edit: { text: 'New' }, liveCommitted: true, previewBacked: false }), 'canvas');
  assert.equal(textDragPaintOwner({ edit: { text: 'New' }, liveCommitted: false, previewBacked: true }), 'preview');
});

test('a non-live drag never calls the installed loader or creates native composition identity', () => {
  const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-drag-composition.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
  const start = shell.indexOf('function startNativeDragComposition(');
  const end = shell.indexOf('\nfunction setNativeDragCompositionPrepared(', start);
  assert.ok(start >= 0 && end > start);
  const begin = vm.runInNewContext(`${shell.slice(start, end)}\nstartNativeDragComposition`, {
    hasLivePdfCompositionRuntime,
    heldDragCompositions: () => null,
  });
  let loaderCalls = 0;
  const surface = { pdfReleaseRuntime: null, pdfDragCompositionLoader() { loaderCalls += 1; } };
  const drag = { element: { closest: () => surface } };
  begin(drag, 'text', { x: 10, y: 20 }, 'text:37');
  assert.equal(loaderCalls, 0);
  assert.equal(drag.compositionTarget, undefined);
  assert.equal(drag.compositionSurface, undefined);

  surface.pdfReleaseRuntime = { engine: {} };
  begin(drag, 'text', { x: 10, y: 20 }, 'text:37');
  assert.equal(loaderCalls, 1);
  assert.equal(drag.compositionTarget.sourceId, 'text:37');
  assert.equal(drag.compositionSurface, surface);
});

test('a cold destination mask hides only ink for the exact moved text and page', () => {
  const previousDocument = globalThis.document;
  const previousCss = globalThis.CSS;
  const nodes = [];
  const owner = { appendChild(node) { nodes.push(node); } };
  const surface = {
    closest(selector) {
      assert.equal(selector, '.oo-pdf-viewport');
      return owner;
    },
    appendChild() { throw new Error('mask should outlive a virtualized destination'); },
  };
  globalThis.document = { createElement(tag) {
    assert.ok(['style', 'span'].includes(tag));
    return { textContent: '', removed: false, className: '',
      setAttribute(name, value) { this[name] = value; },
      remove() { this.removed = true; } };
  } };
  globalThis.CSS = { escape: value => String(value).replaceAll(':', '\\:') };
  try {
    const drag = { pageId: 'source', item: { pageId: 'source' },
      compositionTarget: { sourceId: 'text:37' }, latest: { pageId: 'destination' } };
    assert.equal(dragCrossesPage(drag), true);
    const guard = createHeldTextDestinationGuard(surface, drag.latest.pageId,
      dragTextSourceId(drag), 'Crossing pages');
    assert.ok(guard);
    assert.equal(nodes.length, 2);
    assert.match(nodes[0].textContent, /data-page-id="destination"/);
    assert.match(nodes[0].textContent, /data-source-id="text\\:37"/);
    assert.match(nodes[0].textContent, /\.oo-pdf-text-inline,\.oo-pdf-text-snapshot/);
    assert.doesNotMatch(nodes[0].textContent, /\.oo-pdf-page-canvas|\.oo-pdf-textbox\s*\{/);
    assert.equal(nodes[1].className, 'oo-pdf-mini-stat oo-pdf-drag-preview-status');
    assert.equal(nodes[1].role, 'status');
    assert.equal(nodes[1].textContent, 'Crossing pages');
    guard.destroy();
    assert.equal(nodes[0].removed, true);
    assert.equal(nodes[1].removed, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.CSS = previousCss;
  }
});

test('concurrent held text guards share one viewport announcement and keep independent ink masks', () => {
  const previousDocument = globalThis.document;
  const previousCss = globalThis.CSS;
  const nodes = [];
  const owner = { appendChild(node) { nodes.push(node); } };
  const surface = { closest: () => owner };
  globalThis.document = { createElement(tag) {
    return { tag, textContent: '', removed: false,
      setAttribute(name, value) { this[name] = value; },
      remove() { this.removed = true; } };
  } };
  globalThis.CSS = { escape: String };
  try {
    const first = createHeldTextDestinationGuard(surface, 'page-a', 'text-a', 'First hold');
    const second = createHeldTextDestinationGuard(surface, 'page-b', 'text-b', 'Second hold');
    const spans = nodes.filter(node => node.tag === 'span');
    const styles = nodes.filter(node => node.tag === 'style');
    assert.equal(spans.length, 1);
    assert.equal(styles.length, 2);
    assert.equal(spans[0].textContent, 'Second hold');
    first.destroy();
    assert.equal(styles[0].removed, true);
    assert.equal(styles[1].removed, false);
    assert.equal(spans[0].removed, false);
    second.destroy();
    second.destroy();
    assert.equal(spans[0].removed, true);
    assert.equal(styles[1].removed, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.CSS = previousCss;
  }
});
