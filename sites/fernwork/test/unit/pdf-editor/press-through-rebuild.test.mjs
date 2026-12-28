// A button drawn anew between press and release (interaction/press-through-rebuild.js): the release on its successor is the
// click, once; anything else stays as the browser has it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { listenPressThroughRebuild } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/press-through-rebuild.js';

let selected = ['shape:1'];
const ownerDocument = { querySelectorAll: () => selected.map(selectionKey => ({ dataset: { selectionKey } })) };
const button = (name, { layer = 'text:1', disabled = false } = {}) => {
  const node = { tagName: 'BUTTON', disabled, isConnected: true, clicks: 0, held: 0, textContent: '', ownerDocument,
    getAttribute: key => (key === 'aria-label' ? name : null),
    closest: selector => (selector === '[data-layer-key]' ? layer && { getAttribute: () => layer } : node),
    dispatchEvent: () => { node.held += 1; } };
  return node;
};
/** Presses `first`, does `between`, releases over `second`; `native`: the browser clicks itself, `early` or `late`. */
function pressed(first, second, { between = () => {}, native = '', more = {} } = {}) {
  const listeners = {}, tasks = [];
  let under = second;
  const win = { CustomEvent: class { constructor(type) { this.type = type; } }, setTimeout: (run, ms) => tasks.push([ms, run]),
    document: { elementFromPoint: () => under },
    addEventListener: (type, run) => { listeners[type] = run; }, removeEventListener: type => { delete listeners[type]; } };
  const stop = listenPressThroughRebuild(win);
  const event = (type, target, extra) => ({ type, target, button: 0, isPrimary: true, pointerType: 'mouse', clientX: 1, clientY: 1,
    preventDefault() {}, stopImmediatePropagation() { this.stopped = true; }, ...more, ...extra });
  const click = (node, isTrusted) => { const e = event('click', node, { isTrusted }); listeners.click(e); if (!e.stopped) node.clicks += 1; };
  for (const node of new Set([first, second])) if (node) node.click = () => click(node, false);
  listeners.pointerdown(event('pointerdown', first));
  between(listeners, event);
  // A captured finger tells its release to the pressed element.
  listeners.pointerup(event('pointerup', more.pointerType === 'touch' ? first : second));
  if (native === 'early') click(second, true);
  const waits = tasks.map(([ms]) => ms);
  while (tasks.length) tasks.shift()[1]();
  if (native === 'late') click(second, true);
  stop();
  assert.deepEqual(listeners, {}, 'it stops listening');
  return waits;
}
const rebuilt = (options = {}, first = {}, name = 'Bold') => {
  const old = button('Bold', first), fresh = button(name, first);
  const waits = pressed(old, fresh, { ...options, between: (...args) => { old.isConnected = false; options.between?.(...args); } });
  return { old, fresh, waits };
};

test('Bold drawn anew under the pointer: the release on the new one is one click, for mouse, pen and finger', () => {
  for (const pointerType of ['mouse', 'pen', 'touch']) {
    const { old, fresh, waits } = rebuilt({ more: { pointerType } });
    assert.deepEqual([old.clicks, fresh.clicks], [0, 1], pointerType);
    assert.equal(waits[0] > 0, pointerType === 'touch', 'a finger\'s own click may still come');
  }
});

test('never two clicks from one press, whether the browser clicks before or after', () => {
  for (const native of ['early', 'late']) for (const pointerType of ['mouse', 'touch']) {
    const same = button('Bold');
    pressed(same, same, { native, more: { pointerType } });
    assert.equal(same.clicks, 1, `not rebuilt, ${native}, ${pointerType}`);
    assert.equal(rebuilt({ native, more: { pointerType } }).fresh.clicks, 1, `rebuilt, ${native}, ${pointerType}`);
  }
});

test('no click on what means something else: another name, another object, another selection behind the same Delete', () => {
  assert.equal(rebuilt({}, {}, 'Italic').fresh.clicks, 0);
  const old = button('Bold'), other = button('Bold', { layer: 'text:2' });
  pressed(old, other, { between: () => { old.isConnected = false; } });
  assert.equal(other.clicks, 0);
  selected = ['shape:1'];
  assert.equal(rebuilt({}, { layer: null }).fresh.clicks, 1, 'the bar over the same shape');
  assert.equal(rebuilt({ between: () => { selected = ['shape:2']; } }, { layer: null }).fresh.clicks, 0, 'the bar over the next shape');
});

test('no click: dragged off or to another button, a disabled one pressed, the right button, a scroll of the finger', () => {
  const bold = button('Bold'), italic = button('Italic');
  pressed(bold, italic);
  assert.deepEqual([bold.clicks, italic.clicks], [0, 0]);
  const left = button('Bold');
  pressed(left, null, { between: () => { left.isConnected = false; } });
  assert.equal(left.clicks, 0);
  assert.equal(rebuilt({}, { disabled: true }).fresh.clicks, 0, 'its panel remembers that press itself');
  assert.equal(rebuilt({ more: { button: 2 } }).fresh.clicks, 0);
  assert.equal(rebuilt({ between: (listeners, event) => listeners.pointercancel(event('pointercancel')), more: { pointerType: 'touch' } }).fresh.clicks, 0);
});

test('disabled between press and release: the panel is told once, nothing is clicked', () => {
  const same = button('Font');
  pressed(same, same, { between: () => { same.disabled = true; } });
  assert.deepEqual([same.clicks, same.held], [0, 1]);
  const old = button('Font'), fresh = button('Font', { disabled: true });
  pressed(old, fresh, { between: () => { old.isConnected = false; } });
  assert.deepEqual([fresh.clicks, fresh.held], [0, 1]);
});
