import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  friendlyCalculationError,
  installLogarithms,
  normalizeGraphExpression,
  normalizeMathExpression,
  resultToExpressionText,
} from '../../tools/js/calculator-core.js';

test('calculator normalization accepts common localized notation', () => {
  assert.equal(normalizeMathExpression('1,5 + 2,5', '.'), '1.5 + 2.5');
  assert.equal(normalizeMathExpression('1,000 + 2', '.'), '1000 + 2');
  assert.equal(normalizeMathExpression('1.234,56 + 2', '.'), '1234.56 + 2');
  assert.equal(normalizeMathExpression('1.000.000 + 2', ','), '1000000 + 2');
  assert.equal(normalizeMathExpression('1.5 * 2', ','), '1.5 * 2');
  assert.equal(normalizeMathExpression('1.234,5 + 2', ','), '1234.5 + 2');
  assert.equal(normalizeMathExpression('0,125 * 2', ','), '0.125 * 2');
  assert.equal(normalizeMathExpression('1,000 + 2', ','), '1.000 + 2');
  assert.equal(normalizeMathExpression('max(1, 5)'), 'max(1, 5)');
  assert.equal(normalizeMathExpression('sin(180°)'), 'sin(180 deg)');
  assert.equal(normalizeMathExpression('2π + 4²'), '2pi + 4^(2)');
});

test('commas inside brackets and function arguments separate list items, not decimals', () => {
  assert.equal(normalizeMathExpression('[1, 2] + [3, 4]', '.'), '[1, 2] + [3, 4]');
  assert.equal(normalizeMathExpression('[1,2;3,4] * 2', '.'), '[1,2;3,4] * 2');
  assert.equal(normalizeMathExpression('[1,2;3,4] * 2', ','), '[1,2;3,4] * 2');
  assert.equal(normalizeMathExpression('max(1,5, 2)', ','), 'max(1,5, 2)');
  assert.equal(normalizeMathExpression('[1 000, 2]', '.'), '[1000, 2]');
  assert.equal(normalizeMathExpression('max(1.000, 2)', ','), 'max(1000, 2)');
  // Outside list context a comma is still a decimal comma or a grouping separator.
  assert.equal(normalizeMathExpression('1,5 + 2,5', ','), '1.5 + 2.5');
  assert.equal(normalizeMathExpression('(1,5) * 2', ','), '(1.5) * 2');
});

test('decimal-comma mode read a dot before three digits as a thousands separator', () => {
  assert.equal(normalizeMathExpression('1.000 * 2', ','), '1000 * 2');
  assert.equal(normalizeMathExpression('1.000,25 + 1', ','), '1000.25 + 1');
  assert.equal(normalizeMathExpression('250.000 / 4', ','), '250000 / 4');
  assert.equal(normalizeMathExpression('1.125 * 2', ','), '1125 * 2');
  assert.equal(normalizeMathExpression('0.125 * 2', ','), '0.125 * 2');
  assert.equal(normalizeMathExpression('1.25 * 2', ','), '1.25 * 2');
  assert.equal(normalizeMathExpression('1.0000 * 2', ','), '1.0000 * 2');
  assert.equal(normalizeMathExpression('1.000 * 2', '.'), '1.000 * 2');
});

test('results inserted back into an expression keep their value in decimal-comma mode', () => {
  assert.equal(resultToExpressionText('1.125', ','), '1.1250');
  assert.equal(normalizeMathExpression(resultToExpressionText('1.125', ','), ','), '1.1250');
  assert.equal(resultToExpressionText('-1.125', ','), '-1.1250');
  assert.equal(resultToExpressionText('1.5', ','), '1.5');
  assert.equal(resultToExpressionText('1234.567', ','), '1234.567');
  assert.equal(resultToExpressionText('1.125', '.'), '1.125');
});

test('graph normalization keeps symbolic x and removes the left hand side', () => {
  assert.equal(normalizeGraphExpression('f(x) = 27x² + 3x'), '27x^(2) + 3x');
});

test('parser failures receive concise user-facing messages', () => {
  assert.match(friendlyCalculationError(new Error('Undefined function wat')), /Unknown name “wat”/);
  assert.equal(
    friendlyCalculationError(new Error('Unexpected end of expression')),
    'The expression is incomplete or has invalid syntax.',
  );
  assert.match(friendlyCalculationError(new Error('Result is not finite.')), /not finite/);
});

test('the decimal separator is a dot by default, whatever the browser locale says', () => {
  assert.equal(normalizeMathExpression('1.000 * 2'), '1.000 * 2');
  assert.equal(normalizeMathExpression('1.125 * 2'), '1.125 * 2');
  assert.equal(normalizeMathExpression('1.000 * 2', 'de-DE'), '1.000 * 2');
  assert.equal(resultToExpressionText('1.125'), '1.125');
});

// The grapher loads mathjs as a UMD script into a bare instance; evaluate it the same way here.
const mathSource = readFileSync(new URL('../../tools/vendor/calculator/mathjs-15.2.0.js', import.meta.url), 'utf8');
const mathModule = { exports: {} };
new Function('module', 'exports', mathSource)(mathModule, mathModule.exports);

test('the grapher plots every common function, ln included (w13 grapher)', () => {
  const math = installLogarithms(mathModule.exports.create());
  const table = [
    // [what the user types, reference at x]
    ['ln(x)', Math.log],
    ['ln x', Math.log],
    ['log(x)', Math.log10],
    ['log10(x)', Math.log10],
    ['log2(x)', Math.log2],
    ['log(x, 2)', Math.log2],
    ['exp(x)', Math.exp],
    ['e^x', x => Math.E ** x],
    ['sqrt(x)', Math.sqrt],
    ['cbrt(x)', Math.cbrt],
    ['abs(x - 3)', x => Math.abs(x - 3)],
    ['|x - 3|', x => Math.abs(x - 3)],
    ['floor(x)', Math.floor],
    ['ceil(x)', Math.ceil],
    ['round(x)', Math.round],
    ['sin(x)', Math.sin], ['cos(x)', Math.cos], ['tan(x)', Math.tan],
    ['sin x', Math.sin], ['cos 2x', x => Math.cos(2 * x)],
    ['asin(x/10)', x => Math.asin(x / 10)], ['acos(x/10)', x => Math.acos(x / 10)], ['atan(x)', Math.atan],
    ['sinh(x)', Math.sinh], ['cosh(x)', Math.cosh], ['tanh(x)', Math.tanh],
    ['asinh(x)', Math.asinh], ['acosh(x)', Math.acosh], ['atanh(x/10)', x => Math.atanh(x / 10)],
    ['pi * x', x => Math.PI * x],
    ['2pi x', x => 2 * Math.PI * x],
    ['π x', x => Math.PI * x],
    ['x^2 - 3x + 1', x => x ** 2 - 3 * x + 1],
    ['x**2', x => x ** 2],
    ['x²', x => x ** 2],
    ['2x', x => 2 * x],
    ['2 sin(x)', x => 2 * Math.sin(x)],
    ['x(x+1)', x => x * (x + 1)],
    ['3x(x-1)', x => 3 * x * (x - 1)],
    ['(x+1)(x-1)', x => (x + 1) * (x - 1)],
    ['y = 1/x', x => 1 / x],
    ['f(x) = sin(x) / x', x => Math.sin(x) / x],
    ['sqrt(x)', Math.sqrt],
    ['√x', Math.sqrt],
    ['exp(-x^2)', x => Math.exp(-(x ** 2))],
    ['max(x, 1)', x => Math.max(x, 1)],
    ['sign(x)', Math.sign],
  ];
  const wrong = [];
  for (const [expression, reference] of table) {
    const compiled = math.compile(normalizeGraphExpression(expression));
    for (const x of [0.5, 2, 7.25]) {
      const value = Number(compiled.evaluate({ x }));
      if (Number.isNaN(reference(x)) && Number.isNaN(value)) continue;
      if (!(Math.abs(value - reference(x)) <= 1e-9 * Math.max(1, Math.abs(reference(x))))) wrong.push([expression, x, value, reference(x)]);
    }
  }
  assert.deepEqual(wrong, []);
});

test('calculator spellings from other tools: 2**10, √9, nCr, nPr (w13 calculator)', () => {
  const math = installLogarithms(mathModule.exports.create());
  const evaluate = text => Number(math.evaluate(normalizeMathExpression(text)));
  assert.equal(evaluate('2**10'), 1024);
  assert.equal(evaluate('√9'), 3);
  assert.equal(evaluate('√(16) + 1'), 5);
  assert.equal(evaluate('nCr(5,2)'), 10);
  assert.equal(evaluate('nPr(5,2)'), 20);
  assert.equal(evaluate('ln(e)'), 1);
  assert.equal(evaluate('log(1000)'), 3);
  assert.equal(evaluate('log(8, 2)'), 3);
  assert.equal(normalizeGraphExpression('exp(x) + max(x, 2)'), 'exp(x) + max(x, 2)');
  assert.equal(normalizeGraphExpression('sin x^2'), 'sin x^2');
});
