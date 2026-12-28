/**
 * Fernwork — Canvas export dialog (Draw, Mind Map, Mermaid).
 *
 * One dialog per editor: a preview of exactly what will be downloaded, the format, the file name and the size.
 * The preview builds the real output (the same Blob is downloaded), so Download never renders twice. Every wait
 * shows progress (G3): an in-place spinner while the first preview builds, an overlay while a new format builds,
 * a spinner on Download while it waits for the file. Exports never contain UI chrome or captions (G2).
 */

import { openDialog, store, esc, icon } from '../../assets/kit/shell.js';
import { showProgress, spinnerHtml } from '../../assets/kit/progress.js';
import { formatBytes } from '../../assets/kit/files.js';
import { downloadBlob } from '../../assets/utils.js';

/** Safe file name: keep letters (any script), digits, spaces → dashes; drop path and reserved characters. */
export function safeFileBase(name, fallback) {
  const base = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return base || fallback;
}

/**
 * openExportDialog({ mode, formats, defaultFormat, baseName, fallbackName, build, actions, onDone })
 *   formats: [{ id, label, ext, name }]   (name = full format name shown under the choice)
 *   build(formatId) → Promise<{ blob, previewUrl?, text?, page?: { width, height }, width?, height? }>
 *   actions: extra buttons [{ id, label, icon, run(formatId) }] (e.g. Copy SVG)
 */
export function openExportDialog({ mode, formats, defaultFormat, baseName, fallbackName = 'export', build, actions = [], onDone }) {
  const remembered = store.get(`canvas-export-${mode}`);
  let format = formats.some(f => f.id === remembered) ? remembered : defaultFormat || formats[0].id;
  const cache = new Map();
  const urls = new Set();
  let token = 0;
  let active = 0;
  let current = null;
  let closed = false;

  const body = document.createElement('div');
  body.className = 'fb-export';
  body.innerHTML = `
    <div class="fb-export__preview" data-export-preview aria-label="Export preview">
      <div class="fb-export__view" data-export-view></div>
    </div>
    <div class="fb-export__form">
      <div class="fw-field">
        <span class="fw-field__label" id="canvas-export-format-label">Format</span>
        <div class="fw-seg fb-export__formats" id="canvas-export-format" aria-labelledby="canvas-export-format-label">
          ${formats.map(f => `<button type="button" class="fw-seg__opt" data-value="${esc(f.id)}" aria-checked="${f.id === format}">${esc(f.label)}</button>`).join('')}
        </div>
        <span class="fw-field__hint" data-export-kind></span>
      </div>
      <label class="fw-field">
        <span class="fw-field__label">File name</span>
        <span class="fb-export__name">
          <input class="fw-input" id="canvas-export-name" type="text" autocomplete="off" spellcheck="false" maxlength="120">
          <span class="fb-export__ext" data-export-ext></span>
        </span>
      </label>
      <p class="fb-export__size fw-num" data-export-size aria-live="polite"></p>
    </div>
  `;
  const view = body.querySelector('[data-export-view]');
  const previewBox = body.querySelector('[data-export-preview]');
  const kindEl = body.querySelector('[data-export-kind]');
  const extEl = body.querySelector('[data-export-ext]');
  const sizeEl = body.querySelector('[data-export-size]');
  const nameInput = body.querySelector('#canvas-export-name');
  nameInput.value = safeFileBase(baseName, fallbackName);

  const dialog = openDialog({
    title: 'Export',
    body,
    size: 760,
    className: 'fb-export-dialog',
    initialFocus: '#canvas-export-format .fw-seg__opt[aria-checked="true"]',
    actions: [
      ...actions.map(action => ({ label: action.label, close: false, onClick: () => runAction(action) })),
      { label: 'Download', primary: true, close: false, onClick: () => download() },
    ],
    onClose: () => {
      closed = true;
      urls.forEach(url => URL.revokeObjectURL(url));
      onDone?.();
    },
  });
  const foot = dialog.el.querySelector('.fw-dialog__foot');
  const buttons = [...foot.querySelectorAll('.fw-btn')];
  const downloadButton = buttons.at(-1);
  downloadButton.id = 'canvas-export-download';
  downloadButton.innerHTML = `${icon('download')}<span>Download</span>`;
  actions.forEach((action, index) => {
    buttons[index].id = action.id;
    buttons[index].classList.add('fw-btn--ghost');
    if (action.icon) buttons[index].innerHTML = `${icon(action.icon)}<span>${esc(action.label)}</span>`;
  });
  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); download(); }
  });
  body.querySelector('#canvas-export-format').addEventListener('fw-change', (event) => {
    select(event.detail.value);
  });

  function info() { return formats.find(f => f.id === format) || formats[0]; }

  function getResult(id) {
    if (!cache.has(id)) {
      const promise = Promise.resolve().then(() => build(id));
      promise.catch(() => cache.delete(id));
      cache.set(id, promise);
    }
    return cache.get(id);
  }

  async function select(id) {
    format = id;
    store.set(`canvas-export-${mode}`, id);
    const f = info();
    kindEl.textContent = f.name || '';
    extEl.textContent = `.${f.ext}`;
    const mine = ++token;
    active += 1;
    const empty = !view.childElementCount;
    sizeEl.textContent = '';
    downloadButton.setAttribute('aria-busy', 'true');
    // An empty preview shows its spinner at once (never a blank area); a shown preview dims after 150 ms.
    const progress = showProgress(previewBox, { label: 'Rendering preview…', delay: empty ? 0 : 150, compact: true });
    try {
      const result = await getResult(id);
      if (mine !== token || closed) return;
      current = { id, result };
      renderPreview(result);
      const dims = result.width && result.height ? `${Math.round(result.width)} × ${Math.round(result.height)} px · ` : '';
      sizeEl.textContent = `${dims}${formatBytes(result.blob.size)}`;
    } catch (error) {
      if (mine !== token || closed) return;
      current = null;
      console.error(`[canvas-export] ${mode} ${id} failed`, error);
      view.innerHTML = `<div class="fw-alert fw-alert--danger fb-export__error" role="alert">${icon('circle-alert')}<span></span></div>`;
      view.querySelector('span').textContent = error?.message || 'Could not render this format';
    } finally {
      // Each build clears its own progress, also when a newer format choice overtook it.
      progress.done();
      active -= 1;
      if (active > 0) previewBox.setAttribute('aria-busy', 'true'); // a newer build is still running
      if (mine === token) downloadButton.removeAttribute('aria-busy');
    }
  }

  function renderPreview(result) {
    view.replaceChildren();
    if (result.previewUrl) {
      urls.add(result.previewUrl);
      const img = new Image();
      img.alt = '';
      img.decoding = 'async';
      img.src = result.previewUrl;
      if (result.page) {
        const page = document.createElement('div');
        page.className = 'fb-export__page';
        page.style.aspectRatio = `${result.page.width} / ${result.page.height}`;
        page.append(img);
        view.append(page);
      } else {
        img.className = 'fb-export__img';
        view.append(img);
      }
    } else {
      const pre = document.createElement('pre');
      pre.className = 'fb-export__text';
      const text = String(result.text ?? '');
      pre.textContent = text.length > 6000 ? `${text.slice(0, 6000)}\n…` : text;
      view.append(pre);
    }
  }

  async function download() {
    if (downloadButton.dataset.busy === 'true') return;
    const f = info();
    const name = `${safeFileBase(nameInput.value, fallbackName)}.${f.ext}`;
    downloadButton.dataset.busy = 'true';
    const original = downloadButton.innerHTML;
    const slow = setTimeout(() => { downloadButton.innerHTML = `${spinnerHtml('Preparing file')}<span>Preparing…</span>`; }, 120);
    try {
      const result = current?.id === f.id ? current.result : await getResult(f.id);
      downloadBlob(result.blob, name);
      dialog.close();
    } catch (error) {
      console.error(`[canvas-export] ${mode} download failed`, error);
      sizeEl.textContent = error?.message || 'Could not export';
    } finally {
      clearTimeout(slow);
      downloadButton.innerHTML = original;
      delete downloadButton.dataset.busy;
    }
  }

  async function runAction(action) {
    try { await action.run(format); } catch (error) { console.error('[canvas-export] action failed', error); }
  }

  select(format);
  return dialog;
}

/** Width and height from a PNG blob's IHDR chunk (no decode). */
export async function pngSize(blob) {
  try {
    const bytes = new DataView(await blob.slice(16, 24).arrayBuffer());
    return { width: bytes.getUint32(0), height: bytes.getUint32(4) };
  } catch {
    return { width: 0, height: 0 };
  }
}

/** A4 page in points for an image (landscape when wide), as used by createImagePdf. */
export function pdfPageFor(width, height) {
  return width >= height ? { width: 842, height: 595 } : { width: 595, height: 842 };
}
