import assert from 'node:assert/strict';
import test from 'node:test';
import { createDragCompositionOverlay } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/drag-composition-overlay.js';
import { createReleaseOutline } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/release-outline.js';

function domHarness() {
  const previousDocument = globalThis.document;
  const previousObserver = globalThis.ResizeObserver;
  const observers = [];
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.style = {};
      this.dataset = {};
      this.attributes = {};
      this.classes = new Set();
      this.classList = { add: name => this.classes.add(name) };
    }
    appendChild(child) { this.children.push(child); child.parent = this; return child; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    setAttribute(name, value) { this.attributes[name] = value; }
    getContext() { return { drawImage: () => {} }; }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    }
  }
  globalThis.document = {
    createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
  };
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() {}
  };
  const surface = new Element('surface');
  surface.clientWidth = 1000;
  return { surface, observers, restore() {
    globalThis.document = previousDocument;
    globalThis.ResizeObserver = previousObserver;
  } };
}

function descendant(root, predicate) {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const found = descendant(child, predicate);
    if (found) return found;
  }
  return null;
}

test('parking retains native below/upper coverage while hiding only its destination', () => {
  const dom = domHarness();
  try {
    const preview = {
      previewKind: 'raster', targetKind: 'text',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
      spriteBounds: { x: 0, y: 0, width: 500, height: 400 },
      sourceBounds: { x: 100, y: 100, width: 50, height: 30 },
      belowBitmap: {}, spriteBitmap: {}, upperBitmap: {},
      width: 500, height: 400, spriteWidth: 500, spriteHeight: 400, scale: 1,
    };
    const overlay = createDragCompositionOverlay(dom.surface, { width: 1000, height: 800 }, preview);
    assert.ok(overlay);
    assert.equal(overlay.update(80, 0), true);
    const before = overlay.snapshot();
    assert.equal(overlay.addStale(80, 0), true);
    overlay.park();
    const named = name => descendant(overlay.element,
      node => node.classes.has(name) || String(node.className || '').split(' ').includes(name));
    const sprite = named('is-sprite');
    const below = named('is-below');
    const upper = named('is-upper');
    const destination = named('is-destination');
    assert.equal(sprite.style.visibility, 'hidden');
    assert.equal(destination.style.display, 'none');
    assert.notEqual(below.style.visibility, 'hidden');
    assert.notEqual(upper.style.visibility, 'hidden');
    dom.observers[0].callback();
    assert.equal(sprite.style.visibility, 'hidden', 'resize cannot re-expose a parked sprite');
    assert.equal(overlay.restore(before), true);
    assert.equal(sprite.style.visibility, '');
    assert.equal(destination.style.display, '');
    overlay.destroy();
    assert.equal(sprite.width, 0, 'destroy releases raster backing');
  } finally { dom.restore(); }
});

test('a parked release outline remains hidden through resize and restores its position', () => {
  const dom = domHarness();
  try {
    const outline = createReleaseOutline(dom.surface, { width: 1000 },
      [{ x: 200, y: 100, w: 40, h: 30 }]);
    assert.ok(outline);
    assert.equal(outline.update(30, 0), true);
    const before = outline.snapshot();
    outline.park();
    dom.observers[0].callback();
    assert.equal(outline.element.style.visibility, 'hidden');
    assert.equal(outline.restore(before), true);
    assert.equal(outline.element.style.visibility, '');
    assert.equal(outline.element.children[0].style.left, '230px');
    outline.destroy();
    assert.equal(dom.surface.children.length, 0);
  } finally { dom.restore(); }
});
