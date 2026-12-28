import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreDocumentState, versionWithDocumentState } from '../../vendor/build/src/image-tools-state.js';

test('image history snapshots isolate element and layer state', () => {
  const doc = {
    title: 'edited.png',
    elements: [{ id: 'text', text: 'Edited' }],
    layerOrder: ['__base_image__', 'text'],
    imageOpacity: 42,
  };
  const snapshot = versionWithDocumentState({ blob: {}, width: 10, height: 10 }, doc);
  doc.elements[0].text = 'Later';
  doc.layerOrder.reverse();
  assert.equal(snapshot.elements[0].text, 'Edited');
  assert.deepEqual(snapshot.layerOrder, ['__base_image__', 'text']);
  assert.equal(snapshot.imageOpacity, 42);
});

test('restoring a version restores title, elements, order and opacity', () => {
  const restored = restoreDocumentState({
    title: 'current.png', elements: [{ id: 'shape' }], layerOrder: ['shape'], imageOpacity: 100,
  }, {
    title: 'original.jpg', elements: [], layerOrder: ['__base_image__'], imageOpacity: 75,
  });
  assert.equal(restored.title, 'original.jpg');
  assert.deepEqual(restored.elements, []);
  assert.deepEqual(restored.layerOrder, ['__base_image__']);
  assert.equal(restored.imageOpacity, 75);
});
