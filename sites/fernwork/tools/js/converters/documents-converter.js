/**
 * Fernwork — Documents Converter
 *
 * Supports conversion between the most commonly-needed writing formats:
 *   - Markdown (MD)    — marked (parse), turndown (serialize)
 *   - HTML             — native DOMParser + DOMPurify
 *   - Word (.docx)     — mammoth (parse), standard WordprocessingML (build)
 *   - PDF              — html2pdf.js (output only — PDF → MD/HTML needs OCR)
 *   - EPUB             — basic support via JSZip (read & write a minimal EPUB 3)
 *
 * Conversion graph (X means supported):
 *             to MD   to HTML  to DOCX  to PDF  to EPUB
 *   MD         X        X        X        X        X
 *   HTML       X        X        X        X        X
 *   DOCX       X        X        —        X        X
 *   PDF        —        —        —        —        —    (output only)
 *   EPUB       X        X        X        X        —
 *
 * Everything runs in the browser; libraries are lazy-loaded from the
 * vendored converter runtime.
 */

import { downloadBlob, readFileAsArrayBuffer, loadScript, getBaseName } from '../../../assets/utils.js';
import { showToast } from '../../../assets/toast.js';
import { createIntake, errorBox, formatByteCount, icon, progressRow } from './ui.js';
import {
  DOCUMENT_FORMATS,
  DOCUMENT_INPUT_FORMATS,
  DOCUMENT_OUTPUT_FORMATS,
  fileToHtml,
  htmlToDocumentBlob,
  normalizeDocumentFormat,
} from '../file-engines/document-engine.js';
import { convertWithWordEngine } from './word-engine.js';

const FORMATS = {
  md:   { label: 'Markdown',     ext: 'md',   mime: 'text/markdown'       },
  html: { label: 'HTML',         ext: 'html', mime: 'text/html'           },
  txt:  { label: 'Plain text',   ext: 'txt',  mime: 'text/plain'          },
  docx: { label: 'Word (.docx)', ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  odt:  { label: 'OpenDocument (.odt)', ext: 'odt', mime: 'application/vnd.oasis.opendocument.text' },
  rtf:  { label: 'Rich Text (.rtf)', ext: 'rtf', mime: 'application/rtf'   },
  pdf:  { label: 'PDF',          ext: 'pdf',  mime: 'application/pdf'     },
  epub: { label: 'EPUB',         ext: 'epub', mime: 'application/epub+zip' }
};

// Formats that act as file sources (binary) vs paste-able text
const TEXT_SOURCES = new Set(['md', 'html', 'txt']);
// Targets the Word engine writes, and the sources it opens itself (the others go through HTML first).
const ENGINE_TARGETS = new Set(['pdf', 'docx', 'odt', 'rtf', 'txt']);
const ENGINE_SOURCES = new Set(['md', 'html', 'txt', 'docx', 'odt', 'rtf']);

const TEXT_ACCEPT = {
  md: '.md,.markdown,.txt,text/markdown',
  html: '.html,.htm,text/html',
  txt: '.txt,.text,text/plain',
};

const SOURCE_ACCEPT = {
  docx: { accept: ['.docx'], label: 'DOCX' },
  odt: { accept: ['.odt', '.fodt'], label: 'ODT, FODT' },
  rtf: { accept: ['.rtf'], label: 'RTF' },
  epub: { accept: ['.epub'], label: 'EPUB' },
  all: { accept: ['.docx', '.odt', '.fodt', '.rtf', '.epub'], label: 'DOCX, ODT, RTF or EPUB' },
};

const ANY_DOCUMENT_ACCEPT = [...SOURCE_ACCEPT.all.accept, '.md', '.markdown', '.html', '.htm', '.txt'];

// ─── Lazy library loaders ────────────────────────────────────────────
let _marked, _turndown, _mammoth, _dompurify, _jszip;

async function getMarked() {
  if (_marked) return _marked;
  _marked = (await import('./vendor/document-formats.js')).marked;
  return _marked;
}
async function getTurndown() {
  if (_turndown) return _turndown;
  const { TurndownService } = await import('./vendor/document-formats.js');
  _turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', emDelimiter: '_' });
  return _turndown;
}
async function getMammoth() {
  if (_mammoth) return _mammoth;
  _mammoth = (await import('./vendor/document-formats.js')).mammoth;
  return _mammoth;
}
async function getDompurify() {
  if (_dompurify) return _dompurify;
  _dompurify = (await import('./vendor/dompurify.js')).DOMPurify;
  return _dompurify;
}
async function getJsZip() {
  if (_jszip) return _jszip;
  await loadScript('/tools/vendor/jszip-3.10.1/jszip.min.js');
  _jszip = window.JSZip;
  return _jszip;
}
async function getHtml2Pdf() {
  if (window.html2pdf) return window.html2pdf;
  await loadScript('/tools/js/converters/vendor/html2pdf.bundle.min.js');
  return window.html2pdf;
}

// ─── Parsers: source → HTML ──────────────────────────────────────────
async function sourceToHtml(source, input, fileName = 'document') {
  return (await fileToHtml(input, source, fileName)).html;
  /*
  switch (source) {
    case 'md': {
      const marked = await getMarked();
      return marked.parse(input);
    }
    case 'html':
      return input;
    case 'docx': {
      const mammoth = await getMammoth();
      const res = await mammoth.convertToHtml({ arrayBuffer: input });
      return res.value;
    }
    case 'epub': {
      return await epubToHtml(input);
    }
    default: throw new Error(`Source not supported: ${source}`);
  }
  */
}

// ─── Writers: HTML → target ──────────────────────────────────────────
async function htmlToTarget(html, target, baseName = 'document') {
  return await htmlToDocumentBlob(html, target, baseName);
  /*
  switch (target) {
    case 'html': {
      const DOMPurify = await getDompurify();
      const clean = DOMPurify.sanitize(html);
      return {
        blob: new Blob([wrapHtmlDocument(clean, baseName)], { type: 'text/html;charset=utf-8' }),
        text: wrapHtmlDocument(clean, baseName)
      };
    }
    case 'md': {
      const td = await getTurndown();
      const md = td.turndown(html);
      return { blob: new Blob([md], { type: 'text/markdown;charset=utf-8' }), text: md };
    }
    case 'docx': {
      const htmlDocx = await getHtmlDocx();
      const docxBlob = htmlDocx.asBlob(wrapHtmlDocument(html, baseName));
      return { blob: docxBlob };
    }
    case 'pdf': {
      const html2pdf = await getHtml2Pdf();
      // Render into a hidden container so html2pdf can measure layout.
      const tmp = document.createElement('div'); // type: document content (html2pdf page)
      tmp.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;background:#fff;color:#000;padding:40px;font-family:Georgia,serif;font-size:14px;line-height:1.5;';
      tmp.innerHTML = html;
      document.body.appendChild(tmp);
      const blob = await html2pdf().set({
        margin: 10,
        filename: `${baseName}.pdf`,
        image: { type: 'jpeg', quality: 0.92 },
        html2canvas: { scale: 2, useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      }).from(tmp).output('blob');
      tmp.remove();
      return { blob };
    }
    case 'epub': {
      const blob = await htmlToEpub(html, baseName);
      return { blob };
    }
    default: throw new Error(`Target not supported: ${target}`);
  }
  */
}

function wrapHtmlDocument(bodyHtml, title) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeXml(title)}</title><style>
body{font-family:Georgia,"Segoe UI",sans-serif;max-width:820px;margin:2em auto;padding:0 1em;line-height:1.6;color:#222;}
h1,h2,h3{line-height:1.25;margin-top:1.8em;}
pre{background:#f5f5f5;padding:1em;border-radius:4px;overflow-x:auto;}
code{font-family:ui-monospace,Consolas,monospace;background:#f2f2f2;padding:1px 4px;border-radius:3px;}
pre code{background:none;padding:0;}
table{border-collapse:collapse;margin:1em 0;}
th,td{border:1px solid #ddd;padding:6px 10px;}
blockquote{border-left:4px solid #ccc;margin:1em 0;padding:.25em 1em;color:#555;}
img{max-width:100%;}
</style></head><body>${bodyHtml}</body></html>`;
}

function escapeXml(s) {
  return String(s ?? '').replace(/[<>&"']/g, (m) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[m]));
}

async function renderSafeHtmlPreview(container, html) {
  const DOMPurify = await getDompurify();
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'link', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style', 'srcset', 'poster'],
  });
  const template = document.createElement('template');
  template.innerHTML = clean;
  for (const element of template.content.querySelectorAll('[src]')) {
    const src = element.getAttribute('src')?.trim() || '';
    if (!/^data:image\//i.test(src) && !/^blob:/i.test(src)) element.removeAttribute('src');
  }
  container.replaceChildren(template.content.cloneNode(true));
}

// ─── EPUB basic reader ───────────────────────────────────────────────
async function epubToHtml(arrayBuffer) {
  const JSZip = await getJsZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  // Find container.xml → points to the OPF file
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) throw new Error('Not an EPUB (missing META-INF/container.xml)');
  const containerXml = await containerFile.async('string');
  const opfPath = /full-path="([^"]+)"/.exec(containerXml)?.[1];
  if (!opfPath) throw new Error('EPUB: OPF file not referenced in container.xml');
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opfXml = await zip.file(opfPath).async('string');
  const opfDoc = new DOMParser().parseFromString(opfXml, 'application/xml');
  // Build id → href map from <manifest><item/>
  const itemMap = {};
  for (const item of opfDoc.getElementsByTagName('item')) {
    itemMap[item.getAttribute('id')] = item.getAttribute('href');
  }
  // Iterate <spine><itemref/> in order
  const spineRefs = [...opfDoc.getElementsByTagName('itemref')]
    .map((ref) => itemMap[ref.getAttribute('idref')])
    .filter(Boolean);
  const parts = [];
  for (const href of spineRefs) {
    const fullPath = opfDir + href;
    const f = zip.file(fullPath);
    if (!f) continue;
    const xhtml = await f.async('string');
    const doc = new DOMParser().parseFromString(xhtml, 'application/xhtml+xml');
    const body = doc.getElementsByTagName('body')[0];
    if (body) parts.push(body.innerHTML);
  }
  return parts.join('\n<hr/>\n');
}

// ─── EPUB basic writer (EPUB 3, single chapter) ──────────────────────
async function htmlToEpub(html, title = 'Document') {
  const JSZip = await getJsZip();
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.folder('META-INF').file('container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  const uuid = crypto.randomUUID?.() || (Date.now() + '-' + Math.random().toString(36).slice(2));
  const oebps = zip.folder('OEBPS');
  oebps.file('content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">urn:uuid:${uuid}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chap" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="chap"/>
  </spine>
</package>`);
  oebps.file('nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Nav</title></head>
<body><nav epub:type="toc"><h1>Contents</h1><ol><li><a href="chapter.xhtml">${escapeXml(title)}</a></li></ol></nav></body>
</html>`);
  oebps.file('style.css', `body{font-family:Georgia,serif;line-height:1.6;padding:1em;}
h1,h2{line-height:1.25;margin-top:1.5em;}
pre{background:#f5f5f5;padding:1em;border-radius:4px;overflow-x:auto;}
code{background:#f2f2f2;padding:1px 4px;border-radius:3px;}`);
  // Sanitize HTML → XHTML-compatible
  const DOMPurify = await getDompurify();
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  const xhtml = clean
    .replace(/<br>/g, '<br/>')
    .replace(/<hr>/g, '<hr/>')
    .replace(/<img([^>]*?)(?<!\/)>/g, '<img$1/>');
  oebps.file('chapter.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${escapeXml(title)}</title><link rel="stylesheet" href="style.css"/></head>
<body>${xhtml}</body>
</html>`);
  return await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
}

const EXTENSION_FORMATS = {
  md: 'md', markdown: 'md', mdown: 'md', mkd: 'md',
  html: 'html', htm: 'html', xhtml: 'html',
  txt: 'txt', text: 'txt',
  docx: 'docx', odt: 'odt', fodt: 'odt', rtf: 'rtf', epub: 'epub',
};

/** Source format of a file: its extension, else its first bytes; null for anything else that is binary. */
export function detectDocumentFormat(name, head) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (EXTENSION_FORMATS[ext]) return EXTENSION_FORMATS[ext];
  const ascii = String.fromCharCode(...head.subarray(0, 64));
  if (ascii.startsWith('{\\rtf')) return 'rtf';
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (ascii.includes('mimetypeapplication/epub+zip')) return 'epub';
    if (ascii.includes('mimetypeapplication/vnd.oasis.opendocument.text')) return 'odt';
    return 'docx';
  }
  if (head.includes(0)) return null;
  return /^\s*</.test(ascii) ? 'html' : 'txt';
}

function decodeText(buffer) {
  return new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
}

// ─── UI ──────────────────────────────────────────────────────────────
export function initDocumentsConverterTab() {
  const c = document.getElementById('tab-documents');
  if (!c) return;

  c.innerHTML = `
    <div class="cv-tool" data-cv-tool="documents">
      <div class="cv-bar">
        <span class="cv-grp">
          <label class="cv-bar__label" for="doc-from">From</label>
          <select id="doc-from" class="fw-select cv-target">
            <option value="md" selected>Markdown</option>
            <option value="html">HTML</option>
            <option value="txt">Plain text</option>
            <option value="docx">Word (.docx)</option>
            <option value="odt">OpenDocument (.odt)</option>
            <option value="rtf">Rich Text (.rtf)</option>
            <option value="epub">EPUB</option>
          </select>
        </span>
        <span class="cv-arrow fw-faint" aria-hidden="true">${icon('arrow-right')}</span>
        <span class="cv-grp">
          <label class="cv-bar__label" for="doc-to">To</label>
          <select id="doc-to" class="fw-select cv-target">
            <option value="html" selected>HTML</option>
            <option value="md">Markdown</option>
            <option value="txt">Plain text</option>
            <option value="docx">Word (.docx)</option>
            <option value="odt">OpenDocument (.odt)</option>
            <option value="rtf">Rich Text (.rtf)</option>
            <option value="pdf">PDF</option>
            <option value="epub">EPUB</option>
          </select>
        </span>
      </div>

      <section id="doc-text-area" class="cv-pane" aria-labelledby="doc-in-label">
        <div class="cv-pane__head">
          <label class="cv-pane__title" id="doc-in-label" for="doc-in">Input</label>
          <span class="cv-pane__meta" id="doc-text-meta"></span>
          <span class="fw-spacer"></span>
          <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm" id="doc-sample">Load sample</button>
          <label class="fw-btn fw-btn--ghost fw-btn--sm cv-filebtn">${icon('folder-open')}<span>Open file…</span><input type="file" id="doc-open-text" accept="${TEXT_ACCEPT.md}" class="sr-only"></label>
        </div>
        <textarea id="doc-in" class="cv-code cv-code--doc code-area" placeholder="Paste Markdown or HTML here…" spellcheck="false"></textarea>
      </section>

      <div id="doc-file-area" class="hidden">
        <div id="doc-dropzone" class="cv-intake-host"></div>
        <div id="doc-file-card" class="fw-items cv-items hidden">
          <div class="fw-item cv-item">
            <div class="fw-item__thumb fw-item__thumb--icon">${icon('file-text', { size: 20 })}</div>
            <div class="fw-item__main">
              <div class="fw-item__name" id="doc-file-name"></div>
              <div class="fw-item__meta" id="doc-file-info"></div>
            </div>
          </div>
        </div>
      </div>

      <div class="cv-actions">
        <button class="fw-btn" id="doc-preview">${icon('eye')}<span>Preview</span></button>
        <button class="fw-btn fw-btn--primary" id="doc-convert">${icon('download')}<span>Convert &amp; download</span></button>
      </div>

      ${progressRow({ id: 'doc-progress', fillId: 'doc-progress-fill', textId: 'doc-progress-text', label: 'Preparing conversion…' })}
      ${errorBox('doc-error')}
      <div id="doc-preview-box" class="hidden cv-preview" aria-label="Preview"></div>
    </div>
  `;

  const fromSel = c.querySelector('#doc-from');
  const toSel = c.querySelector('#doc-to');
  const textArea = c.querySelector('#doc-text-area');
  const fileArea = c.querySelector('#doc-file-area');
  const dropEl = c.querySelector('#doc-dropzone');
  const fileInfo = c.querySelector('#doc-file-info');
  const inEl = c.querySelector('#doc-in');
  const errBox = c.querySelector('#doc-error');
  const prevBox = c.querySelector('#doc-preview-box');
  const progressBox = c.querySelector('#doc-progress');
  const progressFill = c.querySelector('#doc-progress-fill');
  const progressText = c.querySelector('#doc-progress-text');
  const convertBtn = c.querySelector('#doc-convert');
  const previewBtn = c.querySelector('#doc-preview');
  let fileBuffer = null;
  let fileName = 'document';
  let conversionRun = 0;

  // Once shown, the preview stays and follows the input and target (debounced) instead of vanishing on every
  // keystroke, which made the page jump.
  let previewOpen = false;
  let previewTimer = 0;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => runConvert('preview', { quiet: true }), 300);
  }
  function invalidateResult({ refresh = true } = {}) {
    conversionRun++;
    clearTimeout(previewTimer);
    errBox.textContent = '';
    errBox.classList.add('hidden');
    progressBox.classList.add('hidden');
    convertBtn.disabled = false;
    previewBtn.disabled = false;
    if (previewOpen && refresh) schedulePreview();
    else if (!previewOpen) {
      prevBox.replaceChildren();
      prevBox.classList.add('hidden');
    }
  }

  const fileCard = c.querySelector('#doc-file-card');
  const fileNameEl = c.querySelector('#doc-file-name');
  const textMeta = c.querySelector('#doc-text-meta');
  const openText = c.querySelector('#doc-open-text');

  const dz = createIntake(dropEl, {
    accept: SOURCE_ACCEPT.all.accept,
    acceptLabel: SOURCE_ACCEPT.all.label,
    multiple: false,
    title: 'Choose a document',
    compactTitle: 'Choose another document',
    iconName: 'file-text',
    onFiles: (files) => openDocumentFile(files[0]),
  });

  openText.addEventListener('change', () => {
    const f = openText.files?.[0];
    openText.value = '';
    if (f) openDocumentFile(f);
  });

  function setSource(format) {
    if (fromSel.value === format) return;
    fromSel.value = format;
    refreshInputMode();
    fileBuffer = null;
    fileName = 'document';
    fileInfo.textContent = '';
    fileNameEl.textContent = '';
    textMeta.textContent = '';
    fileCard.classList.add('hidden');
    dz.setCompact(false);
  }

  // Any file, from either picker, a drop or a hand-off: the source format follows the file (extension, then
  // content), binary documents go to the file card and only text formats ever land in the text box.
  async function openDocumentFile(f) {
    if (!f) return;
    invalidateResult({ refresh: false });
    const run = conversionRun;
    setDocumentProgress(20, `Reading ${f.name}…`);
    convertBtn.disabled = true;
    previewBtn.disabled = true;
    try {
      const buffer = await readFileAsArrayBuffer(f);
      if (run !== conversionRun) return;
      const format = detectDocumentFormat(f.name, new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4096)));
      if (!format) throw new Error(`${f.name} is not a document this tool can read (DOCX, ODT, RTF, EPUB, Markdown, HTML or text).`);
      setSource(format);
      fileName = f.name || 'document';
      if (TEXT_SOURCES.has(format)) {
        inEl.value = decodeText(buffer);
        textMeta.textContent = f.name;
      } else {
        fileBuffer = buffer;
        fileNameEl.textContent = f.name;
        fileNameEl.title = f.name;
        fileInfo.textContent = `${formatByteCount(f.size)} bytes`;
        fileCard.classList.remove('hidden');
        dz.setCompact(true);
      }
      if (previewOpen) schedulePreview();
    } catch (err) {
      if (run !== conversionRun) return;
      errBox.textContent = `${err.name || 'Error'}: ${err.message}`;
      errBox.classList.remove('hidden');
    } finally {
      if (run === conversionRun) {
        progressBox.classList.add('hidden');
        convertBtn.disabled = false;
        previewBtn.disabled = false;
      }
    }
  }

  function refreshInputMode() {
    const isText = TEXT_SOURCES.has(fromSel.value);
    textArea.classList.toggle('hidden', !isText);
    fileArea.classList.toggle('hidden', isText);
    const accept = SOURCE_ACCEPT[fromSel.value] || SOURCE_ACCEPT.all;
    // The hint names the chosen format, but any document is taken: its own format then picks the source.
    dz.setAccept(ANY_DOCUMENT_ACCEPT, accept.label);
    inEl.placeholder = fromSel.value === 'md' ? 'Paste Markdown here…'
      : fromSel.value === 'txt' ? 'Paste plain text here…'
      : 'Paste HTML here…';
    openText.accept = TEXT_ACCEPT[fromSel.value] || TEXT_ACCEPT.md;
    c.querySelector('#doc-in-label').textContent = `Input (${FORMATS[fromSel.value]?.label || fromSel.value})`;
  }
  fromSel.addEventListener('change', () => {
    refreshInputMode();
    fileBuffer = null;
    fileName = 'document';
    fileInfo.textContent = '';
    fileNameEl.textContent = '';
    textMeta.textContent = '';
    fileCard.classList.add('hidden');
    dz.setCompact(false);
    previewOpen = false; // a different source empties the input, so the old preview goes too
    invalidateResult();
  });
  toSel.addEventListener('change', () => invalidateResult());
  inEl.addEventListener('input', () => invalidateResult());
  refreshInputMode();

  async function gatherInput() {
    if (TEXT_SOURCES.has(fromSel.value)) {
      const text = inEl.value;
      if (!text.trim()) throw new Error('Enter some content first.');
      return text;
    } else {
      if (!fileBuffer) throw new Error('Open a file first.');
      return fileBuffer;
    }
  }

  async function runConvert(outputMode, { quiet = false } = {}) {
    const run = ++conversionRun;
    clearTimeout(previewTimer);
    // A live preview refresh shows progress only when it takes a while and leaves the buttons alone (G3).
    const startedAt = performance.now();
    const setDocumentProgress = (percent, label) => {
      if (!quiet || performance.now() - startedAt > 150) showDocumentProgress(percent, label);
    };
    setDocumentProgress(8, 'Preparing conversion...');
    if (!quiet) {
      convertBtn.disabled = true;
      previewBtn.disabled = true;
    }
    try {
      const input = await gatherInput();
      const src = fromSel.value;
      const dst = toSel.value;
      const baseName = getBaseName(fileName) || 'document';
      setDocumentProgress(28, 'Reading source document...');
      let html = null;
      let out;
      if (ENGINE_TARGETS.has(dst)) {
        // PDF, Word, ODT, RTF and text come from the Word engine: real layout and text, the source's own structure.
        const direct = ENGINE_SOURCES.has(src) && !/\.fodt$/i.test(fileName);
        if (!direct) html = await sourceToHtml(src, input, fileName);
        if (run !== conversionRun) return;
        const result = await convertWithWordEngine({
          name: `document.${direct ? src : 'html'}`,
          bytes: direct ? input : html,
          target: dst,
          onProgress: (label) => { if (run === conversionRun) setDocumentProgress(55, label); },
        });
        if (dst === 'txt') {
          // The engine writes Windows line ends; the site's other text outputs use \n.
          const text = new TextDecoder().decode(result.bytes).replace(/\r\n?/g, '\n');
          out = { blob: new Blob([text], { type: 'text/plain;charset=utf-8' }), text };
        } else {
          out = { blob: new Blob([result.bytes], { type: (FORMATS[dst] || DOCUMENT_FORMATS[dst]).mime }) };
        }
      } else {
        html = await sourceToHtml(src, input, fileName);
        if (run !== conversionRun) return;
        setDocumentProgress(62, `Writing ${FORMATS[dst]?.label || DOCUMENT_FORMATS[dst]?.label || dst}...`);
        out = await htmlToTarget(html, dst, baseName);
      }
      if (run !== conversionRun) return;
      setDocumentProgress(92, outputMode === 'download' ? 'Preparing download...' : 'Preparing preview...');
      if (outputMode === 'download') {
        downloadBlob(out.blob, `${baseName}.${(FORMATS[dst] || DOCUMENT_FORMATS[dst]).ext}`);
        showToast('Converted & downloaded', 'success');
      } else {
        errBox.classList.add('hidden');
        errBox.textContent = '';
        previewOpen = true;
        prevBox.classList.remove('hidden');
        if (dst === 'html') await renderSafeHtmlPreview(prevBox, html ?? '');
        else if (dst === 'md') prevBox.innerHTML = `<pre class="cv-plain">${escapeXml(out.text || '')}</pre>`;
        else if (dst === 'txt') prevBox.innerHTML = `<pre class="cv-plain">${escapeXml(out.text || '')}</pre>`;
        else prevBox.innerHTML = `<div class="fw-muted">Preview not available for ${(FORMATS[dst] || DOCUMENT_FORMATS[dst]).label}. Use <strong>Convert &amp; download</strong>.</div>`;
      }
      if (outputMode === 'download') {
        errBox.classList.add('hidden');
        errBox.textContent = '';
      }
    } catch (err) {
      if (run !== conversionRun) return;
      errBox.textContent = `${err.name || 'Error'}: ${err.message}`;
      errBox.classList.remove('hidden');
    } finally {
      if (run !== conversionRun) return;
      if (!progressBox.classList.contains('hidden')) {
        showDocumentProgress(100, 'Done');
        setTimeout(() => { if (run === conversionRun) progressBox.classList.add('hidden'); }, 250);
      }
      convertBtn.disabled = false;
      previewBtn.disabled = false;
    }
  }

  function setDocumentProgress(percent, label) { showDocumentProgress(percent, label); }
  function showDocumentProgress(percent, label) {
    progressBox.classList.remove('hidden');
    progressFill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
    progressText.textContent = label;
  }

  convertBtn.addEventListener('click', () => runConvert('download'));
  previewBtn.addEventListener('click', () => runConvert('preview'));

  c.querySelector('#doc-sample').addEventListener('click', () => {
    const src = fromSel.value;
    invalidateResult();
    if (src === 'md') inEl.value = `# Hello\n\nThis is **markdown**. It supports:\n\n- Lists\n- \`inline code\`\n- [Links](https://example.com)\n\n\`\`\`js\nconst msg = 'hello';\n\`\`\`\n`;
    else if (src === 'html') inEl.value = `<h1>Hello</h1>\n<p>This is <strong>HTML</strong>. It supports:</p>\n<ul><li>Lists</li><li><code>inline code</code></li><li><a href="https://example.com">Links</a></li></ul>\n<pre><code>const msg = 'hello';</code></pre>`;
    else if (src === 'txt') inEl.value = `Hello\n\nThis is plain text. Convert it to HTML, Markdown, DOCX, ODT, PDF, RTF or EPUB.`;
    else showToast('Samples are only available for MD, HTML and text sources.', 'info');
  });
}
