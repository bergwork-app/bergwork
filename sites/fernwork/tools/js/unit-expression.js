/**
 * Fernwork — units in calculator expressions.
 *
 * A thin layer in front of mathjs so people can write units the way they talk:
 *   "5 cm + 3 in", "5 ft 3 in to cm", "1h 30min", "5 ft + 3", "20 °C to °F", "8 h * 15 €/h", "10 % of 50".
 *
 * Rules (kept deliberately small):
 *   1. A unit follows its number: "5kg", "5 kg". Quantities written next to each other are added: "5 ft 3 in".
 *   2. In + and −, a number without a unit takes the unit of the other side ("5 ft + 3" = 8 ft) and says so.
 *   3. "to", "in", "as", "→", "->" or "=" before a trailing unit converts the result to it.
 *   4. Common German and English spellings work (Zoll, qm, kmh, mph, Std, min, °C, €, …). Currencies are plain
 *      labels: € and $ never convert into each other because there are no exchange rates offline.
 *   5. Errors say what doesn't fit ("kg (mass) and m (length) can't be added"), never a parser message.
 *
 * Pure module: the calculator passes in its mathjs instance. No DOM.
 */

/** Words people type → mathjs unit names. Words of three or more letters match in any case, shorter ones exactly. */
export const UNIT_ALIASES = {
  // length
  zoll: 'inch', inches: 'inch', fuss: 'ft', 'fuß': 'ft', feet: 'ft', meile: 'mi', meilen: 'mi', miles: 'mi',
  meter: 'm', metre: 'm', meters: 'm', metres: 'm', kilometer: 'km', kilometre: 'km', kilometers: 'km', zentimeter: 'cm',
  millimeter: 'mm', 'µm': 'um', seemeile: 'nmi', seemeilen: 'nmi', nmi: 'nmi',
  // area
  qm: 'm^2', quadratmeter: 'm^2', sqm: 'm^2', sqft: 'ft^2', 'm²': 'm^2', 'cm²': 'cm^2', 'mm²': 'mm^2', 'km²': 'km^2', 'ft²': 'ft^2',
  'in²': 'inch^2', ha: 'hectare', hektar: 'hectare',
  // volume
  cbm: 'm^3', kubikmeter: 'm^3', 'm³': 'm^3', 'cm³': 'cm^3', ccm: 'cm^3', liter: 'l', litre: 'l', liters: 'l', litres: 'l',
  tsp: 'teaspoon', tbsp: 'tablespoon', gallon: 'gal', gallons: 'gal', 'fl oz': 'floz',
  // mass
  kilo: 'kg', kilos: 'kg', gramm: 'g', grams: 'g', tonne: 'tonne', tonnen: 'tonne', lbs: 'lb', pound: 'lb', pounds: 'lb',
  ounce: 'oz', ounces: 'oz',
  // time
  sek: 's', sekunde: 's', sekunden: 's', sec: 's', secs: 's', min: 'minute', mins: 'minute', minuten: 'minute',
  std: 'h', stunde: 'h', stunden: 'h', hr: 'h', hrs: 'h', hours: 'h', tag: 'day', tage: 'day', tagen: 'day', days: 'day',
  woche: 'week', wochen: 'week', weeks: 'week', monat: 'month', monate: 'month', months: 'month', jahr: 'year',
  jahre: 'year', jahren: 'year', yr: 'year', years: 'year',
  // speed
  kmh: 'km/h', 'km/std': 'km/h', kph: 'km/h', mph: 'mi/h', kn: 'knot', kt: 'knot', knoten: 'knot', knots: 'knot',
  // temperature
  '°c': 'degC', '℃': 'degC', '°f': 'degF', '℉': 'degF',
  // energy, power, data
  kcal: 'kcal', PS: 'metrichp',
  // currencies (labels only)
  '€': 'EUR', eur: 'EUR', euro: 'EUR', '$': 'USD', usd: 'USD', dollar: 'USD', '£': 'GBP', gbp: 'GBP', chf: 'CHF',
};

const CURRENCIES = { EUR: '€', USD: '$', GBP: '£', CHF: 'CHF' };

/** Unit names shown to people instead of mathjs' spelled-out names. */
const DISPLAY_NAMES = {
  degC: '°C', degF: '°F', inch: 'in', minute: 'min', hectare: 'ha', teaspoon: 'tsp', tablespoon: 'tbsp',
  hour: 'h', second: 's', knot: 'kn', metrichp: 'PS', tonne: 't', floz: 'fl oz', day: 'd', ...CURRENCIES,
};

/** Dimensions people know by name, each with the units offered as one-tap alternatives. */
const DIMENSIONS = [
  { name: 'length', probe: 'm', units: ['mm', 'cm', 'm', 'km', 'inch', 'ft', 'mi'] },
  { name: 'area', probe: 'm^2', units: ['cm^2', 'm^2', 'hectare', 'km^2', 'ft^2', 'acre'] },
  { name: 'volume', probe: 'l', units: ['ml', 'l', 'm^3', 'floz', 'cup', 'gal'] },
  { name: 'mass', probe: 'kg', units: ['g', 'kg', 'tonne', 'oz', 'lb'] },
  { name: 'time', probe: 's', units: ['s', 'minute', 'h', 'day', 'week'] },
  { name: 'speed', probe: 'm/s', units: ['km/h', 'm/s', 'mi/h', 'knot'] },
  { name: 'temperature', probe: 'K', units: ['degC', 'degF', 'K'] },
  { name: 'energy', probe: 'J', units: ['J', 'kJ', 'kWh', 'kcal'] },
  { name: 'power', probe: 'W', units: ['W', 'kW', 'hp', 'metrichp'] },
  { name: 'pressure', probe: 'Pa', units: ['hPa', 'bar', 'psi', 'atm'] },
  { name: 'data', probe: 'B', units: ['kB', 'MB', 'GB', 'MiB', 'GiB'] },
  { name: 'frequency', probe: 'Hz', units: ['Hz', 'kHz', 'MHz', 'GHz'] },
  { name: 'force', probe: 'N', units: ['N', 'kN'] },
  { name: 'voltage', probe: 'V', units: ['mV', 'V', 'kV'] },
  { name: 'current', probe: 'A', units: ['mA', 'A'] },
];

const prepared = new WeakSet();

/** Teach a mathjs instance the units mathjs lacks. Safe to call more than once. */
export function setupUnits(math) {
  if (prepared.has(math)) return math;
  const define = (name, definition, aliases = []) => {
    try { if (!math.Unit.isValuelessUnit(name)) math.createUnit(name, definition ? { definition, aliases } : { aliases }); } catch {}
  };
  define('knot', '1852 m/h', ['knots']);
  define('kcal', '4184 J');
  define('metrichp', '735.49875 W');
  for (const code of Object.keys(CURRENCIES)) define(code);
  prepared.add(math);
  return math;
}

// ─── Text → mathjs expression ───────────────────────────────────────

const NUMBER = String.raw`\d[\d.,'  ]*(?:[eE][+-]?\d+)?`;
const WORD = String.raw`[A-Za-zÄÖÜäöüßµ°℃℉€$£][A-Za-zÄÖÜäöüßµ°²³]*`;

function aliasFor(word) {
  if (Object.hasOwn(UNIT_ALIASES, word)) return UNIT_ALIASES[word];
  // Short symbols keep their case (MB ≠ mb, PS ≠ ps); only "Std", "Min"-style capitals are folded.
  const lower = word.toLowerCase();
  const folds = word.length >= 3 && (word === lower || word === word[0] + word.slice(1).toLowerCase() || [...word].length >= 4);
  return folds && Object.hasOwn(UNIT_ALIASES, lower) ? UNIT_ALIASES[lower] : null;
}

/** Replace unit words with mathjs names. Functions (a word followed by "(") are never touched, so min(…) stays min. */
function mapUnitWords(text) {
  return text
    .replace(/°\s*([CF])\b/gi, (_, scale) => `°${scale.toLowerCase()}`)
    .replace(/(^|[^A-Za-z_])(fl\s+oz)\b/gi, '$1floz')
    .replace(new RegExp(`(${WORD})(?!\\s*\\()`, 'gu'), (word, _w, offset, whole) => {
      const alias = aliasFor(word);
      if (!alias) return word;
      const before = whole.slice(0, offset);
      // "in" and "to" are conversion words and never reach this table; plain variables keep their names unless a
      // number, ")" or an operator precedes them, which is where a unit stands.
      if (/[A-Za-z_]$/.test(before)) return word;
      return alias.includes('/') ? `(${alias})` : alias;
    })
    // Currency signs written before the number ("€5", "$ 12") move behind it.
    .replace(/\b(EUR|USD|GBP|CHF)\s*(\d[\d.,]*)/g, '$2 $1');
}

/** "5 ft 3 in" → "(5 ft + 3 inch)": quantities of the same kind written side by side are one quantity. */
function joinCompoundQuantities(text, isUnit) {
  const quantity = String.raw`${NUMBER}\s*(?:\(?[A-Za-z][A-Za-z/^\d]*\)?)`;
  return text.replace(new RegExp(`${quantity}(?:\\s+${quantity})+`, 'g'), (run) => {
    const parts = run.match(new RegExp(quantity, 'g'));
    const units = parts.map(part => part.replace(new RegExp(`^${NUMBER}\\s*`), '').replace(/[()]/g, ''));
    if (!units.every(isUnit)) return run;
    return `(${parts.join(' + ')})`;
  });
}

/** Splits "expr to unit" into its parts. Only a trailing unit counts as a target, so "x = 5" stays an assignment. */
export function splitConversion(text) {
  const match = String(text).match(/^(.*\S)\s*(?:\s(?:to|in|into|as|nach|zu)\s|→|->|=>|=)\s*([^\d=]+)$/i);
  if (!match) return { source: String(text), target: '' };
  const [, source, target] = match;
  // "a = b" and "f(x) = …" are assignments: the left side must hold a number.
  if (/=/.test(text.slice(source.length)) && (!/\d/.test(source) || /^\s*[A-Za-z_]\w*\s*(\(.*\))?\s*$/.test(source))) {
    return { source: String(text), target: '' };
  }
  return { source, target: target.trim() };
}

/**
 * Turn what someone typed into a mathjs expression plus an optional target unit. `isUnit(name)` answers whether a
 * word is a unit (the calculator passes math.Unit.isValuelessUnit).
 */
export function prepareUnitExpression(text, isUnit = () => true, normalize = (value) => value) {
  const { source, target } = splitConversion(text);
  let expression = mapUnitWords(source)
    // "10 % of 50" / "10 % von 50"
    .replace(/%\s*(?:of|von)\s+/gi, '% * ');
  expression = joinCompoundQuantities(normalize(expression), isUnit);
  const mappedTarget = target ? normalize(mapUnitWords(` ${target}`).trim()).replace(/^\((.*)\)$/, '$1') : '';
  return { expression, target: mappedTarget };
}

// ─── Evaluation ─────────────────────────────────────────────────────

function isPlainNumber(math, value) {
  return typeof value === 'number' || math.isBigNumber(value) || math.isFraction?.(value);
}

/** Post-order: in + and −, a bare number next to a quantity becomes that quantity's unit. */
function giveBareNumbersUnits(math, node, scope, notes) {
  if (!node || typeof node !== 'object') return node;
  const transformed = node.map((child) => giveBareNumbersUnits(math, child, scope, notes));
  if (!(transformed.isOperatorNode && (transformed.fn === 'add' || transformed.fn === 'subtract') && transformed.args.length === 2)) {
    return transformed;
  }
  let values;
  try { values = transformed.args.map(arg => arg.compile().evaluate({ ...scope })); } catch { return transformed; }
  const [left, right] = values;
  const unitSide = left?.isUnit && isPlainNumber(math, right) ? 0 : right?.isUnit && isPlainNumber(math, left) ? 1 : -1;
  if (unitSide < 0) return transformed;
  const quantity = values[unitSide];
  const bareIndex = 1 - unitSide;
  const units = quantity.formatUnits();
  const bare = values[bareIndex];
  const args = [...transformed.args];
  args[bareIndex] = new math.ConstantNode(math.unit(bare, units));
  notes.push(`${math.format(bare, { precision: 14 })} read as ${displayUnits(units)}`);
  return new math.OperatorNode(transformed.op, transformed.fn, args);
}

function dimensionOf(math, value) {
  if (!value?.isUnit) return null;
  if (Object.keys(CURRENCIES).some(code => value.units.length === 1 && value.units[0].unit.name === code)) {
    return { name: 'currency', units: [] };
  }
  return DIMENSIONS.find(dimension => {
    try { return value.equalBase(math.unit(dimension.probe)); } catch { return false; }
  }) || null;
}

export function displayUnits(units) {
  return String(units)
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s*\*\s*/g, '·')
    .replace(/\^2\b/g, '²').replace(/\^3\b/g, '³')
    .replace(/\bmi\/h\b/g, 'mph')
    .replace(/\b(degC|degF|inch|minute|hectare|teaspoon|tablespoon|hour|second|knot|metrichp|tonne|floz|day|EUR|USD|GBP|CHF)\b/g, name => DISPLAY_NAMES[name]);
}

function formatNumber(math, value, precision) {
  const text = math.format(value, { precision, lowerExp: -9, upperExp: 15 });
  return text.includes('e') ? text : text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/** SI units a product may turn into (V·A → W, N·m → J). mathjs' own simplify() can pick odd units (acre, PS). */
const SI_RESULT_UNITS = ['W', 'J', 'N', 'Pa', 'V', 'A', 'ohm', 'C', 'F', 'Hz', 'm', 'kg', 's', 'm^2', 'm^3'];

/**
 * The unit a result is shown in: what the person typed where possible. Sums keep the first unit (mathjs marks them),
 * rates stay rates (km/h, €/h), m·m·m becomes m³, W·h becomes Wh, and products simplify to an SI unit (V·A → W).
 */
function presentableUnit(math, value, typedUnits) {
  if (value.skipAutomaticSimplification) return value;
  const parts = value.units;
  const raw = value.formatUnits();
  const same = parts.length > 1 && parts.every(part => part.unit.name === parts[0].unit.name && part.prefix.name === parts[0].prefix.name && part.power > 0);
  if (same) {
    try { return value.to(`${parts[0].prefix.name}${parts[0].unit.name}^${parts.reduce((sum, part) => sum + part.power, 0)}`); } catch {}
  }
  const wattHours = raw.match(/^([kMG]?)W h$/);
  if (wattHours) {
    try { return value.to(`${wattHours[1]}Wh`); } catch {}
  }
  if (parts.length === 2 && parts.some(part => part.power === 1) && parts.some(part => part.power === -1)) {
    // A speed in an odd rate (km/min) reads better in km/h; other rates (€/h, l/km) stay as typed.
    const speed = DIMENSIONS.find(dimension => dimension.name === 'speed');
    if (dimensionOf(math, value) === speed && !speed.units.some(unit => displayUnits(unit) === displayUnits(raw))) {
      try { return value.to('km/h'); } catch {}
    }
    return value;
  }
  // Same dimension as one of the typed units (h·km/h → km) first, then an SI unit (V·A → W).
  for (const unit of [...typedUnits, ...SI_RESULT_UNITS]) {
    try { if (value.equalBase(math.unit(unit))) return value.to(unit); } catch {}
  }
  return value;
}

export function formatQuantity(math, value, precision = 12) {
  if (!value?.isUnit) return formatNumber(math, value, precision);
  const number = value.toNumeric(value.formatUnits());
  return `${formatNumber(math, number, precision)} ${displayUnits(value.formatUnits())}`;
}

/** Durations read better as "2 h 30 min" than as "2.5 h". */
function compositeDuration(math, value) {
  const seconds = value.toNumber('s');
  if (!Number.isFinite(seconds) || seconds < 60 || seconds > 1e9) return '';
  const parts = [];
  let rest = Math.round(seconds);
  for (const [size, label] of [[86400, 'd'], [3600, 'h'], [60, 'min'], [1, 's']]) {
    const count = Math.floor(rest / size);
    if (count) parts.push(`${count} ${label}`);
    rest -= count * size;
  }
  return parts.length > 1 ? parts.join(' ') : '';
}

function alternativesFor(math, value, dimension) {
  if (!dimension?.units?.length) return [];
  const current = displayUnits(value.formatUnits());
  // A rate that merely shares a dimension (l/km is an area) gets no area suggestions.
  if (value.units.length > 1 && !dimension.units.some(unit => displayUnits(unit) === current)) return [];
  const magnitude = Math.abs(value.toNumber(dimension.probe));
  return dimension.units
    .filter(unit => displayUnits(unit) !== current)
    .map(unit => {
      try {
        const number = value.toNumber(unit);
        return { unit, label: `${formatNumber(math, number, 6)} ${displayUnits(unit)}`, size: Math.abs(number) };
      } catch { return null; }
    })
    .filter(Boolean)
    // Prefer readable numbers: not 0.0016 km for a body height, not 10⁹ mm for a road. Keep the catalogue order.
    .map((item, index) => ({ ...item, index, score: magnitude === 0 ? index : Math.abs(Math.log10(item.size || 1) - 1.5) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 4)
    .sort((a, b) => a.index - b.index);
}

function collectUnitNames(math, node) {
  const names = [];
  node?.traverse?.((child) => {
    if (child.isSymbolNode && math.Unit.isValuelessUnit(child.name)) names.push(child.name);
  });
  return [...new Set(names)];
}

function describe(math, unitName) {
  let dimension = null;
  try { dimension = dimensionOf(math, math.unit(unitName)); } catch {}
  return dimension ? `${displayUnits(unitName)} (${dimension.name})` : displayUnits(unitName);
}

/** Turn a mathjs unit error into one sentence about the units involved. */
export function friendlyUnitError(math, error, { node = null, target = '' } = {}) {
  const message = String(error?.message || error || '');
  const names = collectUnitNames(math, node);
  const currencies = names.filter(name => CURRENCIES[name]);
  const targetCurrency = Object.keys(CURRENCIES).find(code => new RegExp(`\\b${code}\\b`).test(target));
  if ((currencies.length > 1 || (targetCurrency && currencies.length && !currencies.includes(targetCurrency)))
    && /do not match|cannot convert/i.test(message)) {
    return 'Currencies are labels here: without exchange rates (offline) € and $ can’t be converted into each other.';
  }
  if (/do not match|cannot convert|Unexpected type of argument in function (?:add|subtract|addScalar|subtractScalar|compare|equal)/i.test(message)) {
    if (target && names.length) return `Can’t convert ${names.map(name => describe(math, name)).join(' and ')} to ${describe(math, target)}.`;
    if (names.length > 1) return `${names.map(name => describe(math, name)).join(' and ')} can’t be added or compared.`;
    return 'These quantities have different units and can’t be combined.';
  }
  return '';
}

/**
 * Evaluate `text` with units. `evaluateNode(node)` runs a parsed node in the caller's parser scope (so `ans` and
 * variables keep working); `scope` is a plain copy of that scope used to look at sub-expressions.
 * Returns { value, target, notes, node }. Throws an Error with a friendly message on unit mismatches.
 */
export function evaluateWithUnits(math, text, { evaluateNode, scope = {}, normalize } = {}) {
  setupUnits(math);
  const isUnit = (name) => { try { return math.Unit.isValuelessUnit(name) || Boolean(math.unit(`1 ${name}`)); } catch { return false; } };
  const { expression, target } = prepareUnitExpression(text, isUnit, normalize);
  const notes = [];
  let node = math.parse(expression);
  try {
    if (!node.isAssignmentNode && !node.isFunctionAssignmentNode) node = giveBareNumbersUnits(math, node, scope, notes);
    let value = evaluateNode ? evaluateNode(node) : node.compile().evaluate({ ...scope });
    if (target) {
      if (!value?.isUnit) {
        // "5 to cm": a bare result takes the target unit.
        value = math.unit(value, target);
        notes.push(`read as ${displayUnits(target)}`);
      } else {
        value = value.to(target);
      }
    } else if (value?.isUnit) {
      value = presentableUnit(math, value, new Set(collectUnitNames(math, node)));
    }
    return { value, target, notes, node };
  } catch (error) {
    const friendly = friendlyUnitError(math, error, { node, target });
    if (friendly) throw Object.assign(new Error(friendly), { friendly: true });
    throw error;
  }
}

/** Display pieces for a quantity: the main text, one-tap alternatives and an optional "2 h 30 min" reading. */
export function describeQuantity(math, value) {
  if (!value?.isUnit) return { text: formatNumber(math, value, 14), alternatives: [], composite: '' };
  const dimension = dimensionOf(math, value);
  return {
    text: formatQuantity(math, value),
    alternatives: alternativesFor(math, value, dimension),
    composite: dimension?.name === 'time' ? compositeDuration(math, value) : '',
  };
}
