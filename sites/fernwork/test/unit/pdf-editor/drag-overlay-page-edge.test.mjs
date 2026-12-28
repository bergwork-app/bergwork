import assert from 'node:assert/strict';
import test from 'node:test';
import { createDragCompositionOverlay } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-overlay.js';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.classList = { add() {} };
  }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
  getContext() { return { drawImage() {} }; }
  remove() {}
}

function overlayFor({ crop, source, sprite = crop }) {
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const surface = new Element('surface');
  surface.clientWidth = 600;
  const overlay = createDragCompositionOverlay(surface, { width: 600, height: 400 }, {
    previewKind: 'raster', bounds: crop, spriteBounds: sprite, sourceBounds: source,
    belowBitmap: {}, spriteBitmap: {}, upperBitmap: {},
    width: 10, height: 10, spriteWidth: 10, spriteHeight: 10, scale: 1,
  });
  const find = (node, test) => test(node) ? node : node.children?.map(child => find(child, test)).find(Boolean);
  const rects = [];
  const collect = node => {
    if (node.tag === 'rect') rects.push(node);
    node.children?.forEach(collect);
  };
  collect(overlay.element);
  return { overlay, destinationClip: rects[1],
    spriteCanvas: find(overlay.element, node => String(node.className || '').includes('is-sprite')) };
}

const wholePage = { x: 0, y: 0, width: 600, height: 400 };
const line = { x: 100, y: 100, width: 200, height: 20 };

test('a destination over any page edge counts as prepared and is clipped at that edge', () => {
  const { overlay, destinationClip } = overlayFor({ crop: wholePage, source: line });
  assert.equal(overlay.update(400, 0), true);
  assert.equal(Number(destinationClip.attributes.x) + Number(destinationClip.attributes.width), 600);
  assert.equal(overlay.update(-150, 0), true);
  assert.equal(Number(destinationClip.attributes.x), 0);
  assert.equal(overlay.update(0, -110), true);
  assert.equal(Number(destinationClip.attributes.y), 0);
  assert.equal(overlay.update(0, 290), true);
  assert.equal(Number(destinationClip.attributes.y) + Number(destinationClip.attributes.height), 400);
});

test('the prepared crop still decides inside the page', () => {
  const { overlay } = overlayFor({ crop: { x: 0, y: 0, width: 350, height: 400 }, source: line });
  assert.equal(overlay.update(30, 0), true);
  assert.equal(overlay.update(100, 0), false, 'page, but not prepared');
  assert.equal(overlay.update(0, 300), true, 'past the bottom page edge inside the crop');
});

test('a crop reaching the page edge on one side only proves that side', () => {
  const { overlay } = overlayFor({ crop: { x: 200, y: 0, width: 400, height: 400 },
    source: { x: 250, y: 100, width: 200, height: 20 } });
  assert.equal(overlay.update(250, 0), true, 'over the right edge');
  assert.equal(overlay.update(-100, 0), false, 'left of the prepared crop');
});

test('a destination with nothing on the page, or dropped on another page, is not prepared', () => {
  const { overlay } = overlayFor({ crop: wholePage, source: line });
  assert.equal(overlay.update(600, 0), false);
  assert.equal(overlay.update(0, 500), false);
  assert.equal(overlay.update(0, 290, true), false, 'the drop would give it to the next page');
  assert.equal(overlay.layout(), false, 'a resize keeps that answer');
  assert.equal(overlay.update(0, 290), true);
});

test('stale cover past the page edge only needs its part on the page', () => {
  const { overlay } = overlayFor({ crop: wholePage, source: line });
  assert.equal(overlay.addStale(400, 0), true);
  const zoomedIn = overlayFor({ crop: { x: 0, y: 0, width: 350, height: 400 }, source: line }).overlay;
  assert.equal(zoomedIn.addStale(100, 0), false);
});

test('a sprite past the page sits at its own bounds and moves like any other', () => {
  const sprite = { x: 500, y: 90, width: 180, height: 40 };
  const { overlay, spriteCanvas } = overlayFor({ crop: wholePage, sprite,
    source: { x: 510, y: 100, width: 160, height: 20 } });
  assert.equal(spriteCanvas.style.left, '500px');
  assert.equal(spriteCanvas.style.width, '180px');
  assert.equal(overlay.update(-200, 10), true);
  assert.equal(spriteCanvas.style.transform, 'translate(-200px, 10px)');
});

test('the sharp stage replaces the bitmaps in place and keeps the drag position (PDF-F56)', () => {
  const { overlay, spriteCanvas } = overlayFor({ crop: wholePage, source: line,
    sprite: { x: 90, y: 90, width: 220, height: 40 } });
  assert.equal(overlay.update(30, 12), true);
  const transform = spriteCanvas.style.transform;
  const sharp = { previewKind: 'raster', bounds: wholePage, sourceBounds: line,
    spriteBounds: { x: 95, y: 95, width: 210, height: 30 },
    belowBitmap: {}, spriteBitmap: {}, upperBitmap: {},
    width: 2400, height: 1600, spriteWidth: 840, spriteHeight: 120, upperWidth: 1, upperHeight: 1, scale: 4 };
  assert.equal(overlay.upgrade(sharp), true);
  // A sprite inside the crop is drawn into a crop-sized canvas: one origin and pixel grid with the other layers.
  assert.equal(spriteCanvas.width, 2400);
  assert.equal(spriteCanvas.height, 1600);
  assert.equal(spriteCanvas.style.left, '0px');
  assert.equal(spriteCanvas.style.width, '600px');
  assert.equal(spriteCanvas.style.transform, transform, 'the drag offset stays');
  assert.equal(overlay.element.dataset.previewScale, '4');
  assert.equal(overlay.upgrade({ ...sharp, scale: 2 }), false, 'never back to fewer pixels');
  assert.equal(overlay.upgrade({ ...sharp, scale: 8, bounds: { x: 0, y: 0, width: 300, height: 400 } }), false,
    'a smaller crop would lose prepared pixels');
});

test('a sprite inside the crop is drawn at its pixel offset in a crop-sized canvas (PDF-F56)', () => {
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const draws = [];
  const surface = new Element('surface');
  surface.clientWidth = 600;
  const original = Element.prototype.getContext;
  Element.prototype.getContext = () => ({ drawImage: (bitmap, x, y) => draws.push([bitmap.name, x, y]) });
  try {
    createDragCompositionOverlay(surface, { width: 600, height: 400 }, {
      previewKind: 'raster', bounds: { x: 10, y: 20, width: 300, height: 200 },
      spriteBounds: { x: 60, y: 45, width: 50, height: 25 }, sourceBounds: { x: 62, y: 47, width: 46, height: 21 },
      belowBitmap: { name: 'below' }, spriteBitmap: { name: 'sprite' }, upperBitmap: { name: 'upper' },
      width: 600, height: 400, spriteWidth: 100, spriteHeight: 50, upperWidth: 1, upperHeight: 1, scale: 2 });
  } finally { Element.prototype.getContext = original; }
  assert.deepEqual(draws, [['below', 0, 0], ['sprite', 100, 50], ['upper', 0, 0]]);
});
