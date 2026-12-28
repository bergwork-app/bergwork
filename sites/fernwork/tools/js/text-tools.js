/**
 * Fernwork — Text Tools
 * JSON, Diff, Regex, Word Count, Case Converter, ASCII Art — all functional.
 */

import { debounce, downloadBlob, loadImage, readFileAsText } from '../../assets/utils.js';
import { showToast } from '../../assets/toast.js';
import { btn, copyFrom, dropHighlight, enhanceTool, enterRuns, iconBtn, moreOptions, revealResult } from './quick-ui.js';
import { copyText, registerShortcuts } from '../../assets/kit/shell.js';
import {
  analyzeText, collapseUnchangedRows, convertTextCase, diffTextLines,
  cleanTextWhitespace, deduplicateTextLines, executeRegex, findAndReplace,
  formatLosslessJson, numberTextLines, parseLosslessJson, sortTextLines,
} from './text-tools-core.js';

const TEXT_STATE_PREFIX = 'fernwork-text-tools-v1:';

function setControlValue(control, value) {
  if (control.type === 'checkbox') control.checked = Boolean(value);
  else control.value = value ?? '';
}

function setupLocalState(key, controls, onRestore) {
  let restored = false;
  try {
    const saved = JSON.parse(localStorage.getItem(TEXT_STATE_PREFIX + key) || 'null');
    if (saved) {
      controls.forEach(control => {
        if (Object.hasOwn(saved, control.id)) setControlValue(control, saved[control.id]);
      });
      restored = true;
    }
  } catch (_) {}

  let cleared = false;
  const persist = debounce(() => {
    if (cleared) return;
    const state = {};
    controls.forEach(control => { state[control.id] = control.type === 'checkbox' ? control.checked : control.value; });
    try {
      const serialized = JSON.stringify(state);
      if (serialized.length <= 2_000_000) localStorage.setItem(TEXT_STATE_PREFIX + key, serialized);
    } catch (_) {}
  }, 150);
  const save = () => {
    cleared = false;
    persist();
  };
  controls.forEach(control => {
    control.addEventListener('input', save);
    control.addEventListener('change', save);
  });
  if (restored && onRestore) onRestore();
  return {
    save,
    clear() {
      cleared = true;
      localStorage.removeItem(TEXT_STATE_PREFIX + key);
    },
  };
}

function assignText(control, value) {
  control.value = value;
  control.dispatchEvent(new Event('input', { bubbles: true }));
}

function setupTextFile(fileInput, target, onLoad) {
  let loadId = 0;
  target.addEventListener('input', () => { loadId++; });
  async function load(file) {
    if (!file) return;
    const thisLoad = ++loadId;
    try {
      const text = await readFileAsText(file);
      if (thisLoad !== loadId) return;
      assignText(target, text);
      if (onLoad) onLoad();
    } catch (error) {
      if (thisLoad === loadId) showToast(`Could not load file: ${error.message}`, 'error');
    }
  }
  fileInput.addEventListener('change', async () => {
    await load(fileInput.files?.[0]);
    fileInput.value = '';
  });
  target.addEventListener('dragover', event => { event.preventDefault(); dropHighlight(target, true); });
  target.addEventListener('dragleave', () => { dropHighlight(target, false); });
  target.addEventListener('drop', event => {
    event.preventDefault();
    dropHighlight(target, false);
    load(event.dataTransfer?.files?.[0]);
  });
}

const COUNT_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
function formatCount(value) {
  return COUNT_FORMAT.format(value);
}

function downloadText(text, filename, type = 'text/plain') {
  downloadBlob(new Blob([text], { type: `${type};charset=utf-8` }), filename);
}

function setupKeyboardActions(container, run, save) {
  container.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key === 'Enter' && run) {
      event.preventDefault();
      run();
    } else if (event.key.toLowerCase() === 's' && save) {
      event.preventDefault();
      save();
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
// JSON FORMATTER
// ═══════════════════════════════════════════════════════════════════

function initJsonTab() {
  const c = document.getElementById('tab-json');
  c.innerHTML = `
    <div class="qt">
      <div class="qt-bar">
        ${btn({ id: 'json-format', label: 'Format (Pretty)', cls: 'fw-btn--primary', tip: 'Format', kbd: 'mod+enter' })}
        ${btn({ id: 'json-minify', label: 'Minify' })}
        ${btn({ id: 'json-validate', label: 'Validate' })}
        <span class="qt-bar__sep" aria-hidden="true"></span>
        <span class="qt-inline"><label for="json-indent">Indent</label>
          <select id="json-indent" class="fw-select qt-select">
            <option value="2">2 spaces</option>
            <option value="4">4 spaces</option>
            <option value="tab">Tab</option>
          </select></span>
        <label class="fw-toggle"><input type="checkbox" id="json-sort"> Sort keys</label>
      </div>
      <div class="qt-grid2">
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="json-input">Input</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'json-load', icon: 'folder-open', label: 'Load file' })}
              ${iconBtn({ id: 'json-clear', icon: 'eraser', label: 'Clear' })}
            </span>
          </div>
          <textarea id="json-input" rows="18" class="qt-field code-area" spellcheck="false" placeholder='{"key": "value"}'></textarea>
        </section>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="json-output">Output</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'json-swap', icon: 'arrow-left', label: 'Output to input', tip: 'Use output as input' })}
              ${iconBtn({ id: 'json-download', icon: 'download', label: 'Download', tip: 'Download formatted.json', kbd: 'mod+s' })}
              ${btn({ id: 'json-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm' })}
            </span>
          </div>
          <!-- The error shows where the result would be: above the input it moved the input on every fix. -->
          <div id="json-error" class="hidden qt-error qt-pane__error" role="alert"></div>
          <textarea id="json-output" rows="18" class="qt-field code-area" spellcheck="false" readonly></textarea>
        </section>
      </div>
      <input type="file" id="json-file" accept=".json,application/json,text/plain" class="hidden">
    </div>
  `;
  enhanceTool(c);

  const input = c.querySelector('#json-input');
  const output = c.querySelector('#json-output');
  const errDiv = c.querySelector('#json-error');
  let state;

  function options(minify = false) {
    const indent = minify ? 0 : (c.querySelector('#json-indent').value === 'tab' ? '\t' : Number(c.querySelector('#json-indent').value));
    return { indent, sortKeys: c.querySelector('#json-sort').checked };
  }

  // The last action that produced the output: Indent / Sort keys re-run it instead of emptying the result.
  let lastRun = null;
  function render(minify, { reveal = true } = {}) {
    try {
      output.value = formatLosslessJson(input.value, options(minify));
      lastRun = minify ? 'minify' : 'format';
      errDiv.classList.add('hidden');
      state?.save();
      if (reveal) revealResult(output);
    } catch (e) { lastRun = null; showError(e); if (reveal) revealResult(errDiv); }
  }
  c.querySelector('#json-format').addEventListener('click', () => render(false));
  c.querySelector('#json-minify').addEventListener('click', () => render(true));

  c.querySelector('#json-validate').addEventListener('click', () => {
    try {
      parseLosslessJson(input.value);
      errDiv.classList.add('hidden');
      showToast('✓ Valid JSON', 'success');
    } catch (e) { showError(e); }
  });

  copyFrom(c.querySelector('#json-copy'), () => output.value);
  c.querySelector('#json-load').addEventListener('click', () => c.querySelector('#json-file').click());
  setupTextFile(c.querySelector('#json-file'), input);
  const saveJson = () => downloadText(output.value || input.value, 'formatted.json', 'application/json');
  c.querySelector('#json-download').addEventListener('click', saveJson);
  c.querySelector('#json-swap').addEventListener('click', () => {
    if (!output.value) return;
    assignText(input, output.value);
    output.value = '';
    state?.save();
  });
  c.querySelector('#json-clear').addEventListener('click', () => {
    assignText(input, '');
    output.value = '';
    errDiv.classList.add('hidden');
    state?.clear();
  });
  const invalidateJson = () => {
    output.value = '';
    lastRun = null;
    errDiv.classList.add('hidden');
  };
  const rerunJson = () => {
    if (lastRun && output.value) render(lastRun === 'minify', { reveal: false });
    else invalidateJson();
  };
  input.addEventListener('input', invalidateJson);
  c.querySelector('#json-sort').addEventListener('change', rerunJson);
  c.querySelector('#json-indent').addEventListener('change', rerunJson);
  setupKeyboardActions(c, () => c.querySelector('#json-format').click(), saveJson);
  state = setupLocalState('json', [input, c.querySelector('#json-sort'), c.querySelector('#json-indent')]);

  function showError(e) {
    errDiv.classList.remove('hidden');
    errDiv.textContent = '✗ ' + e.message;
  }
}


// ═══════════════════════════════════════════════════════════════════
// TEXT DIFF
// ═══════════════════════════════════════════════════════════════════

function initDiffTab() {
  const c = document.getElementById('tab-diff');
  const diffMore = moreOptions('diff-more', `
        <label class="fw-toggle"><input type="checkbox" id="diff-whitespace"> Ignore whitespace</label>
        <label class="fw-toggle"><input type="checkbox" id="diff-case"> Ignore case</label>
        <label class="fw-toggle"><input type="checkbox" id="diff-collapse" checked> Collapse unchanged</label>`);
  c.innerHTML = `
    <div class="qt">
      <div class="qt-bar">
        ${btn({ id: 'diff-compare', label: 'Compare', cls: 'fw-btn--primary', kbd: 'mod+enter', tip: 'Compare' })}
        ${btn({ id: 'diff-swap', icon: 'arrow-left-right', label: 'Swap', tip: 'Swap original and modified' })}
        <span class="qt-bar__sep" aria-hidden="true"></span>
        <span class="qt-inline"><label for="diff-layout">View</label>
          <select id="diff-layout" class="fw-select qt-select">
            <option value="split">Side by side</option>
            <option value="unified">Unified</option>
          </select></span>
        ${diffMore.button}
        <span class="qt-bar__end">${btn({ id: 'diff-clear', icon: 'eraser', label: 'Clear', cls: 'fw-btn--ghost fw-btn--sm' })}</span>
      </div>
      ${diffMore.panel}
      <div class="qt-grid2">
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="diff-a">Original Text</label>
            <span class="qt-pane__actions">${iconBtn({ id: 'diff-load-a', icon: 'folder-open', label: 'Load original', tip: 'Load original from a file' })}</span>
          </div>
          <textarea id="diff-a" rows="12" class="qt-field code-area" spellcheck="false" placeholder="Paste original text here…"></textarea>
        </section>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="diff-b">Modified Text</label>
            <span class="qt-pane__actions">${iconBtn({ id: 'diff-load-b', icon: 'folder-open', label: 'Load modified', tip: 'Load modified from a file' })}</span>
          </div>
          <textarea id="diff-b" rows="12" class="qt-field code-area" spellcheck="false" placeholder="Paste modified text here…"></textarea>
        </section>
      </div>
      <input type="file" id="diff-file-a" accept="text/*,.txt,.md,.json,.csv,.log" class="hidden">
      <input type="file" id="diff-file-b" accept="text/*,.txt,.md,.json,.csv,.log" class="hidden">
      <section id="diff-result" class="hidden qt-pane">
        <div class="qt-pane__head">
          <h4 class="qt-pane__title">Differences</h4>
          <span id="diff-summary" class="qt-pane__meta"></span>
          <span class="qt-pane__actions">
            ${iconBtn({ id: 'diff-download', icon: 'download', label: 'Download', tip: 'Download text-diff.txt', kbd: 'mod+s' })}
            ${btn({ id: 'diff-copy', icon: 'copy', label: 'Copy', more: ' diff', cls: 'fw-btn--sm' })}
          </span>
        </div>
        <div id="diff-output" class="qt-diff"></div>
      </section>
    </div>
  `;
  const refreshDiffMore = enhanceTool(c);

  const leftInput = c.querySelector('#diff-a');
  const rightInput = c.querySelector('#diff-b');
  const output = c.querySelector('#diff-output');
  let state;
  let diffText = '';

  function render() {
    const a = leftInput.value;
    const b = rightInput.value;
    const result = diffTextLines(a, b, {
      ignoreWhitespace: c.querySelector('#diff-whitespace').checked,
      ignoreCase: c.querySelector('#diff-case').checked,
    });
    const visible = c.querySelector('#diff-collapse').checked ? collapseUnchangedRows(result) : result;
    diffText = unifiedDiffText(visible);
    const resultDiv = c.querySelector('#diff-result');
    resultDiv.classList.remove('hidden');
    output.innerHTML = c.querySelector('#diff-layout').value === 'unified'
      ? renderUnifiedDiff(visible)
      : renderSplitDiff(visible);
    const added = result.filter(row => row.type === 'add').length;
    const removed = result.filter(row => row.type === 'remove').length;
    const changed = result.filter(row => row.type === 'change').length;
    c.querySelector('#diff-summary').textContent = `${changed} changed · ${added} added · ${removed} removed`;
    state?.save();
  }

  const compare = () => { render(); revealResult(c.querySelector('#diff-result')); };
  c.querySelector('#diff-compare').addEventListener('click', compare);
  ['#diff-layout', '#diff-whitespace', '#diff-case', '#diff-collapse'].forEach(selector => {
    c.querySelector(selector).addEventListener('change', () => {
      if (!c.querySelector('#diff-result').classList.contains('hidden')) render();
    });
  });
  c.querySelector('#diff-load-a').addEventListener('click', () => c.querySelector('#diff-file-a').click());
  c.querySelector('#diff-load-b').addEventListener('click', () => c.querySelector('#diff-file-b').click());
  setupTextFile(c.querySelector('#diff-file-a'), leftInput);
  setupTextFile(c.querySelector('#diff-file-b'), rightInput);
  c.querySelector('#diff-swap').addEventListener('click', () => {
    const hadResult = !c.querySelector('#diff-result').classList.contains('hidden');
    const left = leftInput.value;
    assignText(leftInput, rightInput.value);
    assignText(rightInput, left);
    if (hadResult) render();
  });
  // Copy and download give the standard unified text in either view (the side-by-side table copied as a tab dump
  // with line numbers).
  const saveDiff = () => downloadText(diffText, 'text-diff.txt');
  copyFrom(c.querySelector('#diff-copy'), () => diffText);
  c.querySelector('#diff-download').addEventListener('click', saveDiff);
  c.querySelector('#diff-clear').addEventListener('click', () => {
    assignText(leftInput, '');
    assignText(rightInput, '');
    output.textContent = '';
    diffText = '';
    c.querySelector('#diff-result').classList.add('hidden');
    state?.clear();
  });
  const invalidateDiff = () => {
    output.textContent = '';
    diffText = '';
    c.querySelector('#diff-result').classList.add('hidden');
  };
  leftInput.addEventListener('input', invalidateDiff);
  rightInput.addEventListener('input', invalidateDiff);
  setupKeyboardActions(c, compare, saveDiff);
  state = setupLocalState('diff', [
    leftInput, rightInput, c.querySelector('#diff-layout'), c.querySelector('#diff-whitespace'),
    c.querySelector('#diff-case'), c.querySelector('#diff-collapse'),
  ]);
  refreshDiffMore();
}

function renderInlineParts(parts, changedType) {
  if (!parts) return '';
  return parts.map(part => part.type === 'same'
    ? escapeHtml(part.value)
    : `<mark style="background:var(--mark-bg);color:inherit;padding:0;">${escapeHtml(part.value)}</mark>`
  ).join('');
}

function renderSplitDiff(rows) {
  const body = rows.map(row => {
    if (row.type === 'skip') return `<tr data-collapsed-count="${row.count}"><td colspan="4" style="text-align:center;color:var(--text-tertiary);">… ${row.count} unchanged lines …</td></tr>`;
    const leftBg = row.type === 'remove' || row.type === 'change' ? 'var(--diff-remove-bg)' : 'transparent';
    const rightBg = row.type === 'add' || row.type === 'change' ? 'var(--diff-add-bg)' : 'transparent';
    const left = row.leftParts ? renderInlineParts(row.leftParts, 'remove') : escapeHtml(row.left || '');
    const right = row.rightParts ? renderInlineParts(row.rightParts, 'add') : escapeHtml(row.right || '');
    return `<tr data-diff-type="${row.type}">
      <td style="width:1%;color:var(--text-tertiary);user-select:none;">${row.leftLine ?? ''}</td>
      <td style="background:${leftBg};white-space:pre;">${left}</td>
      <td style="width:1%;color:var(--text-tertiary);user-select:none;">${row.rightLine ?? ''}</td>
      <td style="background:${rightBg};white-space:pre;">${right}</td>
    </tr>`;
  }).join('');
  return `<div class="table-wrapper"><table><thead><tr><th colspan="2">Original</th><th colspan="2">Modified</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function unifiedDiffText(rows) {
  return rows.map(row => {
    if (row.type === 'skip') return `… ${row.count} unchanged lines …`;
    if (row.type === 'change') return `- ${row.left ?? ''}\n+ ${row.right ?? ''}`;
    if (row.type === 'add') return `+ ${row.right ?? ''}`;
    if (row.type === 'remove') return `- ${row.left ?? ''}`;
    return `  ${row.left ?? ''}`;
  }).join('\n');
}

function renderUnifiedDiff(rows) {
  return rows.map(row => {
    if (row.type === 'skip') return `<div data-collapsed-count="${row.count}" style="text-align:center;color:var(--text-tertiary);">… ${row.count} unchanged lines …</div>`;
    if (row.type === 'change') {
      return `<div data-diff-type="remove" style="background:var(--diff-remove-bg);">- ${renderInlineParts(row.leftParts, 'remove')}</div><div data-diff-type="add" style="background:var(--diff-add-bg);">+ ${renderInlineParts(row.rightParts, 'add')}</div>`;
    }
    const prefix = row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' ';
    const value = row.type === 'add' ? row.right : row.left;
    const bg = row.type === 'add' ? 'var(--diff-add-bg)' : row.type === 'remove' ? 'var(--diff-remove-bg)' : 'transparent';
    return `<div data-diff-type="${row.type}" style="background:${bg};white-space:pre;">${prefix} ${escapeHtml(value || '')}</div>`;
  }).join('');
}


// ═══════════════════════════════════════════════════════════════════
// REGEX TESTER
// ═══════════════════════════════════════════════════════════════════

const REGEX_TIME_LIMIT_MS = 1000;

/**
 * Runs Regex Tester jobs in a worker. A new run cancels the one still going (rejects it with AbortError); a run over
 * REGEX_TIME_LIMIT_MS terminates the worker (TimeoutError) and the next run starts a fresh one.
 */
function createRegexRunner() {
  let worker = null;
  let pending = null;
  let nextId = 1;
  const settle = (error, result) => {
    if (!pending) return;
    const { resolve, reject, timer } = pending;
    clearTimeout(timer);
    pending = null;
    if (error) reject(error); else resolve(result);
  };
  const stopWorker = () => { worker?.terminate(); worker = null; };
  const failure = (name, message) => Object.assign(new Error(message), { name });
  return {
    run(job) {
      if (pending) { stopWorker(); settle(failure('AbortError', 'Superseded')); }
      if (!worker) {
        worker = new Worker(new URL('./regex-worker.js', import.meta.url), { type: 'module' });
        worker.addEventListener('message', ({ data }) => {
          if (data.id !== pending?.id) return;
          settle(data.error ? new Error(data.error) : null, data.result);
        });
        worker.addEventListener('error', event => { event.preventDefault(); stopWorker(); settle(new Error(event.message || 'Matching failed')); });
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { stopWorker(); settle(failure('TimeoutError', 'Too slow')); }, REGEX_TIME_LIMIT_MS);
        pending = { id, resolve, reject, timer };
        worker.postMessage({ id, ...job });
      });
    },
    cancel() {
      if (!pending) return;
      stopWorker();
      settle(failure('AbortError', 'Cancelled'));
    },
  };
}

function initRegexTab() {
  const c = document.getElementById('tab-regex');
  c.innerHTML = `
    <div class="qt">
      <div class="qt-stack">
        <div class="qt-rx">
          <span class="qt-rx__slash" aria-hidden="true">/</span>
          <input type="text" id="regex-pattern" class="qt-rx__in" spellcheck="false" autocomplete="off" aria-label="Pattern" placeholder="e.g. \\d{3}-\\d{4}">
          <span class="qt-rx__slash" aria-hidden="true">/</span><span class="qt-rx__flags" id="regex-flag-text" aria-hidden="true">gu</span>
        </div>
        <div class="qt-row">
          <span class="qt-label" style="margin:0">Flags</span>
          <div class="qt-flags" role="group" aria-label="Flags">
            <label class="qt-flag" data-tip="global"><input type="checkbox" id="regex-g" checked><b>g</b><span class="fw-sr"> global</span></label>
            <label class="qt-flag" data-tip="case-insensitive"><input type="checkbox" id="regex-i"><b>i</b><span class="fw-sr"> case-insensitive</span></label>
            <label class="qt-flag" data-tip="multiline"><input type="checkbox" id="regex-m"><b>m</b><span class="fw-sr"> multiline</span></label>
            <label class="qt-flag" data-tip="dotAll"><input type="checkbox" id="regex-s"><b>s</b><span class="fw-sr"> dotAll</span></label>
            <label class="qt-flag" data-tip="Unicode"><input type="checkbox" id="regex-u" checked><b>u</b><span class="fw-sr"> Unicode</span></label>
            <label class="qt-flag" data-tip="Unicode sets"><input type="checkbox" id="regex-v"><b>v</b><span class="fw-sr"> Unicode sets</span></label>
            <label class="qt-flag" data-tip="sticky"><input type="checkbox" id="regex-y"><b>y</b><span class="fw-sr"> sticky</span></label>
            <label class="qt-flag" data-tip="indices"><input type="checkbox" id="regex-d"><b>d</b><span class="fw-sr"> indices</span></label>
          </div>
        </div>
        <div id="regex-error" class="hidden qt-error"></div>
      </div>
      <div class="qt-grid2">
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="regex-test">Test String</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'regex-load', icon: 'folder-open', label: 'Load test text', tip: 'Load test text from a file' })}
              ${iconBtn({ id: 'regex-clear', icon: 'eraser', label: 'Clear' })}
            </span>
          </div>
          <textarea id="regex-test" rows="10" class="qt-field code-area" spellcheck="false" placeholder="Enter text to test against…"></textarea>
        </section>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <h4 class="qt-pane__title">Matches</h4>
            <span id="regex-status" class="qt-pane__meta" aria-live="polite">0 matches</span>
          </div>
          <div id="regex-output" class="qt-out qt-rx-out" data-empty="Matches are highlighted here"></div>
        </section>
      </div>
      <div id="regex-groups" class="hidden qt-pane">
        <div class="qt-pane__head"><h4 class="qt-pane__title">Capture Groups</h4></div>
        <div style="overflow:auto;max-height:360px;">
          <table class="qt-table">
            <thead><tr><th>Match</th><th>Groups</th><th>Index</th></tr></thead>
            <tbody id="regex-groups-body"></tbody>
          </table>
        </div>
      </div>
      <div class="qt-grid2">
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="regex-replaced">Replaced text</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'regex-swap', icon: 'arrow-up', label: 'Use replaced as input', tip: 'Use replaced text as test string' })}
              ${iconBtn({ id: 'regex-download', icon: 'download', label: 'Download replaced', tip: 'Download regex-result.txt', kbd: 'mod+s' })}
              ${btn({ id: 'regex-copy-replaced', icon: 'copy', label: 'Copy', more: ' replaced', cls: 'fw-btn--sm' })}
            </span>
          </div>
          <input type="text" id="regex-replacement" class="qt-field" spellcheck="false" autocomplete="off" aria-label="Replacement" placeholder="Replacement — use $1 or $&amp; in the replacement">
          <textarea id="regex-replaced" rows="6" class="qt-field code-area" readonly></textarea>
        </section>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="regex-extracted">Extracted matches</label>
            <span class="qt-pane__actions">${btn({ id: 'regex-copy-extracted', icon: 'copy', label: 'Copy', more: ' matches', cls: 'fw-btn--sm' })}</span>
          </div>
          <textarea id="regex-extracted" rows="8" class="qt-field code-area" readonly></textarea>
        </section>
      </div>
      <input type="file" id="regex-file" accept="text/*,.txt,.md,.json,.csv,.log" class="hidden">
    </div>
  `;
  enhanceTool(c);
  const flagText = c.querySelector('#regex-flag-text');

  const pattern = c.querySelector('#regex-pattern');
  const testStr = c.querySelector('#regex-test');
  const output = c.querySelector('#regex-output');
  const groupsDiv = c.querySelector('#regex-groups');
  const groupsBody = c.querySelector('#regex-groups-body');
  const errorDiv = c.querySelector('#regex-error');
  const status = c.querySelector('#regex-status');
  const replacement = c.querySelector('#regex-replacement');
  const replaced = c.querySelector('#regex-replaced');
  const extracted = c.querySelector('#regex-extracted');
  const flagBoxes = {
    g: c.querySelector('#regex-g'),
    i: c.querySelector('#regex-i'),
    m: c.querySelector('#regex-m'),
    s: c.querySelector('#regex-s'),
    u: c.querySelector('#regex-u'),
    v: c.querySelector('#regex-v'),
    y: c.querySelector('#regex-y'),
    d: c.querySelector('#regex-d')
  };

  for (const flag of ['v', 'd']) {
    try { new RegExp('', flag); } catch {
      flagBoxes[flag].disabled = true;
      flagBoxes[flag].closest('label').dataset.tip = `The ${flag} flag is not supported by this browser`;
    }
  }

  const regexRunner = createRegexRunner();

  function showRegexError(message, statusText) {
    errorDiv.classList.remove('hidden');
    errorDiv.textContent = message;
    output.textContent = testStr.value;
    groupsDiv.classList.add('hidden');
    status.textContent = statusText;
    replaced.value = '';
    extracted.value = '';
  }

  async function runRegex() {
    const pat = pattern.value;
    const text = testStr.value;
    if (!pat) {
      regexRunner.cancel();
      flagText.textContent = Object.entries(flagBoxes).filter(([, box]) => box.checked).map(([flag]) => flag).join('');
      output.textContent = text;
      groupsDiv.classList.add('hidden');
      errorDiv.classList.add('hidden');
      status.textContent = '0 matches';
      replaced.value = text;
      extracted.value = '';
      return;
    }

    const flags = Object.entries(flagBoxes).filter(([, box]) => box.checked).map(([flag]) => flag).join('');
    flagText.textContent = flags;

    // Syntax errors show at once; compiling a pattern is cheap, only matching can run away.
    try { new RegExp(pat, flags); } catch (e) { regexRunner.cancel(); showRegexError(e.message, 'Invalid pattern'); return; }

    let result;
    const busy = setTimeout(() => { status.textContent = 'Matching…'; }, 250);
    try {
      result = await regexRunner.run({ pattern: pat, text, flags, replacement: replacement.value, limit: 1000 });
    } catch (e) {
      clearTimeout(busy);
      if (e.name === 'AbortError') return;
      if (e.name === 'TimeoutError') {
        showRegexError(`Pattern too expensive: matching stopped after ${REGEX_TIME_LIMIT_MS / 1000} s. Nested quantifiers such as (a+)+ backtrack exponentially on text that almost matches; make the pattern more specific.`, 'Stopped');
      } else {
        showRegexError(e.message, 'Invalid pattern');
      }
      return;
    }
    clearTimeout(busy);
    errorDiv.classList.add('hidden');
    let highlighted = '';
    let lastIdx = 0;
    result.matches.forEach(match => {
      highlighted += escapeHtml(text.slice(lastIdx, match.index));
      highlighted += `<mark style="background:var(--mark-bg);color:var(--mark-fg);border-radius:2px;padding:0 1px;">${escapeHtml(match[0])}</mark>`;
      lastIdx = match.index + match[0].length;
    });
    highlighted += escapeHtml(text.slice(lastIdx));
    output.innerHTML = highlighted || `<span style="color:var(--text-tertiary)">No matches</span>`;
    status.textContent = result.truncated ? '1,000+ matches · showing the first 1,000' : `${result.matches.length} ${result.matches.length === 1 ? 'match' : 'matches'}`;
    replaced.value = result.replacement;
    extracted.value = result.extracted;

    if (result.matches.length > 0 && result.matches.some(match => match.length > 1)) {
      groupsDiv.classList.remove('hidden');
      groupsBody.innerHTML = result.matches.map(match => `
        <tr>
          <td class="text-mono">${escapeHtml(match[0])}</td>
          <td class="text-mono">${match.groups
            ? Object.entries(match.groups).map(([name, value]) => `<span class="badge badge-primary">${escapeHtml(name)}: ${escapeHtml(value ?? '')}</span>`).join(' ')
            : match.captures.map((value, index) => `<span class="badge badge-primary">${index + 1}: ${escapeHtml(value ?? '')}</span>`).join(' ')}</td>
          <td>${match.index}</td>
        </tr>
      `).join('');
    } else {
      groupsDiv.classList.add('hidden');
    }
  }

  const scheduleRegex = debounce(runRegex, 120);
  pattern.addEventListener('input', scheduleRegex);
  testStr.addEventListener('input', scheduleRegex);
  replacement.addEventListener('input', scheduleRegex);
  flagBoxes.u.addEventListener('change', () => { if (flagBoxes.u.checked) flagBoxes.v.checked = false; });
  flagBoxes.v.addEventListener('change', () => { if (flagBoxes.v.checked) flagBoxes.u.checked = false; });
  Object.values(flagBoxes).forEach(cb => cb.addEventListener('change', runRegex));
  c.querySelector('#regex-load').addEventListener('click', () => c.querySelector('#regex-file').click());
  setupTextFile(c.querySelector('#regex-file'), testStr, runRegex);
  copyFrom(c.querySelector('#regex-copy-replaced'), () => replaced.value);
  copyFrom(c.querySelector('#regex-copy-extracted'), () => extracted.value);
  const saveRegex = () => downloadText(replaced.value, 'regex-result.txt');
  c.querySelector('#regex-download').addEventListener('click', saveRegex);
  c.querySelector('#regex-swap').addEventListener('click', () => {
    assignText(testStr, replaced.value);
    runRegex();
  });
  let state;
  c.querySelector('#regex-clear').addEventListener('click', () => {
    regexRunner.cancel();
    assignText(testStr, '');
    [pattern, replacement, replaced, extracted].forEach(control => { control.value = ''; });
    output.textContent = '';
    groupsDiv.classList.add('hidden');
    errorDiv.classList.add('hidden');
    status.textContent = '0 matches';
    state?.clear();
  });
  setupKeyboardActions(c, runRegex, saveRegex);
  state = setupLocalState('regex', [pattern, testStr, replacement, ...Object.values(flagBoxes)], runRegex);
}


// ═══════════════════════════════════════════════════════════════════
// WORD COUNT
// ═══════════════════════════════════════════════════════════════════

function initWordCountTab() {
  const c = document.getElementById('tab-wordcount');
  c.innerHTML = `
    <div class="qt">
      <div class="qt-stats" id="wc-stats" aria-live="polite">
        <div class="qt-stat"><div class="qt-stat__v" id="wc-words">0</div><div class="qt-stat__l">Words</div></div>
        <div class="qt-stat"><div class="qt-stat__v" id="wc-chars">0</div><div class="qt-stat__l">Characters</div></div>
        <div class="qt-stat"><div class="qt-stat__v" id="wc-chars-ns">0</div><div class="qt-stat__l">Chars (no spaces)</div></div>
        <div class="qt-stat"><div class="qt-stat__v" id="wc-sentences">0</div><div class="qt-stat__l">Sentences</div></div>
        <div class="qt-stat"><div class="qt-stat__v" id="wc-paragraphs">0</div><div class="qt-stat__l">Paragraphs</div></div>
        <div class="qt-stat"><div class="qt-stat__v" id="wc-reading">0 min</div><div class="qt-stat__l">Reading time</div></div>
      </div>
      <section class="qt-pane">
        <div class="qt-pane__head">
          <label class="qt-pane__title" for="wc-input">Text</label>
          <span class="qt-pane__actions">
            ${iconBtn({ id: 'wc-load', icon: 'folder-open', label: 'Load file' })}
            ${iconBtn({ id: 'wc-download', icon: 'download', label: 'Download', tip: 'Download text.txt', kbd: 'mod+s' })}
            ${iconBtn({ id: 'wc-clear', icon: 'eraser', label: 'Clear' })}
            ${btn({ id: 'wc-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm', tip: 'Copy all' })}
          </span>
        </div>
        <textarea id="wc-input" rows="16" class="qt-field qt-field--prose" placeholder="Start typing or paste text here…"></textarea>
      </section>
      <input type="file" id="wc-file" accept="text/*,.txt,.md,.json,.csv,.log" class="hidden">
    </div>
  `;
  enhanceTool(c);

  const input = c.querySelector('#wc-input');
  input.addEventListener('input', updateWordCount);
  c.querySelector('#wc-load').addEventListener('click', () => c.querySelector('#wc-file').click());
  setupTextFile(c.querySelector('#wc-file'), input, updateWordCount);
  copyFrom(c.querySelector('#wc-copy'), () => input.value);
  const saveWordCount = () => downloadText(input.value, 'text.txt');
  c.querySelector('#wc-download').addEventListener('click', saveWordCount);
  let state;
  c.querySelector('#wc-clear').addEventListener('click', () => {
    assignText(input, '');
    state?.clear();
  });
  setupKeyboardActions(c, null, saveWordCount);
  state = setupLocalState('wordcount', [input], updateWordCount);

  function updateWordCount() {
    const text = input.value;
    const stats = analyzeText(text, navigator.language);

    // G5: grouping with a comma (1,234), never the browser locale.
    c.querySelector('#wc-words').textContent = formatCount(stats.words);
    c.querySelector('#wc-chars').textContent = formatCount(stats.characters);
    c.querySelector('#wc-chars-ns').textContent = formatCount(stats.charactersNoSpaces);
    c.querySelector('#wc-sentences').textContent = formatCount(stats.sentences);
    c.querySelector('#wc-paragraphs').textContent = formatCount(stats.paragraphs);
    c.querySelector('#wc-reading').textContent = formatCount(stats.readingMinutes) + ' min';
  }
}


// ═══════════════════════════════════════════════════════════════════
// CASE CONVERTER
// ═══════════════════════════════════════════════════════════════════

function initCaseTab() {
  const c = document.getElementById('tab-case');
  c.innerHTML = `
    <div class="qt">
      <div class="qt-choices" role="group" aria-label="Convert to">
          <button type="button" class="fw-chip case-btn" data-case="upper">UPPERCASE</button>
          <button type="button" class="fw-chip case-btn" data-case="lower">lowercase</button>
          <button type="button" class="fw-chip case-btn" data-case="title">Title Case</button>
          <button type="button" class="fw-chip case-btn" data-case="sentence">Sentence case</button>
          <button type="button" class="fw-chip case-btn" data-case="camel">camelCase</button>
          <button type="button" class="fw-chip case-btn" data-case="pascal">PascalCase</button>
          <button type="button" class="fw-chip case-btn" data-case="snake">snake_case</button>
          <button type="button" class="fw-chip case-btn" data-case="kebab">kebab-case</button>
      </div>
      <div class="qt-grid2">
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="case-input">Input Text</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'case-load', icon: 'folder-open', label: 'Load file' })}
              ${iconBtn({ id: 'case-clear', icon: 'eraser', label: 'Clear' })}
            </span>
          </div>
          <textarea id="case-input" rows="10" class="qt-field qt-field--prose" placeholder="Enter text to convert…"></textarea>
        </section>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="case-output">Output</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'case-swap', icon: 'arrow-left', label: 'Output to input', tip: 'Use output as input' })}
              ${iconBtn({ id: 'case-download', icon: 'download', label: 'Download', tip: 'Download converted-text.txt', kbd: 'mod+s' })}
              ${btn({ id: 'case-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm' })}
            </span>
          </div>
          <textarea id="case-output" rows="10" class="qt-field qt-field--prose" readonly></textarea>
        </section>
      </div>
      <input type="file" id="case-file" accept="text/*,.txt,.md,.json,.csv,.log" class="hidden">
    </div>
  `;
  enhanceTool(c);

  const input = c.querySelector('#case-input');
  const output = c.querySelector('#case-output');
  let currentType = 'title';
  let state;

  function convert(type = currentType) {
    currentType = type;
    c.querySelectorAll('.case-btn').forEach(button => button.classList.toggle('is-last', button.dataset.case === type));
    output.value = convertTextCase(input.value, type, navigator.language);
    state?.save();
  }

  c.querySelectorAll('.case-btn').forEach(btn => {
    btn.addEventListener('click', () => { convert(btn.dataset.case); revealResult(output); });
  });

  copyFrom(c.querySelector('#case-copy'), () => output.value);
  c.querySelector('#case-load').addEventListener('click', () => c.querySelector('#case-file').click());
  setupTextFile(c.querySelector('#case-file'), input, () => convert());
  const saveCase = () => downloadText(output.value || input.value, 'converted-text.txt');
  c.querySelector('#case-download').addEventListener('click', saveCase);
  c.querySelector('#case-swap').addEventListener('click', () => {
    if (!output.value) return;
    assignText(input, output.value);
    output.value = '';
    state?.save();
  });
  c.querySelector('#case-clear').addEventListener('click', () => {
    assignText(input, '');
    output.value = '';
    state?.clear();
  });
  // Once a case was picked, the output follows the input (the picked chip stays marked) instead of emptying.
  input.addEventListener('input', () => { if (c.querySelector('.case-btn.is-last')) convert(); else output.value = ''; });
  setupKeyboardActions(c, () => convert(), saveCase);
  state = setupLocalState('case', [input]);
}


// ═══════════════════════════════════════════════════════════════════
// TEXT CLEANUP
// ═══════════════════════════════════════════════════════════════════

function initCleanupTab() {
  const c = document.getElementById('tab-cleanup');
  c.innerHTML = `
    <div class="qt">
      <div class="qt-bar">
        <span class="qt-inline"><label for="cleanup-action">Action</label>
          <select id="cleanup-action" class="fw-select qt-select">
            <option value="replace">Find &amp; Replace</option>
            <option value="sort">Sort lines</option>
            <option value="dedupe">Remove duplicate lines</option>
            <option value="whitespace">Clean whitespace</option>
            <option value="number">Add line numbers</option>
          </select></span>
        ${btn({ id: 'cleanup-run', label: 'Run', cls: 'fw-btn--primary', kbd: 'mod+enter', tip: 'Run' })}
      </div>
      <div class="qt-card qt-card--sunken" style="padding:var(--space-3) var(--space-4);">
        <div class="qt-row">
          <span class="qt-inline cleanup-options" data-options="replace"><label for="cleanup-find">Find</label><input id="cleanup-find" class="fw-input qt-w" data-w="200" type="text" spellcheck="false"></span>
          <span class="qt-inline cleanup-options" data-options="replace"><label for="cleanup-replace">Replace with</label><input id="cleanup-replace" class="fw-input qt-w" data-w="200" type="text" spellcheck="false"></span>
          <span class="qt-inline cleanup-options hidden" data-options="number"><label for="cleanup-start">Start number</label><input id="cleanup-start" class="fw-input qt-w" data-w="96" type="number" value="1"></span>
          <span class="qt-inline cleanup-options hidden" data-options="number"><label for="cleanup-separator">Separator</label><input id="cleanup-separator" class="fw-input qt-w" data-w="96" type="text" value=". "></span>
          <label class="fw-check cleanup-options" data-options="replace sort dedupe"><input type="checkbox" id="cleanup-case"> Case sensitive</label>
          <label class="fw-check cleanup-options" data-options="replace"><input type="checkbox" id="cleanup-regex"> Regular expression</label>
          <label class="fw-check cleanup-options" data-options="replace"><input type="checkbox" id="cleanup-all" checked> Replace all</label>
          <label class="fw-check cleanup-options hidden" data-options="sort"><input type="checkbox" id="cleanup-desc"> Descending</label>
          <label class="fw-check cleanup-options hidden" data-options="sort"><input type="checkbox" id="cleanup-natural" checked> Natural numbers</label>
          <label class="fw-check cleanup-options hidden" data-options="dedupe whitespace"><input type="checkbox" id="cleanup-trim" checked> Trim lines</label>
          <label class="fw-check cleanup-options hidden" data-options="whitespace"><input type="checkbox" id="cleanup-collapse" checked> Collapse spaces</label>
          <label class="fw-check cleanup-options hidden" data-options="dedupe whitespace"><input type="checkbox" id="cleanup-empty"> Remove empty lines</label>
        </div>
      </div>
      <div id="cleanup-error" class="hidden qt-error"></div>
      <div class="qt-grid2">
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="cleanup-input">Input Text</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'cleanup-load', icon: 'folder-open', label: 'Load file' })}
              ${iconBtn({ id: 'cleanup-clear', icon: 'eraser', label: 'Clear' })}
            </span>
          </div>
          <textarea id="cleanup-input" rows="14" class="qt-field code-area" spellcheck="false" placeholder="Paste text or a list here…"></textarea>
        </section>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="cleanup-output">Output</label>
            <span class="qt-pane__actions">
              ${iconBtn({ id: 'cleanup-swap', icon: 'arrow-left', label: 'Result to input', tip: 'Use result as input' })}
              ${iconBtn({ id: 'cleanup-download', icon: 'download', label: 'Download', tip: 'Download cleaned-text.txt', kbd: 'mod+s' })}
              ${btn({ id: 'cleanup-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm' })}
            </span>
          </div>
          <textarea id="cleanup-output" rows="14" class="qt-field code-area" spellcheck="false" readonly></textarea>
        </section>
      </div>
      <input type="file" id="cleanup-file" accept="text/*,.txt,.md,.json,.csv,.log" class="hidden">
    </div>
  `;
  enhanceTool(c);

  const input = c.querySelector('#cleanup-input');
  const output = c.querySelector('#cleanup-output');
  const action = c.querySelector('#cleanup-action');
  const error = c.querySelector('#cleanup-error');
  const controls = [...c.querySelectorAll('textarea:not([readonly]), input:not([type="file"]), select')];
  let state;

  function updateOptions() {
    c.querySelectorAll('.cleanup-options').forEach(element => {
      element.classList.toggle('hidden', !element.dataset.options.split(' ').includes(action.value));
    });
  }

  function run() {
    try {
      const text = input.value;
      if (action.value === 'replace') {
        output.value = findAndReplace(text, c.querySelector('#cleanup-find').value, c.querySelector('#cleanup-replace').value, {
          useRegex: c.querySelector('#cleanup-regex').checked,
          caseSensitive: c.querySelector('#cleanup-case').checked,
          replaceAll: c.querySelector('#cleanup-all').checked,
        });
      } else if (action.value === 'sort') {
        output.value = sortTextLines(text, {
          descending: c.querySelector('#cleanup-desc').checked,
          natural: c.querySelector('#cleanup-natural').checked,
          caseSensitive: c.querySelector('#cleanup-case').checked,
        });
      } else if (action.value === 'dedupe') {
        output.value = deduplicateTextLines(text, {
          caseSensitive: c.querySelector('#cleanup-case').checked,
          trim: c.querySelector('#cleanup-trim').checked,
          removeEmpty: c.querySelector('#cleanup-empty').checked,
        });
      } else if (action.value === 'whitespace') {
        output.value = cleanTextWhitespace(text, {
          trimLines: c.querySelector('#cleanup-trim').checked,
          collapseSpaces: c.querySelector('#cleanup-collapse').checked,
          removeEmpty: c.querySelector('#cleanup-empty').checked,
        });
      } else {
        output.value = numberTextLines(text, {
          start: Number(c.querySelector('#cleanup-start').value),
          separator: c.querySelector('#cleanup-separator').value,
        });
      }
      error.classList.add('hidden');
      state?.save();
    } catch (cause) {
      error.textContent = cause.message;
      error.classList.remove('hidden');
    }
  }

  action.addEventListener('change', updateOptions);
  c.querySelector('#cleanup-run').addEventListener('click', () => { run(); revealResult(error.classList.contains('hidden') ? output : error); });
  c.querySelector('#cleanup-load').addEventListener('click', () => c.querySelector('#cleanup-file').click());
  setupTextFile(c.querySelector('#cleanup-file'), input, run);
  copyFrom(c.querySelector('#cleanup-copy'), () => output.value);
  const saveCleanup = () => downloadText(output.value || input.value, 'cleaned-text.txt');
  c.querySelector('#cleanup-download').addEventListener('click', saveCleanup);
  c.querySelector('#cleanup-swap').addEventListener('click', () => {
    if (!output.value) return;
    assignText(input, output.value);
    output.value = '';
    state?.save();
  });
  c.querySelector('#cleanup-clear').addEventListener('click', () => {
    assignText(input, '');
    output.value = '';
    error.classList.add('hidden');
    state?.clear();
  });
  // Output on screen: options and input edits update it (an invalid pattern shows its error); otherwise nothing to keep.
  const invalidateCleanup = () => {
    if (output.value || !error.classList.contains('hidden')) { run(); return; }
    error.classList.add('hidden');
  };
  controls.forEach(control => {
    control.addEventListener('input', invalidateCleanup);
    control.addEventListener('change', invalidateCleanup);
  });
  enterRuns(['#cleanup-find', '#cleanup-replace', '#cleanup-start', '#cleanup-separator'].map(id => c.querySelector(id)), c.querySelector('#cleanup-run'));
  setupKeyboardActions(c, run, saveCleanup);
  state = setupLocalState('cleanup', controls, () => { updateOptions(); run(); });
  updateOptions();
}

// ═══════════════════════════════════════════════════════════════════

function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ═══════════════════════════════════════════════════════════════════
// ASCII ART
// ═══════════════════════════════════════════════════════════════════
//
// Two modes:
//   - Text → ASCII banner, rendered with the locally vendored figlet.js (MIT).
//     Fonts are fetched from the same origin and cached in memory.
//   - Image → ASCII, rendered client-side on a <canvas>. The user picks a
//     target width (columns) and optional character set; the canvas is
//     sampled at 1px per character and each pixel's brightness is mapped to
//     a glyph. Supports color output (HTML) for terminals & Markdown.

// Font names without spaces keep their local URLs simple and portable.
const FIGLET_FONTS = [
  'Standard', 'Slant', 'Big', 'Small', 'Block', 'Banner', '3-D', 'Digital',
  'Doom', 'Ghost', 'Graffiti', 'Isometric1', 'Ogre', 'Rectangles',
  'Roman', 'Shadow', 'Speed', 'Stop', 'Thin', 'Tombstone', 'Univers', 'Whimsy'
];

const ASCII_RAMPS = {
  detailed:  ' .`-_\':,;^=+/"|)\\<>)iv%xclrsz?jftLCJUYXZO0Qoahkbdpqwm*WMB8&#$@',
  standard:  ' .:-=+*#%@',
  blocks:    ' ░▒▓█',
  binary:    ' @',
  hearts:    ' ·:★♥❤',
  hex:       '0123456789ABCDEF'
};

function asciiRampCharacters(value) {
  if (typeof Intl?.Segmenter === 'function') {
    return [...new Intl.Segmenter(navigator.language, { granularity: 'grapheme' }).segment(value)]
      .map(item => item.segment);
  }
  return Array.from(value);
}

let _figlet = null;
async function ensureFiglet() {
  if (_figlet) return _figlet;
  _figlet = globalThis.figlet;
  if (!_figlet) throw new Error('The local FIGlet renderer could not be loaded');
  _figlet.defaults({
    fontPath: new URL('../vendor/figlet-1.7.0/fonts', import.meta.url).href
  });
  return _figlet;
}

function initAsciiArtTab() {
  const textPanel = document.getElementById('tab-ascii-banner') || document.getElementById('tab-ascii-art');
  const imagePanel = document.getElementById('tab-image-ascii');
  if (textPanel) initAsciiBannerPanel(textPanel);
  if (imagePanel) initImageAsciiPanel(imagePanel);
}

function initAsciiBannerPanel(c) {
  c.innerHTML = `
    <div class="qt">
      <div class="qt-bar">
        <span class="qt-inline"><label for="asc-text-font">Font</label>
          <select id="asc-text-font" class="fw-select qt-select">
            ${FIGLET_FONTS.map((f, i) => `<option value="${f}"${i === 1 ? ' selected' : ''}>${f}</option>`).join('')}
          </select></span>
        <label class="fw-toggle" data-tip="Default letter spacing instead of fitted"><input type="checkbox" id="asc-text-wrap"> Wrap</label>
        ${btn({ id: 'asc-text-generate', label: 'Generate', cls: 'fw-btn--primary', attrs: 'hidden', kbd: 'mod+enter', tip: 'Generate' })}
      </div>
      <section class="qt-pane">
        <div class="qt-pane__head">
          <label class="qt-pane__title" for="asc-text-input">Text</label>
          <span class="qt-pane__actions">
            ${iconBtn({ id: 'asc-text-load', icon: 'folder-open', label: 'Load file' })}
            ${iconBtn({ id: 'asc-text-clear', icon: 'eraser', label: 'Clear' })}
          </span>
        </div>
        <textarea id="asc-text-input" rows="3" class="qt-field qt-field--prose" placeholder="Hello">Hello</textarea>
      </section>
      <section class="qt-pane qt-banner-out">
        <div class="qt-pane__head">
          <label class="qt-pane__title" for="asc-text-output">Banner</label>
          <span class="qt-pane__meta" id="asc-text-status" aria-live="polite"></span>
          <span class="qt-pane__actions">
            ${iconBtn({ id: 'asc-text-download', icon: 'download', label: 'Download .txt', tip: 'Download ascii-banner.txt', kbd: 'mod+s' })}
            ${btn({ id: 'asc-text-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm' })}
          </span>
        </div>
        <textarea id="asc-text-output" rows="14" class="qt-field" readonly spellcheck="false"></textarea>
      </section>
      <input type="file" id="asc-text-file" accept="text/*,.txt,.md" class="hidden">
    </div>
  `;
  enhanceTool(c);

  const textInput = c.querySelector('#asc-text-input');
  const textFont = c.querySelector('#asc-text-font');
  const textWrap = c.querySelector('#asc-text-wrap');
  const textOut = c.querySelector('#asc-text-output');
  let state;
  let renderId = 0;

  const bannerStatus = c.querySelector('#asc-text-status');
  let statusTimer = 0;
  // G3: fonts load on demand — say so when it takes longer than a moment.
  const busy = (on) => {
    clearTimeout(statusTimer);
    if (on) statusTimer = setTimeout(() => { bannerStatus.innerHTML = '<span class="spinner" aria-hidden="true"></span> Loading font…'; }, 150);
    else bannerStatus.textContent = '';
  };
  async function generateBanner() {
    const thisRender = ++renderId;
    const txt = textInput.value || '';
    const font = textFont.value;
    busy(true);
    try {
      const figlet = await ensureFiglet();
      if (thisRender !== renderId) return;
      figlet.text(txt, { font, horizontalLayout: textWrap.checked ? 'default' : 'fitted' }, (err, data) => {
        if (thisRender !== renderId) return;
        busy(false);
        if (err) { textOut.value = `Error: ${err.message}`; return; }
        textOut.value = data;
        state?.save();
      });
    } catch (err) { busy(false); textOut.value = `Error: ${err.message}`; }
  }
  c.querySelector('#asc-text-generate').addEventListener('click', generateBanner);
  textInput.addEventListener('input', generateBanner);
  textFont.addEventListener('change', generateBanner);
  textWrap.addEventListener('change', generateBanner);
  generateBanner();

  copyFrom(c.querySelector('#asc-text-copy'), () => textOut.value);
  c.querySelector('#asc-text-load').addEventListener('click', () => c.querySelector('#asc-text-file').click());
  setupTextFile(c.querySelector('#asc-text-file'), textInput, generateBanner);
  const saveBanner = () => downloadText(textOut.value, 'ascii-banner.txt');
  c.querySelector('#asc-text-download').addEventListener('click', saveBanner);
  c.querySelector('#asc-text-clear').addEventListener('click', () => {
    renderId++;
    busy(false);
    assignText(textInput, '');
    textOut.value = '';
    state?.clear();
  });
  setupKeyboardActions(c, generateBanner, saveBanner);
  state = setupLocalState('ascii-banner', [textInput, textFont, textWrap], generateBanner);
}

function initImageAsciiPanel(c) {
  const asciiMore = moreOptions('asc-img-more', `
        <div class="fw-slider"><label class="fw-slider__label" for="asc-img-contrast">Contrast</label><span class="fw-slider__value" id="asc-img-contrast-v">1.0</span>
          <input type="range" id="asc-img-contrast" min="0.5" max="2.5" step="0.1" value="1.0"></div>
        <div class="fw-slider"><label class="fw-slider__label" for="asc-img-bright">Brightness</label><span class="fw-slider__value" id="asc-img-bright-v">0</span>
          <input type="range" id="asc-img-bright" min="-0.5" max="0.5" step="0.05" value="0"></div>
        <label class="fw-toggle"><input type="checkbox" id="asc-img-invert"> Invert</label>
        <label class="fw-toggle"><input type="checkbox" id="asc-img-color"> Color (HTML)</label>`);
  c.innerHTML = `
    <div class="qt">
      <label class="qt-file" id="asc-img-drop" for="asc-img-file">
        <span class="qt-file__thumb" id="asc-img-thumb"><span data-icon="image" aria-hidden="true"></span></span>
        <span class="qt-file__main">
          <span class="qt-file__name" id="asc-img-name">Source image</span>
          <span class="qt-file__meta" id="asc-img-meta"><span class="fw-pointer-copy">Drop an image here or choose one</span><span class="fw-touch-copy">Choose an image</span></span>
        </span>
        <span class="fw-btn fw-btn--sm" aria-hidden="true"><span data-icon="folder-open"></span>Choose image</span>
        <input type="file" id="asc-img-file" accept="image/*">
      </label>
      <div class="qt-bar">
        <span class="qt-inline"><label for="asc-img-cols">Columns (width)</label><input type="number" id="asc-img-cols" class="fw-input qt-w" data-w="96" min="20" max="400" value="120"></span>
        <span class="qt-inline"><label for="asc-img-ramp">Character set</label>
          <select id="asc-img-ramp" class="fw-select qt-select">
            <option value="detailed" selected>Detailed ( · → @)</option>
            <option value="standard">Standard ( .:-=+*#%@)</option>
            <option value="blocks">Blocks (░▒▓█)</option>
            <option value="binary">Binary ( @)</option>
            <option value="hearts">Hearts</option>
            <option value="hex">Hex 0–F</option>
            <option value="custom">Custom…</option>
          </select></span>
        <input type="text" id="asc-img-custom" class="fw-input hidden qt-w" data-w="180" aria-label="Custom characters" placeholder=' .:-=+*#%@' />
        ${asciiMore.button}
        ${btn({ id: 'asc-img-generate', label: 'Generate', cls: 'fw-btn--primary', attrs: 'disabled hidden', kbd: 'mod+enter', tip: 'Generate' })}
      </div>
      ${asciiMore.panel}
      <section class="qt-pane">
        <div class="qt-pane__head">
          <h4 class="qt-pane__title">ASCII output</h4>
          <span class="qt-pane__actions">
            ${btn({ id: 'asc-img-download', icon: 'download', pre: 'Download ', label: '.txt', cls: 'fw-btn--ghost fw-btn--sm', kbd: 'mod+s', tip: 'Download ascii-art.txt' })}
            ${btn({ id: 'asc-img-download-html', icon: 'download', pre: 'Download ', label: '.html', cls: 'fw-btn--ghost fw-btn--sm', tip: 'Download ascii-art.html' })}
            ${iconBtn({ id: 'asc-img-clear', icon: 'eraser', label: 'Clear' })}
            ${btn({ id: 'asc-img-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm' })}
          </span>
        </div>
        <div id="asc-img-preview" class="qt-ascii" data-empty="Choose an image to turn it into ASCII art"></div>
      </section>
    </div>
  `;
  const refreshAsciiMore = enhanceTool(c);

  const imgFile = c.querySelector('#asc-img-file');
  const imgCols = c.querySelector('#asc-img-cols');
  const imgRamp = c.querySelector('#asc-img-ramp');
  const imgCustom = c.querySelector('#asc-img-custom');
  const imgContrast = c.querySelector('#asc-img-contrast');
  const imgBright = c.querySelector('#asc-img-bright');
  const imgInvert = c.querySelector('#asc-img-invert');
  const imgColor = c.querySelector('#asc-img-color');
  const imgPreview = c.querySelector('#asc-img-preview');
  const genBtn = c.querySelector('#asc-img-generate');
  let loadedImage = null;
  let lastAscii = { text: '', html: '' };
  let imageLoadId = 0;

  const imgDrop = c.querySelector('#asc-img-drop');
  const imgThumb = c.querySelector('#asc-img-thumb');
  const imgName = c.querySelector('#asc-img-name');
  const imgMeta = c.querySelector('#asc-img-meta');
  const emptyThumb = imgThumb.innerHTML;
  const emptyMeta = imgMeta.innerHTML;
  let thumbUrl = '';

  function syncCustomRamp() {
    imgCustom.classList.toggle('hidden', imgRamp.value !== 'custom');
  }
  imgRamp.addEventListener('change', syncCustomRamp);

  function syncSliderValues() {
    [[imgContrast, '#asc-img-contrast-v', 1], [imgBright, '#asc-img-bright-v', 2]].forEach(([range, out, digits]) => {
      const min = Number(range.min), max = Number(range.max);
      range.style.setProperty('--p', `${((Number(range.value) - min) / (max - min)) * 100}%`);
      c.querySelector(out).textContent = Number(range.value).toFixed(digits);
    });
  }
  [imgContrast, imgBright].forEach(range => range.addEventListener('input', syncSliderValues));

  function showSource(file) {
    if (thumbUrl) URL.revokeObjectURL(thumbUrl);
    thumbUrl = '';
    if (!file) {
      imgThumb.innerHTML = emptyThumb;
      imgName.textContent = 'Source image';
      imgMeta.innerHTML = emptyMeta;
      return;
    }
    thumbUrl = URL.createObjectURL(file);
    const thumb = document.createElement('img');
    thumb.alt = '';
    thumb.src = thumbUrl;
    imgThumb.replaceChildren(thumb);
    imgName.textContent = file.name;
    imgMeta.textContent = 'Choose another image to replace it';
  }

  imgDrop.addEventListener('dragover', event => { event.preventDefault(); imgDrop.classList.add('drag-over'); });
  imgDrop.addEventListener('dragleave', () => imgDrop.classList.remove('drag-over'));
  imgDrop.addEventListener('drop', event => {
    event.preventDefault();
    imgDrop.classList.remove('drag-over');
    const file = [...(event.dataTransfer?.files || [])].find(item => item.type.startsWith('image/'));
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    imgFile.files = transfer.files;
    imgFile.dispatchEvent(new Event('change', { bubbles: true }));
  });

  imgFile.addEventListener('change', async () => {
    const f = imgFile.files?.[0];
    if (!f) return;
    const thisLoad = ++imageLoadId;
    loadedImage = null;
    lastAscii = { text: '', html: '' };
    imgPreview.textContent = '';
    genBtn.disabled = true;
    showSource(f);
    const url = URL.createObjectURL(f);
    try {
      const image = await loadImage(url);
      if (thisLoad !== imageLoadId) return;
      loadedImage = image;
      genBtn.disabled = false;
      generateAscii();
    } catch (err) {
      if (thisLoad === imageLoadId) {
        showSource(null);
        showToast(`Could not load ${f.name}. ${err.message || 'This file is not an image the browser can open.'}`, 'error');
      }
    }
    finally { URL.revokeObjectURL(url); }
  });

  [imgCols, imgContrast, imgBright, imgInvert, imgColor, imgRamp, imgCustom].forEach((el) => {
    el.addEventListener('input', () => { if (loadedImage) generateAscii(); });
    el.addEventListener('change', () => { if (loadedImage) generateAscii(); });
  });
  genBtn.addEventListener('click', generateAscii);

  function generateAscii() {
    if (!loadedImage) return;
    const cols = Math.max(20, Math.min(400, parseInt(imgCols.value, 10) || 120));
    const aspectCorrect = 0.5; // characters are ~2× taller than wide
    const rows = Math.max(1, Math.round(loadedImage.height / loadedImage.width * cols * aspectCorrect));
    const canvas = document.createElement('canvas');
    canvas.width = cols; canvas.height = rows;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(loadedImage, 0, 0, cols, rows);
    const data = ctx.getImageData(0, 0, cols, rows).data;

    const rampKey = imgRamp.value;
    const rampText = rampKey === 'custom' ? (imgCustom.value || ' .:-=+*#%@') : ASCII_RAMPS[rampKey];
    let ramp = asciiRampCharacters(rampText);
    if (imgInvert.checked) ramp = ramp.reverse();
    const contrast = parseFloat(imgContrast.value) || 1;
    const bright = parseFloat(imgBright.value) || 0;
    const useColor = imgColor.checked;

    const rampLen = ramp.length;
    let text = '';
    let html = useColor ? '<pre style="font-family:monospace;line-height:1;white-space:pre;background:#000;color:#eee;padding:8px;">' : '';

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = (y * cols + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        let lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lum = (lum - 0.5) * contrast + 0.5 + bright;
        lum = Math.max(0, Math.min(1, lum));
        const ch = ramp[Math.min(rampLen - 1, Math.floor(lum * rampLen))];
        text += ch;
        if (useColor) {
          const safeCh = escapeHtml(ch);
          html += `<span style="color:rgb(${r},${g},${b})">${safeCh}</span>`;
        }
      }
      text += '\n';
      if (useColor) html += '\n';
    }
    if (useColor) html += '</pre>';

    lastAscii = { text, html };
    imgPreview.style.fontSize = cols > 200 ? '7px' : cols > 140 ? '8px' : '9px';
    if (useColor) imgPreview.innerHTML = html; else imgPreview.textContent = text;
  }

  c.querySelector('#asc-img-copy').addEventListener('click', event => {
    if (!lastAscii.text) { showToast('Generate ASCII art first', 'info'); return; }
    copyText(lastAscii.text, event.currentTarget);
  });
  c.querySelector('#asc-img-download').addEventListener('click', () => {
    if (!lastAscii.text) { showToast('Generate ASCII art first', 'info'); return; }
    downloadBlob(new Blob([lastAscii.text], { type: 'text/plain' }), 'ascii-art.txt');
  });
  c.querySelector('#asc-img-download-html').addEventListener('click', () => {
    if (!lastAscii.html && !lastAscii.text) { showToast('Generate ASCII art first', 'info'); return; }
    const body = lastAscii.html || `<pre style="font-family:monospace;line-height:1;white-space:pre;">${lastAscii.text.replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m]))}</pre>`;
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>ASCII art</title></head><body style="background:#000;margin:0;">${body}</body></html>`;
    downloadBlob(new Blob([doc], { type: 'text/html' }), 'ascii-art.html');
  });
  let state;
  c.querySelector('#asc-img-clear').addEventListener('click', () => {
    imageLoadId++;
    loadedImage = null;
    lastAscii = { text: '', html: '' };
    imgFile.value = '';
    imgPreview.textContent = '';
    genBtn.disabled = true;
    showSource(null);
    state?.clear();
  });
  setupKeyboardActions(c, generateAscii, () => downloadText(lastAscii.text, 'ascii-art.txt'));
  state = setupLocalState('image-ascii', [imgCols, imgRamp, imgCustom, imgContrast, imgBright, imgInvert, imgColor]);
  syncCustomRamp();
  syncSliderValues();
  refreshAsciiMore();
}


export function init() {
  registerShortcuts([
    { label: 'Run the current text tool', keys: 'mod+enter' },
    { label: 'Download the result', keys: 'mod+s' },
  ]);
  initJsonTab();
  initDiffTab();
  initRegexTab();
  initWordCountTab();
  initCaseTab();
  initCleanupTab();
  initAsciiArtTab();
}
