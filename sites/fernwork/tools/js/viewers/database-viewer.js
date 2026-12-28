/**
 * Fernwork — Database Viewer
 *
 * Single viewer that handles two very different worlds of "database" files:
 *
 *   - **SQLite** (`.sqlite`, `.sqlite3`, `.db`)  — opened with `sql.js`
 *     (MIT), a WASM port of SQLite. In-memory, read-only unless the user
 *     exports the DB again.
 *
 *   - **Analytics formats** (`.csv`, `.tsv`, `.json`, `.ndjson`, `.parquet`,
 *     `.arrow`) — opened with **DuckDB-WASM** (MIT). DuckDB is an in-process
 *     OLAP engine that reads all of these natively. The file is registered
 *     as a virtual table and the user can run arbitrary SQL on it (including
 *     cross-joins across multiple uploaded files).
 *
 * Both engines share a common UI: left sidebar lists the available tables,
 * top bar has a SQL textarea + "Run" button, result area shows the first
 * 500 rows with CSV export.
 *
 * DuckDB-WASM is only initialised once the user drops an analytics file (to
 * avoid the ~5 MB download for SQLite-only users). Once loaded, it is
 * cached by the browser.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { saveViewerFile, loadViewerFile, clearViewerFile, showViewerSpinner, hideViewerSpinner, bootstrapViewerWithRestore } from '../../../assets/viewer-session.js';
import { showToast } from '../../../assets/toast.js';
import { showToastIfVisible } from '../../../assets/viewer-session.js';
import { readFileAsArrayBuffer, readFileAsText, loadScript, downloadBlob, getExtension, getBaseName } from '../../../assets/utils.js';
import { frameHtml, mountFrame, btnHtml, mirrorButtons, formatInt, icon as kitIcon, dropMessage } from './geo-frame.js';
import { insertArrowIpc } from './database-formats.js';

const SQLITE_EXTS = ['sqlite', 'sqlite3', 'db'];
const DUCKDB_EXTS = ['csv', 'tsv', 'json', 'ndjson', 'parquet', 'arrow'];

export function initDatabaseViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  c.innerHTML = frameHtml({
    id: 'database',
    label: 'Database',
    fileIcon: 'database',
    dropAttrs: 'id="dbv-drop" class="gv-empty hidden"',
    shellAttrs: 'id="dbv-shell" class="gv-frame fw-workbench dv-frame dbv-frame hidden"',
    tools: `<span class="dv-badge dbv-engine-badge" id="dbv-engine" title="Query engine"></span>`,
    end: `
      ${btnHtml({ id: 'dbv-add-file', cls: 'gv-hide-mobile', icon: 'file-plus', label: 'Add file', title: 'Add another file to the session (join across files)' })}
      ${btnHtml({ id: 'dbv-export', icon: 'download', label: 'Export', title: 'Export the last result', attrs: 'data-export aria-haspopup="menu" aria-expanded="false" disabled', cls: 'gv-export' })}`,
    list: `
      <p class="gv-hint dbv-tables-head"><span class="dbv-side-count" id="dbv-table-count"></span></p>
      <div id="dbv-tables" class="dbv-tables" role="list"></div>
      <p class="dbv-help"><strong>SQLite:</strong> .sqlite, .sqlite3, .db<br><strong>DuckDB:</strong> .parquet, .arrow, .csv, .tsv, .json, .ndjson<br>Add more files to join across them.</p>`,
    listTitle: 'Tables',
    stage: `
      <div class="dbv-main">
        <div class="dbv-query-bar">
          <textarea class="dbv-query" id="dbv-query" aria-label="SQL query" placeholder="SQL query, e.g. SELECT * FROM my_table"></textarea>
          <button type="button" class="fw-btn fw-btn--primary" id="dbv-run" title="Run (Ctrl+Enter)">Run</button>
        </div>
        <div class="dbv-result-wrap" id="dbv-result"><div class="xv-empty">Pick a table under Tables, or write a query.</div></div>
      </div>`,
    status: `<span class="fw-statusbar__item" id="dbv-status" aria-live="polite"></span>`,
    bottom: [
      { id: 'tables', icon: 'sheet', label: 'Tables', panel: 'list' },
      { id: 'add', icon: 'file-plus', label: 'Add file', attrs: 'data-mirror="#dbv-add-file"' },
    ],
  });

  const shell = c.querySelector('#dbv-shell');
  const dropEl = c.querySelector('#dbv-drop');
  const queryEl = c.querySelector('#dbv-query');
  const resultEl = c.querySelector('#dbv-result');
  const tablesEl = c.querySelector('#dbv-tables');
  const tableCountEl = c.querySelector('#dbv-table-count');
  const statusEl = c.querySelector('#dbv-status');
  const engineBadge = c.querySelector('#dbv-engine');
  const fileLabel = c.querySelector('.gv-file__name');
  fileLabel.id = 'dbv-file';
  const exportBtn = c.querySelector('#dbv-export');
  // One Export trigger; both formats need a result. (Kept as two flags so the engine code below stays as it was.)
  const exportCsvBtn = { set disabled(v) { exportBtn.disabled = v; } };
  const exportJsonBtn = { set disabled(v) { exportBtn.disabled = v; } };
  let frame = null;
  frame = mountFrame(c, {
    viewerId: 'database',
    onClose: () => closeSession(),
    exportItems: () => [
      { group: 'Last result', items: [
        { label: 'CSV', icon: 'file-spreadsheet', sub: `${resultBase()}.csv · ${resultRowsLabel()}`, id: 'dbv-export-csv', onSelect: () => exportCsv() },
        { label: 'JSON', icon: 'file-json', sub: `${resultBase()}.json · ${resultRowsLabel()}`, id: 'dbv-export-json', onSelect: () => exportJson() },
      ] },
    ],
  });
  mirrorButtons(c);
  const resultRowsLabel = () => (lastResult ? `${formatInt(lastResult.values.length)} row${lastResult.values.length === 1 ? '' : 's'}, all columns` : 'Run a query first');
  // Export names: the table for a table preview, "<file>-query" for anything else (it was always "result.csv").
  let lastResultQuery = '';
  const resultBase = () => {
    const table = /^\s*select\s+\*\s+from\s+"([^"]+)"/i.exec(lastResultQuery)?.[1];
    const base = table || `${getBaseName(loadedFiles[0]?.name || 'database')}-query`;
    return base.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'result';
  };
  const setFileLabel = (text) => { frame?.setFile(text); fileLabel.textContent = text; };

  /** @type {'sqlite'|'duckdb'|null} */
  let engine = null;
  let sqliteDB = null;
  let duckdbConn = null;
  let duckdbInstance = null;
  let lastResult = null; // { columns: string[], values: any[][] }
  let queryGeneration = 0;
  const loadedFiles = []; // { name, tableName }

  function resetQueryState() {
    queryGeneration++;
    queryEl.value = '';
    resultEl.innerHTML = '<div class="xv-empty">Pick a table under Tables, or write a query.</div>';
    lastResult = null;
    exportCsvBtn.disabled = true;
    exportJsonBtn.disabled = true;
    statusEl.textContent = '';
  }

  // ─── Engine setup ──────────────────────────────────────────────
  async function ensureSqlJs() {
    if (window.SQL) return window.SQL;
    await loadScript('/tools/vendor/sql.js-1.10.2/sql-wasm.js');
    window.SQL = await window.initSqlJs({
      locateFile: (f) => `/tools/vendor/sql.js-1.10.2/${f}`
    });
    return window.SQL;
  }

  async function ensureDuckDB() {
    if (duckdbInstance) return duckdbInstance;
    statusEl.textContent = 'Loading DuckDB (~5 MB WASM)…';
    try {
      const duckdb = await import('../../vendor/duckdb-1.28.0/duckdb-browser.js');
      const base = new URL('/tools/vendor/duckdb-1.28.0/', location.origin).href;
      const bundle = await duckdb.selectBundle({
        mvp: { mainModule: `${base}duckdb-mvp.wasm`, mainWorker: `${base}duckdb-browser-mvp.worker.js` },
        eh: { mainModule: `${base}duckdb-eh.wasm`, mainWorker: `${base}duckdb-browser-eh.worker.js` },
      });
      const worker = new Worker(bundle.mainWorker);
      const logger = new duckdb.ConsoleLogger();
      const db = new duckdb.AsyncDuckDB(logger, worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      duckdbConn = await db.connect();
      duckdbInstance = db;
      statusEl.textContent = '';
      return db;
    } catch (err) {
      statusEl.textContent = '';
      console.error('[database-viewer] DuckDB init failed', err);
      throw new Error(`DuckDB could not load: ${err.message || err}`);
    }
  }

  // ─── Table listing ─────────────────────────────────────────────
  async function refreshTables() {
    let rows = [];
    if (engine === 'sqlite' && sqliteDB) {
      const r = sqliteDB.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
      rows = r.length && r[0].values.length ? r[0].values.map(([n]) => ({ name: n })) : [];
      for (const row of rows) {
        const q = sqliteDB.exec(`PRAGMA table_info("${row.name}")`);
        row.cols = q.length ? q[0].values.length : 0;
      }
    } else if (engine === 'duckdb' && duckdbConn) {
      const tables = await duckdbConn.query("SELECT table_name FROM information_schema.tables WHERE table_schema='main' ORDER BY table_name");
      rows = tables.toArray().map((r) => ({ name: r.table_name }));
      for (const row of rows) {
        const cols = await duckdbConn.query(`SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_name='${row.name.replace(/'/g, "''")}'`);
        row.cols = Number(cols.toArray()[0].c || 0);
      }
    }
    tableCountEl.textContent = rows.length ? `${rows.length} table${rows.length === 1 ? '' : 's'} · click one to show its rows` : '';
    tablesEl.innerHTML = rows.map((r) =>
      `<button type="button" role="listitem" class="dbv-table-row" data-table="${escapeAttr(r.name)}">${kitIcon('sheet', { size: 14 })}<span class="dbv-table-row__name">${escapeHtml(r.name)}</span><span class="dbv-table-cols">${r.cols} col${r.cols === 1 ? '' : 's'}</span></button>`
    ).join('') || '<div class="gv-muted">(no tables)</div>';
    tablesEl.querySelectorAll('[data-table]').forEach((el) => {
      el.addEventListener('click', () => {
        frame?.closeSheet();
        showTable(el);
      });
    });
  }
  function showTable(el) {
    const q = `SELECT * FROM "${el.dataset.table}" LIMIT 200`;
    queryEl.value = q;
    tablesEl.querySelectorAll('.is-active').forEach((x) => x.classList.remove('is-active'));
    el.classList.add('is-active');
    return runQuery(q);
  }

  // ─── Queries ───────────────────────────────────────────────────
  async function runQuery(q) {
    const generation = ++queryGeneration;
    lastResultQuery = q;
    try {
      if (engine === 'sqlite') {
        const results = sqliteDB.exec(q);
        if (generation !== queryGeneration) return;
        if (!results.length) {
          resultEl.innerHTML = '<div class="dbv-note">Query ran — no rows returned.</div>';
          lastResult = null; exportCsvBtn.disabled = true; exportJsonBtn.disabled = true;
          statusEl.textContent = '0 rows';
          await refreshTables(); // DDL might have changed the schema
          return;
        }
        const { columns, values } = results[0];
        renderResult(columns, values);
      } else if (engine === 'duckdb') {
        const tbl = await duckdbConn.query(q);
        if (generation !== queryGeneration) return;
        const fields = tbl.schema.fields.map((f) => f.name);
        const rows = tbl.toArray().map((r) => fields.map((f) => {
          const v = r[f];
          if (v && typeof v === 'bigint') return v.toString();
          return v;
        }));
        renderResult(fields, rows);
      }
    } catch (err) {
      if (generation !== queryGeneration) return;
      resultEl.innerHTML = `<div class="dbv-error" role="alert">${escapeHtml(err.message || String(err))}</div>`;
      lastResult = null; exportCsvBtn.disabled = true; exportJsonBtn.disabled = true;
      statusEl.textContent = 'Query failed';
    }
  }

  function renderResult(columns, values) {
    lastResult = { columns, values };
    exportCsvBtn.disabled = false;
    exportJsonBtn.disabled = false;
    const shown = values.slice(0, 500);
    let html = `<div style="padding:0;"><table class="tblv-table"><thead><tr><th class="tblv-rownum">#</th>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>`;
    for (let r = 0; r < shown.length; r++) {
      html += `<tr><td class="tblv-rownum">${r + 1}</td>` + shown[r].map((v) => {
        if (v === null || v === undefined) return '<td><em class="text-tertiary">NULL</em></td>';
        const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `<td title="${escapeAttr(str)}">${escapeHtml(str.slice(0, 500))}</td>`;
      }).join('') + '</tr>';
    }
    html += '</tbody></table></div>';
    if (values.length > 500) html += `<div class="dbv-note">Showing first 500 of ${formatInt(values.length)} rows. Export to get the full result.</div>`;
    resultEl.innerHTML = html;
    statusEl.textContent = `${formatInt(values.length)} row${values.length === 1 ? '' : 's'}`;
  }

  function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function escapeAttr(s) { return escapeHtml(s); }

  // ─── File loading ──────────────────────────────────────────────
  async function loadSqliteFile(file) {
    const SQL = await ensureSqlJs();
    const buf = await readFileAsArrayBuffer(file);
    const nextDB = new SQL.Database(new Uint8Array(buf));
    sqliteDB?.close?.();
    sqliteDB = nextDB;
    engine = 'sqlite';
    engineBadge.textContent = 'SQLite';
    setFileLabel(file.name);
    loadedFiles.length = 0;
    loadedFiles.push({ name: file.name, tableName: null });
    resetQueryState();
    await refreshTables();
    await showFirstTable();
  }
  /** A freshly opened database shows its first table, not an empty result (nothing to "click" on phones). */
  async function showFirstTable() {
    const first = tablesEl.querySelector('[data-table]');
    if (first && !lastResult && !queryEl.value.trim()) await showTable(first);
  }

  function sanitizeTableName(name) {
    return name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^(\d)/, '_$1') || 'tbl';
  }

  async function loadDuckFile(file) {
    if (engine === 'sqlite') {
      // Mixed mode not supported — warn and switch
      showToast('Switching engine to DuckDB — SQLite session closed.', 'info');
      sqliteDB?.close?.(); sqliteDB = null;
    }
    engine = 'duckdb';
    engineBadge.textContent = 'DuckDB';
    await ensureDuckDB();
    const buf = await readFileAsArrayBuffer(file);
    const ext = getExtension(file.name);
    const baseName = sanitizeTableName(getBaseName(file.name));
    const tblName = sanitizeTableName(baseName);

    if (ext === 'json' || ext === 'ndjson') {
      // DuckDB-WASM's JSON reader lives in the `json` extension, which
      // can't always auto-load from the browser (strict CSPs, offline use,
      // outbound HTTPS restrictions in the Worker). Convert client-side
      // into CSV and use the built-in `read_csv_auto` — that always works.
      await registerJsonAsCsv(tblName, buf, ext);
    } else if (ext === 'arrow') {
      await duckdbConn.query(`DROP TABLE IF EXISTS "${tblName}"`);
      await insertArrowIpc(duckdbConn, buf, tblName);
    } else {
      const virtName = `${baseName}.${ext}`;
      await duckdbInstance.registerFileBuffer(virtName, new Uint8Array(buf));
      let createSql;
      if (ext === 'parquet') createSql = `CREATE OR REPLACE TABLE "${tblName}" AS SELECT * FROM read_parquet('${virtName}')`;
      else if (ext === 'csv' || ext === 'tsv') {
        const delim = ext === 'tsv' ? '\t' : ',';
        createSql = `CREATE OR REPLACE TABLE "${tblName}" AS SELECT * FROM read_csv_auto('${virtName}', delim='${delim}', header=true)`;
      } else throw new Error(`Unsupported format: .${ext}`);
      await duckdbConn.query(createSql);
    }

    loadedFiles.push({ name: file.name, tableName: tblName });
    setFileLabel(loadedFiles.map((f) => f.name).join(', '));
    await refreshTables();
    showToast(`Registered as table "${tblName}"`, 'success');
  }

  /**
   * Normalize arbitrary JSON/NDJSON into a rectangular table and register
   * it with DuckDB as CSV. The `json` extension is avoided entirely — CSV
   * parsing is in DuckDB-WASM's core and never needs a network fetch.
   */
  async function registerJsonAsCsv(tblName, arrayBuffer, ext) {
    const text = new TextDecoder().decode(arrayBuffer).trim();
    if (!text) throw new Error('JSON file is empty.');

    let records;
    if (ext === 'ndjson') {
      records = text.split(/\r?\n/).filter(Boolean).map((line, i) => {
        try { return JSON.parse(line); }
        catch (err) { throw new Error(`Invalid NDJSON line ${i + 1}: ${err.message}`); }
      });
    } else {
      let data;
      try { data = JSON.parse(text); }
      catch (err) { throw new Error(`Invalid JSON: ${err.message}`); }
      records = normalizeJsonShape(data);
    }

    if (!records.length) throw new Error('JSON contained no records.');

    // Union of keys → stable column order. Non-object records are wrapped.
    const keyOrder = [];
    const keySet = new Set();
    const normalized = records.map((r) => {
      if (r == null || typeof r !== 'object' || Array.isArray(r)) {
        if (!keySet.has('value')) { keySet.add('value'); keyOrder.push('value'); }
        return { value: r };
      }
      for (const k of Object.keys(r)) {
        if (!keySet.has(k)) { keySet.add(k); keyOrder.push(k); }
      }
      return r;
    });

    const esc = (v) => {
      if (v === null || v === undefined) return '';
      const s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = [keyOrder.join(',')];
    for (const r of normalized) {
      rows.push(keyOrder.map((k) => esc(r[k])).join(','));
    }
    const csv = rows.join('\n') + '\n';

    const virtName = `${tblName}.csv`;
    await duckdbInstance.registerFileText(virtName, csv);
    await duckdbConn.query(
      `CREATE OR REPLACE TABLE "${tblName}" AS SELECT * FROM read_csv_auto('${virtName}', header=true, all_varchar=false)`
    );
  }

  function normalizeJsonShape(data) {
    if (Array.isArray(data)) {
      if (!data.length) return [];
      if (data.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return data;
      if (data.every((x) => Array.isArray(x))) {
        // [[header…], [row…], …]  or  [[row…], [row…], …] — treat first row
        // as header only if all its entries are strings.
        const first = data[0];
        const hasHeader = first.every((x) => typeof x === 'string');
        if (hasHeader) {
          return data.slice(1).map((r) => {
            const o = {}; first.forEach((k, i) => { o[k] = r[i]; }); return o;
          });
        }
        return data.map((r) => {
          const o = {}; r.forEach((v, i) => { o[`c${i + 1}`] = v; }); return o;
        });
      }
      // Mixed or scalars — wrap each value in {value: ...}
      return data.map((v) => ({ value: v }));
    }
    if (data && typeof data === 'object') {
      // Check if it's a map of sheet-name → array (multi-table); if so, just
      // use the first sheet (user can add further files via "+ File").
      const keys = Object.keys(data);
      const firstArrayKey = keys.find((k) => Array.isArray(data[k]));
      if (firstArrayKey) return normalizeJsonShape(data[firstArrayKey]);
      return [data];
    }
    return [{ value: data }];
  }

  // ─── UI wiring ─────────────────────────────────────────────────
  c.querySelector('#dbv-run').addEventListener('click', () => {
    const q = queryEl.value.trim(); if (q) runQuery(q);
  });
  queryEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      const q = queryEl.value.trim(); if (q) runQuery(q);
    }
  });

  function exportCsv() {
    if (!lastResult) return;
    const { columns, values } = lastResult;
    const esc = (v) => {
      const s = String(v ?? '');
      return (s.includes(',') || s.includes('"') || s.includes('\n')) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    let csv = columns.map(esc).join(',') + '\n';
    for (const row of values) csv += row.map(esc).join(',') + '\n';
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${resultBase()}.csv`);
  }
  function exportJson() {
    if (!lastResult) return;
    const { columns, values } = lastResult;
    const records = values.map((r) => { const o = {}; columns.forEach((c, i) => { o[c] = r[i]; }); return o; });
    downloadBlob(new Blob([JSON.stringify(records, null, 2)], { type: 'application/json' }), `${resultBase()}.json`);
  }

  c.querySelector('#dbv-add-file').addEventListener('click', async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = [...SQLITE_EXTS, ...DUCKDB_EXTS].map((e) => '.' + e).join(',');
    input.addEventListener('change', async () => {
      const f = input.files[0]; if (!f) return;
      try {
        const ext = getExtension(f.name);
        if (SQLITE_EXTS.includes(ext)) {
          if (engine === 'duckdb') { showToast('Cannot add SQLite file into a DuckDB session. Close session first.', 'error'); return; }
          await loadSqliteFile(f);
        } else if (DUCKDB_EXTS.includes(ext)) await loadDuckFile(f);
        else throw new Error(`Unsupported format: .${ext}`);
      } catch (err) {
        showToast(`Failed to open: ${err.message}`, 'error');
      }
    });
    input.click();
  });

  function closeSession() {
    shell.classList.add('hidden');
    dropEl.classList.remove('hidden');
    engine = null;
    sqliteDB?.close?.(); sqliteDB = null;
    duckdbConn?.close?.().catch(() => {}); duckdbConn = null;
    duckdbInstance?.terminate?.().catch(() => {}); duckdbInstance = null;
    loadedFiles.length = 0;
    resetQueryState(); tablesEl.innerHTML = '';
    tableCountEl.textContent = '';
    engineBadge.textContent = ''; setFileLabel(''); statusEl.textContent = '';
    frame?.closeSheet();
    clearViewerFile('database');
  }

  async function openDbFile(f, { silent = false } = {}) {
    const ext = getExtension(f.name);
    if (SQLITE_EXTS.includes(ext)) await loadSqliteFile(f);
    else if (DUCKDB_EXTS.includes(ext)) await loadDuckFile(f);
    else throw new Error(`Unsupported format: .${ext}`);
    dropEl.classList.add('hidden');
    shell.classList.remove('hidden');
    // Show the first table right away instead of an empty result area (on phones the table list is behind the
    // bottom bar's Tables button, so "click a table" had nothing to click).
    await showFirstTable();
    if (!silent) showToastIfVisible(c, 'Database loaded', 'success');
  }

  createDropzone(dropEl, {
    message: dropMessage(),
    accept: [...SQLITE_EXTS, ...DUCKDB_EXTS].map((e) => '.' + e),
    acceptLabel: 'SQLite (.sqlite, .db) · Parquet · Arrow · CSV · TSV · JSON · NDJSON',
    multiple: false,
    viewerId: 'database',
    onFiles: async (files) => {
      try {
        await openDbFile(files[0]);
        saveViewerFile('database', files[0]);
      } catch (err) {
        console.error('[database-viewer] load failed', err);
        showToast(`Failed to open: ${err.message}`, 'error');
      }
    }
  });

  // Rehydrate on mount. DuckDB/SQLite init is async (a few hundred ms);
  // bootstrap helper keeps the empty dropzone hidden until we know
  // whether to restore or fall back to it.
  void bootstrapViewerWithRestore({
    viewerId: 'database',
    dropEl,
    shell,
    label: 'Loading database viewer…',
    restoreLabel: 'Restoring database…',
    restore: (file) => openDbFile(file, { silent: true }),
  });
}
