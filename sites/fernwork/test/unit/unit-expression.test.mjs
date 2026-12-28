import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeMathExpression } from '../../tools/js/calculator-core.js';
import { describeQuantity, evaluateWithUnits, splitConversion } from '../../tools/js/unit-expression.js';

// The calculator loads mathjs as a UMD script; evaluate it the same way here.
const source = readFileSync(new URL('../../tools/vendor/calculator/mathjs-15.2.0.js', import.meta.url), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', source)(mod, mod.exports);

function calculator() {
  const math = mod.exports.create();
  math.config({ number: 'BigNumber', precision: 512 });
  const parser = math.parser();
  return (text) => {
    const { value, notes } = evaluateWithUnits(math, text, {
      normalize: (input) => normalizeMathExpression(input),
      evaluateNode: (node) => node.compile().evaluate(parser.getAllAsMap()),
      scope: Object.fromEntries(parser.getAllAsMap()),
    });
    return { ...describeQuantity(math, value), notes };
  };
}

const calc = calculator();
const text = (input) => calc(input).text;

test('units follow their numbers, with or without a space, and keep the first unit of a sum', () => {
  assert.equal(text('5 cm + 3 in'), '12.62 cm');
  assert.equal(text('5cm+3in'), '12.62 cm');
  assert.equal(text('1,5 kg + 300 g'), '1.8 kg');
  assert.equal(text('5 m * 3 m'), '15 m²');
  assert.equal(text('3 m * 4 m * 2 m'), '24 m³');
  assert.equal(text('230 V * 10 A'), '2300 W');
  assert.equal(text('8 h * 15 €/h'), '120 €');
});

test('quantities written side by side are one quantity', () => {
  assert.equal(text('5 ft 3 in to cm'), '160.02 cm');
  assert.equal(text('1h 30min'), '1.5 h');
  assert.equal(text('1 Std 15 Min'), '1.25 h');
  assert.equal(text('2 * 1h 30min'), '3 h');
});

test('min, h and friends are units after a number but functions stay functions', () => {
  assert.equal(text('30 min + 2 h'), '150 min');
  assert.equal(text('5 km / 50 min'), '6 km/h');
  assert.equal(text('min(3, 5)'), '3');
  assert.equal(text('std(2, 4, 6)'), '2');
});

test('a number without a unit takes the unit of the other side in + and −, and says so', () => {
  const sum = calc('5 ft + 3');
  assert.equal(sum.text, '8 ft');
  assert.deepEqual(sum.notes, ['3 read as ft']);
  assert.equal(text('3 + 5 kg'), '8 kg');
  assert.equal(text('20 °C + 5'), '25 °C');
  assert.equal(text('5 to cm'), '5 cm');
});

test('to, in, →, = and German words convert', () => {
  assert.equal(text('100 km/h to m/s'), '27.7777777778 m/s');
  assert.equal(text('1 m in cm'), '100 cm');
  assert.equal(text('20 °C to °F'), '68 °F');
  assert.equal(text('20°C → °F'), '68 °F');
  assert.equal(text('5 Zoll = cm'), '12.7 cm');
  assert.equal(text('2 Tage nach h'), '48 h');
  assert.equal(text('60 mph to kmh'), '96.56064 km/h');
  assert.equal(text('5 qm'), '5 m²');
  assert.equal(text('1 ha to m^2'), '10000 m²');
  assert.equal(text('10 kn to km/h'), '18.52 km/h');
  assert.equal(text('100 PS to kW'), '73.549875 kW');
  assert.equal(text('1 tsp to ml'), '5 ml');
});

test('percent of and percent added work like a desk calculator', () => {
  assert.equal(text('10 % of 50'), '5');
  assert.equal(text('50 + 10%'), '55');
});

test('assignments stay assignments and are not read as conversions', () => {
  assert.deepEqual(splitConversion('x = 5'), { source: 'x = 5', target: '' });
  assert.deepEqual(splitConversion('f(x) = sin x'), { source: 'f(x) = sin x', target: '' });
  assert.deepEqual(splitConversion('5 ft 3 in in cm'), { source: '5 ft 3 in', target: 'cm' });
  assert.equal(text('a = 3 m'), '3 m');
});

test('mismatched units explain themselves in one sentence', () => {
  assert.throws(() => calc('5 kg + 3 m'), { message: 'kg (mass) and m (length) can’t be added or compared.' });
  assert.throws(() => calc('5 km to kg'), { message: 'Can’t convert km (length) to kg (mass).' });
  assert.throws(() => calc('5 € to $'), /without exchange rates/);
});

test('results offer readable alternatives and a clock reading for durations', () => {
  const height = calc('5 ft 3 in to cm');
  assert.deepEqual(height.alternatives.map(item => item.label), ['1600.2 mm', '1.6002 m', '63 in', '5.25 ft']);
  assert.equal(calc('30 min + 2 h').composite, '2 h 30 min');
  // A rate that only shares a dimension with a catalogue (l/km is an area) gets no odd suggestions.
  assert.deepEqual(calc('8 l / 100 km').alternatives, []);
  assert.equal(text('8 l / 100 km'), '0.08 l/km');
});
