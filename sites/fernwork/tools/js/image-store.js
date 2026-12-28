/**
 * Tiny IndexedDB-backed store for the Image Tools session.
 *
 * Schema (DB: fernwork-images-v1):
 *   - documents: keyPath "id"
 *       { id, title, originalName, savedAt, versionCount }
 *   - versions: keyPath ["docId", "index"]
 *       { docId, index, blob, label, width, height }
 *   - meta: keyPath "key"
 *       { key: 'activeDocumentId', value: string }
 *       { key: 'order', value: string[] }     // tab order
 */

import { storageVersion } from '../../assets/app-version.js';

const DB_NAME = 'fernwork-images-v1';
const DB_VERSION = 1;
const IMAGE_STORE_APP_VERSION = storageVersion('imageTools');

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('documents')) {
        db.createObjectStore('documents', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('versions')) {
        const vs = db.createObjectStore('versions', { keyPath: ['docId', 'index'] });
        vs.createIndex('docId', 'docId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbPromise;
}

function tx(db, stores, mode) {
  return db.transaction(stores, mode);
}

function p(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Persist a single doc + all its versions (overwrite). */
export async function saveDoc(doc) {
  const db = await openDB();
  const t = tx(db, ['documents', 'versions'], 'readwrite');
  const docs = t.objectStore('documents');
  const versions = t.objectStore('versions');

  // Wipe old version rows for this doc
  const idx = versions.index('docId');
  const range = IDBKeyRange.only(doc.id);
  await new Promise((resolve, reject) => {
    const cur = idx.openCursor(range);
    cur.onsuccess = () => {
      const c = cur.result;
      if (c) { c.delete(); c.continue(); } else resolve();
    };
    cur.onerror = () => reject(cur.error);
  });

  await p(docs.put({
    id: doc.id,
	    title: doc.title,
	    originalName: doc.originalName,
	    elements: Array.isArray(doc.elements) ? doc.elements : [],
	    layerOrder: Array.isArray(doc.layerOrder) ? doc.layerOrder : undefined,
    imageOpacity: doc.imageOpacity ?? 100,
	    appVersion: IMAGE_STORE_APP_VERSION,
	    savedAt: Date.now(),
	    versionCount: doc.versions.length,
  }));

  for (let i = 0; i < doc.versions.length; i++) {
    const v = doc.versions[i];
    await p(versions.put({
      docId: doc.id,
      index: i,
      blob: v.blob,
      label: v.label,
      width: v.width,
      height: v.height,
      title: v.title,
      elements: Array.isArray(v.elements) ? v.elements : undefined,
      layerOrder: Array.isArray(v.layerOrder) ? v.layerOrder : undefined,
      imageOpacity: v.imageOpacity,
    }));
  }
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  await setMeta('appVersion', IMAGE_STORE_APP_VERSION);
}

export async function deleteDoc(id) {
  const db = await openDB();
  const t = tx(db, ['documents', 'versions'], 'readwrite');
  const docs = t.objectStore('documents');
  const versions = t.objectStore('versions');
  await p(docs.delete(id));
  const idx = versions.index('docId');
  const range = IDBKeyRange.only(id);
  await new Promise((resolve, reject) => {
    const cur = idx.openCursor(range);
    cur.onsuccess = () => {
      const c = cur.result;
      if (c) { c.delete(); c.continue(); } else resolve();
    };
    cur.onerror = () => reject(cur.error);
  });
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

export async function clearAll() {
  const db = await openDB();
  const t = tx(db, ['documents', 'versions', 'meta'], 'readwrite');
  await p(t.objectStore('documents').clear());
  await p(t.objectStore('versions').clear());
  await p(t.objectStore('meta').clear());
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

export async function setMeta(key, value) {
  const db = await openDB();
  const t = tx(db, ['meta'], 'readwrite');
  await p(t.objectStore('meta').put({ key, value }));
  await new Promise(resolve => { t.oncomplete = resolve; });
}

export async function getMeta(key) {
  const db = await openDB();
  const t = tx(db, ['meta'], 'readonly');
  const rec = await p(t.objectStore('meta').get(key));
  return rec ? rec.value : null;
}

/** Load all documents and their versions in tab-order. */
export async function loadAll() {
  const db = await openDB();
  const t = tx(db, ['documents', 'versions', 'meta'], 'readonly');
  const docsStore = t.objectStore('documents');
  const versionsStore = t.objectStore('versions');
  const metaStore = t.objectStore('meta');

  const allDocs = await p(docsStore.getAll());
  const orderRec = await p(metaStore.get('order'));
  const activeRec = await p(metaStore.get('activeDocumentId'));
  const versionRec = await p(metaStore.get('appVersion'));
  const hasDocs = allDocs.length > 0;
  if (hasDocs && versionRec?.value !== IMAGE_STORE_APP_VERSION) {
    await clearAll();
    return { docs: [], activeId: null };
  }
  const order = orderRec?.value || allDocs.map(d => d.id);
  const activeId = activeRec?.value || null;

  // Load versions per doc
  const byId = new Map(allDocs.map(d => [d.id, d]));
  const result = [];
  for (const id of order) {
    const meta = byId.get(id);
    if (!meta) continue;
    const idx = versionsStore.index('docId');
    const range = IDBKeyRange.only(id);
    const versions = await new Promise((resolve, reject) => {
      const arr = [];
      const cur = idx.openCursor(range);
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { arr.push(c.value); c.continue(); } else resolve(arr);
      };
      cur.onerror = () => reject(cur.error);
    });
    versions.sort((a, b) => a.index - b.index);
    if (!versions.length) continue;
    result.push({
      id: meta.id,
	      title: meta.title,
	      originalName: meta.originalName,
	      elements: Array.isArray(meta.elements) ? meta.elements : [],
	      layerOrder: Array.isArray(meta.layerOrder) ? meta.layerOrder : undefined,
	      imageOpacity: meta.imageOpacity ?? 100,
	      versions: versions.map(v => ({
        blob: v.blob,
        label: v.label,
        width: v.width,
        height: v.height,
        title: v.title,
        elements: Array.isArray(v.elements) ? v.elements : undefined,
        layerOrder: Array.isArray(v.layerOrder) ? v.layerOrder : undefined,
        imageOpacity: v.imageOpacity,
      })),
    });
  }
  return { docs: result, activeId };
}

/** Best-effort estimated quota usage (bytes). */
export async function getEstimate() {
  if (!navigator.storage?.estimate) return null;
  try { return await navigator.storage.estimate(); } catch { return null; }
}
