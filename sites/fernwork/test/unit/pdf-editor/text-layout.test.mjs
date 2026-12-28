import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutTextBlock, isTextLayoutValidationError } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-layout.js';

const graphemeCount = text => typeof Intl.Segmenter === 'function'
  ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length
  : Array.from(text).length;
const monospaceMeasure = (text, fontSize) => graphemeCount(text) * fontSize;

test('long repeated tokens reuse exact native metrics without repeated prefix shaping', () => {
  const calls = [];
  const text = 'A'.repeat(700);
  const layout = layoutTextBlock({ text, width: 60, height: 30, fontSize: 6,
    overflow: 'visible', measureText: (value, size) => {
      calls.push(value);
      return value.length * size;
    } });
  assert.equal(layout.lines.map(line => line.text).join(''), text);
  assert.equal(layout.lines.length, 70);
  assert.equal(layout.fontSize, 6);
  assert.ok(calls.length < 20, `expected reusable exact metrics, got ${calls.length} shapes`);
  assert.equal(new Set(calls).size, calls.length);
});

test('metric reuse preserves greedy line breaks even when contextual prefix widths decrease', () => {
  const tokens = ['abac'.repeat(70), 'ffiffla'.repeat(40), 'A👨‍👩‍👧‍👦B'.repeat(45)];
  const segments = value => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)]
    .map(item => item.segment);
  const measure = value => Math.max(0, graphemeCount(value) * 7 - (value.endsWith('a') ? 12 : 0));
  assert.ok(measure('aba') < measure('ab'), 'counterexample must be non-monotonic');
  for (const text of tokens) for (const width of [25, 50, 90]) {
    const expected = [];
    let current = '';
    for (const grapheme of segments(text)) {
      const candidate = current + grapheme;
      if (current && measure(candidate) > width) {
        expected.push(current);
        current = grapheme;
      } else current = candidate;
    }
    if (current) expected.push(current);
    const layout = layoutTextBlock({ text, width, height: 50, fontSize: 7,
      overflow: 'visible', measureText: measure });
    assert.deepEqual(layout.lines.map(line => line.text), expected);
    assert.equal(layout.lines.map(line => line.text).join(''), text);
  }
});

test('text blocks wrap words and position centered lines deterministically', () => {
  const layout = layoutTextBlock({
    text: 'alpha beta gamma',
    width: 60,
    height: 100,
    fontSize: 10,
    align: 'center',
    measureText: monospaceMeasure,
  });
  assert.deepEqual(layout.lines.map(line => line.text), ['alpha', 'beta', 'gamma']);
  assert.deepEqual(layout.lines.map(line => line.x), [5, 10, 5]);
  assert.equal(layout.overflowed, false);
});

test('omitted overflow wraps narrow frames without changing the requested font size', () => {
  for (const { width, height, overflowed } of [
    { width: 30, height: 200, overflowed: false },
    { width: 30, height: 18, overflowed: true },
    { width: 200, height: 8, overflowed: true },
  ]) {
    const layout = layoutTextBlock({
      text: 'ALPHA BETA', width, height, fontSize: 12, minFontSize: 4,
      lineHeight: 1, measureText: monospaceMeasure,
    });
    assert.equal(layout.fontSize, 12, `implicit overflow changed font size for ${width}x${height}`);
    assert.equal(layout.lines.map(line => line.text).join('').replace(/\s/gu, ''), 'ALPHABETA');
    assert.equal(layout.overflowed, overflowed);
    assert.ok(layout.lines.length > 1 || width === 200, 'the narrow frame must wrap instead of scale');
  }
});

test('text blocks shrink to fit height without splitting grapheme clusters', () => {
  const family = '👨‍👩‍👧‍👦';
  const layout = layoutTextBlock({
    text: `A ${family} B C D`,
    width: 24,
    height: 24,
    fontSize: 12,
    minFontSize: 6,
    overflow: 'shrink',
    measureText: monospaceMeasure,
  });
  assert.ok(layout.fontSize < 12);
  assert.ok(layout.lines.some(line => line.text.includes(family)));
  assert.equal(layout.overflowed, false);
});

test('clip overflow reports bounded presentation without dropping layout lines', () => {
  const layout = layoutTextBlock({
    text: 'one two three four five',
    width: 40,
    height: 20,
    fontSize: 10,
    lineHeight: 1,
    overflow: 'clip',
    verticalAlign: 'bottom',
    measureText: monospaceMeasure,
  });
  assert.equal(layout.lines.length, 6);
  assert.equal(layout.visibleLines.length, 2);
  assert.equal(layout.visibleLineCount, 2);
  assert.equal(layout.overflowed, true);
  assert.equal(layout.lines[0].baselineY, 10);
});

test('hard paragraph breaks become line boundaries and are never sent to font shaping', () => {
  const measured = [];
  const layout = layoutTextBlock({
    text: 'first\r\nsecond\nthird',
    width: 200,
    height: 100,
    fontSize: 10,
    overflow: 'visible',
    measureText: value => {
      assert.doesNotMatch(value, /[\r\n]/u);
      measured.push(value);
      return value.length * 5;
    },
  });
  assert.deepEqual(layout.lines.map(line => line.text), ['first', 'second', 'third']);
  assert.ok(measured.length > 0);
});

test('wrapped lines retain authoritative canonical UTF-16 source ranges', () => {
  const text = 'same  same\r\nمَ🙂 same';
  const result = layoutTextBlock({ text, width: 12, height: 200, fontSize: 10,
    overflow: 'visible', measureText: value => [...new Intl.Segmenter(undefined,
      { granularity: 'grapheme' }).segment(value)].length * 3 });
  const canonical = text.replace(/\r\n?/gu, '\n');
  assert.deepEqual(result.lines.map(line => canonical.slice(line.sourceStart, line.sourceEnd)),
    result.lines.map(line => line.text));
  assert.deepEqual(result.lines.filter(line => line.text === 'same').map(line => line.sourceStart),
    [0, 6, 16], 'duplicate substrings retain distinct source identities');
  const marked = result.lines.find(line => line.text.includes('مَ'));
  assert.ok(marked && marked.sourceStart === 11 && marked.sourceEnd >= 13);
  assert.ok(result.lines.every(line => Number.isSafeInteger(line.sourceStart) &&
    Number.isSafeInteger(line.sourceEnd) && line.sourceStart <= line.sourceEnd));
});

test('wrapped long tokens preserve exact source spans and interior whitespace', () => {
  const cases = ['  AB C', 'ABCDE  X', 'ABCDE\t\tX', '  same  same\r\nمَ🙂 same', '🙂🙂🙂  Z', '\t\t', ''];
  for (const source of cases) for (const width of [1, 3, 4, 5, 10, 100]) {
    const canonical = source.replace(/\r\n?/gu, '\n');
    const result = layoutTextBlock({ text: source, width, height: 200, fontSize: 10,
      overflow: 'visible', measureText: value => [...new Intl.Segmenter(undefined,
        { granularity: 'grapheme' }).segment(value)].length });
    for (const line of result.lines) assert.equal(canonical.slice(line.sourceStart, line.sourceEnd), line.text,
      JSON.stringify({ source, width, line }));
  }
  const fit = layoutTextBlock({ text: '  AB  C', width: 100, height: 100, fontSize: 10, overflow: 'visible' });
  assert.equal(fit.lines[0].text, '  AB  C');
});

test('an oversized first token wraps at grapheme boundaries without losing content', () => {
  const source = 'ABCDEFGHIJKL';
  const layout = layoutTextBlock({
    text: source,
    width: 30,
    height: 100,
    fontSize: 10,
    overflow: 'visible',
    measureText: monospaceMeasure,
  });
  assert.deepEqual(layout.lines.map(line => line.text), ['ABC', 'DEF', 'GHI', 'JKL']);
  assert.equal(layout.lines.map(line => line.text).join(''), source);
  assert.equal(layout.overflowed, false);
});

test('clip and minimum-size AutoFit retain every line for export', () => {
  for (const overflow of ['clip', 'shrink']) {
    const layout = layoutTextBlock({
      text: 'FIRST\nSECOND\nTHIRD', width: 120, height: 22,
      fontSize: 24, minFontSize: 24, overflow,
      measureText: monospaceMeasure,
    });
    assert.equal(layout.lines.map(line => line.text).join('').replace(/\s/g, ''), 'FIRSTSECONDTHIRD');
    assert.equal(layout.visibleLineCount, 1);
    assert.equal(layout.overflowed, true);
  }
});

test('native text geometry rejects nonfinite and float32-out-of-range inputs before measuring', () => {
  const valid = { text: 'A', width: 100, height: 100, fontSize: 12 };
  for (const key of ['width', 'height', 'fontSize', 'minFontSize', 'lineHeight']) {
    for (const value of [Infinity, NaN, 1e308, 1e-320, 0, -1]) {
      assert.throws(() => layoutTextBlock({ ...valid, [key]: value,
        measureText: () => assert.fail('Invalid geometry reached font metrics'),
      }), TypeError, `${key}=${value}`);
    }
  }
  for (const maxLines of [0, -1, 1.5, NaN]) {
    assert.throws(() => layoutTextBlock({ ...valid, maxLines }), TypeError);
  }
});

test('explicit AutoFit of a huge finite size uses bounded work and retains every character', () => {
  let measured = 0;
  const layout = layoutTextBlock({
    text: 'A B C D', width: 10, height: 10, fontSize: 1e9, minFontSize: 4,
    overflow: 'shrink', measureText: (text, size) => { measured += 1; return text.length * size; },
  });
  assert.ok(measured < 1000, `Unexpected layout work: ${measured}`);
  assert.equal(layout.fontSize, 4);
  assert.equal(layout.lines.map(line => line.text).join('').replace(/\s/g, ''), 'ABCD');
});

test('bounded AutoFit selects the same half-point step as deterministic linear search', () => {
  for (const fontSize of [12, 17.123, 24.006, 38.9]) {
    for (const width of [12, 30, 80]) {
      for (const height of [12, 30, 90]) {
        const options = { text: 'alpha beta\nABCD 👨‍👩‍👧‍👦', width, height, fontSize,
          minFontSize: 4.125, measureText: monospaceMeasure };
        let size = fontSize;
        let expected;
        do {
          expected = layoutTextBlock({ ...options, fontSize: size, overflow: 'visible' });
          if (!expected.overflowed || size <= options.minFontSize) break;
          size = Math.max(options.minFontSize, Math.round((size - 0.5) * 100) / 100);
        } while (true);
        assert.deepEqual(layoutTextBlock({ ...options, overflow: 'shrink' }), expected);
      }
    }
  }
});

test('only explicitly chosen AutoFit scales an oversized single glyph or line', () => {
  for (const bounds of [{ width: 5, height: 100 }, { width: 100, height: 6 }]) {
    const options = { text: 'W', ...bounds, fontSize: 12, minFontSize: 4, measureText: monospaceMeasure };
    for (const overflow of ['visible', 'clip']) {
      const layout = layoutTextBlock({ ...options, overflow });
      assert.equal(layout.fontSize, 12);
      assert.equal(layout.overflowed, true);
      assert.equal(layout.lines[0].text, 'W');
    }
    const fitted = layoutTextBlock({ ...options, overflow: 'shrink' });
    assert.equal(fitted.fontSize, 5);
    assert.equal(fitted.overflowed, false);
  }
});

test('invalid font metrics fail closed instead of producing native nonfinite coordinates', () => {
  for (const measureText of [() => Infinity, () => NaN, () => -1]) {
    for (const text of ['A', '\n']) {
      assert.throws(() => layoutTextBlock({ text, width: 100, height: 10,
        fontSize: 12, overflow: 'clip', measureText }), RangeError);
    }
  }
});

test('derived line geometry must remain representable after multiplication and accumulation', () => {
  const valid = { text: 'A', width: 100, height: 100, fontSize: 12, overflow: 'visible', measureText: () => 1 };
  assert.throws(() => layoutTextBlock({ ...valid, width: 3e38, height: 3e38,
    fontSize: 3e38, minFontSize: 3e38, lineHeight: 3e38 }), RangeError);
  assert.throws(() => layoutTextBlock({ ...valid, fontSize: 1e-30, minFontSize: 1e-30, lineHeight: 1e-30 }), RangeError);
  assert.throws(() => layoutTextBlock({ ...valid, text: 'A\nB', height: 3e38,
    fontSize: 3e38, lineHeight: 1 }), RangeError);
  assert.throws(() => layoutTextBlock({ ...valid, measureText: () => 1e100 }), RangeError);
});

test('visible or clipped small PDF text is not constrained by an unused AutoFit minimum', () => {
  for (const fontSize of [1, 2, 3]) {
    for (const overflow of ['visible', 'clip']) {
      const layout = layoutTextBlock({ text: 'fine print', width: 100, height: 100,
        fontSize, minFontSize: 4, overflow, measureText: monospaceMeasure });
      assert.equal(layout.fontSize, fontSize);
      assert.equal(layout.lines[0].text, 'fine print');
    }
  }
});

test('only known layout validation failures are eligible for recoverable transaction rejection', () => {
  assert.throws(() => layoutTextBlock({ text: 'A', width: Infinity, height: 100, fontSize: 12 }),
    error => isTextLayoutValidationError(error));
  assert.equal(isTextLayoutValidationError(new TypeError('Unexpected implementation failure')), false);
  const unexpected = new Error('Font measurement unexpectedly failed');
  assert.throws(() => layoutTextBlock({ text: 'A', width: 100, height: 100, fontSize: 12,
    measureText: () => { throw unexpected; } }), error => error === unexpected && !isTextLayoutValidationError(error));
});

test('mixed line metrics keep top lines independent and preserve the legacy uniform layout', () => {
  const options = { text: 'small\nLARGE', width: 200, height: 100, fontSize: 28,
    lineHeight: 1.2, overflow: 'visible', measureText: value => value.length * 5 };
  const legacy = layoutTextBlock(options);
  assert.equal(legacy.lines[0].baselineY, 28);
  assert.equal(legacy.lines[1].baselineY, 61.6);
  const lineMetric = (_value, size, start) => (start === 0 ? 10 : 28) * (size / 28);
  const mixed = layoutTextBlock({ ...options, measureLineFontSize: lineMetric });
  assert.equal(mixed.lines[0].baselineY, 10,
    'A larger later line does not move the first top-aligned baseline.');
  assert.equal(mixed.lines[1].baselineY, 40);
  assert.equal(mixed.blockHeight, 45.6);
  const bottom = layoutTextBlock({ ...options, verticalAlign: 'bottom', measureLineFontSize: lineMetric });
  assert.equal(bottom.lines[0].baselineY, 64.4);
  assert.equal(bottom.lines[1].baselineY, 94.4);
});

test('justified lines fill the frame through their spaces and a paragraph end keeps its natural width', () => {
  const { lines } = layoutTextBlock({
    text: 'aa bb cc dd ee ff gg\nhh ii', width: 60, height: 200, fontSize: 6, align: 'justify',
    measureText: monospaceMeasure,
  });
  assert.deepEqual(lines.map(line => line.text), ['aa bb cc', 'dd ee ff', 'gg', 'hh ii']);
  assert.deepEqual(lines.map(line => line.wordSpacing), [6, 6, undefined, undefined]);
  assert.equal(lines[0].x, 0);
  assert.equal(lines[0].width, 60);
  assert.equal(lines[2].width, 12);
});

test('a justified line without a space or wider than its frame keeps its natural width', () => {
  const { lines } = layoutTextBlock({
    text: 'aaaaaaaaaaaa bb', width: 30, height: 200, fontSize: 6, align: 'justify', measureText: monospaceMeasure,
  });
  assert.ok(lines.every(line => line.wordSpacing === undefined));
});

// 1312.6114v1.pdf, "estimator of the … optimized w.r.t. all" in Liberation Sans: the whole line fits, its first words alone counted as wider.
test('a paragraph that fits as a whole is one line, also when a part of it measures wider', () => {
  const text = 'aaa bbb ccc';
  const measureText = value => (value === text ? 100 : value.length * 11);
  const lines = width => layoutTextBlock({ text, width, height: 60, fontSize: 10, measureText }).lines.map(line => line.text);
  assert.deepEqual(lines(100), [text]);
  assert.deepEqual(lines(99), ['aaa bbb', 'ccc']);
  assert.deepEqual(layoutTextBlock({ text: `${text}  \n${text}`, width: 100, height: 60, fontSize: 10, measureText }).lines.map(line => [line.text, line.sourceStart, line.sourceEnd]),
    [[text, 0, 11], [text, 14, 25]]);
});
