/**
 * Fernwork — Data Converter
 *
 * Converts between common structured data formats. Everything happens in
 * the browser; no file ever leaves your machine.
 *
 * Supported formats (in & out):
 *   - JSON, JSON5
 *   - YAML (via js-yaml)
 *   - TOML (via smol-toml)
 *   - XML  (via fast-xml-parser)
 *   - CSV, TSV, NDJSON (custom parsers)
 *
 * Heavy libraries are loaded on first use from the vendored converter
 * runtime. Conversion never depends on a network CDN.
 */

import { copyToClipboard, downloadBlob, getBaseName, readFileAsArrayBuffer } from '../../../assets/utils.js';
import { showToast } from '../../../assets/toast.js';
import { enhance } from '../../../assets/kit/shell.js';
import { bindMoreOptions, errorBox, formatByteCount, icon, moreOptionsButton, progressRow } from './ui.js';
import { countLines, decodeTextBuffer, textSample } from './delimited-data.js';
import { detectFormat } from './data-formats-core.js';
import { runDataConversion } from './data-convert-client.js';

const FORMATS = [
  { id: 'json',   label: 'JSON',   ext: 'json'   },
  { id: 'json5',  label: 'JSON5',  ext: 'json5'  },
  { id: 'yaml',   label: 'YAML',   ext: 'yaml'   },
  { id: 'toml',   label: 'TOML',   ext: 'toml'   },
  { id: 'xml',    label: 'XML',    ext: 'xml'    },
  { id: 'csv',    label: 'CSV',    ext: 'csv'    },
  { id: 'tsv',    label: 'TSV',    ext: 'tsv'    },
  { id: 'ndjson', label: 'NDJSON', ext: 'ndjson' }
];

const INPUT_ACCEPT = {
  auto: '.json,.json5,.yaml,.yml,.toml,.xml,.csv,.tsv,.ndjson,.jsonl,text/*',
  json: '.json',
  json5: '.json5',
  yaml: '.yaml,.yml',
  toml: '.toml',
  xml: '.xml',
  csv: '.csv',
  tsv: '.tsv',
  ndjson: '.ndjson,.jsonl',
};

const SAMPLES = {
  json:   `{"name":"Acme","employees":3,"active":true,"tags":["web","mobile"]}`,
  json5:  `{\n  name: 'Acme',\n  /* trailing comma OK */\n  employees: 3,\n  active: true,\n}`,
  yaml:   `name: Acme\nemployees: 3\nactive: true\ntags:\n  - web\n  - mobile\n`,
  toml:   `name = "Acme"\nemployees = 3\nactive = true\ntags = ["web", "mobile"]\n`,
  xml:    `<?xml version="1.0"?>\n<company>\n  <name>Acme</name>\n  <employees>3</employees>\n  <active>true</active>\n  <tags>\n    <tag>web</tag>\n    <tag>mobile</tag>\n  </tags>\n</company>`,
  csv:    `name,employees,active\nAcme,3,true\nBeta,12,false`,
  tsv:    `name\temployees\tactive\nAcme\t3\ttrue\nBeta\t12\tfalse`,
  ndjson: `{"name":"Acme","employees":3}\n{"name":"Beta","employees":12}`
};

/** NUL bytes in the first 4 KB (and no UTF-16 BOM): a binary file, not text data. */
function looksBinary(buffer) {
  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4096));
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) return false;
  return head.includes(0);
}

// ─── UI ──────────────────────────────────────────────────────────────
// Inputs above this size show the progress row from the start of a conversion.
const LARGE_INPUT_CHARS = 100_000;
// Text boxes show at most this much of a file or a result (a 30 MB text box froze the page for minutes); the whole
// text is still converted, copied and downloaded.
const SHOWN_CHARS = 256 * 1024;

export function initDataConverterTab() {
  const c = document.getElementById('tab-data');
  if (!c) return;

  c.innerHTML = `
    <div class="cv-tool" data-cv-tool="data">
      <div class="cv-bar">
        <span class="cv-grp">
          <label class="cv-bar__label" for="dc-from">From</label>
          <select id="dc-from" class="fw-select cv-target">
            <option value="auto" selected>Auto-detect</option>
            ${FORMATS.map((f) => `<option value="${f.id}">${f.label}</option>`).join('')}
          </select>
        </span>
        <button type="button" class="fw-iconbtn cv-swap" id="dc-swap" aria-label="Swap from and to" data-tip="Swap from ↔ to">${icon('arrow-left-right')}</button>
        <span class="cv-grp">
          <label class="cv-bar__label" for="dc-to">To</label>
          <select id="dc-to" class="fw-select cv-target">
            ${FORMATS.map((f) => `<option value="${f.id}"${f.id === 'yaml' ? ' selected' : ''}>${f.label}</option>`).join('')}
          </select>
        </span>
        ${moreOptionsButton('dc-more', 'dc-delimited-options')}
      </div>

      <div id="dc-delimited-options" class="cv-opts" hidden>
        <div class="cv-opts__grid">
          <div class="fw-field">
            <label class="fw-field__label" for="dc-delimiter">CSV delimiter</label>
            <select id="dc-delimiter" class="fw-select">
              <option value="auto" selected>Auto-detect</option>
              <option value="comma">Comma</option>
              <option value="semicolon">Semicolon</option>
              <option value="tab">Tab</option>
              <option value="pipe">Pipe</option>
            </select>
          </div>
          <div class="fw-field">
            <label class="fw-field__label" for="dc-encoding">File encoding</label>
            <select id="dc-encoding" class="fw-select">
              <option value="auto" selected>Auto (UTF-8 / Windows-1252)</option>
              <option value="utf-8">UTF-8</option>
              <option value="windows-1252">Windows-1252</option>
              <option value="iso-8859-1">ISO-8859-1</option>
            </select>
          </div>
          <div class="cv-opts__group">
            <label class="fw-toggle cv-toggle"><input type="checkbox" id="dc-infer-types"><span>Infer numbers, booleans and null<span class="cv-toggle__hint">Off: every value stays text, so IDs and leading zeros are kept.</span></span></label>
          </div>
        </div>
      </div>

      <div class="cv-data">
        <section class="cv-pane" aria-labelledby="dc-in-label" id="dc-in-pane">
          <div class="cv-pane__head">
            <span class="cv-pane__title" id="dc-in-label">Input</span>
            <span class="cv-pane__meta" id="dc-in-meta"></span>
            <span class="fw-spacer"></span>
            <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="dc-sample">Load sample</button>
            <label class="fw-btn fw-btn--ghost fw-btn--sm cv-filebtn">${icon('folder-open')}<span>Open file…</span><input type="file" id="dc-open" accept="${INPUT_ACCEPT.auto}" class="sr-only"></label>
          </div>
          <textarea id="dc-in" class="cv-code code-area" placeholder="Paste or drop data here…" spellcheck="false" aria-labelledby="dc-in-label"></textarea>
        </section>
        <section class="cv-pane" aria-labelledby="dc-out-label">
          <div class="cv-pane__head">
            <span class="cv-pane__title" id="dc-out-label">Output</span>
            <span class="cv-pane__meta" id="dc-info"></span>
            <span class="fw-spacer"></span>
            <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="dc-copy">${icon('copy')}<span>Copy</span></button>
            <button type="button" class="fw-btn fw-btn--primary fw-btn--sm" id="dc-download">${icon('download')}<span>Download</span></button>
          </div>
          ${errorBox('dc-error')}
          ${progressRow({ id: 'dc-progress', fillId: 'dc-progress-fill', textId: 'dc-progress-text', label: 'Preparing conversion…', className: 'fw-progress--thin cv-pane__progress' })}
          <textarea id="dc-out" class="cv-code cv-code--out code-area" readonly spellcheck="false" aria-labelledby="dc-out-label"></textarea>
        </section>
      </div>
    </div>
  `;

  const fromSel = c.querySelector('#dc-from');
  const toSel = c.querySelector('#dc-to');
  const inEl = c.querySelector('#dc-in');
  const outEl = c.querySelector('#dc-out');
  const errBox = c.querySelector('#dc-error');
  const infoBox = c.querySelector('#dc-info');
  const inLabel = c.querySelector('#dc-in-label');
  const inMeta = c.querySelector('#dc-in-meta');
  const outLabel = c.querySelector('#dc-out-label');
  const openInput = c.querySelector('#dc-open');
  const progressBox = c.querySelector('#dc-progress');
  const progressFill = c.querySelector('#dc-progress-fill');
  const progressText = c.querySelector('#dc-progress-text');
  const delimiterSel = c.querySelector('#dc-delimiter');
  const encodingSel = c.querySelector('#dc-encoding');
  const inferTypesInput = c.querySelector('#dc-infer-types');
  const inPane = c.querySelector('#dc-in-pane');
  let convertRun = 0;
  let currentFileBuffer = null;
  let currentFileFormat = null;
  let currentFileName = '';
  // The whole input and result when the text boxes only show their start (null: the boxes hold everything).
  let fullInput = null;
  let fullOutput = null;
  const inputText = () => fullInput ?? inEl.value;
  const outputText = () => fullOutput ?? outEl.value;
  // A large input is shown read-only: an edit to its visible start would silently drop the rest.
  function setInput(text) {
    fullInput = text.length > SHOWN_CHARS ? text : null;
    inEl.readOnly = Boolean(fullInput);
    inEl.value = fullInput ? textSample(text, SHOWN_CHARS) : text;
  }

  const moreOptions = bindMoreOptions(c.querySelector('#dc-more'), c.querySelector('#dc-delimited-options'), () => {
    const parts = [];
    if (delimiterSel.value !== 'auto') parts.push(`${delimiterSel.selectedOptions[0].textContent.toLowerCase()} delimiter`);
    if (encodingSel.value !== 'auto') parts.push(encodingSel.selectedOptions[0].textContent);
    if (inferTypesInput.checked) parts.push('infer types');
    return parts.join(' · ');
  });

  function updateOpenAccept() {
    openInput.accept = INPUT_ACCEPT[fromSel.value] || INPUT_ACCEPT.auto;
  }

  function updateInputMeta() {
    const text = inputText();
    if (!text) { inMeta.textContent = currentFileName || ''; return; }
    const lines = countLines(text);
    const parts = [];
    if (currentFileName) parts.push(currentFileName);
    parts.push(`${formatByteCount(lines)} ${lines === 1 ? 'line' : 'lines'}`);
    if (fullInput) parts.push('first 256 KB shown, read-only');
    inMeta.textContent = parts.join(' · ');
  }

  // G3: a progress row only when a conversion takes longer than ~150 ms (or always for explicit file work).
  let progressTimer = 0;
  function setDataProgress(percent, label) {
    clearTimeout(progressTimer);
    progressBox.classList.remove('hidden');
    progressFill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
    progressText.textContent = label;
  }
  function scheduleDataProgress(run, percent, label) {
    clearTimeout(progressTimer);
    progressTimer = setTimeout(() => {
      if (run === convertRun) setDataProgress(percent, label);
    }, 150);
  }

  function hideDataProgress(run) {
    clearTimeout(progressTimer);
    setTimeout(() => {
      if (run === convertRun) progressBox.classList.add('hidden');
    }, 250);
  }

  // Copy and Download only work on a result; they stay off while the output is empty.
  const copyBtn = c.querySelector('#dc-copy');
  const downloadBtn = c.querySelector('#dc-download');
  function setOutput(text, info = '') {
    fullOutput = text.length > SHOWN_CHARS ? text : null;
    const shown = fullOutput ? textSample(text, SHOWN_CHARS) : text;
    if (outEl.value !== shown) outEl.value = shown;
    infoBox.textContent = info;
    copyBtn.disabled = !text;
    downloadBtn.disabled = !text;
  }
  function clearError() {
    errBox.classList.add('hidden');
    errBox.textContent = '';
  }

  // The previous output stays on screen until the new one is ready (no blank flash per keystroke or option).
  async function doConvert(options = {}) {
    clearTimeout(convertTimer);
    convertTimer = 0;
    const run = ++convertRun;
    const showProgress = Boolean(options.progress);
    updateInputMeta();
    const text = inputText();
    if (!text.trim()) {
      clearError();
      setOutput('');
      clearTimeout(progressTimer);
      progressBox.classList.add('hidden');
      return;
    }
    let src = fromSel.value;
    if (src === 'auto') src = currentFileFormat || detectFormat(text) || 'json';
    const dst = toSel.value;
    inLabel.textContent = `Input (${src})`;
    outLabel.textContent = `Output (${dst})`;
    // The conversion runs in a worker (data-convert-client.js): the page stays responsive and a newer conversion
    // stops this one. Large inputs show the progress row from the start, small ones only after ~150 ms (G3).
    const large = text.length > LARGE_INPUT_CHARS;
    const label = `Converting ${src.toUpperCase()} to ${dst.toUpperCase()}…`;
    try {
      if (showProgress || large) setDataProgress(options.percent || 18, options.label || label);
      else scheduleDataProgress(run, 30, label);
      const start = options.percent || 18;
      const { out, lines, bytes } = await runDataConversion({
        text,
        src,
        dst,
        options: { delimiter: delimiterSel.value, inferTypes: inferTypesInput.checked },
        onProgress: ({ stage, fraction }) => {
          if (run !== convertRun || !(showProgress || large)) return;
          if (stage === 'parse') setDataProgress(start + (68 - start) * fraction, `Reading ${src.toUpperCase()}…`);
          else setDataProgress(68 + 24 * fraction, `Writing ${dst.toUpperCase()}…`);
        },
      });
      if (run !== convertRun) return;
      clearError();
      // A result too large to show whole: its start is shown, Copy and Download take all of it.
      setOutput(out, `${src} → ${dst} · ${formatByteCount(lines)} lines · ${formatByteCount(bytes)} bytes${out.length > SHOWN_CHARS ? ' · first 256 KB shown' : ''}`);
      if (showProgress || large) setDataProgress(100, 'Done');
    } catch (err) {
      if (run !== convertRun || err?.name === 'AbortError') return;
      errBox.textContent = `${err.name || 'Error'}: ${err.message}`;
      errBox.classList.remove('hidden');
      setOutput('');
    } finally {
      if (run === convertRun) hideDataProgress(run);
    }
  }
  let convertTimer = 0;

  inEl.addEventListener('input', () => {
    convertRun++;
    currentFileBuffer = null;
    currentFileFormat = null;
    currentFileName = '';
    clearTimeout(progressTimer);
    progressBox.classList.add('hidden');
    updateInputMeta();
    clearTimeout(convertTimer);
    convertTimer = setTimeout(() => doConvert(), 250);
  });
  // Copy/Download right after typing use the text as it is now, not the output from before the last keystroke.
  const flushPending = async () => {
    if (convertTimer) await doConvert();
  };
  fromSel.addEventListener('change', () => {
    updateOpenAccept();
    doConvert();
  });
  toSel.addEventListener('change', doConvert);
  delimiterSel.addEventListener('change', () => { moreOptions.refresh(); doConvert(); });
  inferTypesInput.addEventListener('change', () => { moreOptions.refresh(); doConvert(); });
  encodingSel.addEventListener('change', () => {
    moreOptions.refresh();
    if (!currentFileBuffer) return;
    setInput(decodeTextBuffer(currentFileBuffer, encodingSel.value));
    doConvert({ progress: true, label: 'Decoding file…' });
  });

  c.querySelector('#dc-swap').addEventListener('click', () => {
    // Swap inputs/outputs: current output becomes new input, from↔to swap.
    const newFrom = toSel.value;
    // Map "auto" back to a format using the currently-detected one
    const currentSrc = fromSel.value === 'auto' ? (detectFormat(inputText()) || 'json') : fromSel.value;
    currentFileBuffer = null;
    currentFileFormat = null;
    currentFileName = '';
    setInput(outputText());
    fromSel.value = newFrom;
    toSel.value = currentSrc;
    updateOpenAccept();
    doConvert();
  });

  c.querySelector('#dc-sample').addEventListener('click', () => {
    const src = fromSel.value === 'auto' ? 'json' : fromSel.value;
    currentFileBuffer = null;
    currentFileFormat = null;
    currentFileName = '';
    setInput(SAMPLES[src] || SAMPLES.json);
    doConvert();
  });

  async function openDataFile(f) {
    if (!f) return;
    const run = ++convertRun;
    currentFileBuffer = null;
    currentFileFormat = null;
    currentFileName = '';
    setDataProgress(12, `Reading ${f.name}…`);
    try {
      const fileBuffer = await readFileAsArrayBuffer(f);
      if (run !== convertRun) return;
      if (looksBinary(fileBuffer)) {
        throw new Error(`${f.name} is not a text data file. Spreadsheets (XLSX, ODS) open in the Tables tab.`);
      }
      currentFileBuffer = fileBuffer;
      currentFileName = f.name;
      const text = decodeTextBuffer(fileBuffer, encodingSel.value);
      setInput(text);
      // Auto-detect based on extension if user hasn't picked one
      const ext = f.name.toLowerCase().split('.').pop();
      const map = { yml: 'yaml', jsonl: 'ndjson' };
      const detected = map[ext] || ext;
      if (fromSel.value === 'auto' && FORMATS.some((x) => x.id === detected)) currentFileFormat = detected;
      await doConvert({ progress: true, percent: 44, label: 'Converting data…' });
    } catch (err) {
      if (run === convertRun) {
        errBox.textContent = `${err.name || 'Error'}: ${err.message}`;
        errBox.classList.remove('hidden');
        setOutput('');
        hideDataProgress(run);
      }
    }
  }

  openInput.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    try {
      await openDataFile(f);
    } finally {
      openInput.value = '';
    }
  });

  // Files dropped on the input pane are read like "Open file…" (text drops keep the browser default).
  inPane.addEventListener('dragover', (event) => {
    if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    inPane.classList.add('is-over');
  });
  inPane.addEventListener('dragleave', (event) => {
    if (!inPane.contains(event.relatedTarget)) inPane.classList.remove('is-over');
  });
  inPane.addEventListener('drop', (event) => {
    inPane.classList.remove('is-over');
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    openDataFile(file);
  });

  copyBtn.addEventListener('click', async () => {
    await flushPending();
    if (!outputText()) { showToast('Nothing to copy', 'info'); return; }
    copyToClipboard(outputText());
  });
  downloadBtn.addEventListener('click', async () => {
    await flushPending();
    if (!outputText()) { showToast('Nothing to download', 'info'); return; }
    const ext = FORMATS.find((f) => f.id === toSel.value)?.ext || 'txt';
    const mime = ext === 'json' ? 'application/json'
               : ext === 'xml' ? 'application/xml'
               : ext === 'csv' ? 'text/csv'
               : ext === 'tsv' ? 'text/tab-separated-values'
               : 'text/plain';
    const base = currentFileName ? (getBaseName(currentFileName) || 'converted') : 'converted';
    downloadBlob(new Blob([outputText()], { type: `${mime};charset=utf-8` }), `${base}.${ext}`);
  });

  // Initial sample
  updateOpenAccept();
  enhance(c);
  setInput(SAMPLES.json);
  doConvert();
}
