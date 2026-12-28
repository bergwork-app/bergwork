import { copyToClipboard, loadCSS, loadScript } from '../../assets/utils.js';
import { icon } from '../../assets/kit/icons.js';
import { spinnerHtml } from '../../assets/kit/progress.js';
import {
  friendlyCalculationError,
  installLogarithms,
  normalizeGraphExpression,
  normalizeMathExpression,
  resultToExpressionText,
} from './calculator-core.js';
import { describeQuantity, displayUnits, evaluateWithUnits, setupUnits, splitConversion } from './unit-expression.js';

const MATH_URL = '/tools/vendor/calculator/mathjs-15.2.0.js';
const JSXGRAPH_SCRIPT_URL = '/tools/vendor/calculator/jsxgraph-1.12.2.js';
const JSXGRAPH_CSS_URL = '/tools/vendor/calculator/jsxgraph-1.12.2.css';
const HISTORY_KEY = 'fernwork_calculator_history';
const GRAPH_KEY = 'fernwork_calculator_graphs';
const ANGLE_KEY = 'fernwork_calculator_angle';
const DECIMAL_KEY = 'fernwork_calculator_decimal';
// Calc Paper layout preferences (desktop): keypad panel, graph pane and the split ratio.
const KEYPAD_KEY = 'fernwork_calculator_keypad';
const GRAPH_PANE_KEY = 'fernwork_calculator_graph_pane';
const SPLIT_KEY = 'fernwork_calculator_split';
// Plot series: mid tones that keep 3:1 on the light and the dark paper; blue first (data colours, not the accent).
const GRAPH_COLORS = ['#3b82f6', '#ea580c', '#8b5cf6', '#0d9488', '#db2777', '#d97706'];
const DEFAULT_GRAPH_BOUNDS = [-10, 10, 10, -10];
const SPLIT_MIN = 0.28;
const SPLIT_MAX = 0.72;
// Side by side (calculator | graph) from this width; below it one pane at a time (#calculate / #graph).
const WIDE_QUERY = '(min-width: 1024px)';

let mathPromise;
let graphMathPromise;
let jsxGraphPromise;
let calculatorReady = false;
let graphReady = false;
let board = null;
let parser = null;
let graphPlotTimer = null;
let graphApi = null;
let angleMode = loadJSON(ANGLE_KEY, 'rad') === 'deg' ? 'deg' : 'rad';
// Decimal point by default; decimal commas only when the user switches them on.
let decimalSeparator = loadJSON(DECIMAL_KEY, '.') === ',' ? ',' : '.';

function getMath() {
  if (!mathPromise) {
    mathPromise = loadScript(MATH_URL).then(() => {
      if (!window.math?.parser) throw new Error('Math engine unavailable.');
      const math = window.math.create();
      // 512 significant digits keep large integers exact (100!, 2^100). Trigonometry runs in
      // double precision below: decimal.js trig at this precision throws "Precision limit
      // exceeded" for arguments near multiples of pi and takes seconds for asin/acos/atan.
      math.config({ number: 'BigNumber', precision: 512 });
      const originalTrig = {
        sin: math.sin,
        cos: math.cos,
        tan: math.tan,
        asin: math.asin,
        acos: math.acos,
        atan: math.atan,
      };
      const angleInRadians = (value) => {
        if (value?.isUnit) {
          try { return value.toNumber('rad'); } catch { return null; }
        }
        if (typeof value === 'number' || math.isBigNumber(value)) {
          const numeric = Number(value);
          return angleMode === 'deg' ? numeric * Math.PI / 180 : numeric;
        }
        return null;
      };
      const toEngineNumber = (value) => (typeof value === 'number' ? math.bignumber(value) : value);
      const isCollection = (value) => Array.isArray(value) || value?.isMatrix;
      const forwardTrig = (name, value) => {
        if (isCollection(value)) return math.map(value, item => forwardTrig(name, item));
        const radians = angleInRadians(value);
        if (radians == null || !Number.isFinite(radians)) {
          // Complex numbers and other types keep mathjs semantics, evaluated in double precision.
          return originalTrig[name](math.isBigNumber(value) ? value.toNumber() : value);
        }
        const sine = Math.sin(radians);
        const cosine = Math.cos(radians);
        const sineZero = Math.abs(sine) < 1e-14;
        const cosineZero = Math.abs(cosine) < 1e-14;
        if (name === 'tan' && cosineZero) throw new Error('Tangent is undefined.');
        if ((name === 'sec' && cosineZero) || ((name === 'cot' || name === 'csc') && sineZero)) {
          throw new Error('Result is not finite.');
        }
        const results = {
          sin: sineZero ? 0 : sine,
          cos: cosineZero ? 0 : cosine,
          tan: sineZero ? 0 : Math.tan(radians),
          sec: 1 / cosine,
          csc: 1 / sine,
          cot: cosineZero ? 0 : cosine / sine,
        };
        return toEngineNumber(results[name]);
      };
      const inverseTrig = (name, value) => {
        if (isCollection(value)) return math.map(value, item => inverseTrig(name, item));
        const input = math.isBigNumber(value) ? value.toNumber() : value;
        const result = originalTrig[name](input);
        if (typeof result !== 'number') return result;
        return toEngineNumber(angleMode === 'deg' ? result * 180 / Math.PI : result);
      };
      installLogarithms(math);
      math.import({
        sin: value => forwardTrig('sin', value),
        cos: value => forwardTrig('cos', value),
        tan: value => forwardTrig('tan', value),
        sec: value => forwardTrig('sec', value),
        csc: value => forwardTrig('csc', value),
        cot: value => forwardTrig('cot', value),
        asin: value => inverseTrig('asin', value),
        acos: value => inverseTrig('acos', value),
        atan: value => inverseTrig('atan', value),
      }, { override: true });
      setupUnits(math);
      return math;
    });
  }
  return mathPromise;
}

/** decimal.js leaves its constructor in a broken state after a DecimalError; start a fresh engine. */
function isDecimalEngineError(error) {
  return /DecimalError/.test(String(error?.message || error || ''));
}

function resetMathEngine() {
  mathPromise = null;
  parser = null;
}

function getGraphMath() {
  if (!graphMathPromise) {
    graphMathPromise = getMath().then(() => installLogarithms(window.math.create()));
  }
  return graphMathPromise;
}

function getJsxGraph() {
  if (!jsxGraphPromise) {
    jsxGraphPromise = Promise.all([
      loadCSS(JSXGRAPH_CSS_URL),
      loadScript(JSXGRAPH_SCRIPT_URL),
    ]).then(() => {
      if (!window.JXG?.JSXGraph) throw new Error('JSXGraph unavailable.');
      return window.JXG;
    });
  }
  return jsxGraphPromise;
}

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || '') || fallback; } catch { return fallback; }
}

function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function loadCalculatorHistory() {
  const stored = loadJSON(HISTORY_KEY, []);
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((item) => item && typeof item.expression === 'string' && item.expression.trim())
    .map((item) => ({ expression: item.expression, result: String(item.result ?? '') }))
    .slice(0, 18);
}

function formatResult(math, value) {
  try {
    if (math.isBigNumber(value) && value.isInteger()) return value.toFixed(0);
    return math.format(value, { precision: 14, lowerExp: -9, upperExp: 14 });
  } catch {
    return String(value);
  }
}

function assertFiniteResult(math, value) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Result is not finite.');
  if (math.isBigNumber(value) && !value.isFinite()) throw new Error('Result is not finite.');
  if (value?.isComplex && (!Number.isFinite(value.re) || !Number.isFinite(value.im))) {
    throw new Error('Result is not finite.');
  }
  if (value?.isUnit) assertFiniteResult(math, value.value);
  if (Array.isArray(value)) value.forEach(item => assertFiniteResult(math, item));
  if (value?.isMatrix) value.toArray().forEach(item => assertFiniteResult(math, item));
}

function resultRow(label, value, copyable = false, kind = '') {
  return `
    <div class="calc-result-row${kind ? ` calc-result-row--${kind}` : ''}">
      <div class="calc-result-label">
        <span>${label}</span>
        ${copyable ? `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm calc-result-copy" data-copy-result="${escapeAttr(value)}" aria-label="Copy result">${icon('copy')} Copy</button>` : ''}
      </div>
      <div class="calc-result-value">${escapeHTML(value)}</div>
    </div>
  `;
}

function escapeHTML(value) {
  const span = document.createElement('span');
  span.textContent = String(value);
  return span.innerHTML;
}

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;');
}


// ─── Calc Paper chrome ───────────────────────────────────────────────
// One workbench for both of today's tabs: the calculator "paper" (history lines, the current line, its results and
// an optional keypad) and the grapher side by side on wide screens with a draggable divider. Below 1024 px one pane
// is shown at a time and the #calculate / #graph tabs switch between them, exactly like today.

const wideMedia = typeof matchMedia === 'function' ? matchMedia(WIDE_QUERY) : { matches: false, addEventListener() {} };
function loadFlag(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === 'true' ? true : raw === 'false' ? false : fallback;
  } catch { return fallback; }
}
let keypadOn = loadFlag(KEYPAD_KEY, false);
let graphPaneOn = loadFlag(GRAPH_PANE_KEY, true);

function paperRoot() {
  return document.getElementById('calc-paper');
}

/** Basic keys: [label, insert, title, action, order in the 6-column layout]. */
const BASIC_KEYS = [
  ['7', '7', '', '', 1], ['8', '8', '', '', 2], ['9', '9', '', '', 3], ['÷', ' ÷ ', 'Divide', '', 4],
  ['4', '4', '', '', 7], ['5', '5', '', '', 8], ['6', '6', '', '', 9], ['×', ' × ', 'Multiply', '', 10],
  ['1', '1', '', '', 13], ['2', '2', '', '', 14], ['3', '3', '', '', 15], ['-', '-', 'Minus', '', 16],
  ['0', '0', '', '', 19], ['.', '.', 'Decimal point', '', 20], ['±', '', 'Toggle sign', 'toggle-sign', 21], ['+', '+', 'Plus', '', 22],
  ['(', '(', '', '', 5], [')', ')', '', '', 6], ['%', '%', 'Percent', '', 11], ['!', '!', 'Factorial', '', 12],
  ['Ans', 'ans', 'Previous answer', '', 17], ['x', 'x', 'Variable x', '', 18], ['DEL', '', 'Backspace', 'backspace', 23], ['=', '', 'Evaluate', 'evaluate', 24],
];

const SCIENTIFIC_KEYS = [
  ['sin('], ['cos('], ['tan('], ['asin('], ['acos('], ['atan('],
  ['sinh('], ['cosh('], ['tanh('], ['sqrt('], ['cbrt('], ['abs('],
  ['log('], ['ln('], ['exp('], ['floor('], ['ceil('], ['round('],
  ['^'], ['pi'], ['e'], ['mod', ' mod '],
];

function renderFramebar() {
  const bar = document.getElementById('calc-framebar');
  if (!bar || bar.dataset.ready) return;
  bar.dataset.ready = '1';
  bar.innerHTML = `
    <div class="fw-seg fw-seg--sm cp-seg" role="group" aria-label="Angle mode">
      <button type="button" class="fw-seg__opt" data-angle-mode="rad" data-tip="Trigonometry in radians">RAD</button>
      <button type="button" class="fw-seg__opt" data-angle-mode="deg" data-tip="Trigonometry in degrees">DEG</button>
    </div>
    <div class="fw-seg fw-seg--sm cp-seg" role="group" aria-label="Decimal separator">
      <button type="button" class="fw-seg__opt" data-decimal-separator="." title="Decimal point: 1.5 (1,000 groups thousands)">1.5</button>
      <button type="button" class="fw-seg__opt" data-decimal-separator="," title="Decimal comma: 1,5 (1.000 groups thousands)">1,5</button>
    </div>
    <span class="fw-spacer"></span>
    <button type="button" class="fw-iconbtn cp-wide-only" id="calc-keypad-toggle" aria-pressed="false" aria-controls="calc-pad" aria-label="Keypad" data-tip="Keypad">${icon('keyboard')}</button>
    <button type="button" class="fw-iconbtn cp-wide-only" id="calc-graph-toggle" aria-pressed="true" aria-controls="tab-graph" aria-label="Graph" data-tip="Graph">${icon('chart-line')}</button>
  `;
}

function syncLayout() {
  const root = paperRoot();
  if (!root) return;
  const split = document.getElementById('calc-split');
  root.classList.toggle('is-keypad-on', keypadOn);
  split?.classList.toggle('is-graph-off', !graphPaneOn);
  const keypadToggle = document.getElementById('calc-keypad-toggle');
  const graphToggle = document.getElementById('calc-graph-toggle');
  keypadToggle?.setAttribute('aria-pressed', String(keypadOn));
  graphToggle?.setAttribute('aria-pressed', String(graphPaneOn));
  if (graphPaneVisible()) renderGrapher();
}

function graphPaneVisible() {
  return wideMedia.matches ? graphPaneOn : location.hash === '#graph';
}

function setGraphPane(on) {
  graphPaneOn = on;
  saveJSON(GRAPH_PANE_KEY, on);
  if (!on && location.hash === '#graph') {
    // The graph tab is closed: show the calculator as the current sub-tool without adding a history entry.
    history.replaceState(null, '', '#calculate');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
  syncLayout();
}

function initSplit() {
  const split = document.getElementById('calc-split');
  const divider = document.getElementById('calc-divider');
  if (!split || !divider || divider.dataset.ready) return;
  divider.dataset.ready = '1';
  let ratio = Number(loadJSON(SPLIT_KEY, 0.5));
  if (!Number.isFinite(ratio)) ratio = 0.5;
  const clamp = (value) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, value));
  const apply = (value) => {
    ratio = clamp(value);
    split.style.setProperty('--cp-ratio', String(ratio));
    divider.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  };
  apply(ratio);
  let drag = null;
  let frame = 0;
  divider.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = split.getBoundingClientRect();
    drag = { left: rect.left, width: rect.width, x: event.clientX };
    divider.setPointerCapture(event.pointerId);
    divider.classList.add('is-dragging');
    split.classList.add('is-resizing');
    graphApi?.hold();
  });
  divider.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const next = (event.clientX - drag.left) / Math.max(1, drag.width);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => apply(next));
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    cancelAnimationFrame(frame);
    divider.classList.remove('is-dragging');
    split.classList.remove('is-resizing');
    saveJSON(SPLIT_KEY, ratio);
    graphApi?.release();
  };
  divider.addEventListener('pointerup', end);
  divider.addEventListener('pointercancel', end);
  divider.addEventListener('lostpointercapture', end);
  divider.addEventListener('dblclick', () => { apply(0.5); saveJSON(SPLIT_KEY, ratio); });
  divider.addEventListener('keydown', (event) => {
    const steps = { ArrowLeft: -0.02, ArrowRight: 0.02 };
    let next = null;
    if (event.key in steps) next = ratio + steps[event.key] * (event.shiftKey ? 5 : 1);
    else if (event.key === 'Home') next = SPLIT_MIN;
    else if (event.key === 'End') next = SPLIT_MAX;
    else if (event.key === 'Enter') next = 0.5;
    if (next == null) return;
    event.preventDefault();
    apply(next);
    saveJSON(SPLIT_KEY, ratio);
  });
}

function renderCalculator() {
  const container = document.getElementById('tab-calculate');
  if (!container || calculatorReady) return;
  calculatorReady = true;
  renderFramebar();
  const paper = paperRoot() || container;
  container.innerHTML = `
    <div class="cp-sheet" id="calc-sheet">
      <div class="cp-tape-head">
        <h2 class="cp-label" id="calc-history-label">History</h2>
        <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="calc-history-clear">Clear history</button>
      </div>
      <div class="calc-history-list cp-tape" id="calc-history" aria-labelledby="calc-history-label"></div>
      <div class="cp-entry">
        <label class="fw-sr" for="calc-query">Expression</label>
        <div class="cp-entry__line">
          <span class="cp-entry__prompt" aria-hidden="true">›</span>
          <textarea class="calc-query cp-entry__input" id="calc-query" rows="1" spellcheck="false" autocomplete="off" placeholder="sqrt(3^2 + 4^2)"></textarea>
          <button type="button" class="fw-btn fw-btn--primary cp-entry__eval" id="calc-evaluate" aria-keyshortcuts="Enter Control+Enter Meta+Enter" data-tip="Evaluate" data-tip-kbd="enter">Evaluate</button>
        </div>
        <div class="cp-entry__tools">
          <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="calc-to-graph" title="Plot this x expression in the graph">${icon('chart-line')} Plot in graph</button>
          <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="calc-clear" aria-label="Clear expression and result">${icon('eraser')} Clear</button>
          <span class="calc-status cp-status" id="calc-status" role="status" aria-live="polite">${spinnerHtml('Loading math engine')}Loading math engine...</span>
        </div>
        <div class="calc-result-list cp-results" id="calc-results" aria-live="polite" aria-atomic="true">
          <div class="calc-result-empty">Results appear here.</div>
        </div>
      </div>
    </div>
    <div class="cp-pad" id="calc-pad" aria-label="Keypad">
      <button type="button" class="calc-mobile-display" id="calc-mobile-display" aria-label="Edit the current expression">
        <span class="calc-mobile-expression" id="calc-mobile-expression">Enter an expression above</span>
        <span class="calc-mobile-result" id="calc-mobile-result"></span>
      </button>
      <div class="cp-pad__groups">
        <div class="calc-scientific cp-pad__group">
          <div class="cp-label cp-pad__title">Functions</div>
          <div class="calc-scientific-grid" id="calc-scientific-grid">
            ${SCIENTIFIC_KEYS.map(([label, insert = label]) => `<button type="button" class="calc-scientific-key" data-insert="${insert}" title="Insert ${insert.trim()}">${label.replace(/\($/, '')}</button>`).join('')}
          </div>
        </div>
        <div class="cp-pad__group cp-pad__group--keys">
          <div class="cp-label cp-pad__title">Keys</div>
          <div class="calc-keypad" id="calc-keypad">
            ${BASIC_KEYS.map(([label, insert, title, action, order]) => `<button type="button" class="calc-key${/[a-z]/i.test(label) ? ' is-accent' : ''}${label === '=' ? ' is-equals' : ''}${/^[÷×\-+]$/.test(label) ? ' is-op' : ''}" style="--o6:${order}"${action ? ` data-action="${action}"` : ` data-insert="${insert}"`}${title ? ` title="${title}" aria-label="${title}"` : ''}>${label}</button>`).join('')}
          </div>
        </div>
        <div class="cp-pad__group cp-pad__group--memory">
          <div class="cp-label cp-pad__title">Memory</div>
          <div class="calc-memory-row" id="calc-memory-controls" aria-label="Calculator memory">
            ${[
              ['MC', 'memory-clear', 'Clear memory'],
              ['MR', 'memory-recall', 'Recall memory'],
              ['M+', 'memory-add', 'Add result to memory'],
              ['M−', 'memory-subtract', 'Subtract result from memory'],
            ].map(([label, action, title]) => `<button type="button" class="calc-memory-key" data-action="${action}" title="${title}">${label}</button>`).join('')}
            <span class="calc-memory-status" id="calc-memory-status" role="status" aria-live="polite">Memory empty</span>
          </div>
        </div>
      </div>
    </div>
  `;

  const query = container.querySelector('#calc-query');
  const status = container.querySelector('#calc-status');
  const results = container.querySelector('#calc-results');
  const sheet = container.querySelector('#calc-sheet');
  const mobileExpression = container.querySelector('#calc-mobile-expression');
  const mobileResult = container.querySelector('#calc-mobile-result');
  let insertionStart = query.selectionStart;
  let insertionEnd = query.selectionEnd;
  let lastValue = null;
  let memoryValue = null;
  let evaluationSequence = 0;

  function setStatus(text) {
    status.textContent = text;
  }

  /** "Also: 4.97 in · 0.126 m" chips, the "2 h 30 min" reading and "3 read as ft" notes under a quantity. */
  function quantityExtrasHtml(quantity, notes) {
    const chips = quantity.alternatives.map(item => `<button type="button" class="fw-chip calc-unit-alt" data-convert-to="${escapeAttr(displayUnits(item.unit))}" aria-label="Convert to ${escapeAttr(displayUnits(item.unit))}">${escapeHTML(item.label)}</button>`).join('');
    const extras = [quantity.composite ? `= ${quantity.composite}` : '', ...notes].filter(Boolean);
    return `
      ${extras.length ? `<p class="calc-unit-note">${escapeHTML(extras.join(' · '))}</p>` : ''}
      ${chips ? `<div class="calc-unit-alts" role="group" aria-label="Same value in other units">${chips}</div>` : ''}
    `;
  }

  // Live preview: while typing, a valid expression shows its value quietly; an unfinished one never shows an error,
  // the last value just greys out until the expression is valid again or is evaluated.
  let previewTimer = 0;
  function schedulePreview() {
    clearTimeout(previewTimer);
    const text = query.value.trim();
    if (!text) return;
    // An evaluation (or any newer edit) bumps the sequence; a preview scheduled before it must not paint over it.
    const sequence = evaluationSequence;
    previewTimer = setTimeout(async () => {
      if (sequence !== evaluationSequence) return;
      let math;
      try { math = await getMath(); } catch { return; }
      if (sequence !== evaluationSequence || query.value.trim() !== text) return;
      if (!parser) parser = math.parser();
      const preview = results.querySelector('.calc-result-row--preview');
      try {
        const scope = new Map(parser.getAllAsMap());
        const { value, node } = evaluateWithUnits(math, text, {
          normalize: (input) => normalizeMathExpression(input, decimalSeparator),
          evaluateNode: (parsed) => {
            if (parsed.isAssignmentNode || parsed.isFunctionAssignmentNode) throw new Error('assignment');
            return parsed.compile().evaluate(scope);
          },
          scope: Object.fromEntries(scope),
        });
        if (!node || typeof value === 'function' || value == null) throw new Error('nothing to show');
        assertFiniteResult(math, value);
        const shown = value?.isUnit ? describeQuantity(math, value).text : formatResult(math, value);
        if (shown === text) throw new Error('same as input');
        results.innerHTML = `<div class="calc-result-row calc-result-row--preview"><div class="calc-result-value">= ${escapeHTML(shown)}</div></div>`;
        syncMobileDisplay(shown);
      } catch (error) {
        if (isDecimalEngineError(error)) resetMathEngine();
        preview?.classList.add('is-stale');
        if (preview) results.replaceChildren(preview);
      }
    }, 250);
  }

  function autoGrow() {
    query.style.height = 'auto';
    query.style.height = `${Math.min(query.scrollHeight + 2, 240)}px`;
  }

  function syncMobileDisplay(result = '') {
    mobileExpression.textContent = query.value.trim() || 'Enter an expression above';
    // A result only belongs next to the expression it was computed from.
    mobileResult.textContent = result ? `= ${result}` : '';
  }

  function invalidateDisplayedResult() {
    evaluationSequence += 1;
    const preview = results.querySelector('.calc-result-row--preview, .calc-result-row:first-child:not(.calc-result-row--error)');
    if (preview && query.value.trim()) {
      // The last value stays, greyed, while the next one is typed (no flash of "Results appear here").
      const kept = document.createElement('div');
      kept.className = 'calc-result-row calc-result-row--preview is-stale';
      kept.innerHTML = `<div class="calc-result-value">${preview.classList.contains('calc-result-row--preview') ? preview.querySelector('.calc-result-value').innerHTML : `= ${preview.querySelector('.calc-result-value').innerHTML}`}</div>`;
      results.replaceChildren(kept);
    } else {
      results.innerHTML = '<div class="calc-result-empty">Results appear here.</div>';
    }
    query.setAttribute('aria-invalid', 'false');
    query.removeAttribute('aria-describedby');
    syncMobileDisplay();
    autoGrow();
    if (!/Loading|unavailable/.test(status.textContent)) setStatus('Ready');
  }

  function insertAtCursor(value) {
    query.setRangeText(value, insertionStart, insertionEnd, 'end');
    const insertionPoint = insertionStart + value.length;
    query.setSelectionRange(insertionPoint, insertionPoint);
    insertionStart = insertionPoint;
    insertionEnd = insertionPoint;
    invalidateDisplayedResult();
  }

  function clearCalculator() {
    query.value = '';
    query.setSelectionRange(0, 0);
    insertionStart = 0;
    insertionEnd = 0;
    invalidateDisplayedResult();
    query.focus();
  }

  function renderMemory(math = null) {
    const empty = memoryValue == null;
    container.querySelector('[data-action="memory-clear"]').disabled = empty;
    container.querySelector('[data-action="memory-recall"]').disabled = empty;
    container.querySelector('#calc-memory-status').textContent = empty
      ? 'Memory empty'
      : `Memory: ${formatResult(math, memoryValue)}`;
  }

  function renderDecimalSeparator() {
    paper.querySelectorAll('[data-decimal-separator]').forEach((button) => {
      const selected = button.dataset.decimalSeparator === decimalSeparator;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function renderAngleMode() {
    paper.querySelectorAll('[data-angle-mode]').forEach((button) => {
      const selected = button.dataset.angleMode === angleMode;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function renderHistory() {
    const history = loadCalculatorHistory();
    const host = container.querySelector('#calc-history');
    // The paper reads top to bottom: oldest line first, the newest right above the current line.
    host.innerHTML = history.length ? history.map((item, index) => ({ item, index })).reverse().map(({ item, index }) => `
      <div class="calc-history-item">
        <button type="button" class="calc-history-use" data-history-index="${index}" aria-label="Use ${escapeAttr(item.expression)}">
          <span class="calc-history-expression">${escapeHTML(item.expression)}</span>
          <span class="calc-history-result">${escapeHTML(item.result)}</span>
        </button>
        <button type="button" class="fw-iconbtn fw-iconbtn--sm calc-history-delete" data-history-delete="${index}" aria-label="Delete ${escapeAttr(item.expression)} from history">${icon('trash-2')}</button>
      </div>
    `).join('') : '<div class="calc-history-empty">No calculations yet.</div>';
    container.querySelector('#calc-history-clear').disabled = history.length === 0;
  }

  function scrollToEntry() {
    if (!wideMedia.matches) return;
    sheet.scrollTop = sheet.scrollHeight;
  }

  async function evaluate() {
    const requestedExpression = query.value.trim();
    if (!requestedExpression) return;
    clearTimeout(previewTimer);
    const sequence = ++evaluationSequence;
    try {
      const math = await getMath();
      if (sequence !== evaluationSequence) return;
      if (!parser) parser = math.parser();
      const { value, node, notes } = evaluateWithUnits(math, requestedExpression, {
        normalize: (text) => normalizeMathExpression(text, decimalSeparator),
        evaluateNode: (parsed) => parsed.compile().evaluate(parser.getAllAsMap()),
        scope: Object.fromEntries(parser.getAllAsMap()),
      });
      assertFiniteResult(math, value);
      const quantity = value?.isUnit ? describeQuantity(math, value) : null;
      const formatted = quantity ? quantity.text : formatResult(math, value);
      const normalizedExpression = node.toString();
      const rows = [resultRow('Result', formatted, true)];
      if (quantity) rows.push(quantityExtrasHtml(quantity, notes));
      else if (notes.length) rows.push(`<p class="calc-unit-note">${escapeHTML(notes.join(' · '))}</p>`);
      if (!quantity && !/=/.test(requestedExpression)) {
        try {
          const simplifiedNode = math.simplify(normalizedExpression);
          const simplified = simplifiedNode.toString();
          const compact = (text) => text.replace(/\s+/g, '');
          // Only a genuinely different, readable form: not the same text re-spaced, not a 512-digit expansion.
          if (!simplifiedNode.isConstantNode && compact(simplified) !== compact(requestedExpression)
            && simplified !== formatted && !/\d{16,}/.test(simplified)) {
            rows.push(resultRow('Simplified', simplified));
          }
        } catch {}
        if (/\bx\b/.test(normalizedExpression)) {
          try { rows.push(resultRow('Derivative by x', math.derivative(normalizedExpression, 'x').toString())); } catch {}
        }
      }
      results.innerHTML = rows.join('');
      query.setAttribute('aria-invalid', 'false');
      syncMobileDisplay(formatted);
      setStatus('Local calculation');
      parser.set('ans', value);
      lastValue = value;
      const history = loadCalculatorHistory().filter((item) => item.expression !== requestedExpression);
      history.unshift({ expression: requestedExpression, result: formatted });
      saveJSON(HISTORY_KEY, history.slice(0, 18));
      renderHistory();
      scrollToEntry();
    } catch (error) {
      if (isDecimalEngineError(error)) resetMathEngine();
      if (sequence !== evaluationSequence) return;
      results.innerHTML = resultRow('Could not calculate', friendlyCalculationError(error), false, 'error');
      query.setAttribute('aria-invalid', 'true');
      query.setAttribute('aria-describedby', 'calc-results');
      syncMobileDisplay('Error');
      setStatus('Check expression');
    }
  }

  container.querySelector('#calc-evaluate').addEventListener('click', evaluate);
  container.querySelector('#calc-clear').addEventListener('click', clearCalculator);
  container.querySelector('#calc-to-graph').addEventListener('click', () => {
    const expression = query.value.trim() || 'sin(x)';
    const graphs = loadGraphs();
    graphs[0].expression = expression;
    saveJSON(GRAPH_KEY, graphs);
    if (wideMedia.matches && !graphPaneOn) setGraphPane(true);
    // An already open grapher (side by side) picks the new first function up right away.
    graphApi?.reload();
    location.hash = 'graph';
  });
  const handleKeypadClick = (event) => {
    const button = event.target.closest('[data-insert], [data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'evaluate') void evaluate();
    else if (action === 'backspace') {
      if (insertionStart !== insertionEnd) {
        query.setRangeText('', insertionStart, insertionEnd, 'end');
      } else if (insertionStart > 0) {
        query.setRangeText('', insertionStart - 1, insertionStart, 'end');
        insertionStart -= 1;
      }
      insertionEnd = insertionStart;
      query.setSelectionRange(insertionStart, insertionEnd);
      invalidateDisplayedResult();
    } else if (action === 'toggle-sign') {
      const start = insertionStart === insertionEnd ? 0 : insertionStart;
      const end = insertionStart === insertionEnd ? query.value.length : insertionEnd;
      const selected = query.value.slice(start, end);
      const replacement = /^-\((.*)\)$/.test(selected) ? selected.slice(2, -1) : `-(${selected || 0})`;
      query.setRangeText(replacement, start, end, 'end');
      insertionStart = start + replacement.length;
      insertionEnd = insertionStart;
      query.setSelectionRange(insertionStart, insertionEnd);
      invalidateDisplayedResult();
    } else if (button.dataset.insert != null) insertAtCursor(button.dataset.insert);
    query.blur();
  };
  [container.querySelector('#calc-keypad'), container.querySelector('#calc-scientific-grid')].forEach((keypad) => {
    keypad.addEventListener('pointerdown', (event) => event.preventDefault());
    keypad.addEventListener('click', handleKeypadClick);
  });
  paper.querySelector('[aria-label="Decimal separator"]').addEventListener('click', (event) => {
    const separator = event.target.closest('[data-decimal-separator]')?.dataset.decimalSeparator;
    if (!separator) return;
    decimalSeparator = separator === ',' ? ',' : '.';
    saveJSON(DECIMAL_KEY, decimalSeparator);
    renderDecimalSeparator();
    invalidateDisplayedResult();
    setStatus(decimalSeparator === ',' ? 'Decimal comma: 1,5 (1.000 = one thousand)' : 'Decimal point: 1.5');
    graphApi?.replot();
  });
  paper.querySelector('[aria-label="Angle mode"]').addEventListener('click', (event) => {
    const mode = event.target.closest('[data-angle-mode]')?.dataset.angleMode;
    if (!mode) return;
    angleMode = mode;
    saveJSON(ANGLE_KEY, angleMode);
    renderAngleMode();
    invalidateDisplayedResult();
    setStatus(angleMode === 'deg' ? 'Angle mode: degrees' : 'Angle mode: radians');
  });
  container.querySelector('#calc-memory-controls').addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    const math = await getMath();
    try {
      if (action === 'memory-clear') memoryValue = null;
      else if (action === 'memory-recall' && memoryValue != null) insertAtCursor(resultToExpressionText(formatResult(math, memoryValue), decimalSeparator));
      else if (action === 'memory-add' && lastValue != null) memoryValue = memoryValue == null ? lastValue : math.add(memoryValue, lastValue);
      else if (action === 'memory-subtract' && lastValue != null) memoryValue = memoryValue == null ? math.multiply(lastValue, -1) : math.subtract(memoryValue, lastValue);
      if (memoryValue != null) assertFiniteResult(math, memoryValue);
      renderMemory(math);
    } catch {
      setStatus('Memory values are incompatible');
    }
  });
  container.querySelector('#calc-memory-controls').addEventListener('pointerdown', (event) => {
    // Like the keypad: keep the caret in the expression and the soft keyboard closed.
    if (event.target.closest('[data-action]')) event.preventDefault();
  });
  container.querySelector('#calc-history').addEventListener('click', (event) => {
    const deleteButton = event.target.closest('[data-history-delete]');
    if (deleteButton) {
      const history = loadCalculatorHistory();
      history.splice(Number(deleteButton.dataset.historyDelete), 1);
      saveJSON(HISTORY_KEY, history);
      renderHistory();
      return;
    }
    const item = event.target.closest('[data-history-index]');
    if (!item) return;
    query.value = loadCalculatorHistory()[Number(item.dataset.historyIndex)]?.expression || '';
    query.setSelectionRange(query.value.length, query.value.length);
    insertionStart = query.value.length;
    insertionEnd = insertionStart;
    query.focus();
    invalidateDisplayedResult();
    // Show the picked entry's result instead of leaving the previous one on screen.
    void evaluate();
  });
  container.querySelector('#calc-history-clear').addEventListener('click', () => {
    saveJSON(HISTORY_KEY, []);
    renderHistory();
  });
  results.addEventListener('click', (event) => {
    const copyButton = event.target.closest('[data-copy-result]');
    if (copyButton) copyToClipboard(copyButton.dataset.copyResult);
  });
  container.querySelector('#calc-mobile-display').addEventListener('click', () => {
    query.scrollIntoView({ behavior: 'smooth', block: 'center' });
    query.focus({ preventScroll: true });
  });
  const rememberSelection = () => {
    insertionStart = query.selectionStart;
    insertionEnd = query.selectionEnd;
  };
  query.addEventListener('input', () => {
    rememberSelection();
    invalidateDisplayedResult();
    schedulePreview();
  });
  results.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-convert-to]');
    if (!chip) return;
    query.value = `${splitConversion(query.value.trim()).source.trim()} to ${chip.dataset.convertTo}`;
    rememberSelection();
    void evaluate();
  });
  query.addEventListener('keyup', rememberSelection);
  query.addEventListener('pointerup', rememberSelection);
  query.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void evaluate();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      clearCalculator();
    }
  });

  document.getElementById('calc-keypad-toggle')?.addEventListener('click', () => {
    keypadOn = !keypadOn;
    saveJSON(KEYPAD_KEY, keypadOn);
    syncLayout();
  });
  document.getElementById('calc-graph-toggle')?.addEventListener('click', () => setGraphPane(!graphPaneOn));

  renderHistory();
  renderMemory();
  renderDecimalSeparator();
  renderAngleMode();
  syncMobileDisplay();
  requestAnimationFrame(scrollToEntry);
  getMath().then((math) => {
    parser ||= math.parser();
    setStatus('Ready');
  }).catch(() => {
    setStatus('Math engine unavailable');
  });
}

function loadGraphs() {
  const stored = loadJSON(GRAPH_KEY, null);
  if (Array.isArray(stored)) {
    const graphs = stored
      .filter((graph) => graph && typeof graph === 'object' && typeof graph.expression === 'string')
      .map((graph, index) => ({
        expression: graph.expression,
        color: GRAPH_COLORS.includes(graph.color) ? graph.color : GRAPH_COLORS[index % GRAPH_COLORS.length],
        visible: graph.visible !== false,
      }));
    if (graphs.length) return graphs;
  }
  return [
    { expression: 'sin(x)', color: GRAPH_COLORS[0], visible: true },
    { expression: '0.1 * x^2 - 2', color: GRAPH_COLORS[1], visible: true },
  ];
}

function evaluateGraphValue(compiled, x) {
  try {
    const result = compiled.evaluate({ x });
    const value = typeof result === 'number' ? result : Number(result);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function fitGraphBoundingBox(compiledGraphs, xMin = -10, xMax = 10) {
  const values = [];
  for (let sample = 0; sample <= 240; sample++) {
    const x = xMin + ((xMax - xMin) * sample) / 240;
    compiledGraphs.forEach(({ compiled }) => {
      const value = evaluateGraphValue(compiled, x);
      if (value != null && Math.abs(value) <= 1e9) values.push(value);
    });
  }
  if (!values.length) return [xMin, DEFAULT_GRAPH_BOUNDS[1], xMax, DEFAULT_GRAPH_BOUNDS[3]];
  values.sort((a, b) => a - b);
  const lower = values[Math.floor(values.length * 0.02)];
  const upper = values[Math.min(values.length - 1, Math.ceil(values.length * 0.98))];
  const span = Math.max(upper - lower, Math.abs(upper) * 0.1, 1);
  const pad = span * 0.12;
  return [xMin, upper + pad, xMax, lower - pad];
}

/** Axis/grid/label colours from the theme tokens, so tick labels stay readable in dark mode. */
function boardColors() {
  const styles = getComputedStyle(document.documentElement);
  const token = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  return {
    axis: token('--chart-axis', '#8a8a8a'),
    grid: token('--chart-grid', '#e5e5e5'),
    label: token('--chart-label', '#525252'),
  };
}

/**
 * Stable, undistorted board resizing (G1). See the comment at its use in renderGrapher.
 * hold()/release() bracket a divider drag; other size changes (window, panels) are detected by a ResizeObserver.
 */
function createGraphResizer(wrap, boardEl, getBoard, quietly, onViewport) {
  const SETTLE_MS = 120;
  let frozen = null;
  let held = false;
  let timer = 0;
  let frame = 0;
  const wrapSize = () => ({ w: wrap.clientWidth, h: wrap.clientHeight });
  let last = wrapSize();

  function freeze(anchor) {
    const current = getBoard();
    if (frozen || !current) return;
    const { w, h } = wrapSize();
    const cw = current.canvasWidth;
    const ch = current.canvasHeight;
    if (!w || !h || cw < 2 || ch < 2) return;
    const [left, top, right, bottom] = current.getBoundingBox();
    const ux = (right - left) / cw;
    const uy = (top - bottom) / ch;
    const cap = (value) => Math.min(4096, Math.ceil(value));
    let W;
    let H;
    let ox;
    let oy;
    if (anchor === 'right') {
      // Divider drag: the pane's right edge stays put, its width can grow up to the split's maximum.
      const split = document.getElementById('calc-split');
      const maxPane = split ? (split.clientWidth - 9) * (1 - SPLIT_MIN) : w * 2;
      W = cap(Math.max(cw, w, maxPane) + 2);
      H = cap(Math.max(ch, h));
      ox = W - w;
      oy = 0;
    } else {
      // Window or panel resize: centred buffer as large as the screen allows.
      const screenW = window.screen?.availWidth || w * 2;
      const screenH = window.screen?.availHeight || h * 2;
      W = cap(Math.max(cw, w, screenW));
      H = cap(Math.max(ch, h, screenH));
      ox = W / 2 - w / 2;
      oy = H / 2 - h / 2;
    }
    const nextLeft = left - ox * ux;
    const nextTop = top + oy * uy;
    frozen = { anchor };
    quietly(() => {
      current.resizeContainer(W, H, false, true);
      current.setBoundingBox([nextLeft, nextTop, nextLeft + W * ux, nextTop - H * uy], false);
      current.fullUpdate();
    });
    Object.assign(boardEl.style, anchor === 'right'
      ? { position: 'absolute', top: '0px', right: '0px', left: 'auto', transform: '' }
      : { position: 'absolute', top: '50%', left: '50%', right: 'auto', transform: 'translate(-50%, -50%)' });
    boardEl.classList.add('is-buffered');
  }

  function settle() {
    const current = getBoard();
    const { w, h } = wrapSize();
    last = { w, h };
    if (!current || !w || !h) {
      frozen = null;
      return;
    }
    const [left, top, right, bottom] = current.getBoundingBox();
    const ux = (right - left) / Math.max(1, current.canvasWidth);
    const uy = (top - bottom) / Math.max(1, current.canvasHeight);
    let vx = 0;
    let vy = 0;
    if (frozen) {
      const wrapRect = wrap.getBoundingClientRect();
      const boardRect = boardEl.getBoundingClientRect();
      vx = wrapRect.left - boardRect.left;
      vy = wrapRect.top - boardRect.top;
      boardEl.style.position = '';
      boardEl.style.top = '';
      boardEl.style.left = '';
      boardEl.style.right = '';
      boardEl.style.transform = '';
      boardEl.classList.remove('is-buffered');
      frozen = null;
    }
    const scaleKnown = current.canvasWidth >= 2 && current.canvasHeight >= 2 && Number.isFinite(ux) && Number.isFinite(uy);
    quietly(() => {
      if (scaleKnown) {
        const nextLeft = left + vx * ux;
        const nextTop = top - vy * uy;
        current.resizeContainer(w, h, false, true);
        current.setBoundingBox([nextLeft, nextTop, nextLeft + w * ux, nextTop - h * uy], false);
      } else {
        current.resizeContainer(w, h);
      }
      current.fullUpdate();
    });
    onViewport();
  }

  function settleSoon() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!held) settle();
    });
  }

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const { w, h } = wrapSize();
    if (!frozen && w === last.w && h === last.h) return;
    if (!held) freeze('center');
    clearTimeout(timer);
    if (!held) timer = setTimeout(settleSoon, SETTLE_MS);
  }) : null;
  observer?.observe(wrap);

  return {
    get frozen() { return Boolean(frozen); },
    hold() { held = true; clearTimeout(timer); freeze('right'); },
    release() {
      held = false;
      const { w, h } = wrapSize();
      if (frozen || w !== last.w || h !== last.h) settleSoon();
    },
  };
}

function renderGrapher() {
  const container = document.getElementById('tab-graph');
  if (!container || graphReady) return;
  graphReady = true;
  container.innerHTML = `
    <div class="cp-fns graph-sidebar">
      <div class="graph-functions" id="graph-functions"></div>
      <div class="graph-action-row cp-fns__actions">
        <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="graph-add" title="Add function" aria-label="Add function">${icon('plus')} Add function</button>
        <button type="button" class="fw-btn fw-btn--subtle fw-btn--sm" id="graph-plot">${icon('chart-line')} Plot</button>
        <p class="graph-status" id="graph-status" aria-live="polite"></p>
      </div>
    </div>
    <div class="graph-board-wrap">
      <p class="sr-only" id="graph-instructions">Use arrow keys to pan, plus or minus to zoom, Home to reset, and F to fit.</p>
      <p class="sr-only" id="graph-summary" aria-live="polite"></p>
      <div class="graph-loading" id="graph-loading">${spinnerHtml('Loading graph engine')}<span>Loading graph engine...</span></div>
      <div class="graph-board jxgbox" id="graph-board" tabindex="0" aria-label="Interactive function plot" aria-describedby="graph-instructions graph-summary"></div>
      <div class="fw-zoom cp-zoom" role="toolbar" aria-label="Graph view">
        <button type="button" class="fw-iconbtn" id="graph-zoom-out" aria-label="Zoom out" data-tip="Zoom out" data-tip-kbd="-">${icon('minus')}</button>
        <button type="button" class="fw-iconbtn" id="graph-zoom-in" aria-label="Zoom in" data-tip="Zoom in" data-tip-kbd="+">${icon('plus')}</button>
        <span class="fw-divider-v" aria-hidden="true"></span>
        <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm cp-zoom__fit" id="graph-fit" aria-label="Fit graph" data-tip="Fit graph" data-tip-kbd="f">Fit</button>
        <button type="button" class="fw-iconbtn" id="graph-reset" aria-label="Reset view" data-tip="Reset view" data-tip-kbd="home">${icon('refresh-cw')}</button>
      </div>
    </div>
  `;

  const functions = container.querySelector('#graph-functions');

  function renderRows() {
    const graphs = loadGraphs();
    functions.innerHTML = graphs.map((graph, index) => `
      <div class="graph-function${graph.visible ? '' : ' is-hidden'}" data-graph-index="${index}">
        <button type="button" class="graph-function-color" data-toggle-visible style="--swatch:${graph.color}" aria-pressed="${graph.visible}" aria-label="Show function ${index + 1}" data-tip="${graph.visible ? 'Hide' : 'Show'}"></button>
        <div class="graph-function-input">
          <input type="text" class="fw-input fw-input--mono" value="${escapeAttr(graph.expression)}" aria-label="Function ${index + 1}" spellcheck="false" autocomplete="off" placeholder="e.g. x^2 - 1">
          <p class="graph-function-error" data-graph-error hidden></p>
        </div>
        <button type="button" class="fw-iconbtn fw-iconbtn--sm" data-remove title="Remove function" aria-label="Remove function">${icon('trash-2')}</button>
      </div>
    `).join('');
  }

  let fitBounds = DEFAULT_GRAPH_BOUNDS;
  // The view follows new curves (auto-fit) only until the user pans or zooms; after that edits keep the view
  // until Fit is pressed again.
  let viewTouched = false;
  let quietView = 0;
  let curves = [];
  let lastPlotted = [];
  const boardEl = container.querySelector('#graph-board');
  const boardWrap = container.querySelector('.graph-board-wrap');
  const summaryEl = container.querySelector('#graph-summary');

  function quietly(fn) {
    quietView += 1;
    try { return fn(); } finally { quietView -= 1; }
  }

  function formatBound(value) {
    // Always a decimal point (G5), never the browser locale.
    return Number(value).toLocaleString('en-US', { maximumFractionDigits: 2, useGrouping: false });
  }

  function syncBoardViewport() {
    if (!board) return;
    const bounds = board.getBoundingBox();
    boardEl.dataset.boundingBox = bounds.join(',');
    summaryEl.textContent = `X ${formatBound(bounds[0])} to ${formatBound(bounds[2])}, Y ${formatBound(bounds[3])} to ${formatBound(bounds[1])}`;
  }

  function restoreBoardA11y() {
    boardEl.tabIndex = 0;
    boardEl.setAttribute('aria-label', 'Interactive function plot');
    boardEl.setAttribute('aria-describedby', 'graph-instructions graph-summary');
    boardEl.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight + - Home F');
  }

  function setGraphBounds(bounds, { user = true } = {}) {
    if (!board || !Array.isArray(bounds) || bounds.length !== 4) return;
    quietly(() => {
      board.setBoundingBox(bounds, false);
      board.fullUpdate();
    });
    if (user) viewTouched = true;
    syncBoardViewport();
  }

  function zoomGraph(factor) {
    if (!board) return;
    const [left, top, right, bottom] = board.getBoundingBox();
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    const width = (right - left) * factor;
    const height = (top - bottom) * factor;
    setGraphBounds([
      centerX - width / 2,
      centerY + height / 2,
      centerX + width / 2,
      centerY - height / 2,
    ]);
  }

  function panGraph(dxRatio, dyRatio) {
    if (!board) return;
    const [left, top, right, bottom] = board.getBoundingBox();
    const dx = (right - left) * dxRatio;
    const dy = (top - bottom) * dyRatio;
    setGraphBounds([left + dx, top + dy, right + dx, bottom + dy]);
  }

  function resetGraphView() {
    setGraphBounds(DEFAULT_GRAPH_BOUNDS);
  }

  function fitGraphView() {
    setGraphBounds(fitBounds, { user: false });
    viewTouched = false;
  }

  function createBoard(JXG, bounds) {
    if (board) JXG.JSXGraph.freeBoard(board);
    curves = [];
    const colors = boardColors();
    const axis = {
      strokeColor: colors.axis,
      highlight: false,
      ticks: { strokeColor: colors.grid, strokeOpacity: 1, label: { strokeColor: colors.label, fontSize: 11, highlight: false } },
    };
    quietly(() => {
      board = JXG.JSXGraph.initBoard('graph-board', {
        boundingbox: bounds,
        axis: true,
        defaultAxes: { x: axis, y: axis },
        keepAspectRatio: false,
        // Resizes are handled by createGraphResizer (no per-frame render, no stretching, G1); JSXGraph's own
        // ResizeObserver would re-render on every frame of a divider drag.
        resize: { enabled: false },
        showCopyright: false,
        showNavigation: false,
        pan: { enabled: true, needShift: false, needTwoFingers: false },
        zoom: { enabled: true, wheel: true, needShift: false, pinch: true, factorX: 1.2, factorY: 1.2 },
      });
    });
    restoreBoardA11y();
    let known = board.getBoundingBox().join(',');
    board.on('boundingbox', () => {
      // Pan, wheel and pinch by the user; programmatic changes run quietly. A click that does not move the
      // view does not count.
      const now = board.getBoundingBox().join(',');
      if (!quietView && now !== known) viewTouched = true;
      known = now;
      // The oversized buffer of a resize in progress is not the visible view.
      if (!resize?.frozen) syncBoardViewport();
    });
  }

  function drawCurves(compiledGraphs) {
    quietly(() => {
      board.suspendUpdate();
      curves.forEach((curve) => board.removeObject(curve));
      curves = compiledGraphs.map(({ compiled, graph }) => board.create('functiongraph', [(x) => evaluateGraphValue(compiled, x) ?? NaN], {
        strokeColor: graph.color,
        strokeWidth: 2,
        highlight: false,
      }));
      board.unsuspendUpdate();
    });
  }

  async function plot() {
    clearTimeout(graphPlotTimer);
    graphPlotTimer = null;
    const [math, JXG] = await Promise.all([getGraphMath(), getJsxGraph()]);
    const graphs = loadGraphs();
    const rows = [...functions.querySelectorAll('[data-graph-index]')];
    const status = container.querySelector('#graph-status');
    const compiledGraphs = [];
    let failed = 0;
    rows.forEach((row) => {
      row.querySelector('[data-graph-error]').hidden = true;
      row.querySelector('[data-graph-error]').textContent = '';
    });
    graphs.forEach((graph, index) => {
      if (!graph.visible || !graph.expression.trim()) return;
      try {
        const compiled = math.compile(normalizeGraphExpression(graph.expression, decimalSeparator));
        // 81 samples across the default range: functions defined only on part of it (ln, sqrt(x - 5)) still count.
        const samples = Array.from({ length: 81 }, (_, index) => -10 + index / 4);
        if (!samples.some((x) => evaluateGraphValue(compiled, x) != null)) {
          let reason = null;
          try { compiled.evaluate({ x: 1 }); } catch (error) { reason = error; }
          throw new Error(reason && !/complex|not finite/i.test(String(reason.message))
            ? friendlyCalculationError(reason)
            : 'No real values for x between -10 and 10.');
        }
        compiledGraphs.push({ compiled, graph });
      } catch (error) {
        const errorEl = rows[index]?.querySelector('[data-graph-error]');
        if (errorEl) {
          errorEl.textContent = error.message || 'Could not plot this expression.';
          errorEl.hidden = false;
        }
        failed += 1;
      }
    });
    fitBounds = fitGraphBoundingBox(compiledGraphs);
    lastPlotted = compiledGraphs;
    if (!board) {
      createBoard(JXG, fitBounds);
      viewTouched = false;
    } else if (!viewTouched) {
      setGraphBounds(fitBounds, { user: false });
    }
    drawCurves(compiledGraphs);
    syncBoardViewport();
    const plotted = compiledGraphs.length;
    status.textContent = failed ? `${plotted} plotted · ${failed} need attention` : `${plotted} function${plotted === 1 ? '' : 's'} plotted`;
    status.classList.toggle('has-errors', failed > 0);
    container.querySelector('#graph-loading').hidden = true;
  }

  function schedulePlot() {
    const status = container.querySelector('#graph-status');
    status.textContent = 'Updating graph…';
    status.classList.remove('has-errors');
    clearTimeout(graphPlotTimer);
    graphPlotTimer = setTimeout(() => void plot(), 350);
  }

  functions.addEventListener('input', (event) => {
    const row = event.target.closest('[data-graph-index]');
    if (!row) return;
    const graphs = loadGraphs();
    graphs[Number(row.dataset.graphIndex)].expression = event.target.value;
    saveJSON(GRAPH_KEY, graphs);
    const error = row.querySelector('[data-graph-error]');
    error.hidden = true;
    error.textContent = '';
    schedulePlot();
  });
  functions.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.target.matches('input')) return;
    event.preventDefault();
    void plot();
  });
  functions.addEventListener('click', (event) => {
    const row = event.target.closest('[data-graph-index]');
    if (!row) return;
    const index = Number(row.dataset.graphIndex);
    if (event.target.closest('[data-toggle-visible]')) {
      const graphs = loadGraphs();
      graphs[index].visible = !graphs[index].visible;
      saveJSON(GRAPH_KEY, graphs);
      renderRows();
      functions.querySelector(`[data-graph-index="${index}"] [data-toggle-visible]`)?.focus();
      void plot();
      return;
    }
    if (!event.target.closest('[data-remove]')) return;
    const graphs = loadGraphs();
    graphs.splice(index, 1);
    saveJSON(GRAPH_KEY, graphs.length ? graphs : [{ expression: 'sin(x)', color: GRAPH_COLORS[0], visible: true }]);
    renderRows();
    plot();
  });
  container.querySelector('#graph-add').addEventListener('click', () => {
    const graphs = loadGraphs();
    graphs.push({ expression: '', color: GRAPH_COLORS[graphs.length % GRAPH_COLORS.length], visible: true });
    saveJSON(GRAPH_KEY, graphs);
    renderRows();
    functions.querySelector('.graph-function:last-child input')?.focus();
  });
  container.querySelector('#graph-plot').addEventListener('click', () => void plot());
  container.querySelector('#graph-fit').addEventListener('click', fitGraphView);
  container.querySelector('#graph-reset').addEventListener('click', resetGraphView);
  container.querySelector('#graph-zoom-in').addEventListener('click', () => zoomGraph(0.8));
  container.querySelector('#graph-zoom-out').addEventListener('click', () => zoomGraph(1.25));
  boardEl.addEventListener('keydown', (event) => {
    if (!board) return;
    const key = event.key;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '+', '=', '-', 'Home', '0', 'f', 'F'].includes(key)) {
      event.preventDefault();
    }
    if (key === 'ArrowUp') panGraph(0, 0.12);
    else if (key === 'ArrowDown') panGraph(0, -0.12);
    else if (key === 'ArrowLeft') panGraph(-0.12, 0);
    else if (key === 'ArrowRight') panGraph(0.12, 0);
    else if (key === '+' || key === '=') zoomGraph(0.8);
    else if (key === '-') zoomGraph(1.25);
    else if (key === 'Home' || key === '0') resetGraphView();
    else if (key === 'f' || key === 'F') fitGraphView();
  });

  // G1: while the divider, a panel or the window changes the board size, nothing re-renders per frame and nothing
  // is stretched. When a resize starts, the board is rendered ONCE into an oversized buffer at the same scale and
  // positioned so the visible part does not move (divider drag: anchored to the pane's fixed right edge; window
  // resize: centred). Widening the pane then reveals real graph content. When the size has settled
  // (rAF + 120 ms, or on release) the board renders once at the new size, keeping scale and position.
  const resize = createGraphResizer(boardWrap, boardEl, () => board, quietly, syncBoardViewport);

  // Theme switch: rebuild the board with the new axis colours, keeping the current view and curves.
  document.addEventListener('oo-theme-change', () => {
    if (!board || !window.JXG) return;
    const bounds = board.getBoundingBox();
    const touched = viewTouched;
    createBoard(window.JXG, bounds);
    viewTouched = touched;
    drawCurves(lastPlotted);
    syncBoardViewport();
  });

  graphApi = {
    hold: () => resize.hold(),
    release: () => resize.release(),
    reload: () => { renderRows(); void plot(); },
    replot: () => void plot(),
  };

  renderRows();
  // The math engine first (the calculator needs it right away), then the graph engine.
  requestAnimationFrame(() => getGraphMath().then(() => plot()).catch((error) => {
    const loading = container.querySelector('#graph-loading');
    loading.textContent = error.message || 'Graph engine unavailable';
  }));
}

function activateCurrentTab() {
  if (location.hash === '#graph') {
    if (wideMedia.matches && !graphPaneOn) {
      graphPaneOn = true;
      saveJSON(GRAPH_PANE_KEY, true);
    }
  }
  syncLayout();
}

export function init() {
  renderFramebar();
  renderCalculator();
  initSplit();
  activateCurrentTab();
  window.addEventListener('hashchange', activateCurrentTab);
  wideMedia.addEventListener?.('change', syncLayout);
}
