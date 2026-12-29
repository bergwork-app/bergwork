import test from 'node:test';
import assert from 'node:assert/strict';
import { systemBarColors } from '../../web/src/android-system-bars.ts';

function colors(titleColor, workColor, { height = 48, fullscreen = false, start = false } = {}) {
  const title = titleColor && { backgroundColor: titleColor, offsetHeight: height };
  const editor = { backgroundColor: workColor, getBoundingClientRect: () => ({ top: fullscreen ? 0 : height }) };
  const host = {
    backgroundColor: workColor,
    ownerDocument: { fullscreenElement: null },
    querySelector: selector => ({ '.bw-titlebar': title, '.oo-pdf-shell': start ? null : editor })[selector],
  };
  return systemBarColors(host, element => element);
}

test('Android reads title and work area independently in both themes and during startup', () => {
  assert.deepEqual(colors('rgb(34, 34, 34)', 'rgb(18, 18, 18)'), [0x222222, 0x121212]);
  assert.deepEqual(colors('rgb(255, 255, 255)', 'rgb(232, 231, 228)'), [0xffffff, 0xe8e7e4]);
  assert.deepEqual(colors('rgb(25, 30, 35)', 'rgb(255, 255, 255)', { start: true }), [0x191e23, 0xffffff]);
});

test('Android uses the work area on both edges when the title is absent, hidden or covered', () => {
  const work = 'rgb(11, 22, 33)';
  const both = [0x0b1621, 0x0b1621];
  assert.deepEqual(colors(null, work), both);
  assert.deepEqual(colors('rgb(255, 255, 255)', work, { height: 0 }), both);
  assert.deepEqual(colors('rgb(255, 255, 255)', work, { fullscreen: true }), both);
});
