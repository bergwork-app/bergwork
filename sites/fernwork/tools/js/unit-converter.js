/**
 * Fernwork — Unit Converter
 * 14 categories with bidirectional conversion (one #hash tab each), plus the conversion-pair pages
 * (tools/<slug>.html, see unit-pairs.js) that open the same converter focused on one pair.
 */

import { copyToClipboard } from '../../assets/utils.js';
import { icon as kitIcon } from '../../assets/kit/icons.js';
import { pairBySlug, pairFor, pairsOf } from './unit-pairs.js';
import { UNIT_ALIASES as EXPRESSION_ALIASES, displayUnits } from './unit-expression.js';

function slopeTangent(degrees) {
  const radians = degrees * Math.PI / 180;
  const sine = Math.sin(radians);
  const cosine = Math.cos(radians);
  if (Math.abs(cosine) < 1e-14) return Math.sign(sine || 1) * Infinity;
  if (Math.abs(sine) < 1e-14) return 0;
  return sine / cosine;
}

// ─── Conversion Data ────────────────────────────────────────────────
// Each category uses a "base unit". All units define a factor:
//   value_in_base = value * factor   (for simple multiplication categories)
// Temperature uses custom toBase/fromBase functions.

// Sources for the constants below:
// - NIST SP 811, Appendix B: https://www.nist.gov/pml/special-publication-811/
//   nist-guide-si-appendix-b-conversion-factors
// - Exact SI definitions (including c and the electronvolt):
//   https://www.nist.gov/pml/special-publication-330/sp-330-section-4
// - IEC binary prefixes: https://physics.nist.gov/cuu/Units/binary.html
// International inch/yard/mile and avoirdupois pound are exact. US liquid
// measures derive from the exact 231 in³ gallon; the Imperial gallon is
// exactly 4.54609 L. A light-year uses the exact speed of light and a Julian
// year of 365.25 days. Calendar month/year entries use the Gregorian mean.
export const CATEGORIES = {
  length: {
    name: 'Length', icon: 'ruler', baseUnit: 'm',
    units: {
      mm:   { name: 'Millimeter', symbol: 'mm', factor: 0.001 },
      cm:   { name: 'Centimeter', symbol: 'cm', factor: 0.01 },
      m:    { name: 'Meter', symbol: 'm', factor: 1 },
      km:   { name: 'Kilometer', symbol: 'km', factor: 1000 },
      in:   { name: 'Inch', symbol: 'in', factor: 0.0254 },
      ft:   { name: 'Foot', symbol: 'ft', factor: 0.3048 },
      yd:   { name: 'Yard', symbol: 'yd', factor: 0.9144 },
      mi:   { name: 'Mile', symbol: 'mi', factor: 1609.344 },
      nmi:  { name: 'Nautical Mile', symbol: 'nmi', factor: 1852 },
      ly:   { name: 'Light-year', symbol: 'ly', factor: 9_460_730_472_580_800 }
    }
  },
  area: {
    name: 'Area', icon: 'square-dashed', baseUnit: 'm²',
    units: {
      mm2:  { name: 'Square Millimeter', symbol: 'mm²', factor: 1e-6 },
      cm2:  { name: 'Square Centimeter', symbol: 'cm²', factor: 1e-4 },
      m2:   { name: 'Square Meter', symbol: 'm²', factor: 1 },
      km2:  { name: 'Square Kilometer', symbol: 'km²', factor: 1e6 },
      in2:  { name: 'Square Inch', symbol: 'in²', factor: 6.4516e-4 },
      ft2:  { name: 'Square Foot', symbol: 'ft²', factor: 0.09290304 },
      yd2:  { name: 'Square Yard', symbol: 'yd²', factor: 0.83612736 },
      acre: { name: 'Acre', symbol: 'acre', factor: 4046.8564224 },
      ha:   { name: 'Hectare', symbol: 'ha', factor: 10000 },
      mi2:  { name: 'Square Mile', symbol: 'mi²', factor: 2_589_988.110336 }
    }
  },
  volume: {
    name: 'Volume', icon: 'flask-conical', baseUnit: 'L',
    units: {
      ml:      { name: 'Milliliter', symbol: 'mL', factor: 0.001 },
      cl:      { name: 'Centiliter', symbol: 'cL', factor: 0.01 },
      dl:      { name: 'Deciliter', symbol: 'dL', factor: 0.1 },
      l:       { name: 'Liter', symbol: 'L', factor: 1 },
      m3:      { name: 'Cubic Meter', symbol: 'm³', factor: 1000 },
      tsp:     { name: 'Teaspoon (US)', symbol: 'tsp US', factor: 0.00492892159375 },
      tbsp:    { name: 'Tablespoon (US)', symbol: 'tbsp US', factor: 0.01478676478125 },
      floz:    { name: 'Fluid Ounce (US)', symbol: 'fl oz US', factor: 0.0295735295625 },
      cup:     { name: 'Cup (US)', symbol: 'cup US', factor: 0.2365882365 },
      pint:    { name: 'Pint (US)', symbol: 'pt US', factor: 0.473176473 },
      quart:   { name: 'Quart (US)', symbol: 'qt US', factor: 0.946352946 },
      gal_us:  { name: 'Gallon (US)', symbol: 'gal US', factor: 3.785411784 },
      gal_uk:  { name: 'Gallon (UK)', symbol: 'gal UK', factor: 4.54609 },
      barrel:  { name: 'Barrel (oil)', symbol: 'bbl', factor: 158.987294928 }
    }
  },
  weight: {
    name: 'Weight', icon: 'scale', baseUnit: 'kg',
    units: {
      mg:    { name: 'Milligram', symbol: 'mg', factor: 1e-6 },
      g:     { name: 'Gram', symbol: 'g', factor: 0.001 },
      kg:    { name: 'Kilogram', symbol: 'kg', factor: 1 },
      t:     { name: 'Metric Ton', symbol: 't', factor: 1000 },
      oz:    { name: 'Ounce', symbol: 'oz', factor: 0.028349523125 },
      lb:    { name: 'Pound', symbol: 'lb', factor: 0.45359237 },
      stone: { name: 'Stone', symbol: 'st', factor: 6.35029318 },
      ston:  { name: 'Short Ton (US)', symbol: 'sh tn', factor: 907.18474 },
      lton:  { name: 'Long Ton (UK)', symbol: 'lg tn', factor: 1016.0469088 }
    }
  },
  temperature: {
    name: 'Temperature', icon: 'thermometer', baseUnit: 'K', custom: true,
    units: {
      c: { name: 'Celsius', symbol: '°C',
        toBase: v => v + 273.15,
        fromBase: v => v - 273.15
      },
      f: { name: 'Fahrenheit', symbol: '°F',
        toBase: v => (v - 32) * 5/9 + 273.15,
        fromBase: v => (v - 273.15) * 9/5 + 32
      },
      k: { name: 'Kelvin', symbol: 'K',
        toBase: v => v,
        fromBase: v => v
      },
      r: { name: 'Rankine', symbol: '°R',
        toBase: v => v * 5/9,
        fromBase: v => v * 9/5
      }
    }
  },
  speed: {
    name: 'Speed', icon: 'gauge', baseUnit: 'm/s',
    units: {
      ms:    { name: 'Meters per Second', symbol: 'm/s', factor: 1 },
      kmh:   { name: 'Kilometers per Hour', symbol: 'km/h', factor: 1/3.6 },
      mph:   { name: 'Miles per Hour', symbol: 'mph', factor: 0.44704 },
      knots: { name: 'Knots', symbol: 'kn', factor: 1852 / 3600 },
      fts:   { name: 'Feet per Second', symbol: 'ft/s', factor: 0.3048 },
      mach:  { name: 'Mach (air at 20 °C)', symbol: 'Ma', factor: 343 }
    }
  },
  time: {
    name: 'Time', icon: 'timer', baseUnit: 's',
    units: {
      ns:    { name: 'Nanosecond', symbol: 'ns', factor: 1e-9 },
      us:    { name: 'Microsecond', symbol: 'µs', factor: 1e-6 },
      ms:    { name: 'Millisecond', symbol: 'ms', factor: 0.001 },
      s:     { name: 'Second', symbol: 's', factor: 1 },
      min:   { name: 'Minute', symbol: 'min', factor: 60 },
      h:     { name: 'Hour', symbol: 'h', factor: 3600 },
      day:   { name: 'Day', symbol: 'day', factor: 86400 },
      week:  { name: 'Week', symbol: 'wk', factor: 604800 },
      month: { name: 'Month (avg)', symbol: 'mo', factor: 2629746 },
      year:  { name: 'Year (avg)', symbol: 'yr', factor: 31556952 },
      ymdhms: {
        name: 'Y/M/D H:M:S',
        symbol: 'ymd h:m:s',
        composite: 'duration',
        example: '1y 2mo 3d 4h 5min 6s',
        parse: parseDurationParts,
        format: formatDurationParts,
        toBase: v => v,
        fromBase: v => v,
      }
    }
  },
  pressure: {
    name: 'Pressure', icon: 'wrench', baseUnit: 'Pa',
    units: {
      pa:   { name: 'Pascal', symbol: 'Pa', factor: 1 },
      hpa:  { name: 'Hectopascal', symbol: 'hPa', factor: 100 },
      kpa:  { name: 'Kilopascal', symbol: 'kPa', factor: 1000 },
      mpa:  { name: 'Megapascal', symbol: 'MPa', factor: 1e6 },
      bar:  { name: 'Bar', symbol: 'bar', factor: 100000 },
      mbar: { name: 'Millibar', symbol: 'mbar', factor: 100 },
      psi:  { name: 'PSI', symbol: 'psi', factor: 6894.757293168 },
      atm:  { name: 'Atmosphere', symbol: 'atm', factor: 101325 },
      mmhg: { name: 'mmHg (conventional)', symbol: 'mmHg', factor: 133.322387415 },
      inhg: { name: 'inHg (conventional)', symbol: 'inHg', factor: 3386.38815789 }
    }
  },
  energy: {
    name: 'Energy', icon: 'zap', baseUnit: 'J',
    units: {
      j:    { name: 'Joule', symbol: 'J', factor: 1 },
      kj:   { name: 'Kilojoule', symbol: 'kJ', factor: 1000 },
      mj:   { name: 'Megajoule', symbol: 'MJ', factor: 1e6 },
      cal:  { name: 'Calorie', symbol: 'cal', factor: 4.184 },
      kcal: { name: 'Kilocalorie', symbol: 'kcal', factor: 4184 },
      wh:   { name: 'Watt-hour', symbol: 'Wh', factor: 3600 },
      kwh:  { name: 'Kilowatt-hour', symbol: 'kWh', factor: 3.6e6 },
      btu:  { name: 'BTU (IT)', symbol: 'BTU', factor: 1055.05585262 },
      ev:   { name: 'Electronvolt', symbol: 'eV', factor: 1.602176634e-19 },
      ftlb: { name: 'Foot-pound', symbol: 'ft·lb', factor: 1.3558179483314 }
    }
  },
  power: {
    name: 'Power', icon: 'plug-zap', baseUnit: 'W',
    units: {
      w:     { name: 'Watt', symbol: 'W', factor: 1 },
      kw:    { name: 'Kilowatt', symbol: 'kW', factor: 1000 },
      mw:    { name: 'Megawatt', symbol: 'MW', factor: 1e6 },
      hp_m:  { name: 'Horsepower (metric)', symbol: 'hp(M)', factor: 735.49875 },
      hp:    { name: 'Horsepower (mech)', symbol: 'hp', factor: 745.6998715822702 },
      btuh:  { name: 'BTU (IT)/hour', symbol: 'BTU/h', factor: 0.2930710701722222 },
      ftlbs: { name: 'Foot-pound/second', symbol: 'ft·lb/s', factor: 1.3558179483314 }
    }
  },
  data: {
    name: 'Data', icon: 'database', baseUnit: 'byte',
    units: {
      bit:  { name: 'Bit', symbol: 'bit', factor: 0.125 },
      kbit: { name: 'Kilobit (SI)', symbol: 'kbit', factor: 125 },
      mbit: { name: 'Megabit (SI)', symbol: 'Mbit', factor: 125000 },
      gbit: { name: 'Gigabit (SI)', symbol: 'Gbit', factor: 125000000 },
      byte: { name: 'Byte', symbol: 'B', factor: 1 },
      kb:   { name: 'Kilobyte (SI)', symbol: 'KB', factor: 1000 },
      mb:   { name: 'Megabyte (SI)', symbol: 'MB', factor: 1e6 },
      gb:   { name: 'Gigabyte (SI)', symbol: 'GB', factor: 1e9 },
      tb:   { name: 'Terabyte (SI)', symbol: 'TB', factor: 1e12 },
      pb:   { name: 'Petabyte (SI)', symbol: 'PB', factor: 1e15 },
      kib:  { name: 'Kibibyte (IEC)', symbol: 'KiB', factor: 1024 },
      mib:  { name: 'Mebibyte (IEC)', symbol: 'MiB', factor: 1048576 },
      gib:  { name: 'Gibibyte (IEC)', symbol: 'GiB', factor: 1073741824 },
      tib:  { name: 'Tebibyte (IEC)', symbol: 'TiB', factor: 1099511627776 }
    }
  },
  angle: {
    name: 'Angle & Slope', icon: 'angle', baseUnit: 'deg',
    units: {
      deg:       { name: 'Degree', symbol: '°', factor: 1 },
      dms:       {
        name: 'Degree / Minute / Second',
        symbol: '° ′ ″',
        composite: 'dms',
        example: '48° 8\' 12.345"',
        parse: parseDms,
        format: formatDms,
        toBase: v => v,
        fromBase: v => v,
      },
      rad:       { name: 'Radian', symbol: 'rad', factor: 180 / Math.PI },
      grad:      { name: 'Gradian', symbol: 'gon', factor: 0.9 },
      arcmin:    { name: 'Arcminute', symbol: '′', factor: 1/60 },
      arcsec:    { name: 'Arcsecond', symbol: '″', factor: 1/3600 },
      turn:      { name: 'Turn', symbol: 'turn', factor: 360 },
      percent: {
        name: 'Slope percent', symbol: '%',
        toBase: v => Math.atan(v / 100) * 180 / Math.PI,
        fromBase: v => slopeTangent(v) * 100,
      },
      permille: {
        name: 'Slope per mille', symbol: '‰',
        toBase: v => Math.atan(v / 1000) * 180 / Math.PI,
        fromBase: v => slopeTangent(v) * 1000,
      },
      ratio: {
        // Input / output is the "x" in 1:x.
        name: 'Ratio 1:x', symbol: '1:x',
        toBase: v => v === 0 ? 90 : !isFinite(v) ? 0 : Math.atan(1 / v) * 180 / Math.PI,
        fromBase: v => {
          const tangent = slopeTangent(v);
          if (tangent === 0) return Infinity;
          return !isFinite(tangent) ? 0 : 1 / tangent;
        },
      },
      riserun: {
        name: 'Rise / Run', symbol: 'rise/run',
        toBase: v => Math.atan(v) * 180 / Math.PI,
        fromBase: v => slopeTangent(v),
      },
    }
  },
  frequency: {
    name: 'Frequency', icon: 'radio', baseUnit: 'Hz',
    units: {
      hz:   { name: 'Hertz', symbol: 'Hz', factor: 1 },
      khz:  { name: 'Kilohertz', symbol: 'kHz', factor: 1000 },
      mhz:  { name: 'Megahertz', symbol: 'MHz', factor: 1e6 },
      ghz:  { name: 'Gigahertz', symbol: 'GHz', factor: 1e9 },
      rpm:  { name: 'RPM', symbol: 'rpm', factor: 1/60 },
      rads: { name: 'Radians/second', symbol: 'rad/s', factor: 1/(2*Math.PI) }
    }
  },
  fuel: {
    name: 'Fuel Economy', icon: 'fuel', baseUnit: 'km/l', custom: true,
    units: {
      l100km: { name: 'L/100km', symbol: 'L/100km',
        toBase: v => v === 0 ? Infinity : 100 / v,
        fromBase: v => v === 0 ? Infinity : 100 / v
      },
      mpg_us: { name: 'MPG (US)', symbol: 'mpg US',
        toBase: v => v * (1.609344 / 3.785411784),
        fromBase: v => v / (1.609344 / 3.785411784)
      },
      mpg_uk: { name: 'MPG (UK)', symbol: 'mpg UK',
        toBase: v => v * (1.609344 / 4.54609),
        fromBase: v => v / (1.609344 / 4.54609)
      },
      kml: { name: 'km/L', symbol: 'km/L',
        toBase: v => v,
        fromBase: v => v
      }
    }
  }
};

export const DEFAULT_UNITS = {
  length: ['m', 'ft'],
  area: ['m2', 'ft2'],
  volume: ['l', 'gal_us'],
  weight: ['kg', 'lb'],
  temperature: ['c', 'f'],
  speed: ['kmh', 'mph'],
  time: ['min', 'h'],
  pressure: ['bar', 'psi'],
  energy: ['kj', 'kcal'],
  power: ['kw', 'hp'],
  data: ['mb', 'mib'],
  angle: ['deg', 'rad'],
  frequency: ['hz', 'khz'],
  fuel: ['l100km', 'mpg_us'],
};

const UNIT_ALIASES = {
  length: {
    mm: ['millimetre', 'millimeters', 'millimetres'], cm: ['centimetre', 'centimeters', 'centimetres'],
    m: ['metre', 'meters', 'metres'], km: ['kilometre', 'kilometers', 'kilometres'],
    in: ['inch', 'inches', '"'], ft: ['foot', 'feet', "'"], yd: ['yards'], mi: ['miles'], nmi: ['nautical miles'], ly: ['light years'],
  },
  area: {
    mm2: ['sq mm', 'mm^2', 'square millimeters', 'square millimetres'], cm2: ['sq cm', 'cm^2', 'square centimeters', 'square centimetres'],
    m2: ['sq m', 'm^2', 'square meters', 'square metres'], km2: ['sq km', 'km^2', 'square kilometers', 'square kilometres'],
    in2: ['sq in', 'in^2', 'square inches'], ft2: ['sq ft', 'sq. ft', 'sq. ft.', 'ft^2', 'square feet'],
    yd2: ['sq yd', 'yd^2', 'square yards'], acre: ['acres'], ha: ['hectares'], mi2: ['sq mi', 'mi^2', 'square miles'],
  },
  volume: {
    ml: ['millilitres', 'milliliters'], l: ['litre', 'liters', 'litres', 'ltr'], m3: ['m^3', 'cubic meters', 'cubic metres'],
    tsp: ['teaspoons'], tbsp: ['tablespoons'], floz: ['fluid ounce', 'fluid ounces'], cup: ['cups'], pint: ['pints'], quart: ['quarts'],
    // A bare gallon is the US gallon (the converter's default); "imperial"/"uk" picks the other one.
    gal_us: ['gal', 'gallon', 'gallons', 'us gallon', 'us gallons'], gal_uk: ['imperial gallon', 'imperial gallons', 'uk gallon', 'uk gallons', 'imp gal'],
    barrel: ['barrels'],
  },
  weight: {
    g: ['grams'], kg: ['kilograms', 'kilos'], t: ['tonne', 'tonnes'], oz: ['ounces'],
    lb: ['pounds', 'lbs'], stone: ['stones'], ston: ['us ton', 'short tons'], lton: ['imperial ton', 'long tons'],
  },
  temperature: { c: ['celsius', 'centigrade'], f: ['fahrenheit'], k: ['kelvin'], r: ['rankine'] },
  speed: { ms: ['metres per second', 'meters per second'], kmh: ['kph'], mph: ['miles per hour'], knots: ['knot', 'kts'], fts: ['feet per second'] },
  time: { s: ['seconds', 'sec'], min: ['minutes', 'mins'], h: ['hours', 'hr'], day: ['days'], week: ['weeks'], month: ['months'], year: ['years', 'yr'] },
  power: {
    w: ['watts'], kw: ['kilowatts'], mw: ['megawatts'],
    hp_m: ['ps', 'pk', 'cv', 'metric horsepower'], hp: ['horsepower', 'bhp', 'mechanical horsepower'],
  },
  data: {
    bit: ['bits'], kbit: ['kilobits', 'kbps', 'kbit/s'], mbit: ['megabits', 'mbps', 'mbit/s'], gbit: ['gigabits', 'gbps', 'gbit/s'],
    byte: ['bytes'], kb: ['kilobytes'], mb: ['megabytes'], gb: ['gigabytes'], tb: ['terabytes'], kib: ['kibibytes'], mib: ['mebibytes'], gib: ['gibibytes'], tib: ['tebibytes'],
  },
  angle: { deg: ['degree', 'degrees'], rad: ['radians'], grad: ['gradians'], percent: ['slope'], turn: ['turns', 'revolutions'] },
  // A bare mpg is US mpg (the converter's default).
  fuel: { l100km: ['litres per 100km', 'liters per 100km', 'l/100 km'], mpg_us: ['mpg', 'miles per gallon', 'us mpg'], mpg_uk: ['imperial mpg', 'uk mpg'], kml: ['kilometres per litre', 'kilometers per liter'] },
};

const QUICK_UNITS = {
  length: ['m', 'cm', 'ft', 'in'], area: ['m2', 'ft2', 'acre', 'ha'],
  volume: ['l', 'ml', 'cup', 'gal_us'], weight: ['kg', 'g', 'lb', 'oz'],
  temperature: ['c', 'f', 'k'], speed: ['kmh', 'mph', 'ms', 'knots'],
  time: ['s', 'min', 'h', 'day'], pressure: ['bar', 'psi', 'kpa', 'atm'],
  energy: ['j', 'kj', 'kwh', 'kcal'], power: ['w', 'kw', 'hp'],
  data: ['mb', 'gb', 'mib', 'gib'], angle: ['deg', 'rad', 'percent'],
  frequency: ['hz', 'khz', 'mhz', 'ghz'], fuel: ['l100km', 'mpg_us', 'mpg_uk', 'kml'],
};

function normalizeUnitQuery(value) {
  return String(value ?? '').trim().toLocaleLowerCase('en-US').replace(/\s+/g, ' ');
}

function ownSearchTerms(categoryKey, unitKey) {
  const unit = CATEGORIES[categoryKey]?.units[unitKey];
  if (!unit) return [];
  const aliases = UNIT_ALIASES[categoryKey]?.[unitKey] || [];
  return [...new Set([unitKey, unit.name, unit.symbol, `${unit.name} (${unit.symbol})`, ...aliases].map(normalizeUnitQuery).filter(Boolean))];
}

const sharedAliasCache = new Map();
/** The calculator's spellings (Zoll, qm, kmh, Std, …) that name this unit, so both tools read the same words. */
function sharedAliases(categoryKey, unitKey) {
  const cacheKey = `${categoryKey}:${unitKey}`;
  if (!sharedAliasCache.has(cacheKey)) {
    const units = Object.keys(CATEGORIES[categoryKey]?.units || {});
    const words = Object.entries(EXPRESSION_ALIASES).filter(([, target]) => {
      const shown = normalizeUnitQuery(displayUnits(target));
      const plain = normalizeUnitQuery(target);
      return units.filter(key => ownSearchTerms(categoryKey, key).some(term => term === shown || term === plain))[0] === unitKey;
    }).map(([word]) => normalizeUnitQuery(word));
    sharedAliasCache.set(cacheKey, words);
  }
  return sharedAliasCache.get(cacheKey);
}

export function unitSearchTerms(categoryKey, unitKey) {
  return [...new Set([...ownSearchTerms(categoryKey, unitKey), ...sharedAliases(categoryKey, unitKey)])];
}

export function findUnit(categoryKey, query) {
  const normalized = normalizeUnitQuery(query);
  if (!normalized) return '';
  const units = CATEGORIES[categoryKey]?.units || {};
  const exact = Object.keys(units).find(key => unitSearchTerms(categoryKey, key).includes(normalized));
  if (exact) return exact;
  const matches = Object.keys(units).filter(key => unitSearchTerms(categoryKey, key).some(term => term.includes(normalized)));
  return matches.length === 1 ? matches[0] : '';
}

export function evaluateArithmetic(expression) {
  const input = String(expression ?? '').trim().replace(/,/g, '.').replace(/×/g, '*').replace(/÷/g, '/');
  const tokens = input.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[()+\-*/]/gi) || [];
  if (!input || tokens.join('') !== input.replace(/\s+/g, '')) return NaN;
  let index = 0;

  const factor = () => {
    const token = tokens[index++];
    if (token === '+') return factor();
    if (token === '-') return -factor();
    if (token === '(') {
      const value = expressionValue();
      if (tokens[index++] !== ')') return NaN;
      return value;
    }
    const value = Number(token);
    return Number.isFinite(value) ? value : NaN;
  };
  const term = () => {
    let value = factor();
    while (tokens[index] === '*' || tokens[index] === '/') {
      const operator = tokens[index++];
      const right = factor();
      value = operator === '*' ? value * right : value / right;
    }
    return value;
  };
  const expressionValue = () => {
    let value = term();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const operator = tokens[index++];
      const right = term();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };

  const value = expressionValue();
  return index === tokens.length && Number.isFinite(value) ? value : NaN;
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

/** Why a word is not a unit of this category: another category's unit, a likely typo, or the usual choices. */
export function unknownUnitMessage(categoryKey, word) {
  const cat = CATEGORIES[categoryKey];
  const normalized = normalizeUnitQuery(word);
  const shown = String(word).trim();
  for (const [key, other] of Object.entries(CATEGORIES)) {
    if (key === categoryKey) continue;
    if (Object.keys(other.units).some(unit => unitSearchTerms(key, unit).includes(normalized))) {
      return `“${shown}” is ${/^[aeiou]/i.test(other.name) ? 'an' : 'a'} ${other.name.toLowerCase()} unit. Switch to ${other.name} to convert it.`;
    }
  }
  let best = null;
  for (const unit of Object.keys(cat.units)) {
    for (const term of unitSearchTerms(categoryKey, unit)) {
      if (term.length < 2 || /[()]/.test(term)) continue;
      const distance = editDistance(normalized, term);
      if (distance <= Math.min(2, Math.floor(term.length / 2)) && (!best || distance < best.distance)) best = { unit, distance };
    }
  }
  const examples = (QUICK_UNITS[categoryKey] || Object.keys(cat.units).slice(0, 4)).map(unit => cat.units[unit].symbol).join(', ');
  if (best) return `“${shown}” is not a unit here. Did you mean ${cat.units[best.unit].symbol}?`;
  return `“${shown}” is not ${/^[aeiou]/i.test(cat.name) ? 'an' : 'a'} ${cat.name.toLowerCase()} unit here. Try ${examples}.`;
}

function unitTermPattern(categoryKey) {
  const terms = Object.keys(CATEGORIES[categoryKey].units)
    .flatMap(key => unitSearchTerms(categoryKey, key))
    .filter(term => !/[()]/.test(term))
    .sort((a, b) => b.length - a.length)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  return new RegExp(`(^|\\s)(${[...new Set(terms)].join('|')})(?=\\s|$)`, 'giu');
}

/**
 * `defaults` ({ fromUnit, toUnit }: the converter's current units) lets a query leave parts out: a bare number or
 * calculation ("1234.5", "12*3") uses both, "5 ft" keeps the current target unit.
 */
export function parseFreeformQuery(query, categoryKey = 'length', defaults = null) {
  const cat = CATEGORIES[categoryKey];
  if (!cat) return { error: 'Unknown conversion category.' };
  const input = String(query ?? '').trim();
  if (!input) return { error: '' };

  // Greedy source capture intentionally chooses the last separator, so the
  // inch in "5 ft 3 in in cm" remains part of the source quantity.
  const conversion = input.match(/^(.*\S)\s*(?:\s(?:in|into|to|as|nach)\s|→|->|=>|=)\s*(.+)$/i);
  const hasDefaults = Boolean(defaults && cat.units[defaults.fromUnit] && cat.units[defaults.toUnit]);
  if (!conversion && !hasDefaults) return { error: 'Use “in” or “to”, for example: 5 ft 3 in in cm.' };
  // "5ft" → "5 ft", but "1e-7 m" keeps its exponent.
  const source = (conversion ? conversion[1] : input).trim().replace(/(\d|\))(?![eE][+-]?\d)(?=[A-Za-z°µ])/g, '$1 ');
  let toUnit = conversion ? findUnit(categoryKey, conversion[2]) : defaults.toUnit;
  if (!toUnit && conversion[2].trim()) return { error: unknownUnitMessage(categoryKey, conversion[2]) };
  if (!toUnit) return { error: `Choose ${/^[aeiou]/i.test(cat.name) ? 'an' : 'a'} ${cat.name.toLowerCase()} unit after “in” or “to”.` };

  const matcher = unitTermPattern(categoryKey);
  const parts = [];
  let cursor = 0;
  let match;
  while ((match = matcher.exec(source))) {
    const expression = source.slice(cursor, match.index).trim();
    const unitKey = findUnit(categoryKey, match[2]);
    const value = evaluateArithmetic(expression);
    if (!unitKey || !Number.isFinite(value)) return { error: 'Check the number or calculation before each unit.' };
    parts.push({ value, unit: unitKey });
    cursor = matcher.lastIndex;
  }
  if (!parts.length && hasDefaults) {
    const value = evaluateArithmetic(source);
    if (Number.isFinite(value)) {
      parts.push({ value, unit: defaults.fromUnit });
      cursor = source.length;
    }
  }
  const unknown = source.slice(cursor).trim().replace(/^[\d\s.,+\-*/()]+/, '').trim();
  if (unknown && (!parts.length || source.slice(cursor).trim())) return { error: unknownUnitMessage(categoryKey, unknown) };
  if (!parts.length || source.slice(cursor).trim()) {
    return { error: conversion ? 'Add a source unit before “in” or “to”.' : 'Use “in” or “to”, for example: 5 ft 3 in in cm.' };
  }
  if (parts.length > 1 && cat.custom) return { error: `Compound ${cat.name.toLowerCase()} values are not supported.` };

  const fromUnit = parts[0].unit;
  // "5 ft" while converting m → ft means "5 ft in m", not "5 ft in ft".
  if (!conversion && fromUnit === toUnit && defaults.fromUnit !== toUnit) toUnit = defaults.fromUnit;
  const sourceValue = parts.reduce((total, part) => {
    const converted = convert(part.value, part.unit, fromUnit, categoryKey);
    return typeof converted === 'number' && Number.isFinite(converted) ? total + converted : NaN;
  }, 0);
  if (!Number.isFinite(sourceValue)) return { error: 'The source quantity is outside the supported range.' };
  const converted = convertDetailed(sourceValue, fromUnit, toUnit, categoryKey);
  if (converted.error) return { error: converted.error };
  return { category: categoryKey, fromUnit, toUnit, sourceValue, result: converted.value, error: '' };
}

const STORAGE_KEY = 'fernwork-unit-converter-v1';

function emptyStoredState() {
  return { version: 1, categories: {}, favorites: [], recent: [] };
}

function loadStoredState() {
  if (typeof localStorage === 'undefined') return emptyStoredState();
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!parsed || parsed.version !== 1) return emptyStoredState();
    return {
      version: 1,
      categories: parsed.categories && typeof parsed.categories === 'object' ? parsed.categories : {},
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites.slice(0, 24) : [],
      recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, 30) : [],
    };
  } catch {
    return emptyStoredState();
  }
}

function saveStoredState(state) {
  if (typeof localStorage === 'undefined') return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
}

function urlState(categoryKey) {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const fromUnit = params.get('from') || '';
  const toUnit = params.get('to') || '';
  if (!CATEGORIES[categoryKey]?.units[fromUnit] || !CATEGORIES[categoryKey]?.units[toUnit]) return null;
  return { fromUnit, toUnit, value: params.get('v') ?? '' };
}

function replaceUrlState(categoryKey, fromUnit, toUnit, value) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.set('from', fromUnit);
  url.searchParams.set('to', toUnit);
  if (String(value ?? '').trim()) url.searchParams.set('v', value);
  else url.searchParams.delete('v');
  url.hash = categoryKey;
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

export function conversionFormula(fromKey, toKey, categoryKey) {
  const cat = CATEGORIES[categoryKey];
  const from = cat?.units[fromKey];
  const to = cat?.units[toKey];
  if (!from || !to) return '';
  if (fromKey === toKey) return `${to.symbol} = ${from.symbol}`;
  const temperature = {
    'c:f': '°F = °C × 9/5 + 32', 'f:c': '°C = (°F − 32) × 5/9',
    'c:k': 'K = °C + 273.15', 'k:c': '°C = K − 273.15',
    'f:k': 'K = (°F − 32) × 5/9 + 273.15', 'k:f': '°F = (K − 273.15) × 9/5 + 32',
  };
  if (categoryKey === 'temperature') return temperature[`${fromKey}:${toKey}`] || `Convert ${from.symbol} through kelvin (K) to ${to.symbol}.`;
  if (categoryKey === 'fuel') {
    const other = fromKey === 'l100km' ? toKey : fromKey;
    const constant = other === 'kml' ? 100 : other === 'mpg_uk' ? 282.4809363 : 235.2145833;
    if (fromKey === 'l100km' || toKey === 'l100km') return `${to.symbol} = ${formatEditableNumber(constant)} ÷ ${from.symbol}`;
    return `Convert ${from.symbol} through km/L to ${to.symbol}.`;
  }
  if (from.factor && to.factor) return `${to.symbol} = ${from.symbol} × ${formatEditableNumber(from.factor / to.factor)}`;
  return `Convert ${from.symbol} through ${cat.baseUnit} to ${to.symbol}.`;
}

// ─── Convert ────────────────────────────────────────────────────────
export function convert(value, fromKey, toKey, category) {
  return convertDetailed(value, fromKey, toKey, category).value;
}

export function convertDetailed(value, fromKey, toKey, category) {
  const cat = CATEGORIES[category];
  if (!cat) return { value: '', error: 'Unknown conversion category.' };

  const from = cat.units[fromKey];
  const to = cat.units[toKey];
  if (!from || !to) return { value: '', error: 'Unknown unit.' };

  if (String(value ?? '').trim() === '') return { value: '', error: '' };

  const parsed = parseUnitValue(from, value);
  if (parsed == null || Number.isNaN(parsed)) {
    return { value: '', error: 'Enter a valid value.' };
  }
  if (category === 'fuel' && parsed < 0) {
    return { value: '', error: 'Fuel economy cannot be negative.' };
  }

  const baseValue = toBaseValue(from, parsed, cat);
  if (Number.isNaN(baseValue)) return { value: '', error: 'Enter a valid value.' };
  if (category === 'temperature' && baseValue < 0) {
    return { value: '', error: 'Temperature cannot be below absolute zero.' };
  }
  if (!Number.isFinite(baseValue) && category !== 'fuel') {
    return { value: '', error: 'The result is outside the supported range.' };
  }

  const result = fromBaseValue(to, baseValue, cat);
  if (typeof result === 'number' && Number.isNaN(result)) {
    return { value: '', error: 'The result is undefined.' };
  }
  if (typeof result === 'number' && !Number.isFinite(result) && category !== 'fuel' && category !== 'angle') {
    return { value: '', error: 'The result is outside the supported range.' };
  }

  return { value: result, error: '' };
}

function parseUnitValue(unit, value) {
  if (unit.parse) return unit.parse(value);
  if (typeof value === 'number') return value;
  const direct = parseLocaleNumber(value);
  if (!Number.isNaN(direct)) return direct;
  const text = String(value ?? '').trim();
  const symbol = String(unit.symbol || '').trim();
  if (!symbol || !text.toLocaleLowerCase('en-US').endsWith(symbol.toLocaleLowerCase('en-US'))) return NaN;
  return parseLocaleNumber(text.slice(0, -symbol.length));
}

export function parseLocaleNumber(value) {
  const normalized = String(value ?? '')
    .trim()
    .replace(/[−–]/g, '-')
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (/^\+?(?:∞|infinity)$/i.test(normalized)) return Infinity;
  if (/^-(?:∞|infinity)$/i.test(normalized)) return -Infinity;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return NaN;
  return Number(normalized);
}

function toBaseValue(unit, value, category) {
  const parsed = typeof value === 'number' ? value : parseUnitValue(unit, value);
  if (parsed == null || Number.isNaN(parsed)) return NaN;
  if (unit.toBase) return unit.toBase(parsed);
  if (category.custom) return unit.toBase(parsed);
  return parsed * unit.factor;
}

function fromBaseValue(unit, baseValue, category) {
  const raw = unit.fromBase
    ? unit.fromBase(baseValue)
    : category.custom
      ? unit.fromBase(baseValue)
      : baseValue / unit.factor;
  return unit.format ? unit.format(raw) : raw;
}

function formatValue(value) {
  return typeof value === 'string' ? value : formatEditableNumber(value);
}

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatNumber(n) {
  if (n === '' || n === undefined || isNaN(n)) return '';
  if (!isFinite(n)) return n < 0 ? '-∞' : '∞';
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  if (abs >= 1e15 || abs < 1e-10) return n.toExponential(6);
  if (abs < 0.001) return n.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
  if (abs < 1) return n.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  // Reference values are copyable input, so keep the editable fields' ungrouped syntax.
  if (Number.isInteger(n)) return n.toString();
  return parseFloat(n.toPrecision(10)).toString();
}

export function formatEditableNumber(n) {
  if (n === '' || n === undefined || isNaN(n)) return '';
  if (!isFinite(n)) return n < 0 ? '-∞' : '∞';
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  if (abs >= 1e15 || abs < 1e-10) return n.toExponential(9);
  return Number.parseFloat(n.toPrecision(10)).toString();
}

export function parseDms(value) {
  const normalized = String(value || '')
    .trim()
    .replace(/,/g, '.')
    .replace(/[′’]/g, "'")
    .replace(/[″“”]/g, '"')
    .replace(/''/g, '"');
  const match = normalized.match(/^([+-])?\s*(\d+(?:\.\d+)?)\s*(?:°|d)\s*(?:(\d+(?:\.\d+)?)\s*(?:'|m))?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|s))?\s*$/i);
  if (!match) return null;

  const degrees = Number(match[2]);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  if (![degrees, minutes, seconds].every(Number.isFinite) || minutes >= 60 || seconds >= 60) return null;

  const sign = match[1] === '-' ? -1 : 1;
  return sign * (degrees + minutes / 60 + seconds / 3600);
}

function formatDms(value) {
  if (!Number.isFinite(value)) return '';
  const sign = value < 0 ? '-' : '';
  let remaining = Math.abs(value);
  let degrees = Math.floor(remaining);
  remaining = (remaining - degrees) * 60;
  let minutes = Math.floor(remaining);
  let seconds = Number(((remaining - minutes) * 60).toFixed(3));
  if (seconds >= 60) {
    seconds = 0;
    minutes += 1;
  }
  if (minutes >= 60) {
    minutes = 0;
    degrees += 1;
  }
  const sec = Number.isInteger(seconds) ? String(seconds) : String(seconds).replace(/0+$/, '').replace(/\.$/, '');
  return `${sign}${degrees}° ${minutes}' ${sec}"`;
}

function parseDurationParts(value) {
  const input = String(value || '').trim().replace(/,/g, '.');
  if (!input) return null;

  let seconds = 0;
  let matched = false;
  const tokenRe = /([+-]?\d+(?:\.\d+)?)\s*(years?|yrs?|yr|y|months?|mos?|mo|weeks?|w|days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|seconds?|secs?|sec|s)\b/gi;
  let match;
  while ((match = tokenRe.exec(input))) {
    const n = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (!Number.isFinite(n)) return null;
    matched = true;
    if (/^y|^yr|^year/.test(unit)) seconds += n * CATEGORIES.time.units.year.factor;
    else if (/^mo|^month/.test(unit)) seconds += n * CATEGORIES.time.units.month.factor;
    else if (/^w|^week/.test(unit)) seconds += n * CATEGORIES.time.units.week.factor;
    else if (/^d|^day/.test(unit)) seconds += n * CATEGORIES.time.units.day.factor;
    else if (/^h|^hr|^hour/.test(unit)) seconds += n * CATEGORIES.time.units.h.factor;
    else if (/^min|^minute/.test(unit)) seconds += n * CATEGORIES.time.units.min.factor;
    else if (/^s|^sec|^second/.test(unit)) seconds += n;
  }

  const colonMatch = input.match(/(?:^|\s)([+-]?\d{1,6}):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?(?:\s|$)/);
  if (colonMatch) {
    const sign = colonMatch[1].startsWith('-') ? -1 : 1;
    const h = Math.abs(Number(colonMatch[1]));
    const m = Number(colonMatch[2]);
    const s = Number(colonMatch[3] || 0);
    if (![h, m, s].every(Number.isFinite) || m >= 60 || s >= 60) return null;
    seconds += sign * (h * 3600 + m * 60 + s);
    matched = true;
  }

  return matched ? seconds : null;
}

function formatDurationParts(totalSeconds) {
  if (!Number.isFinite(totalSeconds)) return '';
  const sign = totalSeconds < 0 ? '-' : '';
  let remaining = Math.abs(totalSeconds);
  const years = Math.floor(remaining / CATEGORIES.time.units.year.factor);
  remaining -= years * CATEGORIES.time.units.year.factor;
  const months = Math.floor(remaining / CATEGORIES.time.units.month.factor);
  remaining -= months * CATEGORIES.time.units.month.factor;
  const days = Math.floor(remaining / CATEGORIES.time.units.day.factor);
  remaining -= days * CATEGORIES.time.units.day.factor;
  const hours = Math.floor(remaining / CATEGORIES.time.units.h.factor);
  remaining -= hours * CATEGORIES.time.units.h.factor;
  const minutes = Math.floor(remaining / CATEGORIES.time.units.min.factor);
  const seconds = Number((remaining - minutes * 60).toFixed(3));
  const parts = [];
  if (years) parts.push(`${years}y`);
  if (months) parts.push(`${months}mo`);
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}min`);
  if (seconds || parts.length === 0) parts.push(`${String(seconds).replace(/\.?0+$/, '') || '0'}s`);
  return `${sign}${parts.join(' ')}`;
}

function splitDms(value) {
  const decimal = parseDms(value);
  if (decimal == null) return { sign: '+', deg: '', min: '', sec: '' };
  const sign = decimal < 0 ? '-' : '+';
  let remaining = Math.abs(decimal);
  const deg = Math.floor(remaining);
  remaining = (remaining - deg) * 60;
  const min = Math.floor(remaining);
  const sec = Number(((remaining - min) * 60).toFixed(3));
  return { sign, deg, min, sec };
}

function splitDurationParts(value) {
  const totalSeconds = parseDurationParts(value);
  if (totalSeconds == null) return { sign: '+', years: '', months: '', days: '', hours: '', minutes: '', seconds: '' };
  const sign = totalSeconds < 0 ? '-' : '+';
  let remaining = Math.abs(totalSeconds);
  const years = Math.floor(remaining / CATEGORIES.time.units.year.factor);
  remaining -= years * CATEGORIES.time.units.year.factor;
  const months = Math.floor(remaining / CATEGORIES.time.units.month.factor);
  remaining -= months * CATEGORIES.time.units.month.factor;
  const days = Math.floor(remaining / CATEGORIES.time.units.day.factor);
  remaining -= days * CATEGORIES.time.units.day.factor;
  const hours = Math.floor(remaining / CATEGORIES.time.units.h.factor);
  remaining -= hours * CATEGORIES.time.units.h.factor;
  const minutes = Math.floor(remaining / CATEGORIES.time.units.min.factor);
  const seconds = Number((remaining - minutes * 60).toFixed(3));
  return { sign, years, months, days, hours, minutes, seconds };
}

function compositeInputHTML(side, categoryKey) {
  if (categoryKey === 'angle') {
    return `
      <div class="converter-composite converter-dms-grid" data-side="${side}" data-kind="dms" hidden>
        <select data-part="sign" aria-label="${side} sign"><option value="+">+</option><option value="-">−</option></select>
        <label><input type="number" min="0" step="1" data-part="deg"><span>°</span></label>
        <label><input type="number" min="0" max="59" step="1" data-part="min"><span>′</span></label>
        <label><input type="number" min="0" max="59.999" step="0.001" data-part="sec"><span>″</span></label>
      </div>
    `;
  }
  if (categoryKey === 'time') {
    return `
      <div class="converter-composite converter-duration-grid" data-side="${side}" data-kind="duration" hidden>
        <select data-part="sign" aria-label="${side} sign"><option value="+">+</option><option value="-">−</option></select>
        <label><input type="number" min="0" step="1" data-part="years"><span>y</span></label>
        <label><input type="number" min="0" max="11" step="1" data-part="months"><span>mo</span></label>
        <label><input type="number" min="0" max="30" step="1" data-part="days"><span>d</span></label>
        <label><input type="number" min="0" max="23" step="1" data-part="hours"><span>h</span></label>
        <label><input type="number" min="0" max="59" step="1" data-part="minutes"><span>min</span></label>
        <label><input type="number" min="0" max="59.999" step="0.001" data-part="seconds"><span>s</span></label>
      </div>
    `;
  }
  return '';
}

function unitLabel(category, unitKey) {
  const unit = category.units[unitKey];
  return `${unit.name} (${unit.symbol})`;
}

function unitSelectHTML(side, categoryKey, selectedUnit, compact = false) {
  const cat = CATEGORIES[categoryKey];
  // Pair pages name both units in their labels, so the picker shows just the symbol there ("lb ▾").
  return `<select class="fw-select uc-unit" id="${side}-unit-${categoryKey}" aria-label="Browse ${side === 'from' ? 'from' : 'to'} units">
    ${Object.keys(cat.units).map(key => `<option value="${key}" ${key === selectedUnit ? 'selected' : ''}${compact ? ` title="${escapeAttr(unitLabel(cat, key))}"` : ''}>${compact ? escapeAttr(cat.units[key].symbol) : unitLabel(cat, key)}</option>`).join('')}
  </select>`;
}

/** Quick unit chips + the unit search with its suggestions (category hubs only). */
function unitToolsHTML(side, categoryKey, selectedUnit) {
  const cat = CATEGORIES[categoryKey];
  const unitKeys = Object.keys(cat.units);
  const listId = `${side}-unit-options-${categoryKey}`;
  const searchId = `${side}-unit-search-${categoryKey}`;
  const aliases = unitKeys.flatMap(key => unitSearchTerms(categoryKey, key)
    .filter(term => ![key, normalizeUnitQuery(cat.units[key].name), normalizeUnitQuery(cat.units[key].symbol), normalizeUnitQuery(unitLabel(cat, key))].includes(term))
    .map(term => `<option value="${escapeAttr(term)}" label="${escapeAttr(unitLabel(cat, key))}"></option>`));
  const quickUnits = (QUICK_UNITS[categoryKey] || unitKeys.slice(0, 4)).filter(key => cat.units[key]);
  return `
    <div class="uc-side__tools">
      <div class="unit-quick-picks uc-chips" data-side="${side}" aria-label="${side === 'from' ? 'From' : 'To'} quick units">
        ${quickUnits.map(key => `<button type="button" class="fw-chip uc-chip" data-unit-key="${key}" aria-pressed="${key === selectedUnit}">${cat.units[key].symbol}</button>`).join('')}
      </div>
      <div class="fw-inputwrap uc-search">
        ${kitIcon('search', { size: 14 })}
        <input class="fw-input unit-search" type="search" id="${searchId}" list="${listId}" placeholder="Search units…" autocomplete="off" spellcheck="false" aria-label="${side === 'from' ? 'From' : 'To'} unit">
      </div>
      <datalist id="${listId}">
        ${unitKeys.map(key => `<option value="${escapeAttr(unitLabel(cat, key))}"></option><option value="${escapeAttr(cat.units[key].symbol)}" label="${escapeAttr(cat.units[key].name)}"></option>`).join('')}
        ${aliases.join('')}
      </datalist>
    </div>
  `;
}

function pairHref(pair, value) {
  const v = String(value ?? '').trim();
  return `./${pair.slug}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
}

function hubHref(categoryKey, fromUnit, toUnit, value) {
  const params = new URLSearchParams({ from: fromUnit, to: toUnit });
  const v = String(value ?? '').trim();
  if (v) params.set('v', v);
  return `./unit-converter?${params}#${categoryKey}`;
}

// ─── Render converter into tab-content panel ─────────────────────────
// options.pair: render the focused conversion-pair page (tools/<slug>.html) for that pair instead of the hub.
function renderConverter(categoryKey, options = {}) {
  const cat = CATEGORIES[categoryKey];
  if (!cat) return null;
  const pair = options.pair || null;

  const container = document.getElementById(`tab-${categoryKey}`);
  if (!container) return null;

  const unitKeys = Object.keys(cat.units);
  let [fromUnit, toUnit] = DEFAULT_UNITS[categoryKey] || [unitKeys[0], unitKeys[1] || unitKeys[0]];
  const storedState = loadStoredState();
  const linkedState = pair ? null : urlState(categoryKey);
  const rememberedState = pair ? null : storedState.categories[categoryKey];
  if (pair) {
    fromUnit = pair.from;
    toUnit = pair.to;
  } else if (linkedState) {
    fromUnit = linkedState.fromUnit;
    toUnit = linkedState.toUnit;
  } else if (rememberedState && cat.units[rememberedState.fromUnit] && cat.units[rememberedState.toUnit]) {
    fromUnit = rememberedState.fromUnit;
    toUnit = rememberedState.toUnit;
  }
  const pairValue = pair && typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('v') : null;
  let initialValue = pair
    ? (pairValue ?? '1')
    : linkedState?.value ?? rememberedState?.value ?? cat.units[fromUnit].example ?? '1';
  // A shared link may carry a plain number for a composite unit (DMS, Y/M/D H:M:S): start from the example then.
  if (cat.units[fromUnit].composite && String(initialValue).trim() && convertDetailed(initialValue, fromUnit, fromUnit, categoryKey).error) {
    initialValue = cat.units[fromUnit].example ?? '';
  }

  let disclaimerHTML = '';
  if (cat.disclaimer) {
    disclaimerHTML = `<div class="fw-alert fw-alert--warning uc-disclaimer">${kitIcon('triangle-alert')}<span>${cat.disclaimer}</span></div>`;
  }

  const popular = pair ? [] : pairsOf(categoryKey);
  const sideLabel = (side) => {
    if (pair) return side === 'from' ? pair.fromLabel : pair.toLabel;
    return side === 'from' ? 'From' : 'To';
  };

  container.classList.add('uc');
  container.classList.toggle('uc--pair', Boolean(pair));
  container.innerHTML = `
    ${pair ? '' : `<h2 class="sr-only">${cat.name}</h2>`}
    ${disclaimerHTML}

    ${pair ? '' : `
    <section class="uc-query unit-query-card" aria-labelledby="unit-query-label-${categoryKey}">
      <label class="uc-query__label" id="unit-query-label-${categoryKey}" for="unit-query-${categoryKey}">Quick conversion</label>
      <div class="fw-inputwrap uc-query__wrap">
        ${kitIcon('sparkles')}
        <input type="text" id="unit-query-${categoryKey}" class="fw-input unit-query-input" placeholder="Try: 5 ft 3 in in cm" autocomplete="off" spellcheck="false">
      </div>
      <p class="unit-query-result" id="unit-query-result-${categoryKey}" role="status" aria-live="polite">Use names, symbols, decimal commas, and + − × ÷.</p>
    </section>`}

    <section class="fw-card uc-card" aria-label="${escapeAttr(pair ? pair.h1 : `${cat.name} converter`)}">
      <div class="uc-sides">
        <div class="uc-side" data-side="from">
          <div class="uc-side__head">
            <label class="uc-side__label" for="${pair ? `from-value-${categoryKey}` : `from-unit-search-${categoryKey}`}">${escapeAttr(sideLabel('from'))}</label>
          </div>
          <div class="uc-valuebox">
            ${pair ? '' : `<label class="sr-only" for="from-value-${categoryKey}">From value</label>`}
            <input class="uc-value converter-value-input" type="${cat.units[fromUnit].composite ? 'hidden' : 'text'}" inputmode="decimal" id="from-value-${categoryKey}" placeholder="Value" value="${escapeAttr(initialValue)}" autocomplete="off" spellcheck="false">
            ${unitSelectHTML('from', categoryKey, fromUnit, Boolean(pair))}
          </div>
          ${compositeInputHTML('from', categoryKey)}
          ${pair ? '' : unitToolsHTML('from', categoryKey, fromUnit)}
        </div>

        <div class="converter-swap uc-swap">
          <button type="button" class="fw-iconbtn fw-iconbtn--outline uc-swap__btn" id="swap-btn-${categoryKey}" title="Swap units" aria-label="Swap from and to units">${kitIcon('arrow-left-right', { size: 18 })}</button>
        </div>

        <div class="uc-side" data-side="to">
          <div class="uc-side__head">
            <label class="uc-side__label" for="${pair ? `to-value-${categoryKey}` : `to-unit-search-${categoryKey}`}">${escapeAttr(sideLabel('to'))}</label>
          </div>
          <div class="uc-valuebox converter-value-row">
            ${pair ? '' : `<label class="sr-only" for="to-value-${categoryKey}">To value</label>`}
            <input class="uc-value converter-value-input" type="${cat.units[toUnit].composite ? 'hidden' : 'text'}" inputmode="decimal" id="to-value-${categoryKey}" placeholder="Result" autocomplete="off" spellcheck="false">
            ${unitSelectHTML('to', categoryKey, toUnit, Boolean(pair))}
            <button type="button" class="fw-btn fw-btn--primary fw-btn--sm uc-copy" id="copy-result-${categoryKey}" title="Copy result" aria-label="Copy converted result">${kitIcon('copy')}<span class="uc-copy__text">Copy</span></button>
          </div>
          ${compositeInputHTML('to', categoryKey)}
          ${pair ? '' : unitToolsHTML('to', categoryKey, toUnit)}
        </div>
      </div>
      <p class="uc-status" id="converter-status-${categoryKey}" role="status" aria-live="polite"></p>
      <div class="unit-workflow-bar uc-bar">
        <p class="uc-formula" id="conversion-formula-${categoryKey}"></p>
        <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm uc-fav" id="favorite-pair-${categoryKey}" aria-pressed="false" title="Save this unit pair">☆ Save pair</button>
        <details class="unit-saved-menu uc-saved">
          <summary class="fw-btn fw-btn--ghost fw-btn--sm" aria-haspopup="dialog" aria-expanded="false">${kitIcon('history')}<span>Saved &amp; recent</span></summary>
          <div class="unit-saved-content uc-saved__panel" role="dialog" aria-label="Saved pairs and recent conversions">
            <h4>Favorites</h4>
            <div id="unit-favorites-${categoryKey}" class="unit-saved-list"></div>
            <div class="unit-saved-heading"><h4>Recent</h4><button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="clear-unit-history-${categoryKey}">Clear</button></div>
            <div id="unit-recent-${categoryKey}" class="unit-saved-list"></div>
          </div>
        </details>
      </div>
    </section>

    ${popular.length ? `
    <nav class="uc-popular" aria-labelledby="uc-popular-${categoryKey}">
      <h3 class="uc-h3" id="uc-popular-${categoryKey}">Popular conversions</h3>
      <div class="fw-chips">${popular.map(item => `<a class="fw-chip" href="./${item.slug}">${escapeAttr(item.h1)}</a>`).join('')}</div>
    </nav>` : ''}

    ${pair ? '' : `
    <section class="uc-ref" aria-labelledby="ref-caption-${categoryKey}">
      <h3 class="uc-h3" id="ref-caption-${categoryKey}">1 ${cat.units[fromUnit].name} equals:</h3>
      <div class="fw-table-wrap">
        <table class="fw-table uc-table">
          <thead>
            <tr><th scope="col">Unit</th><th scope="col" class="is-num">Value</th><th scope="col"><span class="sr-only">Copy</span></th></tr>
          </thead>
          <tbody id="ref-tbody-${categoryKey}"></tbody>
        </table>
      </div>
    </section>`}
  `;

  // Wire up
  const fromVal = container.querySelector(`#from-value-${categoryKey}`);
  const toVal = container.querySelector(`#to-value-${categoryKey}`);
  const queryInput = container.querySelector(`#unit-query-${categoryKey}`);
  const queryResult = container.querySelector(`#unit-query-result-${categoryKey}`);
  const fromSel = container.querySelector(`#from-unit-${categoryKey}`);
  const toSel = container.querySelector(`#to-unit-${categoryKey}`);
  const fromSearch = container.querySelector(`#from-unit-search-${categoryKey}`);
  const toSearch = container.querySelector(`#to-unit-search-${categoryKey}`);
  const swapBtn = container.querySelector(`#swap-btn-${categoryKey}`);
  const copyResultBtn = container.querySelector(`#copy-result-${categoryKey}`);
  const favoriteBtn = container.querySelector(`#favorite-pair-${categoryKey}`);
  const formula = container.querySelector(`#conversion-formula-${categoryKey}`);
  const favoritesList = container.querySelector(`#unit-favorites-${categoryKey}`);
  const recentList = container.querySelector(`#unit-recent-${categoryKey}`);
  const clearHistoryBtn = container.querySelector(`#clear-unit-history-${categoryKey}`);
  const status = container.querySelector(`#converter-status-${categoryKey}`);
  const savedMenu = container.querySelector('.unit-saved-menu');
  let historyTimer;

  function syncInputTypes(skipHydrateSide = '') {
    syncSideInputMode('from', skipHydrateSide !== 'from');
    syncSideInputMode('to', skipHydrateSide !== 'to');
  }

  function syncUnitPicker(side) {
    const select = side === 'from' ? fromSel : toSel;
    const search = side === 'from' ? fromSearch : toSearch;
    if (search) search.value = '';
    container.querySelectorAll(`.unit-quick-picks[data-side="${side}"] [data-unit-key]`).forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.unitKey === select.value));
    });
  }

  function commitUnitSearch(side) {
    const select = side === 'from' ? fromSel : toSel;
    const search = side === 'from' ? fromSearch : toSearch;
    const key = findUnit(categoryKey, search.value);
    if (!key) {
      status.textContent = 'Choose a unit from the suggestions.';
      return false;
    }
    if (select.value !== key) {
      select.value = key;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      syncUnitPicker(side);
    }
    return true;
  }

  function applyFreeformQuery({ live = false } = {}) {
    const parsed = parseFreeformQuery(queryInput.value, categoryKey, { fromUnit, toUnit });
    if (parsed.error) {
      // While typing, an unfinished query is a hint, not an error; Enter reports it.
      queryResult.dataset.state = queryInput.value.trim() && !live ? 'error' : '';
      queryResult.textContent = parsed.error || 'Use names, symbols, decimal commas, and + − × ÷.';
      return false;
    }
    fromSel.value = parsed.fromUnit;
    toSel.value = parsed.toUnit;
    fromUnit = parsed.fromUnit;
    toUnit = parsed.toUnit;
    syncInputTypes('from');
    fromVal.value = formatValue(parsed.sourceValue);
    hydrateComposite('from');
    syncUnitPicker('from');
    syncUnitPicker('to');
    doConvert('forward');
    queryResult.dataset.state = 'success';
    queryResult.textContent = `= ${formatValue(parsed.result)} ${cat.units[parsed.toUnit].symbol}`;
    return true;
  }

  function pairKey(item) {
    return `${item.category}:${item.fromUnit}:${item.toUnit}`;
  }

  function validSavedItem(item) {
    return item?.category === categoryKey && cat.units[item.fromUnit] && cat.units[item.toUnit];
  }

  function applySavedItem(item) {
    if (!validSavedItem(item)) return;
    const nextValue = item.value != null
      ? String(item.value)
      : formatValue(convert(fromVal.value, fromUnit, item.fromUnit, categoryKey));
    if (pair && (item.fromUnit !== pair.from || item.toUnit !== pair.to)) {
      navigateToPair(item.fromUnit, item.toUnit, nextValue);
      return;
    }
    fromSel.value = item.fromUnit;
    toSel.value = item.toUnit;
    fromUnit = item.fromUnit;
    toUnit = item.toUnit;
    syncInputTypes('from');
    fromVal.value = nextValue;
    hydrateComposite('from');
    syncUnitPicker('from');
    syncUnitPicker('to');
    doConvert('forward');
    if (savedMenu?.open) {
      // G4: close and hand the focus back to the trigger (the picked button is re-rendered away).
      savedMenu.open = false;
      savedMenu.querySelector('summary')?.focus();
    }
  }

  function renderSavedList(target, items, emptyText, includeValue) {
    target.replaceChildren();
    const valid = items.filter(validSavedItem);
    if (!valid.length) {
      const empty = document.createElement('p');
      empty.className = 'uc-saved__empty';
      empty.textContent = emptyText;
      target.appendChild(empty);
      return;
    }
    valid.forEach(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'uc-saved__item';
      const pairText = `${cat.units[item.fromUnit].symbol} → ${cat.units[item.toUnit].symbol}`;
      button.textContent = includeValue ? `${item.value} ${pairText} = ${item.result}` : pairText;
      button.addEventListener('click', () => applySavedItem(item));
      target.appendChild(button);
    });
  }

  function renderSaved() {
    const favorites = storedState.favorites.filter(validSavedItem);
    const recent = storedState.recent.filter(validSavedItem).slice(0, 8);
    // Keep keyboard focus on the same row when a recent conversion lands while the list is in use.
    const focusedList = [favoritesList, recentList].find(list => list.contains(document.activeElement));
    const focusedIndex = focusedList ? [...focusedList.children].indexOf(document.activeElement) : -1;
    renderSavedList(favoritesList, favorites, 'No saved pairs yet.', false);
    renderSavedList(recentList, recent, 'No recent conversions yet.', true);
    if (focusedList && focusedIndex >= 0) {
      (focusedList.children[Math.min(focusedIndex, focusedList.children.length - 1)] || savedMenu?.querySelector('summary'))?.focus();
    }
    const active = favorites.some(item => item.fromUnit === fromSel.value && item.toUnit === toSel.value);
    favoriteBtn.setAttribute('aria-pressed', String(active));
    favoriteBtn.textContent = active ? '★ Pair saved' : '☆ Save pair';
  }

  function recordRecent() {
    if (!fromVal.value || !toVal.value || status.textContent) return;
    const entry = {
      category: categoryKey,
      fromUnit: fromSel.value,
      toUnit: toSel.value,
      value: fromVal.value,
      result: toVal.value,
    };
    storedState.recent = [entry, ...storedState.recent.filter(item => !(
      validSavedItem(item) && item.fromUnit === entry.fromUnit && item.toUnit === entry.toUnit && item.value === entry.value
    ))].slice(0, 30);
    saveStoredState(storedState);
    renderSaved();
  }

  function persistCurrent(recordHistory) {
    if (pair) {
      // Pair pages keep the category hub's remembered pair untouched; their URL carries just the value.
      const url = new URL(window.location.href);
      url.search = '';
      if (String(fromVal.value ?? '').trim()) url.searchParams.set('v', fromVal.value);
      window.history.replaceState(null, '', `${url.pathname}${url.search}`);
    } else {
      storedState.categories[categoryKey] = {
        fromUnit: fromSel.value,
        toUnit: toSel.value,
        value: fromVal.value,
      };
      saveStoredState(storedState);
      replaceUrlState(categoryKey, fromSel.value, toSel.value, fromVal.value);
    }
    if (recordHistory) {
      clearTimeout(historyTimer);
      historyTimer = setTimeout(recordRecent, 500);
    }
  }

  /** Pair pages: another unit pair is another page (or the category hub when there is no page for it). */
  function navigateToPair(nextFrom, nextTo, value) {
    clearTimeout(historyTimer);
    const target = pairFor(categoryKey, nextFrom, nextTo);
    window.location.href = target ? pairHref(target, value) : hubHref(categoryKey, nextFrom, nextTo, value);
  }

  function syncSideInputMode(side, shouldHydrate = true) {
    const select = side === 'from' ? fromSel : toSel;
    const input = side === 'from' ? fromVal : toVal;
    const unit = cat.units[select.value];
    const composite = container.querySelector(`.converter-composite[data-side="${side}"]`);
    input.type = unit?.composite ? 'hidden' : 'text';
    input.inputMode = unit?.composite ? 'none' : 'decimal';
    input.closest('.uc-valuebox')?.classList.toggle('is-composite', Boolean(unit?.composite));
    if (composite) {
      composite.hidden = composite.dataset.kind !== (unit?.composite || '');
      if (!composite.hidden && shouldHydrate) hydrateComposite(side);
    }
  }

  function clampCompositeControl(control) {
    if (control.tagName !== 'INPUT' || control.value === '') return;
    const min = control.min === '' ? null : Number(control.min);
    const max = control.max === '' ? null : Number(control.max);
    let value = Number(control.value);
    if (!Number.isFinite(value)) {
      control.value = '';
      return;
    }
    if (min != null && value < min) value = min;
    if (max != null && value > max) value = max;
    control.value = String(value);
  }

  function composeComposite(side) {
    const input = side === 'from' ? fromVal : toVal;
    const select = side === 'from' ? fromSel : toSel;
    const unit = cat.units[select.value];
    const composite = container.querySelector(`.converter-composite[data-side="${side}"][data-kind="${unit?.composite || ''}"]`);
    if (!composite) return;
    const part = name => composite.querySelector(`[data-part="${name}"]`)?.value || '';
    if (unit.composite === 'dms') {
      const sign = part('sign') === '-' ? '-' : '';
      input.value = `${sign}${part('deg') || 0}° ${part('min') || 0}' ${part('sec') || 0}"`;
    }
    if (unit.composite === 'duration') {
      const sign = part('sign') === '-' ? '-' : '';
      input.value = `${sign}${part('years') || 0}y ${part('months') || 0}mo ${part('days') || 0}d ${part('hours') || 0}h ${part('minutes') || 0}min ${part('seconds') || 0}s`;
    }
  }

  function hydrateComposite(side) {
    const input = side === 'from' ? fromVal : toVal;
    const select = side === 'from' ? fromSel : toSel;
    const unit = cat.units[select.value];
    const composite = container.querySelector(`.converter-composite[data-side="${side}"][data-kind="${unit?.composite || ''}"]`);
    if (!composite) return;
    const set = (name, value) => {
      const control = composite.querySelector(`[data-part="${name}"]`);
      if (control) control.value = value ?? '';
    };
    if (unit.composite === 'dms') {
      const parts = splitDms(input.value);
      set('sign', parts.sign);
      set('deg', parts.deg);
      set('min', parts.min);
      set('sec', parts.sec);
    }
    if (unit.composite === 'duration') {
      const parts = splitDurationParts(input.value);
      set('sign', parts.sign);
      set('years', parts.years);
      set('months', parts.months);
      set('days', parts.days);
      set('hours', parts.hours);
      set('minutes', parts.minutes);
      set('seconds', parts.seconds);
    }
  }

  function doConvert(direction = 'forward', recordHistory = true) {
    fromUnit = fromSel.value;
    toUnit = toSel.value;
    syncInputTypes(direction === 'forward' ? 'from' : 'to');

    if (direction === 'forward') {
      const val = fromVal.value;
      const result = convertDetailed(val, fromUnit, toUnit, categoryKey);
      toVal.value = result.value !== '' ? formatValue(result.value) : '';
      status.textContent = result.error;
      hydrateComposite('to');
    } else {
      const val = toVal.value;
      const result = convertDetailed(val, toUnit, fromUnit, categoryKey);
      fromVal.value = result.value !== '' ? formatValue(result.value) : '';
      status.textContent = result.error;
      hydrateComposite('from');
    }
    formula.textContent = conversionFormula(fromUnit, toUnit, categoryKey);
    copyResultBtn.disabled = !toVal.value;
    updateRefTable();
    persistCurrent(recordHistory);
    options.onConvert?.(fromVal.value);
  }

  function updateRefTable() {
    const tbody = container.querySelector(`#ref-tbody-${categoryKey}`);
    const caption = container.querySelector(`#ref-caption-${categoryKey}`);
    if (!tbody || !caption) return;
    const val = fromVal.value || (cat.units[fromUnit].example || '1');
    caption.textContent = `${formatValue(val)} ${cat.units[fromUnit].name} equals:`;

    const entries = Object.entries(cat.units);
    // Typing changes only the numbers: update the rows in place instead of rebuilding the table on every keystroke
    // (a rebuild dropped hover and keyboard focus on the row copy buttons).
    if (tbody.rows.length === entries.length && tbody.dataset.units === entries.map(([key]) => key).join(',')) {
      entries.forEach(([key, unit], index) => {
        const row = tbody.rows[index];
        const result = convert(val, fromUnit, key, categoryKey);
        const formatted = typeof result === 'string' ? result : formatNumber(result);
        const copyText = `${formatted} ${unit.symbol}`;
        row.classList.toggle('is-target', key === toUnit);
        const cell = row.querySelector('.uc-ref__value');
        if (cell.textContent !== formatted) cell.textContent = formatted;
        const button = row.querySelector('.copy-result');
        button.dataset.value = copyText;
        button.setAttribute('aria-label', `Copy ${copyText}`);
      });
      return;
    }
    tbody.dataset.units = entries.map(([key]) => key).join(',');
    tbody.innerHTML = entries.map(([key, unit]) => {
      const result = convert(val, fromUnit, key, categoryKey);
      const formatted = typeof result === 'string' ? result : formatNumber(result);
      const copyText = `${formatted} ${unit.symbol}`;
      return `<tr${key === toUnit ? ' class="is-target"' : ''}>
        <td><strong>${unit.name}</strong> <span class="uc-sym">(${unit.symbol})</span></td>
        <td class="is-num uc-ref__value">${formatted}</td>
        <td class="uc-ref__copy"><button type="button" class="fw-iconbtn fw-iconbtn--sm copy-result" data-value="${escapeAttr(copyText)}" title="Copy" aria-label="Copy ${escapeAttr(copyText)}">${kitIcon('copy', { size: 14 })}</button></td>
      </tr>`;
    }).join('');
  }

  fromVal.addEventListener('input', () => doConvert('forward'));
  let queryTimer;
  queryInput?.addEventListener('input', () => {
    clearTimeout(queryTimer);
    if (!queryInput.value.trim()) {
      queryResult.dataset.state = '';
      queryResult.textContent = 'Use names, symbols, decimal commas, and + − × ÷.';
      return;
    }
    queryResult.dataset.state = '';
    queryResult.textContent = 'Converting…';
    queryTimer = setTimeout(() => applyFreeformQuery({ live: true }), 180);
  });
  queryInput?.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(queryTimer);
    applyFreeformQuery();
  });
  container.querySelectorAll('.converter-composite input, .converter-composite select').forEach(control => {
    control.addEventListener('input', () => {
      const side = control.closest('.converter-composite')?.dataset.side;
      if (!side) return;
      clampCompositeControl(control);
      composeComposite(side);
      doConvert(side === 'from' ? 'forward' : 'backward');
    });
    control.addEventListener('blur', () => {
      const side = control.closest('.converter-composite')?.dataset.side;
      if (!side) return;
      clampCompositeControl(control);
      composeComposite(side);
      doConvert(side === 'from' ? 'forward' : 'backward');
    });
  });
  fromSel.addEventListener('change', () => {
    const nextUnit = fromSel.value;
    const converted = convert(fromVal.value, fromUnit, nextUnit, categoryKey);
    if (pair) {
      navigateToPair(nextUnit, toSel.value, converted !== '' ? formatValue(converted) : fromVal.value);
      return;
    }
    fromUnit = nextUnit;
    syncInputTypes('from');
    fromVal.value = converted !== '' ? formatValue(converted) : (cat.units[nextUnit].example || '');
    hydrateComposite('from');
    doConvert('forward');
    syncUnitPicker('from');
  });
  toSel.addEventListener('change', () => {
    if (pair) {
      navigateToPair(fromSel.value, toSel.value, fromVal.value);
      return;
    }
    doConvert('forward');
    syncUnitPicker('to');
  });
  toVal.addEventListener('input', () => doConvert('backward'));

  copyResultBtn.addEventListener('click', () => {
    if (!toVal.value) return;
    copyToClipboard(`${toVal.value} ${cat.units[toSel.value].symbol}`);
  });

  favoriteBtn.addEventListener('click', () => {
    const item = { category: categoryKey, fromUnit: fromSel.value, toUnit: toSel.value };
    const key = pairKey(item);
    const exists = storedState.favorites.some(saved => pairKey(saved) === key);
    storedState.favorites = exists
      ? storedState.favorites.filter(saved => pairKey(saved) !== key)
      : [item, ...storedState.favorites].slice(0, 24);
    saveStoredState(storedState);
    renderSaved();
  });

  clearHistoryBtn.addEventListener('click', () => {
    clearTimeout(historyTimer);
    storedState.recent = storedState.recent.filter(item => item.category !== categoryKey);
    saveStoredState(storedState);
    renderSaved();
  });

  // "Saved & recent" (G4): the summary toggles it; Escape, an outside click or tabbing away close it;
  // aria-expanded follows; focus returns to the summary after Escape.
  if (savedMenu) {
    const summary = savedMenu.querySelector('summary');
    const onOutside = (event) => { if (!savedMenu.contains(event.target)) savedMenu.open = false; };
    savedMenu.addEventListener('toggle', () => {
      summary.setAttribute('aria-expanded', String(savedMenu.open));
      if (savedMenu.open) document.addEventListener('pointerdown', onOutside, true);
      else document.removeEventListener('pointerdown', onOutside, true);
    });
    savedMenu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !savedMenu.open) return;
      event.preventDefault();
      event.stopPropagation();
      savedMenu.open = false;
      summary.focus();
    });
    savedMenu.addEventListener('focusout', () => {
      setTimeout(() => {
        if (savedMenu.open && !savedMenu.contains(document.activeElement) && document.activeElement !== document.body) savedMenu.open = false;
      }, 0);
    });
  }

  [['from', fromSearch], ['to', toSearch]].forEach(([side, search]) => {
    if (!search) return;
    search.addEventListener('change', () => commitUnitSearch(side));
    search.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitUnitSearch(side);
      }
      if (event.key === 'Escape') syncUnitPicker(side);
    });
    search.addEventListener('blur', () => {
      if (!findUnit(categoryKey, search.value)) syncUnitPicker(side);
    });
  });

  container.querySelectorAll('.unit-quick-picks [data-unit-key]').forEach(button => {
    button.addEventListener('click', () => {
      const side = button.closest('.unit-quick-picks').dataset.side;
      const select = side === 'from' ? fromSel : toSel;
      if (select.value === button.dataset.unitKey) return;
      select.value = button.dataset.unitKey;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });

  swapBtn.addEventListener('click', () => {
    const convertedValue = toVal.value;
    if (pair) {
      navigateToPair(toSel.value, fromSel.value, convertedValue);
      return;
    }
    const tmpUnit = fromSel.value;
    fromSel.value = toSel.value;
    toSel.value = tmpUnit;
    fromUnit = fromSel.value;
    toUnit = toSel.value;
    syncInputTypes('from');
    fromVal.value = convertedValue;
    hydrateComposite('from');
    doConvert('forward');
    syncUnitPicker('from');
    syncUnitPicker('to');
  });

  // Copy button delegation
  container.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.copy-result');
    if (copyBtn) {
      copyToClipboard(copyBtn.dataset.value);
    }
  });

  // Initial convert (a remembered or linked composite value also fills its part fields)
  renderSaved();
  doConvert('forward', false);
  hydrateComposite('from');

  return {
    /** Use a value in the from field (pair pages: the common-values table). */
    setValue(value) {
      fromVal.value = String(value);
      doConvert('forward');
      fromVal.focus({ preventScroll: true });
    },
  };
}

// ─── Init ───────────────────────────────────────────────────────────
// Track which categories have been rendered
const rendered = new Set();

function normalizeCategory(hash) {
  return hash === 'slope' ? 'angle' : hash;
}

export function init() {
  // Get current hash to determine active category
  const hash = normalizeCategory(window.location.hash.replace('#', '')) || 'length';
  const activeCategory = CATEGORIES[hash] ? hash : 'length';

  // Set hash if not present so nav.js activates the right tab
  if (!window.location.hash) {
    window.location.hash = activeCategory;
  } else if (window.location.hash === '#slope') {
    window.history.replaceState(null, '', '#angle');
  }

  // Ensure the right tab-content panel is active
  document.querySelectorAll('.tab-content').forEach(panel => {
    panel.classList.toggle('active', panel.id === `tab-${activeCategory}`);
  });

  renderConverter(activeCategory);
  rendered.add(activeCategory);

  // Listen for hash changes (sidebar clicks trigger these)
  window.addEventListener('hashchange', () => {
    const h = normalizeCategory(window.location.hash.replace('#', ''));
    if (CATEGORIES[h]) {
      if (window.location.hash === '#slope') window.history.replaceState(null, '', '#angle');
      if (!rendered.has(h)) {
        renderConverter(h);
        rendered.add(h);
      }
      // Activate the correct tab panel
      document.querySelectorAll('.tab-content').forEach(panel => {
        panel.classList.toggle('active', panel.id === `tab-${h}`);
      });
    }
  });
}

/**
 * Conversion-pair page (tools/<slug>.html): the real converter focused on one pair, with the page's static
 * common-values table wired to it (click a row to use that value; the row of the current value is marked).
 */
export function initPair(slug) {
  const pair = pairBySlug(slug);
  if (!pair) return null;
  const table = document.querySelector('[data-pair-table]');
  const markRow = (value) => {
    table?.querySelectorAll('[data-pair-value]').forEach((row) => {
      row.classList.toggle('is-current', parseLocaleNumber(row.dataset.pairValue) === parseLocaleNumber(value));
    });
  };
  const api = renderConverter(pair.category, { pair, onConvert: markRow });
  table?.addEventListener('click', (event) => {
    const row = event.target.closest('[data-pair-value]');
    if (row && api) api.setValue(row.dataset.pairValue);
  });
  return api;
}
