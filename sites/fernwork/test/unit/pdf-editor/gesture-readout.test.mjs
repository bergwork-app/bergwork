import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

test('one pointer move measures the updated group, even when the pointer stops there', async () => {
  const capture = {}, bubble = {}, frames = new Map();
  let next = 0, value = null, size = 100;
  const window = {
    addEventListener(name, fn, early) { (early ? capture : bubble)[name] = fn; },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const emit = (name, event, edit = () => {}) => {
    capture[name]?.(event);
    edit();
    bubble[name]?.(event);
  };
  const frame = {
    isConnected: true,
    querySelector(selector) {
      return { getBoundingClientRect: () => ({ left: selector.includes('.ne') ? size : 0,
        top: selector.includes('.sw') ? size / 2 : 0, width: 8, height: 8 }) };
    },
  };
  const scope = { window, ...window, TWO_FINGER_READOUT_EVENT: 'two-finger',
    useRef: current => ({ current }), useEffect: fn => fn(), useState: () => [null, update => { value = update; }] };
  const source = shell.slice(shell.indexOf('function frameFromHandles('), shell.indexOf('  if (!readout) return null;'));
  const readout = new Function(...Object.keys(scope), source + '} return GestureReadout;')(...Object.values(scope));
  readout({ zoom: 1, tool: 'select' });
  emit('pointerdown', { button: 0, target: { closest: () => ({ classList: { contains: () => true }, parentElement: frame }) } });
  emit('pointermove', { buttons: 1, clientX: 240, clientY: 120 }, () => { size = 240; });
  await Promise.resolve();
  for (const fn of frames.values()) fn();
  assert.equal(value.text, '240 × 120 pt');
  emit('pointerup', {});
  assert.equal(value, null);
});
