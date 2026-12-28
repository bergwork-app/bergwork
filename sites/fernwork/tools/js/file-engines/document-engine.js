import {
  readFileAsArrayBuffer,
  readFileAsText,
  loadScript,
  getBaseName,
} from '../../../assets/utils.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ODT_MIME = 'application/vnd.oasis.opendocument.text';
const RTF_MIME = 'application/rtf';

let _mammoth = null;
let _jszip = null;
let _marked = null;
let _turndown = null;
let _html2pdf = null;

async function getMammoth() {
  if (_mammoth) return _mammoth;
  _mammoth = (await import('../converters/vendor/document-formats.js')).mammoth;
  return _mammoth;
}

async function getJsZip() {
  if (_jszip) return _jszip;
  await loadScript('/tools/vendor/jszip-3.10.1/jszip.min.js');
  _jszip = window.JSZip;
  return _jszip;
}

async function getMarked() {
  if (_marked) return _marked;
  _marked = (await import('../converters/vendor/document-formats.js')).marked;
  return _marked;
}

async function getTurndown() {
  if (_turndown) return _turndown;
  const { TurndownService } = await import('../converters/vendor/document-formats.js');
  _turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', emDelimiter: '_' });
  return _turndown;
}

async function getHtml2Pdf() {
  if (_html2pdf) return _html2pdf;
  await loadScript('/tools/js/converters/vendor/html2pdf.bundle.min.js');
  _html2pdf = window.html2pdf;
  return _html2pdf;
}

export const DOCUMENT_FORMATS = {
  docx: { label: 'Word (.docx)', ext: 'docx', mime: DOCX_MIME },
  odt: { label: 'OpenDocument (.odt)', ext: 'odt', mime: ODT_MIME },
  rtf: { label: 'Rich Text (.rtf)', ext: 'rtf', mime: RTF_MIME },
  html: { label: 'HTML', ext: 'html', mime: 'text/html' },
  md: { label: 'Markdown', ext: 'md', mime: 'text/markdown' },
  txt: { label: 'Plain text', ext: 'txt', mime: 'text/plain' },
  pdf: { label: 'PDF', ext: 'pdf', mime: 'application/pdf' },
  epub: { label: 'EPUB', ext: 'epub', mime: 'application/epub+zip' },
};

export const DOCUMENT_INPUT_FORMATS = ['docx', 'odt', 'rtf', 'html', 'md', 'txt', 'epub'];
export const DOCUMENT_OUTPUT_FORMATS = ['docx', 'odt', 'rtf', 'html', 'md', 'txt', 'pdf', 'epub'];

export function documentAcceptList() {
  return ['.docx', '.odt', '.fodt', '.rtf', '.html', '.htm', '.md', '.markdown', '.txt', '.epub'];
}

export function normalizeDocumentFormat(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (e === 'markdown') return 'md';
  if (e === 'htm') return 'html';
  if (e === 'fodt') return 'odt';
  return e;
}

export async function fileToHtml(fileOrBuffer, sourceFormat, fileName = 'document') {
  const format = normalizeDocumentFormat(sourceFormat);
  if (format === 'docx') {
    const mammoth = await getMammoth();
    const arrayBuffer = fileOrBuffer instanceof File ? await readFileAsArrayBuffer(fileOrBuffer) : fileOrBuffer;
    const res = await mammoth.convertToHtml({ arrayBuffer }, {
      styleMap: [
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='Heading 1'] => h1:fresh",
        "p[style-name='Heading 2'] => h2:fresh",
        "p[style-name='Heading 3'] => h3:fresh",
        "p[style-name='Heading 4'] => h4:fresh",
        "p[style-name='Quote'] => blockquote:fresh",
        'b => strong',
        'i => em',
      ],
    });
    return { html: res.value || '<p></p>', messages: res.messages || [] };
  }
  if (format === 'odt') {
    const arrayBuffer = fileOrBuffer instanceof File ? await readFileAsArrayBuffer(fileOrBuffer) : fileOrBuffer;
    if (/\.fodt$/i.test(fileName || '')) {
      const xml = typeof arrayBuffer === 'string' ? arrayBuffer : new TextDecoder().decode(arrayBuffer);
      return { html: odfXmlToHtml(xml), messages: [{ type: 'info', message: 'Flat ODT opened with basic layout support.' }] };
    }
    return { html: await odtToHtml(arrayBuffer), messages: [{ type: 'info', message: 'ODT opened with basic layout support.' }] };
  }
  if (format === 'rtf') {
    const text = await textFromFileOrBuffer(fileOrBuffer);
    return { html: textToHtml(rtfToText(text)), messages: [{ type: 'info', message: 'RTF opened as simplified text.' }] };
  }
  if (format === 'html') {
    const text = await textFromFileOrBuffer(fileOrBuffer);
    return { html: extractBodyHtml(text), messages: [] };
  }
  if (format === 'md') {
    const text = await textFromFileOrBuffer(fileOrBuffer);
    const marked = await getMarked();
    return { html: marked.parse(text), messages: [] };
  }
  if (format === 'epub') {
    const arrayBuffer = fileOrBuffer instanceof File ? await readFileAsArrayBuffer(fileOrBuffer) : fileOrBuffer;
    return { html: await epubToHtml(arrayBuffer), messages: [{ type: 'info', message: 'EPUB opened as joined HTML chapters.' }] };
  }
  if (format === 'txt') {
    const text = await textFromFileOrBuffer(fileOrBuffer);
    return { html: textToHtml(text), messages: [] };
  }
  throw new Error(`Unsupported document source: ${format}`);
}

export async function htmlToDocumentBlob(html, targetFormat, baseName = 'document') {
  const target = normalizeDocumentFormat(targetFormat);
  if (target === 'html') {
    const doc = wrapHtmlDocument(html, baseName);
    return { blob: new Blob([doc], { type: 'text/html;charset=utf-8' }), text: doc, ext: 'html' };
  }
  if (target === 'md') {
    const td = await getTurndown();
    const text = td.turndown(html);
    return { blob: new Blob([text], { type: 'text/markdown;charset=utf-8' }), text, ext: 'md' };
  }
  if (target === 'txt') {
    const text = htmlToText(html);
    return { blob: new Blob([text], { type: 'text/plain;charset=utf-8' }), text, ext: 'txt' };
  }
  if (target === 'docx') {
    return { blob: await htmlToDocx(html, baseName), ext: 'docx' };
  }
  if (target === 'odt') {
    return { blob: await htmlToOdt(html, baseName), ext: 'odt' };
  }
  if (target === 'rtf') {
    const rtf = htmlToRtf(html);
    return { blob: new Blob([rtf], { type: 'application/rtf;charset=utf-8' }), text: rtf, ext: 'rtf' };
  }
  if (target === 'pdf') {
    return { blob: await htmlToPdfBlob(html, baseName), ext: 'pdf' };
  }
  if (target === 'epub') {
    return { blob: await htmlToEpub(html, baseName), ext: 'epub' };
  }
  throw new Error(`Unsupported document target: ${target}`);
}

export async function convertDocumentFile(file, targetFormat) {
  const source = normalizeDocumentFormat(file.name.split('.').pop());
  const baseName = getBaseName(file.name) || 'document';
  const { html } = await fileToHtml(file, source, file.name);
  return htmlToDocumentBlob(html, targetFormat, baseName);
}

async function textFromFileOrBuffer(input) {
  if (input instanceof File) return readFileAsText(input);
  if (typeof input === 'string') return input;
  if (input instanceof ArrayBuffer) return new TextDecoder().decode(input);
  if (ArrayBuffer.isView(input)) return new TextDecoder().decode(input);
  return String(input || '');
}

async function htmlToPdfBlob(html, baseName) {
  const html2pdf = await getHtml2Pdf();
  const tmp = document.createElement('div');
  tmp.setAttribute('aria-hidden', 'true');
  tmp.style.cssText = [
    'display:block',
    'position:relative',
    'width:800px',
    'min-height:1px',
    'box-sizing:border-box',
    'background:#fff',
    'color:#000',
    'padding:40px',
    'font-family:Georgia,serif',
    'font-size:14px', // type: document content (rendered into the PDF page)
    'line-height:1.5',
    'pointer-events:none',
  ].join(';');
  tmp.innerHTML = html || '<p></p>';
  document.body.appendChild(tmp);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    return await html2pdf().set({
      margin: 10,
      filename: `${baseName}.pdf`,
      image: { type: 'jpeg', quality: 0.92 },
      html2canvas: {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        scrollX: 0,
        scrollY: 0,
      },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
    }).from(tmp).toCanvas().toPdf().outputPdf('blob');
  } finally {
    tmp.remove();
  }
}

function odfXmlToHtml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) throw new Error('Could not parse OpenDocument XML.');
  const body = findFirstByLocalName(doc, 'body') || doc.documentElement;
  const text = findFirstByLocalName(body, 'text') || body;
  return childrenToHtml(text);
}

async function odtToHtml(arrayBuffer) {
  const JSZip = await getJsZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const contentFile = zip.file('content.xml');
  if (!contentFile) throw new Error('Not an ODT file: missing content.xml.');
  const xml = await contentFile.async('string');
  return odfXmlToHtml(xml);
}

function findFirstByLocalName(root, localName) {
  const all = root.getElementsByTagName('*');
  for (const el of all) if (el.localName === localName) return el;
  return null;
}

function childrenToHtml(node) {
  let out = '';
  for (const child of node.childNodes) out += odfNodeToHtml(child);
  return out || '<p></p>';
}

function odfNodeToHtml(node) {
  if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent || '');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const name = node.localName;
  if (name === 'h') {
    const level = Math.max(1, Math.min(6, parseInt(node.getAttribute('text:outline-level') || '1', 10) || 1));
    return `<h${level}>${childrenToHtml(node)}</h${level}>`;
  }
  if (name === 'p') return `<p>${childrenToHtml(node) || '<br>'}</p>`;
  if (name === 'span') return `<span>${childrenToHtml(node)}</span>`;
  if (name === 'line-break') return '<br>';
  if (name === 's') return ' ';
  if (name === 'tab') return '    ';
  if (name === 'a') {
    const href = node.getAttribute('xlink:href') || node.getAttribute('href') || '';
    return `<a href="${escapeAttr(href)}">${childrenToHtml(node)}</a>`;
  }
  if (name === 'list') return `<ul>${childrenToHtml(node)}</ul>`;
  if (name === 'list-item') return `<li>${childrenToHtml(node)}</li>`;
  if (name === 'table') return `<table>${childrenToHtml(node)}</table>`;
  if (name === 'table-row') return `<tr>${childrenToHtml(node)}</tr>`;
  if (name === 'table-cell' || name === 'covered-table-cell') return `<td>${childrenToHtml(node) || '&nbsp;'}</td>`;
  if (name === 'frame') return childrenToHtml(node);
  return childrenToHtml(node);
}

async function epubToHtml(arrayBuffer) {
  const JSZip = await getJsZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) throw new Error('Not an EPUB (missing META-INF/container.xml).');
  const containerXml = await containerFile.async('string');
  const opfPath = /full-path="([^"]+)"/.exec(containerXml)?.[1];
  if (!opfPath) throw new Error('EPUB: OPF file not referenced.');
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opfXml = await zip.file(opfPath).async('string');
  const opfDoc = new DOMParser().parseFromString(opfXml, 'application/xml');
  const itemMap = {};
  for (const item of opfDoc.getElementsByTagName('item')) {
    itemMap[item.getAttribute('id')] = item.getAttribute('href');
  }
  const spineRefs = [...opfDoc.getElementsByTagName('itemref')]
    .map((ref) => itemMap[ref.getAttribute('idref')])
    .filter(Boolean);
  const parts = [];
  for (const href of spineRefs) {
    const f = zip.file(opfDir + href);
    if (!f) continue;
    const xhtml = await f.async('string');
    const doc = new DOMParser().parseFromString(xhtml, 'application/xhtml+xml');
    const body = doc.getElementsByTagName('body')[0];
    if (body) parts.push(body.innerHTML);
  }
  return parts.join('\n<hr>\n') || '<p></p>';
}

async function htmlToOdt(html, title = 'Document') {
  const JSZip = await getJsZip();
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  zip.file('META-INF/manifest.xml', `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
  zip.file('styles.xml', `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"/>`);
  zip.file('content.xml', `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  office:version="1.2">
  <office:body><office:text>${htmlToOdfBody(html, title)}</office:text></office:body>
</office:document-content>`);
  return await zip.generateAsync({ type: 'blob', mimeType: ODT_MIME });
}

async function htmlToDocx(html, title = 'Document') {
  const JSZip = await getJsZip();
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`);
  zip.folder('_rels').file('.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`);
  const word = zip.folder('word');
  word.file('document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${htmlToWordBody(html)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>
</w:document>`);
  word.file('styles.xml', wordStylesXml());
  word.folder('_rels').file('document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
  const props = zip.folder('docProps');
  props.file('core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dc:creator>Fernwork</dc:creator><cp:lastModifiedBy>Fernwork</cp:lastModifiedBy></cp:coreProperties>`);
  props.file('app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Fernwork</Application></Properties>`);
  return zip.generateAsync({
    type: 'blob',
    mimeType: DOCX_MIME,
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

function htmlToWordBody(html) {
  const root = document.createElement('div');
  root.innerHTML = html || '';
  const blocks = [...root.childNodes].map((node) => wordBlock(node)).join('');
  return blocks || wordParagraph(wordRun(titleText(root) || 'Document'));
}

function titleText(root) {
  return root.textContent?.trim().slice(0, 200) || '';
}

function wordBlock(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent?.replace(/\s+/g, ' ').trim();
    return text ? wordParagraph(wordRun(text)) : '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    return wordParagraph(wordInlineChildren(node), `Heading${tag[1]}`);
  }
  if (tag === 'p' || tag === 'div' || tag === 'blockquote' || tag === 'pre') {
    return wordParagraph(wordInlineChildren(node, { code: tag === 'pre' }));
  }
  if (tag === 'ul' || tag === 'ol') {
    return [...node.children].map((child, index) => {
      if (child.tagName.toLowerCase() !== 'li') return wordBlock(child);
      const prefix = tag === 'ol' ? `${index + 1}. ` : '• ';
      return wordParagraph(wordRun(prefix) + wordInlineChildren(child));
    }).join('');
  }
  if (tag === 'table') return wordTable(node);
  if (tag === 'hr') return wordParagraph(wordRun(''));
  return [...node.childNodes].map((child) => wordBlock(child)).join('');
}

function wordParagraph(runs, style = '') {
  const props = style ? `<w:pPr><w:pStyle w:val="${escapeXml(style)}"/></w:pPr>` : '';
  return `<w:p>${props}${runs || wordRun('')}</w:p>`;
}

function wordInlineChildren(node, inherited = {}) {
  return [...node.childNodes].map((child) => wordInline(child, inherited)).join('');
}

function wordInline(node, inherited = {}) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent?.replace(/\s+/g, ' ') || '';
    return text ? wordRun(text, inherited) : '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '<w:r><w:br/></w:r>';
  if (tag === 'img') return wordRun(node.getAttribute('alt') || '[Image]', inherited);
  const style = {
    ...inherited,
    bold: inherited.bold || tag === 'strong' || tag === 'b',
    italic: inherited.italic || tag === 'em' || tag === 'i',
    code: inherited.code || tag === 'code',
  };
  if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table'].includes(tag)) {
    return wordRun(node.textContent?.replace(/\s+/g, ' ') || '', style);
  }
  return wordInlineChildren(node, style);
}

function wordRun(text, { bold = false, italic = false, code = false } = {}) {
  const props = [
    bold ? '<w:b/>' : '',
    italic ? '<w:i/>' : '',
    code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : '',
  ].join('');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function wordTable(table) {
  const rows = [...table.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr, :scope > tr')];
  const body = rows.map((row) => {
    const cells = [...row.children].filter((cell) => ['td', 'th'].includes(cell.tagName.toLowerCase()));
    return `<w:tr>${cells.map((cell) => `<w:tc><w:tcPr/><w:p>${wordInlineChildren(cell, { bold: cell.tagName.toLowerCase() === 'th' }) || wordRun('')}</w:p></w:tc>`).join('')}</w:tr>`;
  }).join('');
  return body ? `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>${body}</w:tbl>` : '';
}

function wordStylesXml() {
  const headings = [1, 2, 3, 4, 5, 6].map((level) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${Math.max(24, 36 - level * 2)}"/></w:rPr></w:style>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${headings}</w:styles>`;
}

function htmlToOdfBody(html, title) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html || '';
  let out = '';
  for (const child of tmp.childNodes) out += htmlNodeToOdf(child);
  return out || `<text:h text:outline-level="1">${escapeXml(title || 'Document')}</text:h><text:p/>`;
}

function htmlNodeToOdf(node) {
  if (node.nodeType === Node.TEXT_NODE) return escapeXml(node.textContent || '');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  const inner = [...node.childNodes].map(htmlNodeToOdf).join('');
  if (/^h[1-6]$/.test(tag)) return `<text:h text:outline-level="${tag[1]}">${inner}</text:h>`;
  if (tag === 'p' || tag === 'div') return `<text:p>${inner}</text:p>`;
  if (tag === 'br') return '<text:line-break/>';
  if (tag === 'ul' || tag === 'ol') return `<text:list>${inner}</text:list>`;
  if (tag === 'li') return `<text:list-item><text:p>${inner}</text:p></text:list-item>`;
  if (tag === 'table') return `<table:table>${inner}</table:table>`;
  if (tag === 'tr') return `<table:table-row>${inner}</table:table-row>`;
  if (tag === 'td' || tag === 'th') return `<table:table-cell><text:p>${inner}</text:p></table:table-cell>`;
  if (tag === 'strong' || tag === 'b' || tag === 'em' || tag === 'i' || tag === 'span' || tag === 'a') return inner;
  return inner;
}

async function htmlToEpub(html, title = 'Document') {
  const JSZip = await getJsZip();
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.folder('META-INF').file('container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  const uuid = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const oebps = zip.folder('OEBPS');
  oebps.file('content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">urn:uuid:${escapeXml(uuid)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chap" href="chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chap"/></spine>
</package>`);
  oebps.file('nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Nav</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">${escapeXml(title)}</a></li></ol></nav></body></html>`);
  oebps.file('chapter.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(title)}</title></head><body>${htmlToXhtml(html)}</body></html>`);
  return await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
}

function htmlToXhtml(html) {
  return String(html || '')
    .replace(/<br>/gi, '<br/>')
    .replace(/<hr>/gi, '<hr/>')
    .replace(/<img([^>]*?)(?<!\/)>/gi, '<img$1/>');
}

export function wrapHtmlDocument(bodyHtml, title) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font-family:Georgia,"Segoe UI",sans-serif;max-width:820px;margin:2em auto;padding:0 1em;line-height:1.6;color:#222;}
h1,h2,h3{line-height:1.25;margin-top:1.8em;}
pre{background:#f5f5f5;padding:1em;border-radius:4px;overflow-x:auto;}
code{font-family:ui-monospace,Consolas,monospace;background:#f2f2f2;padding:1px 4px;border-radius:3px;}
table{border-collapse:collapse;margin:1em 0;}th,td{border:1px solid #ddd;padding:6px 10px;}img{max-width:100%;}
</style></head><body>${bodyHtml}</body></html>`;
}

export function extractBodyHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.body?.innerHTML || html;
}

export function textToHtml(text) {
  const parts = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  return parts.map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('\n') || '<p></p>';
}

export function htmlToText(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return tmp.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

function htmlToRtf(html) {
  const text = htmlToText(html)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\n/g, '\\par\n');
  return `{\\rtf1\\ansi\\deff0\n${text}\n}`;
}

function rtfToText(rtf) {
  return String(rtf || '')
    .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\tab/g, '\t')
    .replace(/\\[a-zA-Z]+\d* ?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function escapeAttr(s) {
  return escapeHtml(s);
}

function escapeXml(s) {
  return String(s ?? '').replace(/[<>&"']/g, (m) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[m]));
}
