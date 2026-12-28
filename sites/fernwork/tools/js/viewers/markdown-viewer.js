/**
 * Fernwork — Markdown Viewer
 *
 * Split view: left = live editor (textarea), right = rendered preview.
 * Users can either paste Markdown into the editor or upload a .md / .markdown
 * file via the dropzone. Editing the left pane updates the right pane on the
 * fly.
 *
 * Libraries (MIT / BSD):
 *   - `marked` (MIT): CommonMark-ish Markdown parser. Fast, no deps.
 *   - `DOMPurify` (Apache 2.0): Sanitizes the rendered HTML to kill XSS since
 *     user content is injected via innerHTML.
 *   - `highlight.js` (BSD-3): Syntax highlighting for fenced code blocks.
 *
 * All three runtimes are vendored so opening a file never needs a network.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { saveViewerFile, loadViewerFile, clearViewerFile, bootstrapViewerWithRestore } from '../../../assets/viewer-session.js';
import { showToast } from '../../../assets/toast.js';
import { downloadBlob, readFileAsDataURL, readFileAsText, loadScript, loadCSS, debounce, copyToClipboard } from '../../../assets/utils.js';
import { attachContentZoom } from '../../../assets/zoom-controller.js';
import { findMarkdownAsset, normalizeMarkdownAssetPath } from './markdown-assets.js';
import { frameHtml, mountFrame, segHtml, btnHtml, zoomHtml, baseName, formatInt, dropMessage } from './geo-frame.js';

const SAMPLE_MD = `# Welcome to the Markdown viewer

Type **Markdown** on the left — see the rendered result on the right in real time.

## Features

- GFM tables, task lists, autolinks
- Fenced code blocks with syntax highlight
- Safe HTML (sanitized with DOMPurify)
- Drop a \`.md\` file to open it

## Example code

\`\`\`js
function hello(name) {
  return \`Hello, \${name}!\`;
}
\`\`\`

## Example table

| Column A | Column B |
| -------- | -------- |
| one      | two      |
| three    | four     |

> Blockquote text.

- [x] Task list works
- [ ] Another item
`;

const MARKED_URL = new URL('../../vendor/viewers/marked-16.4.2.umd.js', import.meta.url).href;
const PURIFY_URL = new URL('../../vendor/viewers/dompurify-3.4.15.min.js', import.meta.url).href;
const HIGHLIGHT_URL = new URL('../../vendor/viewers/highlight-11.9.0.min.js', import.meta.url).href;
const HIGHLIGHT_CSS_URL = new URL('../../vendor/viewers/highlight-github-11.9.0.min.css', import.meta.url).href;

export function initMarkdownViewer(containerId) {
  const c = document.getElementById(containerId);
  if (!c) return;

  c.innerHTML = frameHtml({
    id: 'markdown',
    label: 'Markdown',
    fileIcon: 'file-text',
    dropAttrs: 'id="mdv-drop" class="gv-empty hidden"',
    shellAttrs: 'id="mdv-shell" class="gv-frame fw-workbench dv-frame mdv-frame hidden" data-view="split"',
    tools: segHtml({ name: 'mdv-view', label: 'View', value: 'split', options: [
      { value: 'source', label: 'Source', icon: 'code-xml', title: 'Markdown source only' },
      { value: 'split', label: 'Split', icon: 'panel-left', title: 'Source and preview side by side' },
      { value: 'preview', label: 'Preview', icon: 'eye', title: 'Rendered preview only' },
    ] }),
    end: `
      ${btnHtml({ id: 'mdv-add-assets', icon: 'image', label: 'Add images', title: 'Add images referenced by relative paths' })}
      <input class="sr-only" id="mdv-assets" type="file" accept="image/*" multiple tabindex="-1" aria-hidden="true">
      ${btnHtml({ id: 'mdv-sync-scroll', cls: 'gv-hide-mobile', icon: 'arrow-down-up', label: 'Sync scroll', title: 'Scroll source and preview together', pressed: true })}
      ${btnHtml({ icon: 'download', label: 'Export', title: 'Export', attrs: 'data-export aria-haspopup="menu" aria-expanded="false"', cls: 'gv-export' })}`,
    stage: `
      <div class="mdv-split">
        <div class="mdv-pane mdv-pane--source">
          <div class="mdv-pane-header" id="mdv-source-label">Markdown source</div>
          <textarea class="mdv-editor" id="mdv-editor" spellcheck="false" aria-labelledby="mdv-source-label"></textarea>
        </div>
        <div class="mdv-pane mdv-pane--preview">
          <div class="mdv-pane-header">Preview</div>
          <div class="mdv-preview" id="mdv-preview"></div>
          ${zoomHtml({ value: '100 %' })}
        </div>
      </div>`,
    status: `<span class="fw-statusbar__item gv-mono" id="mdv-status" aria-live="off"></span>`,
  });

  let currentName = 'document.md';
  let librariesReady = false;
  let assetFiles = [];
  const assetUrls = new Map();

  const shell = c.querySelector('#mdv-shell');
  const dropEl = c.querySelector('#mdv-drop');
  const editor = c.querySelector('#mdv-editor');
  const preview = c.querySelector('#mdv-preview');
  const statusEl = c.querySelector('#mdv-status');
  const docBase = () => currentName.replace(/\.(md|markdown|mdx|txt)$/i, '') || 'document';
  const frame = mountFrame(c, {
    viewerId: 'markdown',
    onClose: () => closeFile(),
    exportItems: () => [
      { group: 'Markdown', items: [
        { label: 'Markdown file', icon: 'file-text', sub: `${docBase()}.md · the source as edited`, id: 'mdv-download-md', onSelect: () => downloadMarkdown() },
      ] },
      { group: 'Rendered', items: [
        { label: 'HTML page', icon: 'code-xml', sub: `${docBase()}.html · images embedded`, id: 'mdv-download-html', onSelect: () => void downloadHtml() },
        { label: 'Copy HTML', icon: 'copy', sub: 'Rendered preview to the clipboard', id: 'mdv-copy-html', onSelect: async () => copyToClipboard(await portablePreviewHtml()) },
      ] },
    ],
  });

  async function ensureLibraries() {
    if (librariesReady) return;
    await Promise.all([
      loadScript(MARKED_URL),
      loadScript(PURIFY_URL),
      loadScript(HIGHLIGHT_URL)
    ]);
    await loadCSS(HIGHLIGHT_CSS_URL);
    // Configure marked: GFM, line-breaks, syntax highlight
    window.marked.setOptions({
      gfm: true,
      breaks: true,
    });
    librariesReady = true;
  }

  // Inner wrapper so the CSS `zoom` property applied by the zoom
  // controller scales the rendered Markdown without also scaling the
  // scroll container itself (which would make scrollLeft / clientWidth
  // read in zoomed units and break cursor-anchored zoom).
  const previewInner = document.createElement('div');
  previewInner.className = 'mdv-preview-inner';
  preview.appendChild(previewInner);

  function renderPreview() {
    if (!librariesReady || !window.marked || !window.DOMPurify) return;
    const md = editor.value || '';
    const rawHtml = window.marked.parse(md);
    const safeHtml = window.DOMPurify.sanitize(rawHtml, { ADD_ATTR: ['target'] });
    previewInner.innerHTML = safeHtml;
    previewInner.querySelectorAll('img[src]').forEach((img) => {
      const source = img.getAttribute('src');
      const relative = normalizeMarkdownAssetPath(source);
      if (!relative) return;
      const file = findMarkdownAsset(source, assetFiles);
      if (file) {
        if (!assetUrls.has(file)) assetUrls.set(file, URL.createObjectURL(file));
        img.src = assetUrls.get(file);
        return;
      }
      const missing = document.createElement('span');
      missing.className = 'mdv-missing-asset';
      missing.textContent = `Missing local image: ${source}. Use “Add images” to attach it.`;
      img.replaceWith(missing);
    });
    previewInner.querySelectorAll('pre code').forEach((block) => {
      try { window.hljs?.highlightElement?.(block); } catch { /* plain code is still readable */ }
    });
    statusEl.textContent = `${formatInt(md.length)} chars · ${formatInt(md.split(/\n/).length)} lines`;
  }

  const renderDebounced = debounce(renderPreview, 80);

  function resetAssets(files = []) {
    assetUrls.forEach((url) => URL.revokeObjectURL(url));
    assetUrls.clear();
    assetFiles = [...files];
  }

  async function activateShell(withContent, name, files = []) {
    await ensureLibraries();
    currentName = name || 'document.md';
    resetAssets(files);
    editor.value = withContent ?? SAMPLE_MD;
    dropEl.classList.add('hidden');
    shell.classList.remove('hidden');
    frame.setFile(currentName);
    renderPreview();
    editor.setSelectionRange(0, 0);
    // Phones: an opened file shows its rendered preview on the whole stage (split gave each half ~250 px and the
    // focused source popped up the keyboard); a blank document opens the source to type into.
    if (window.matchMedia('(max-width: 767px)').matches) {
      setView(withContent === '' ? 'source' : 'preview');
      if (withContent === '') editor.focus({ preventScroll: true });
    } else editor.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      editor.scrollTop = 0;
      editor.scrollLeft = 0;
      preview.scrollTop = 0;
      preview.scrollLeft = 0;
    });
  }

  createDropzone(dropEl, {
    accept: ['.md', '.markdown', '.mdx', '.txt', 'image/*'],
    acceptLabel: 'Markdown plus referenced images',
    multiple: true,
    viewerId: 'markdown',
    onFiles: async (files) => {
      try {
        const documentFile = files.find((file) => /\.(md|markdown|mdx|txt)$/i.test(file.name));
        if (!documentFile) throw new Error('Select a Markdown file along with any referenced images.');
        const assets = files.filter((file) => file !== documentFile);
        const text = await readFileAsText(documentFile);
        await activateShell(text, documentFile.name, assets);
        saveViewerFile('markdown', documentFile);
      } catch (err) {
        console.error('[markdown-viewer] load failed', err);
        showToast(`Failed to open: ${err.message}`, 'error');
      }
    },
    // (The old line promised "click to start with a blank document", but a click opened the file picker.)
    message: dropMessage({ multiple: true, touch: 'Choose a Markdown file' }),
  });

  // A quick-start button-less flow: allow users who don't have a file to jump
  // straight into the editor. We inject a small "Start with sample" link into
  // the dropzone.
  const quickStart = document.createElement('button');
  quickStart.type = 'button';
  quickStart.className = 'fw-btn fw-btn--sm dv-sample-btn';
  quickStart.textContent = 'Start with sample';
  quickStart.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    activateShell(SAMPLE_MD, 'sample.md');
  });
  const blankStart = document.createElement('button');
  blankStart.type = 'button';
  blankStart.className = 'fw-btn fw-btn--sm dv-sample-btn';
  blankStart.textContent = 'Blank document';
  blankStart.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    activateShell('', 'untitled.md');
  });
  const starts = document.createElement('div');
  starts.className = 'dv-start-row';
  starts.append(blankStart, quickStart);
  dropEl.appendChild(starts);

  editor.addEventListener('input', renderDebounced);

  const assetsInput = c.querySelector('#mdv-assets');
  c.querySelector('#mdv-add-assets').addEventListener('click', () => assetsInput.click());
  assetsInput.addEventListener('change', () => {
    assetFiles = [...assetFiles, ...assetsInput.files];
    assetsInput.value = '';
    renderPreview();
  });

  // Preview zoom (Ctrl +/-/0, Ctrl+wheel anchored on cursor, pinch).
  // Only the rendered side zooms — the source textarea stays at its
  // standard font size so people don't lose their editing baseline.
  const mdvZoomLabel = c.querySelector('.gv-zoom__value');
  mdvZoomLabel.id = 'mdv-zoom-label';
  const mdvZoom = attachContentZoom({
    container: preview,
    content: previewInner,
    mode: 'zoom',
    min: 0.5,
    max: 3,
    step: 1.15,
    // Only while this viewer is the visible tab and the preview is shown (all viewers stay mounted).
    enabled: () => frame.isActive() && !shell.classList.contains('hidden') && shell.dataset.view !== 'source',
    onChange: (z) => { mdvZoomLabel.textContent = `${Math.round(z * 100)} %`; },
  });
  c.querySelector('.mdv-pane--preview [data-zoom="in"]').addEventListener('click', () => mdvZoom.zoomIn());
  c.querySelector('.mdv-pane--preview [data-zoom="out"]').addEventListener('click', () => mdvZoom.zoomOut());
  const zoomReset = c.querySelector('.mdv-pane--preview [data-zoom="fit"]');
  zoomReset.setAttribute('aria-label', 'Reset zoom to 100 %');
  zoomReset.title = 'Reset zoom (Ctrl 0)';
  zoomReset.addEventListener('click', () => mdvZoom.reset());

  // View: Source · Split · Preview (Split stacks on phones).
  c.querySelector('[data-seg="mdv-view"]').addEventListener('fw-change', (e) => setView(e.detail?.value));
  function setView(view) {
    if (!['source', 'split', 'preview'].includes(view)) return;
    shell.dataset.view = view;
    c.querySelectorAll('[data-seg="mdv-view"] [role="radio"]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === view)));
    // Not on touch screens: focusing the textarea pops up the keyboard over the panes the user just switched to.
    if (view !== 'preview' && !matchMedia('(pointer: coarse)').matches) editor.focus({ preventScroll: true });
  }

  const syncBtn = c.querySelector('#mdv-sync-scroll');
  syncBtn.addEventListener('click', () => syncBtn.setAttribute('aria-pressed', String(syncBtn.getAttribute('aria-pressed') !== 'true')));
  const syncOn = () => syncBtn.getAttribute('aria-pressed') === 'true' && shell.dataset.view === 'split';

  // Sync scroll (approximate: map source line ratio to preview scroll height)
  let syncing = false;
  editor.addEventListener('scroll', () => {
    if (!syncOn() || syncing) return;
    syncing = true;
    const ratio = editor.scrollTop / Math.max(1, editor.scrollHeight - editor.clientHeight);
    preview.scrollTop = ratio * Math.max(1, preview.scrollHeight - preview.clientHeight);
    requestAnimationFrame(() => { syncing = false; });
  });
  preview.addEventListener('scroll', () => {
    if (!syncOn() || syncing) return;
    syncing = true;
    const ratio = preview.scrollTop / Math.max(1, preview.scrollHeight - preview.clientHeight);
    editor.scrollTop = ratio * Math.max(1, editor.scrollHeight - editor.clientHeight);
    requestAnimationFrame(() => { syncing = false; });
  });

  function downloadMarkdown() {
    const blob = new Blob([editor.value || ''], { type: 'text/markdown;charset=utf-8' });
    downloadBlob(blob, currentName.replace(/\.(md|markdown|mdx|txt)$/i, '') + '.md');
  }
  async function portablePreviewHtml() {
    const clone = previewInner.cloneNode(true);
    const fileByUrl = new Map([...assetUrls.entries()].map(([file, url]) => [url, file]));
    await Promise.all([...clone.querySelectorAll('img[src]')].map(async (img) => {
      const file = fileByUrl.get(img.getAttribute('src'));
      if (file) img.setAttribute('src', await readFileAsDataURL(file));
    }));
    return clone.innerHTML;
  }
  async function downloadHtml() {
    const body = await portablePreviewHtml();
    const title = String(currentName).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;max-width:820px;margin:2em auto;padding:0 1em;line-height:1.6;color:#222}code{background:#f4f4f6;padding:.1em .4em;border-radius:3px}pre{background:#f4f4f6;padding:1em;border-radius:6px;overflow-x:auto}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:6px 10px}blockquote{border-left:3px solid #1599b8;padding-left:1em;color:#555;margin-left:0}</style>
</head><body>${body}</body></html>`;
    const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    downloadBlob(blob, currentName.replace(/\.(md|markdown|mdx|txt)$/i, '') + '.html');
  }

  function closeFile() {
    shell.classList.add('hidden');
    dropEl.classList.remove('hidden');
    editor.value = '';
    previewInner.innerHTML = '';
    resetAssets();
    statusEl.textContent = '';
    frame.setFile('');
    clearViewerFile('markdown');
  }

  // Rehydrate on mount. Dropzone hidden in markup so we don't flash the
  // empty state before swapping in the editor+preview shell. Markdown
  // is cheap to render so the spinner usually never even becomes
  // visible (the 60ms debounce in the helper hides it).
  void bootstrapViewerWithRestore({
    viewerId: 'markdown',
    dropEl,
    shell,
    label: 'Loading markdown editor…',
    restoreLabel: 'Restoring document…',
    restore: async (saved) => {
      const text = await readFileAsText(saved);
      await activateShell(text, saved.name);
    },
  });
}
