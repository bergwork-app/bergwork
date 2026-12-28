import { createIntake, errorBox, formatByteCount, icon, progressRow } from './ui.js';
import { showToast } from '../../../assets/toast.js';
import { downloadBlob, readFileAsArrayBuffer, getBaseName, getExtension } from '../../../assets/utils.js';
import { decodeTextBuffer, detectDelimiter } from './delimited-data.js';
import { parseJsonData, parseNdjsonData, stringifyJsonData } from './json-data.js';

const INPUTS = [
  { id: 'auto', label: 'Auto-detect' },
  { id: 'xlsx', label: 'XLSX' },
  { id: 'xls', label: 'XLS' },
  { id: 'ods', label: 'ODS' },
  { id: 'csv', label: 'CSV' },
  { id: 'tsv', label: 'TSV' },
  { id: 'json', label: 'JSON' },
  { id: 'ndjson', label: 'NDJSON / JSONL' },
];

const OUTPUTS = [
  { id: 'xlsx', label: 'XLSX', ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { id: 'ods', label: 'ODS', ext: 'ods', mime: 'application/vnd.oasis.opendocument.spreadsheet' },
  { id: 'csv', label: 'CSV', ext: 'csv', mime: 'text/csv' },
  { id: 'tsv', label: 'TSV', ext: 'tsv', mime: 'text/tab-separated-values' },
  { id: 'json', label: 'JSON', ext: 'json', mime: 'application/json' },
  { id: 'ndjson', label: 'NDJSON', ext: 'ndjson', mime: 'application/x-ndjson' },
  { id: 'html', label: 'HTML table', ext: 'html', mime: 'text/html' },
];

const INPUT_ACCEPT = {
  auto: {
    accept: ['.xlsx', '.xls', '.ods', '.csv', '.tsv', '.json', '.ndjson', '.jsonl'],
    label: 'XLSX, XLS, ODS, CSV, TSV, JSON, NDJSON'
  },
  xlsx: { accept: ['.xlsx'], label: 'XLSX' },
  xls: { accept: ['.xls'], label: 'XLS' },
  ods: { accept: ['.ods'], label: 'ODS' },
  csv: { accept: ['.csv'], label: 'CSV' },
  tsv: { accept: ['.tsv'], label: 'TSV' },
  json: { accept: ['.json'], label: 'JSON' },
  ndjson: { accept: ['.ndjson', '.jsonl'], label: 'NDJSON, JSONL' },
};

const SINGLE_SHEET_TARGETS = new Set(['csv', 'tsv', 'json', 'ndjson']);

let _xlsxReady = false;

async function ensureXlsx() {
  if (_xlsxReady) return;
  const { XLSX } = await import('./vendor/table-formats.js');
  window.XLSX = XLSX;
  _xlsxReady = true;
}

export function initTableConverterTab() {
  const c = document.getElementById('tab-table-convert');
  if (!c) return;

  c.innerHTML = `
    <div class="cv-tool" data-cv-tool="table-convert">
      <div class="cv-bar">
        <span class="cv-grp">
          <label class="cv-bar__label" for="tc-from">From</label>
          <select id="tc-from" class="fw-select cv-target">
            ${INPUTS.map((f) => `<option value="${f.id}">${f.label}</option>`).join('')}
          </select>
        </span>
        <span class="cv-arrow fw-faint" aria-hidden="true">${icon('arrow-right')}</span>
        <span class="cv-grp">
          <label class="cv-bar__label" for="tc-to">To</label>
          <select id="tc-to" class="fw-select cv-target">
            ${OUTPUTS.map((f) => `<option value="${f.id}"${f.id === 'csv' ? ' selected' : ''}>${f.label}</option>`).join('')}
          </select>
        </span>
      </div>

      <div id="tc-drop" class="cv-intake-host"></div>
      <div id="tc-file" class="fw-items cv-items hidden">
        <div class="fw-item cv-item cv-item--action">
          <div class="fw-item__thumb fw-item__thumb--icon">${icon('file-spreadsheet', { size: 20 })}</div>
          <div class="fw-item__main">
            <div class="fw-item__name" id="tc-file-name"></div>
            <div class="fw-item__meta" id="tc-info"></div>
          </div>
          <div class="fw-item__actions">
            <button class="fw-btn fw-btn--primary" id="tc-convert" disabled>${icon('download')}<span>Convert &amp; download</span></button>
          </div>
        </div>
      </div>
      ${progressRow({ id: 'tc-progress', fillId: 'tc-progress-fill', textId: 'tc-progress-text', label: 'Preparing conversion…' })}
      ${errorBox('tc-error')}
      <p id="tc-note" class="cv-note-line fw-muted hidden" role="status"></p>
    </div>
  `;

  const fromSel = c.querySelector('#tc-from');
  const toSel = c.querySelector('#tc-to');
  const convertBtn = c.querySelector('#tc-convert');
  const info = c.querySelector('#tc-info');
  const fileCard = c.querySelector('#tc-file');
  const fileNameEl = c.querySelector('#tc-file-name');
  const note = c.querySelector('#tc-note');
  const error = c.querySelector('#tc-error');
  const progress = c.querySelector('#tc-progress');
  const progressFill = c.querySelector('#tc-progress-fill');
  const progressText = c.querySelector('#tc-progress-text');
  let currentFile = null;
  let conversionRun = 0;

  function invalidateResult() {
    conversionRun++;
    error.textContent = '';
    error.classList.add('hidden');
    progress.classList.add('hidden');
    note.classList.add('hidden');
    note.textContent = '';
    convertBtn.disabled = !currentFile;
  }

  const dropzone = createIntake(c.querySelector('#tc-drop'), {
    accept: INPUT_ACCEPT.auto.accept,
    acceptLabel: INPUT_ACCEPT.auto.label,
    multiple: false,
    title: 'Choose a spreadsheet',
    compactTitle: 'Choose another spreadsheet',
    iconName: 'sheet',
    onFiles: (files) => {
      currentFile = files[0];
      // The file's own format wins over a different "From" pick (phone pickers ignore the accept filter).
      const ext = normalizeFormat(getExtension(currentFile.name));
      if (fromSel.value !== 'auto' && ext !== fromSel.value && INPUTS.some((f) => f.id === ext)) {
        fromSel.value = ext;
        updateInputAccept();
      }
      invalidateResult();
      fileNameEl.textContent = currentFile.name;
      fileNameEl.title = currentFile.name;
      info.textContent = `${formatByteCount(currentFile.size)} bytes`;
      fileCard.classList.remove('hidden');
      dropzone.setCompact(true);
      convertBtn.disabled = false;
    },
  });

  function updateInputAccept() {
    const meta = INPUT_ACCEPT[fromSel.value] || INPUT_ACCEPT.auto;
    // Any table file is taken; its own format then sets "From".
    dropzone.setAccept(INPUT_ACCEPT.auto.accept, meta.label);
  }

  fromSel.addEventListener('change', () => {
    updateInputAccept();
    invalidateResult();
  });
  toSel.addEventListener('change', invalidateResult);
  updateInputAccept();

  convertBtn.addEventListener('click', async () => {
    if (!currentFile) return;
    const file = currentFile;
    const run = ++conversionRun;
    error.classList.add('hidden');
    note.classList.add('hidden');
    setTableProgress(10, 'Reading source table…');
    convertBtn.disabled = true;
    try {
      const source = fromSel.value === 'auto' ? normalizeFormat(getExtension(file.name)) : fromSel.value;
      const target = toSel.value;
      const workbook = await readWorkbook(file, source);
      if (run !== conversionRun) return;
      setTableProgress(64, `Writing ${OUTPUTS.find((f) => f.id === target)?.label || target}…`);
      const out = await writeWorkbook(workbook, target);
      if (run !== conversionRun) return;
      setTableProgress(92, 'Preparing download…');
      const base = getBaseName(file.name) || 'table';
      downloadBlob(out.blob, `${base}.${out.ext}`);
      showToast('Table converted & downloaded', 'success');
      const skipped = SINGLE_SHEET_TARGETS.has(target) ? workbook.sheets.length - 1 : 0;
      if (skipped > 0) {
        note.textContent = `${OUTPUTS.find((f) => f.id === target)?.label || target} holds one sheet, so only the first sheet “${workbook.sheets[0].name}” was converted (${skipped} more ${skipped === 1 ? 'sheet was' : 'sheets were'} skipped).`;
        note.classList.remove('hidden');
      }
    } catch (err) {
      if (run !== conversionRun) return;
      console.error('[table-converter] failed', err);
      error.textContent = `${err.name || 'Error'}: ${err.message}`;
      error.classList.remove('hidden');
    } finally {
      if (run !== conversionRun) return;
      setTableProgress(100, 'Done');
      setTimeout(() => progress.classList.add('hidden'), 250);
      convertBtn.disabled = !currentFile;
    }
  });

  function setTableProgress(percent, label) {
    progress.classList.remove('hidden');
    progressFill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
    progressText.textContent = label;
  }
}

function normalizeFormat(ext) {
  const e = String(ext || '').toLowerCase();
  if (e === 'jsonl') return 'ndjson';
  return e;
}

async function readWorkbook(file, format) {
  const fmt = normalizeFormat(format);
  if (fmt === 'csv' || fmt === 'tsv') {
    const text = decodeTextBuffer(await readFileAsArrayBuffer(file));
    const delimiter = fmt === 'tsv' ? '\t' : (detectDelimiter(text) || ',');
    return {
      sheets: [{ name: 'Sheet1', rows: parseDelimited(text, delimiter) }],
    };
  }
  if (fmt === 'json' || fmt === 'ndjson') {
    const text = decodeTextBuffer(await readFileAsArrayBuffer(file));
    return { sheets: [{ name: 'Sheet1', rows: jsonToRows(text, fmt) }] };
  }
  if (fmt === 'xlsx' || fmt === 'xls' || fmt === 'ods') {
    await ensureXlsx();
    const buf = await readFileAsArrayBuffer(file);
    const wb = window.XLSX.read(buf, { type: 'array' });
    return {
      sheets: wb.SheetNames.map((name) => ({
        name,
        rows: window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, blankrows: false, defval: '' }),
      })),
    };
  }
  throw new Error(`Unsupported table source: .${fmt}`);
}

async function writeWorkbook(workbook, target) {
  const fmt = normalizeFormat(target);
  const first = workbook.sheets[0] || { name: 'Sheet1', rows: [] };
  if (fmt === 'csv' || fmt === 'tsv') {
    const delimiter = fmt === 'tsv' ? '\t' : ',';
    const mime = fmt === 'tsv' ? 'text/tab-separated-values' : 'text/csv';
    return { blob: new Blob([serializeDelimited(first.rows, delimiter)], { type: `${mime};charset=utf-8` }), ext: fmt };
  }
  if (fmt === 'json') {
    const data = rowsToRecords(first.rows);
    return { blob: new Blob([stringifyJsonData(data, 2)], { type: 'application/json;charset=utf-8' }), ext: 'json' };
  }
  if (fmt === 'ndjson') {
    const data = rowsToRecords(first.rows).map((row) => stringifyJsonData(row)).join('\n');
    return { blob: new Blob([data], { type: 'application/x-ndjson;charset=utf-8' }), ext: 'ndjson' };
  }
  if (fmt === 'xlsx' || fmt === 'ods' || fmt === 'html') {
    await ensureXlsx();
    const wb = window.XLSX.utils.book_new();
    for (const sheet of workbook.sheets) {
      // Integers beyond 2^53 from JSON go in as text: a spreadsheet number keeps only 15 digits.
      const rows = sheet.rows.map((row) => row.map((cell) => (typeof cell === 'bigint' ? String(cell) : cell)));
      const ws = window.XLSX.utils.aoa_to_sheet(rows);
      window.XLSX.utils.book_append_sheet(wb, ws, (sheet.name || 'Sheet1').slice(0, 31));
    }
    const bookType = fmt === 'html' ? 'html' : fmt;
    const out = window.XLSX.write(wb, { bookType, type: 'array' });
    const meta = OUTPUTS.find((f) => f.id === fmt);
    return { blob: new Blob([out], { type: `${meta.mime};charset=utf-8` }), ext: meta.ext };
  }
  throw new Error(`Unsupported table target: ${fmt}`);
}

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === delimiter) { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += ch;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
  return rows;
}

function serializeDelimited(rows, delimiter) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return s.includes('"') || s.includes(delimiter) || /[\r\n]/.test(s)
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };
  return rows.map((row) => row.map(esc).join(delimiter)).join('\n') + '\n';
}

function jsonToRows(text, format) {
  const data = format === 'ndjson' ? parseNdjsonData(text, 'Invalid NDJSON line') : parseJsonData(text);

  if (Array.isArray(data) && data.every((row) => Array.isArray(row))) return data;
  const records = Array.isArray(data) ? data : [data];
  const keys = [];
  const seen = new Set();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      if (!seen.has('value')) { seen.add('value'); keys.push('value'); }
      continue;
    }
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) { seen.add(key); keys.push(key); }
    }
  }
  return [keys, ...records.map((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return [stringifyJsonData(record)];
    return keys.map((key) => {
      const value = record[key];
      return value && typeof value === 'object' ? stringifyJsonData(value) : value ?? '';
    });
  })];
}

function rowsToRecords(rows) {
  if (!rows.length) return [];
  const [headersRaw, ...body] = rows;
  const counts = new Map();
  const headers = headersRaw.map((h, i) => {
    const base = String(h ?? '').trim() || `Column ${i + 1}`;
    const count = (counts.get(base) || 0) + 1;
    counts.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
  return body.map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i] ?? ''])));
}
