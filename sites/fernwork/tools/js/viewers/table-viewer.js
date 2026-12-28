/**
 * Fernwork — Table / Sheets Viewer/Editor
 *
 * The Tables / Sheets entry in File Viewers is the full spreadsheet editor.
 * The sheet editor owns the canonical workbook state; viewer routing only
 * mounts it, puts it in the Fernwork One frame bar and restores the last
 * opened workbook for this viewer tab.
 */

import { loadViewerFile, saveViewerFile, clearViewerFile, showViewerSpinner, hideViewerSpinner } from '../../../assets/viewer-session.js';
import { mountOfficeBar } from './office-frame.js';

export function initTableViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  c.innerHTML = '<div id="tblv-editor-host" class="tblv-editor-host dv-office"></div>';
  const editorHost = c.querySelector('#tblv-editor-host');

  // "Open with Fernwork" (PWA file handler) and drops on the frame dispatch `oo-open-file-table` — listen right away
  // (office.js loads asynchronously) and hand the file over once the editor exists.
  let editorApi = null;
  let pendingFile = null;
  document.addEventListener('oo-open-file-table', (event) => {
    const file = event.detail?.file;
    if (!file) return;
    if (editorApi) void editorApi.openFile(file);
    else pendingFile = file;
  });

  import('../office.js?v=20261022a').then(async (mod) => {
    const nameEl = document.createElement('span');
    nameEl.id = 'tblv-name';
    nameEl.textContent = 'workbook';
    editorApi = mod.initSheets('tblv-editor-host', {
      onFileOpened: (file) => saveViewerFile('table', file),
      // Edits are kept as a snapshot in place of the opened file, so a reload or another tool does not lose them.
      onEdited: (snapshot) => saveViewerFile('table', snapshot),
      onNew: () => clearViewerFile('table'),
      onStatus: ({ name }) => { if (nameEl.textContent !== name) nameEl.textContent = name; },
    });
    mountSheetBar(editorHost, nameEl);
    installDropOpen(editorHost, (file) => editorApi?.openFile?.(file));

    if (pendingFile) {
      const file = pendingFile;
      pendingFile = null;
      await editorApi.openFile(file);
      return;
    }
    showViewerSpinner(c, 'Restoring sheet editor...');
    try {
      const saved = await loadViewerFile('table');
      // A restore runs while the tab may be hidden: no "Workbook opened" toast for it.
      if (saved && !pendingFile) await editorApi?.openFile?.(saved, { silent: true });
    } finally {
      hideViewerSpinner(c);
      if (c.classList.contains('active')) editorHost?.querySelector('.oo-sheet-cell')?.focus?.({ preventScroll: true });
    }
    if (pendingFile) { const file = pendingFile; pendingFile = null; await editorApi.openFile(file); }
  }).catch((err) => {
    console.error('[table-viewer] editor load failed', err);
    c.innerHTML = '<div class="xv-empty">Could not load the sheet editor.</div>';
  });
}

const SHEET_FORMATS = {
  xlsx: ['Excel workbook (XLSX)', 'file-spreadsheet', 'all sheets'],
  ods: ['OpenDocument spreadsheet (ODS)', 'file-spreadsheet', 'all sheets'],
  csv: ['CSV', 'file-spreadsheet', 'active sheet'],
  tsv: ['TSV', 'file-spreadsheet', 'active sheet'],
  json: ['JSON', 'file-json', 'records by header'],
  html: ['HTML tables', 'code-xml', 'all sheets'],
  snapshot: ['Fernwork snapshot', 'file-json', 'reopen here to keep editing'],
};

function mountSheetBar(host, nameEl) {
  const workspace = host.querySelector('.oo-workspace');
  if (!workspace) return;
  const bar = document.createElement('div');
  workspace.prepend(bar);
  const select = host.querySelector('#sheet-export-format');
  const base = () => (nameEl.textContent || 'workbook').trim() || 'workbook';
  mountOfficeBar(bar, {
    label: 'Spreadsheet',
    fileIcon: 'sheet',
    nameEl,
    newItem: { label: 'New workbook', id: 'tblv-new', button: host.querySelector('#sheet-new') },
    openId: 'tblv-open',
    openButton: host.querySelector('#sheet-open'),
    undo: host.querySelector('#sheet-undo'),
    redo: host.querySelector('#sheet-redo'),
    select,
    download: host.querySelector('#sheet-export'),
    quickBar: host.querySelector('.oo-ribbon-quick'),
    formats: () => {
      const item = (v) => {
        const [label, ic, what] = SHEET_FORMATS[v] || [v, 'file', ''];
        const ext = v === 'snapshot' ? 'fernwork-sheet.json' : v;
        return { value: v, label, icon: ic, id: `tblv-export-${v}`, sub: `${base()}.${ext} · ${what}` };
      };
      const all = [...select.options].map((o) => o.value);
      return [
        { group: 'Spreadsheet', items: all.filter((v) => ['xlsx', 'ods'].includes(v)).map(item) },
        { group: 'Data', items: all.filter((v) => ['csv', 'tsv', 'json', 'html'].includes(v)).map(item) },
        { group: 'Fernwork', items: all.filter((v) => v === 'snapshot').map(item) },
      ];
    },
  });
}

function installDropOpen(host, openFile) {
  if (!host) return;
  const leave = () => host.classList.remove('is-file-drag');
  host.addEventListener('dragover', (event) => {
    event.preventDefault();
    host.classList.add('is-file-drag');
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  host.addEventListener('dragleave', (event) => {
    if (!host.contains(event.relatedTarget)) leave();
  });
  host.addEventListener('drop', async (event) => {
    event.preventDefault();
    leave();
    const file = event.dataTransfer?.files?.[0];
    if (file) await openFile(file);
  });
}
