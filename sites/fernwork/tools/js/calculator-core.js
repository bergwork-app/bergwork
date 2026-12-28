const SUPERSCRIPT_CHARS = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': '+',
  '⁻': '-',
};

function normalizeNumberToken(token, decimalSeparator) {
  const compact = token.replace(/[\s\u00a0\u202f']/g, '');
  const comma = compact.lastIndexOf(',');
  const dot = compact.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    return comma > dot
      ? compact.replace(/\./g, '').replace(',', '.')
      : compact.replace(/,/g, '');
  }
  if (comma < 0) {
    const groups = compact.split('.');
    if (groups.length > 2 && groups.slice(1).every(group => group.length === 3)) return groups.join('');
    // In decimal-comma mode (1.000 = one thousand) a single dot followed by exactly three digits
    // is a thousands separator. In the default decimal-point mode a single dot is a decimal point.
    if (decimalSeparator === ',' && groups.length === 2 && /^[1-9]\d{0,2}$/.test(groups[0]) && groups[1].length === 3) {
      return groups.join('');
    }
    return compact;
  }
  const groups = compact.split(',');
  if (decimalSeparator === ',' && groups.length === 2) return `${groups[0]}.${groups[1]}`;
  if (groups.length > 1 && groups.slice(1).every(group => group.length === 3)) return groups.join('');
  if (groups.length === 2) return `${groups[0]}.${groups[1]}`;
  return compact;
}

/**
 * The decimal separator is always "." unless the user explicitly switched the calculator to
 * decimal commas (Florian: never guess it from the browser locale). Anything but "," means ".".
 */
function decimalSeparatorOf(value) {
  return value === ',' ? ',' : '.';
}

export function normalizeLocalizedNumbers(expression, separator = '.') {
  const input = String(expression);
  const decimalSeparator = decimalSeparatorOf(separator);
  return input.replace(/\d(?:[\d.,'\s\u00a0\u202f]*\d)?/g, (token, offset) => {
    if (token.includes(',') && isInsideListContext(input, offset)) {
      // Commas separate function arguments and matrix/array elements here, never decimals:
      // normalise each comma-free number on its own and keep the separators.
      return token.replace(/\d(?:[\d.'\s\u00a0\u202f]*\d)?/g, part => normalizeNumberToken(part, decimalSeparator));
    }
    return normalizeNumberToken(token, decimalSeparator);
  });
}

/** True inside function-call parentheses or [...] brackets, where commas separate list items. */
function isInsideListContext(expression, offset) {
  const stack = [];
  for (let index = 0; index < offset; index++) {
    const character = expression[index];
    if (character === '(') {
      stack.push(/[a-z_]\w*\s*$/i.test(expression.slice(0, index)));
    } else if (character === '[') {
      stack.push(true);
    } else if (character === ')' || character === ']') {
      stack.pop();
    }
  }
  return stack.at(-1) === true;
}

/**
 * Results are printed with a dot decimal point. Before such a result is inserted back into an
 * expression in decimal-comma mode, pad numbers like 1.125 (which would read as 1125 there)
 * with a trailing zero so they keep their value.
 */
export function resultToExpressionText(text, separator = '.') {
  if (decimalSeparatorOf(separator) !== ',') return String(text);
  return String(text).replace(/(^|[^\d.])([1-9]\d{0,2}\.\d{3})(?![\d.])/g, '$1$20');
}

export function normalizeMathExpression(expression, separator = '.') {
  return normalizeLocalizedNumbers(expression, separator)
    .replace(/[−–—]/g, '-')
    .replace(/[×·⋅]/g, '*')
    .replace(/÷/g, '/')
    .replace(/π/g, 'pi')
    .replace(/(\d|\))\s*°/g, '$1 deg')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (value) => (
      `^(${[...value].map((character) => SUPERSCRIPT_CHARS[character]).join('')})`
    ))
    // Treat an ASCII x between numeric terms as multiplication while
    // preserving symbolic x in expressions such as 27x^2 + 3x.
    .replace(/(\d|\))\s*[xX]\s*(?=\d|\()/g, '$1 * ')
    // Spellings from other calculators: 2**10, √9 / √(x+1), nCr(5,2) / nPr(5,2).
    .replace(/\*\*/g, '^')
    .replace(/√\s*(\d+(?:\.\d+)?|[A-Za-z_]\w*)(?![\w.(])/g, 'sqrt($1)')
    .replace(/√/g, 'sqrt')
    .replace(/\bn([CP])r\s*\(/g, (_, kind) => (kind === 'C' ? 'combinations(' : 'permutations('));
}

// Functions a plot may write without parentheses around a simple argument: "sin x", "ln 2x".
const GRAPH_PREFIX_FUNCTIONS = 'a?sinh?|a?cosh?|a?tanh?|a?sec|a?csc|a?cot|ln|log|log10|log2|sqrt|cbrt|exp|abs';

export function normalizeGraphExpression(expression, separator = '.') {
  const prepared = String(expression)
    .replace(/^\s*(?:f\s*\(\s*x\s*\)|y)\s*=\s*/i, '')
    // x is the only variable, never a function or a times sign: x(x+1) and 3x(x-1) multiply.
    .replace(/(^|[^A-Za-z_])x\s*\(/g, '$1x * (');
  return normalizeMathExpression(prepared, separator)
    .replace(/\|([^|]+)\|/g, 'abs($1)')
    .replace(new RegExp(`\\b(${GRAPH_PREFIX_FUNCTIONS})\\s+(\\d*\\.?\\d*\\s*(?:x|pi|e)\\b|\\d+(?:\\.\\d+)?)(?![\\w.]|\\s*[\\^(])`, 'g'), '$1($2)');
}

/**
 * ln is the natural logarithm and log is base 10 (log(x, b) any base): the calculator's and the grapher's
 * convention, as on most pocket calculators. A bare mathjs instance has no ln and treats log as ln.
 */
export function installLogarithms(math) {
  const naturalLog = math.log;
  const log10 = math.log10;
  math.import({
    ln: value => naturalLog(value),
    log: (value, base) => (base === undefined ? log10(value) : naturalLog(value, base)),
  }, { override: true });
  return math;
}

export function friendlyCalculationError(error) {
  const message = String(error?.message || error || 'Unknown calculation error.');
  if (/division by zero|result is not finite/i.test(message)) {
    return 'The result is not finite. Check for division by zero or an overflow.';
  }
  if (/tangent is undefined/i.test(message)) return 'Tangent is undefined at this angle.';
  const undefinedName = message.match(/Undefined (?:symbol|function) ([\w]+)/i);
  if (undefinedName) return `Unknown name “${undefinedName[1]}”. Check the spelling or define it first.`;
  if (/unexpected|syntax error|value expected|parenthesis/i.test(message)) {
    return 'The expression is incomplete or has invalid syntax.';
  }
  return message;
}
