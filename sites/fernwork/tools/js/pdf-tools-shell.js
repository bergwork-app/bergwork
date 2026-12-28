import { loadCSS } from '../../assets/utils.js';
import { storageVersion } from '../../assets/app-version.js';

let controller = null;

const PDF_WORKBENCH_DB = 'oo-pdf-workbench';
const PDF_WORKBENCH_DB_VERSION = 1;
const PDF_WORKBENCH_STORE = 'workspaces';
const PDF_WORKBENCH_VERSION_KEY = '__appVersion';
const PDF_WORKBENCH_APP_VERSION = storageVersion('pdfSession');
const LEGACY_PDF_SESSION_KEY = 'onlineoffice_pdf_session_v2';

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function openPdfWorkbenchDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PDF_WORKBENCH_DB, PDF_WORKBENCH_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PDF_WORKBENCH_STORE)) {
        db.createObjectStore(PDF_WORKBENCH_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function clearIncompatiblePdfWorkbench(givenUp) {
  try { sessionStorage.removeItem(LEGACY_PDF_SESSION_KEY); } catch { /* ignore */ }
  try {
    const db = await openPdfWorkbenchDb();
    if (givenUp()) { db.close(); return; }
    const tx = db.transaction(PDF_WORKBENCH_STORE, 'readwrite');
    const store = tx.objectStore(PDF_WORKBENCH_STORE);
    const marker = await idbRequest(store.get(PDF_WORKBENCH_VERSION_KEY));
    if (marker?.value !== PDF_WORKBENCH_APP_VERSION && !givenUp()) {
      await idbRequest(store.clear());
      await idbRequest(store.put({
        id: PDF_WORKBENCH_VERSION_KEY,
        value: PDF_WORKBENCH_APP_VERSION,
        savedAt: Date.now(),
      }));
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[pdf-workbench] storage compatibility check failed', err);
  }
}

// The page stays empty until this is done, so a storage that answers late is not waited for: the editor shows that it reads
// the last documents, and refuses entries of another version itself. Once it is open, nothing may be cleared any more.
async function checkStoredSession(limitMs = 4_000) {
  let givenUp = false;
  let timer = 0;
  await Promise.race([
    clearIncompatiblePdfWorkbench(() => givenUp),
    new Promise(resolve => { timer = setTimeout(() => { givenUp = true; resolve(); }, limitMs); }),
  ]);
  clearTimeout(timer);
}

export async function init() {
  const host = document.getElementById('pdf-workbench-root');
  if (!host) return null;
  document.body.classList.add('oo-pdf-workbench-route');
  await checkStoredSession();
  await loadCSS('./vendor/pdf-tools/oo-pdf-tools.css?v=20260927a');
  const bundle = await import('../vendor/pdf-tools/oo-pdf-tools.js?v=20260927a');
  controller = bundle.mount(host, {
    // On a phone the site's app bar folds away while a PDF is open (assets/style.css); the editor's "…" brings it back.
    siteMenu: {
      label: 'Fernwork menu',
      open() {
        document.body.classList.add('fw-appbar-peek');
        const fold = event => {
          if (event.target?.closest?.('.fw-appbar, .fw-ui, [role="menu"], dialog')) return;
          document.body.classList.remove('fw-appbar-peek');
          document.removeEventListener('pointerdown', fold, true);
        };
        setTimeout(() => document.addEventListener('pointerdown', fold, true), 0);
      },
    },
  });
  // Files handed over by a landing page open with the panel of the page's #hash shown (Optimize, OCR, Export images…).
  window.addEventListener('fw-handoff', () => document.dispatchEvent(new CustomEvent('oo-pdf-show-panel')));
  await new Promise(resolve => requestAnimationFrame(resolve));
  return controller;
}

export function destroy() {
  controller?.unmount();
  controller = null;
}
