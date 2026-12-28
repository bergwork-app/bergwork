/**
 * The contracts of the editor's building blocks (ui/), as plain functions so Node tests can check them without a DOM.
 *
 * A broken contract is a programming error at the call site (a bar without Close, a banner without Cancel, a toggle
 * that cannot switch off). It is reported with console.error in every build and collected in
 * `globalThis.__pdfUiContractViolations`, which the gallery spec and the UI checks of the e2e suite read.
 */

/** Reports a broken contract once per component and message. */
export function reportContract(component, message) {
  const text = `[pdf-ui] ${component}: ${message}`;
  const store = (globalThis.__pdfUiContractViolations ||= []);
  if (store.includes(text)) return text;
  store.push(text);
  // eslint-disable-next-line no-console
  console.error(text);
  return text;
}

/**
 * The next state of a toggle after a click: on → off, off → on. A sticky toggle (a mode that only another control
 * ends, such as a radio-like tool choice) stays on; it must say why in its `sticky` prop.
 */
export function nextToggleState(pressed, sticky) {
  if (!pressed) return true;
  return Boolean(sticky);
}

/** Checks the props of a ToggleButton; returns the problems it reported. */
export function checkToggleProps({ sticky, onPressedChange } = {}) {
  const problems = [];
  if (typeof onPressedChange !== 'function') problems.push(reportContract('ToggleButton', 'needs onPressedChange.'));
  if (sticky !== undefined && sticky !== false && !(typeof sticky === 'string' && sticky.trim())) {
    problems.push(reportContract('ToggleButton', 'sticky must be a reason (a non-empty string), not true.'));
  }
  return problems;
}

/** A tool option bar can always be closed. */
export function checkToolOptionsBarProps({ onClose, label } = {}) {
  const problems = [];
  if (typeof onClose !== 'function') problems.push(reportContract('ToolOptionsBar', 'needs onClose: every bar has a Close button and closes on Escape.'));
  if (!label) problems.push(reportContract('ToolOptionsBar', 'needs a label (the toolbar\'s accessible name).'));
  return problems;
}

/** A progress banner can always be cancelled, by its button and by its owner going away. */
export function checkProgressBannerProps({ onCancel, controller } = {}) {
  if (typeof onCancel === 'function' || typeof controller?.abort === 'function') return [];
  return [reportContract('ProgressBanner', 'needs onCancel or an AbortController: every running job shows Cancel.')];
}

/** Icon-only controls need a name for the tooltip and for screen readers. */
export function checkLabel(component, label) {
  if (typeof label === 'string' && label.trim()) return [];
  return [reportContract(component, 'needs a label (tooltip and accessible name).')];
}

/** A popover, menu or dialog the user cannot close is a trap. */
export function checkOnClose(component, onClose) {
  if (typeof onClose === 'function') return [];
  return [reportContract(component, 'needs onClose (Escape and outside clicks close it).')];
}

/**
 * Cancels a job at most once: by the user (`'user'`), or because the banner's owner unmounted (`'unmount'`, e.g. the
 * document was closed). A finished job (`finish()`) is never cancelled.
 */
export function createCancelOnce({ onCancel, controller } = {}) {
  let state = 'running';
  return {
    get state() { return state; },
    cancel(reason = 'user') {
      if (state !== 'running') return false;
      state = 'cancelled';
      try { controller?.abort?.(reason); } finally { onCancel?.(reason); }
      return true;
    },
    finish() { if (state === 'running') state = 'finished'; },
  };
}

/** Quiet time after the last value of a picker that still moves before that value is taken as chosen. */
export const LIVE_VALUE_QUIET_MS = 300;

/**
 * One value per drag of a picker that reports while it moves (the system colour picker sends an input event per
 * colour): a drag is one change and one Undo step, as in any drawing program (fix farbzug, 20.11.). `input(value)`
 * keeps the newest value and starts the quiet time anew; the picker's change event (`release()`) or the quiet time
 * hands the newest value to `commit`, once. `pending()` is the value that waits (undefined when none), `cancel()`
 * drops it. Timers are injected so the rule can be tested without a browser.
 */
export function createLiveValueGather({ commit, quietMs = LIVE_VALUE_QUIET_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id) } = {}) {
  let waiting = { has: false, value: undefined };
  let timer = null;
  const stop = () => { if (timer !== null) clearTimer(timer); timer = null; };
  const release = () => {
    stop();
    if (!waiting.has) return false;
    const { value } = waiting;
    waiting = { has: false, value: undefined };
    commit?.(value);
    return true;
  };
  return {
    input(value) {
      waiting = { has: true, value };
      stop();
      timer = setTimer(release, quietMs);
    },
    release,
    pending: () => (waiting.has ? waiting.value : undefined),
    cancel() { stop(); waiting = { has: false, value: undefined }; },
  };
}

/**
 * Reads a number typed with a decimal comma or point ("1,5", "1.5", "1 234,5", "1.234,5", "1,234.5", "-0,25").
 * Returns NaN for anything else. A single separator followed by exactly three digits and preceded by up to three
 * digits is still read as a decimal ("1,500" is 1.5): in a measuring tool a decimal is far more likely than a
 * thousands separator.
 */
export function parseDecimal(text) {
  if (typeof text === 'number') return text;
  let value = String(text ?? '').trim().replace(/[\s  ']/gu, '').replace(/^−/u, '-');
  if (!value) return Number.NaN;
  const comma = value.lastIndexOf(',');
  const point = value.lastIndexOf('.');
  if (comma >= 0 && point >= 0) {
    const decimal = comma > point ? ',' : '.';
    const group = decimal === ',' ? '.' : ',';
    value = value.split(group).join('').replace(decimal, '.');
  } else if (comma >= 0) {
    if (value.indexOf(',') !== comma) {
      // "1,234,567": several commas are groups.
      value = value.split(',').join('');
    } else {
      value = value.replace(',', '.');
    }
  } else if (point >= 0 && value.indexOf('.') !== point) {
    value = value.split('.').join('');
  }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/iu.test(value)) return Number.NaN;
  return Number(value);
}

/** Shows a number with at most `decimals` places, without trailing zeros, with the given decimal separator. */
export function formatDecimal(value, { decimals = 3, separator = '.' } = {}) {
  if (value == null || !Number.isFinite(value)) return '';
  const fixed = Number(value).toFixed(Math.max(0, Math.min(10, decimals)));
  const trimmed = fixed.includes('.') ? fixed.replace(/0+$/u, '').replace(/\.$/u, '') : fixed;
  const clean = trimmed === '-0' ? '0' : trimmed;
  return separator === '.' ? clean : clean.replace('.', separator);
}

/** Validates a typed number against a range; returns `{ value }` or `{ error }`. */
export function readNumberDraft(text, { min, max } = {}) {
  let value = parseDecimal(text);
  if (!Number.isFinite(value)) value = evaluateNumberInput(text); // "12+2", "10*2": a sum as in Figma
  if (!Number.isFinite(value)) return { error: 'Enter a number.' };
  if ((min != null && value < min) || (max != null && value > max)) {
    if (min != null && max != null) return { error: `Enter a number from ${formatDecimal(min)} to ${formatDecimal(max)}.` };
    return { error: min != null ? `Enter at least ${formatDecimal(min)}.` : `Enter at most ${formatDecimal(max)}.` };
  }
  return { value };
}

/** Decimal places of a step ("0.25" has two). */
function stepPrecision(step) {
  const text = String(step);
  if (/e-/iu.test(text)) return 10;
  return Math.min(10, (text.split('.')[1] || '').length);
}

/**
 * Steps a value by `step`, as every text program does: ×10 with Shift (`big`), ×0.1 with Alt (`fine`), clamped to the
 * range and rounded to the precision of the step it used.
 */
export function stepNumber(value, direction, { step = 1, min, max, big = false, fine = false } = {}) {
  const precision = Math.min(10, Math.max(stepPrecision(step) + (fine && !big ? 1 : 0), stepPrecision(value))); // 12.5 + 1 is 13.5
  const amount = step * (big ? 10 : fine ? 0.1 : 1);
  const next = Number(((Number.isFinite(value) ? value : 0) + direction * amount).toFixed(precision));
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));
}

/** The sizes of the font size list of Word and Google Docs (and of every field that offers one). */
export const FONT_SIZE_PRESETS = Object.freeze([6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72]);

/**
 * The next size of a preset list in `direction` (Word's Ctrl+Shift+> and Ctrl+Shift+<): the first preset above (below)
 * the value; past the ends of the list the value moves by 10 % (at least 1), as Word does above 72 pt.
 */
export function stepPreset(value, direction, presets = FONT_SIZE_PRESETS) {
  const current = Number.isFinite(value) ? value : presets[0];
  const sorted = [...presets].sort((a, b) => a - b);
  const next = direction > 0 ? sorted.find(item => item > current + 1e-9) : [...sorted].reverse().find(item => item < current - 1e-9);
  if (next != null) return next;
  const delta = Math.max(1, Math.round(Math.abs(current) * 0.1));
  return Math.max(1, direction > 0 ? current + delta : current - delta);
}

/**
 * Steps the number in a text draft ("12", "1,5", "") for a field that keeps its value as text: the new text in the
 * draft's own decimal separator. An unreadable draft steps from `fallback`.
 */
export function stepNumberText(text, direction, { step = 1, min, max, big = false, fine = false, fallback = 0, integer = false } = {}) {
  const typed = parseDecimal(text);
  const base = Number.isFinite(typed) ? typed : fallback;
  const next = stepNumber(base, direction, { step: integer ? Math.max(1, Math.round(step)) : step, min, max, big, fine: fine && !integer });
  const separator = /,/u.test(String(text ?? '')) && !/\./u.test(String(text ?? '')) ? ',' : '.';
  return formatDecimal(next, { decimals: 10, separator });
}

/** The next selection of a multi-choice group (ToggleGroup): the value is added or, if present, removed. Order follows `order`. */
export function toggleInSet(values, value, order = []) {
  const current = Array.isArray(values) ? values : [];
  const next = current.includes(value) ? current.filter(item => item !== value) : [...current, value];
  if (!order.length) return next;
  return order.filter(item => next.includes(item));
}

/** Clamps a slider value to its range and snaps it to the step. */
export function clampToStep(value, { min = 0, max = 100, step = 1 } = {}) {
  const number = Number.isFinite(value) ? value : min;
  const precision = Math.min(10, (String(step).split('.')[1] || '').length);
  const snapped = step > 0 ? min + Math.round((number - min) / step) * step : number;
  return Math.min(max, Math.max(min, Number(snapped.toFixed(precision))));
}

// A number field accepts simple arithmetic (210/2, 72+12, (10+5)*2) and a decimal comma, as Figma and
// Office do. Returns NaN for anything else; nothing is evaluated as code.
export function evaluateNumberInput(text) {
  const source = String(text ?? '').replace(/,/gu, '.').replace(/\s+/gu, '');
  if (!source || !/^[\d.+\-*/()]+$/u.test(source)) return Number.NaN;
  let index = 0;
  const peek = () => source[index];
  const number = () => {
    const match = /^\d*\.?\d+(?:e[+-]?\d+)?|^\d+\.?/u.exec(source.slice(index));
    if (!match) return Number.NaN;
    index += match[0].length;
    return Number(match[0]);
  };
  const factor = () => {
    if (peek() === '-') { index += 1; return -factor(); }
    if (peek() === '+') { index += 1; return factor(); }
    if (peek() === '(') {
      index += 1;
      const value = sum();
      if (peek() !== ')') return Number.NaN;
      index += 1;
      return value;
    }
    return number();
  };
  const product = () => {
    let value = factor();
    while (peek() === '*' || peek() === '/') {
      const op = source[index++];
      const right = factor();
      value = op === '*' ? value * right : value / right;
    }
    return value;
  };
  function sum() {
    let value = product();
    while (peek() === '+' || peek() === '-') {
      const op = source[index++];
      const right = product();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }
  const result = sum();
  return index === source.length && Number.isFinite(result) ? result : Number.NaN;
}
