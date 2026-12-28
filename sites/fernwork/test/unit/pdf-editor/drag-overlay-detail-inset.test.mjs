import assert from 'node:assert/strict';
import test from 'node:test';
import { createDragCompositionOverlay } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-overlay.js';

// PDF-F56 rest: an object much larger than the view gets a sharp inset of the view over its quick raster. The inset
// paints only where its sprite holds the moved pixels, crop ∩ (crop + d); the quick raster beneath shows the rest.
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

const page = { width: 600, height: 400 };
const building = { x: 10, y: 10, width: 580, height: 380 };
const inset = { x: 100, y: 100, width: 200, height: 100 };
const raster = (bounds, scale) => ({ previewKind: 'raster', bounds, spriteBounds: bounds, sourceBounds: building,
  belowBitmap: {}, spriteBitmap: {}, upperBitmap: {}, width: 10, height: 10, spriteWidth: 10, spriteHeight: 10, scale });

function setup(withDetail) {
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const surface = new Element('surface');
  surface.clientWidth = 600;
  const quick = raster({ x: 0, y: 0, width: 600, height: 400 }, 1);
  const overlay = createDragCompositionOverlay(surface, page,
    withDetail ? { ...quick, detail: raster(inset, 4) } : quick);
  const clips = [];
  const collect = node => {
    if (node.tag === 'clipPath') clips.push(node.children);
    node.children?.forEach(collect);
  };
  collect(overlay.element);
  const stacks = overlay.element.children.filter(node => String(node.className || '').includes('stack'));
  return { overlay, clips, stacks };
}

const rect = node => ['x', 'y', 'width', 'height'].map(key => Number(node.attributes[key]));

test('the inset paints its destination only where its sprite holds the moved pixels', () => {
  const { overlay, clips, stacks } = setup(true);
  assert.equal(stacks.length, 2, 'quick stack and inset');
  assert.equal(stacks[1].style.left, '100px');
  assert.equal(overlay.update(20, 10), true);
  // Destination ∩ inset ∩ (inset + d), in the inset's own units.
  assert.deepEqual(rect(clips[1][1]), [20, 10, 180, 90]);
  // The source cleanup too: the inset's below layer is right in its crop, but it covers the quick raster.
  assert.deepEqual(rect(clips[1][0]), [20, 10, 180, 90]);
  // The quick raster still paints the whole destination on the page.
  assert.deepEqual(rect(clips[0][1]).slice(0, 2), [27, 17]); // source grown by 3 px at scale 1
  assert.equal(stacks[1].children[1].style.transform, 'translate(20px, 10px)');
});

test('past the inset the quick raster alone shows the move', () => {
  const { overlay, clips } = setup(true);
  assert.equal(overlay.update(260, 0), true);
  assert.equal(rect(clips[1][1])[2], 0);
  assert.equal(rect(clips[1][0])[2], 0);
  assert.ok(rect(clips[0][1])[2] > 0);
});

test('a shown overlay takes the inset as its sharp stage', () => {
  const { overlay } = setup(false);
  assert.equal(overlay.element.children.filter(node => String(node.className || '').includes('stack')).length, 1);
  assert.equal(overlay.upgrade({ ...raster({ x: 0, y: 0, width: 600, height: 400 }, 1), detail: raster(inset, 4) }),
    true);
  assert.equal(overlay.element.children.filter(node => String(node.className || '').includes('stack')).length, 2);
  assert.equal(overlay.element.dataset.detailScale, '4');
});
