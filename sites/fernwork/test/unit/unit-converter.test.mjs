import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CATEGORIES,
  DEFAULT_UNITS,
  convert,
  convertDetailed,
  conversionFormula,
  evaluateArithmetic,
  findUnit,
  formatEditableNumber,
  parseDms,
  parseFreeformQuery,
  parseLocaleNumber,
} from '../../tools/js/unit-converter.js';

// Independent reference values from NIST SP 811 Appendix B, exact SI
// definitions, the exact international yard/pound agreements, and IEC 80000
// binary prefixes. Derived area/volume entries are intentionally expanded
// here instead of reading the product's base factors.
const REFERENCE_FACTORS = {
  length: { mm: .001, cm: .01, m: 1, km: 1000, in: .0254, ft: .3048, yd: .9144, mi: 1609.344, nmi: 1852, ly: 9460730472580800 },
  area: { mm2: 1e-6, cm2: 1e-4, m2: 1, km2: 1e6, in2: .00064516, ft2: .09290304, yd2: .83612736, acre: 4046.8564224, ha: 10000, mi2: 2589988.110336 },
  volume: { ml: .001, cl: .01, dl: .1, l: 1, m3: 1000, tsp: .00492892159375, tbsp: .01478676478125, floz: .0295735295625, cup: .2365882365, pint: .473176473, quart: .946352946, gal_us: 3.785411784, gal_uk: 4.54609, barrel: 158.987294928 },
  weight: { mg: 1e-6, g: .001, kg: 1, t: 1000, oz: .028349523125, lb: .45359237, stone: 6.35029318, ston: 907.18474, lton: 1016.0469088 },
  speed: { ms: 1, kmh: 1 / 3.6, mph: .44704, knots: 1852 / 3600, fts: .3048, mach: 343 },
  time: { ns: 1e-9, us: 1e-6, ms: .001, s: 1, min: 60, h: 3600, day: 86400, week: 604800, month: 31556952 / 12, year: 31556952 },
  pressure: { pa: 1, hpa: 100, kpa: 1000, mpa: 1e6, bar: 100000, mbar: 100, psi: 6894.757293168, atm: 101325, mmhg: 133.322387415, inhg: 3386.38815789 },
  energy: { j: 1, kj: 1000, mj: 1e6, cal: 4.184, kcal: 4184, wh: 3600, kwh: 3.6e6, btu: 1055.05585262, ev: 1.602176634e-19, ftlb: 1.3558179483314 },
  power: { w: 1, kw: 1000, mw: 1e6, hp_m: 735.49875, hp: 745.6998715822702, btuh: .2930710701722222, ftlbs: 1.3558179483314 },
  data: { bit: .125, kbit: 125, mbit: 125000, gbit: 125000000, byte: 1, kb: 1000, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15, kib: 1024, mib: 1048576, gib: 1073741824, tib: 1099511627776 },
  angle: { deg: 1, rad: 180 / Math.PI, grad: .9, arcmin: 1 / 60, arcsec: 1 / 3600, turn: 360 },
  frequency: { hz: 1, khz: 1000, mhz: 1e6, ghz: 1e9, rpm: 1 / 60, rads: 1 / (2 * Math.PI) },
};

function assertClose(actual, expected, tolerance = 1e-12) {
  const scale = Math.max(1, Math.abs(expected));
  assert.ok(Math.abs(actual - expected) <= tolerance * scale, `${actual} != ${expected}`);
}

test('all scalar factors match independent reference values', () => {
  for (const [category, units] of Object.entries(REFERENCE_FACTORS)) {
    for (const [unit, expected] of Object.entries(units)) {
      assertClose(CATEGORIES[category].units[unit].factor, expected);
    }
  }
  const referenced = Object.values(REFERENCE_FACTORS).reduce((sum, units) => sum + Object.keys(units).length, 0);
  assert.equal(referenced, 112);
});

test('offset, reciprocal and composite conversions handle their domains', () => {
  assertClose(convert(-40, 'c', 'f', 'temperature'), -40);
  assertClose(convert(0, 'k', 'c', 'temperature'), -273.15);
  assert.deepEqual(convertDetailed(-274, 'c', 'k', 'temperature'), {
    value: '',
    error: 'Temperature cannot be below absolute zero.',
  });
  assert.equal(convert(0, 'l100km', 'mpg_us', 'fuel'), Infinity);
  assert.equal(convert(0, 'kml', 'l100km', 'fuel'), Infinity);
  assert.deepEqual(convertDetailed(1e308, 'm', 'cm', 'length'), {
    value: '',
    error: 'The result is outside the supported range.',
  });
  assertClose(convert(8, 'l100km', 'mpg_us', 'fuel'), 29.4018229167, 1e-10);
  assertClose(convert(30, 'mpg_us', 'l100km', 'fuel'), 7.84048611111, 1e-10);
  assertClose(convert(100, 'percent', 'deg', 'angle'), 45);
  assertClose(parseDms(`12° 34' 56.7"`), 12.5824166667, 1e-10);
});

test('exact vertical and flat angles do not leak floating-point slope artifacts', () => {
  assert.equal(convert(90, 'deg', 'percent', 'angle'), Infinity);
  assert.equal(convert(-90, 'deg', 'riserun', 'angle'), -Infinity);
  assert.equal(convert(90, 'deg', 'ratio', 'angle'), 0);
  assert.equal(convert(180, 'deg', 'percent', 'angle'), 0);
  assert.equal(convert(Infinity, 'percent', 'deg', 'angle'), 90);
  assert.equal(convert(0, 'deg', 'ratio', 'angle'), Infinity);
  assert.equal(convert(Infinity, 'ratio', 'deg', 'angle'), 0);
});

test('editable number formatting never inserts grouping separators', () => {
  assert.equal(formatEditableNumber(1000), '1000');
  assert.equal(formatEditableNumber(3_600_000), '3600000');
  assert.equal(formatEditableNumber(Infinity), '∞');
  assert.equal(formatEditableNumber(-Infinity), '-∞');
  assert.equal(parseLocaleNumber('1,5'), 1.5);
  assert.ok(Number.isNaN(parseLocaleNumber('1.5junk')));
});

test('unit search resolves canonical labels, symbols and common aliases', () => {
  assert.deepEqual(DEFAULT_UNITS.length, ['m', 'ft']);
  assert.equal(findUnit('length', 'Foot (ft)'), 'ft');
  assert.equal(findUnit('length', 'feet'), 'ft');
  assert.equal(findUnit('weight', 'lbs'), 'lb');
  assert.equal(findUnit('temperature', 'centigrade'), 'c');
  assert.equal(findUnit('data', 'KiB'), 'kib');
  assert.equal(findUnit('length', 'unknown unit'), '');
});

test('free-text conversion supports compound units, arithmetic and decimal commas without eval', () => {
  assert.deepEqual(parseFreeformQuery('5 ft 3 in in cm', 'length'), {
    category: 'length', fromUnit: 'ft', toUnit: 'cm', sourceValue: 5.25, result: 160.02, error: '',
  });
  assert.deepEqual(parseFreeformQuery('(12 + 3) ft in m', 'length'), {
    category: 'length', fromUnit: 'ft', toUnit: 'm', sourceValue: 15, result: 4.572, error: '',
  });
  assert.equal(parseFreeformQuery('1,5 m to cm', 'length').result, 150);
  assert.equal(parseFreeformQuery('32 f in c', 'temperature').result, 0);
  assert.equal(evaluateArithmetic('2 × (3 + 4) / 2'), 7);
  assert.ok(Number.isNaN(evaluateArithmetic('globalThis.alert(1)')));
  assert.equal(parseFreeformQuery('5 ft in made-up', 'length').error, '“made-up” is not a length unit here. Try m, cm, ft, in.');
});

test('quick conversion reads the everyday spellings and explains unknown units (w13 units)', () => {
  const table = [
    ['1 gal in l', 'volume', 'gal_us', 'l', 3.785411784],
    ['1 gallon in l', 'volume', 'gal_us', 'l', 3.785411784],
    ['2 gallons to liters', 'volume', 'gal_us', 'l', 7.570823568],
    ['1 imperial gallon in l', 'volume', 'gal_uk', 'l', 4.54609],
    ['1 sq ft in m2', 'area', 'ft2', 'm2', 0.09290304],
    ['100 square feet in sq m', 'area', 'ft2', 'm2', 9.290304],
    ['1 ps in kw', 'power', 'hp_m', 'kw', 0.73549875],
    ['1 horsepower in kw', 'power', 'hp', 'kw', 0.7456998715822702],
    ['8 mbit in mb', 'data', 'mbit', 'mb', 1],
    ['100 mbps in mb', 'data', 'mbit', 'mb', 12.5],
    ['30 mpg in l/100km', 'fuel', 'mpg_us', 'l100km', 235.2145833333333 / 30],
    ['8 l/100km in mpg', 'fuel', 'l100km', 'mpg_us', 235.2145833333333 / 8],
    ['1e-7 m in mm', 'length', 'm', 'mm', 1e-4],
  ];
  for (const [query, category, fromUnit, toUnit, result] of table) {
    const parsed = parseFreeformQuery(query, category);
    assert.equal(parsed.error, '', query);
    assert.deepEqual([parsed.fromUnit, parsed.toUnit], [fromUnit, toUnit], query);
    assertClose(parsed.result, result, 1e-9);
  }
  assert.equal(parseFreeformQuery('1 kg in m', 'length').error, '“kg” is a weight unit. Switch to Weight to convert it.');
  assert.equal(parseFreeformQuery('1 fet in m', 'length').error, '“fet” is not a unit here. Did you mean ft?');
  assert.equal(parseFreeformQuery('3 zz in l', 'volume').error, '“zz” is not a volume unit here. Try L, mL, cup US, gal US.');
});

test('conversion formulas describe linear, offset and reciprocal pairs', () => {
  assert.equal(conversionFormula('ft', 'cm', 'length'), 'cm = ft × 30.48');
  assert.equal(conversionFormula('c', 'f', 'temperature'), '°F = °C × 9/5 + 32');
  assert.equal(conversionFormula('l100km', 'mpg_us', 'fuel'), 'mpg US = 235.2145833 ÷ L/100km');
  assert.equal(conversionFormula('l100km', 'kml', 'fuel'), 'km/L = 100 ÷ L/100km');
});
