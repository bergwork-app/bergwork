import { scene, devices } from '../lib/paper.mjs';
import config from '../../site.config.mjs';
import { isPublished } from '../../downloads.config.mjs';
import { escapeHtml, productMark } from '../lib/html.mjs';
import { dateExample, featureRow } from '../lib/media.mjs';

export function render({ assets, media }) {
  const android = isPublished('pdf', 'android');
  return {
    current: 'pdf',
    product: 'pdf',
    path: '/pdf/',
    og: 'ogPdf',
    title: 'PDF editor',
    description: 'berg:work PDF edits existing text, images and vector drawings directly inside PDF files, manages pages, redacts permanently, signs documents and runs local OCR.',
    body: `<header class="page-band illustrated">
      <div>
        ${productMark('pdf', 'large')}
        <p class="kicker kicker--name">${escapeHtml(config.products.pdf)}</p>
        <h1>Edit existing <em>PDF content</em></h1>
        <p>Change text, images and vector drawings directly inside a PDF file and save a standard PDF. You can use the shared editor in your browser on Fernwork, with all processing running locally on your computer.</p>
        <p class="band-actions"><a class="button" href="/download/pdf/">Download berg:work PDF</a> <a class="text-link" href="https://fernwork.net/tools/pdf-tools?sample">Try with a sample PDF <span aria-hidden="true">→</span></a></p>
      </div>
      ${scene('pdf')}
    </header>

    <section class="showcase ruled-section" aria-labelledby="pdf-move-title">
      <div class="section-heading">
        <p class="kicker">Browser preview</p>
        <h2 id="pdf-move-title">Direct object editing</h2>
      </div>
      ${featureRow(media.get('pdf-move'), 'Select, move and edit on the page', `<p>In <strong>Edit PDF</strong> mode, text lines, images and vector drawings behave as editable objects. Move headings, reposition a drawing together with its label, or double-click any line to edit its wording.</p>
        <p>Every step can be undone, and your original file remains unchanged until you save.</p>`)}
    </section>

    <section class="feature-section ruled-section" aria-labelledby="pdf-features-title">
      <div class="section-heading">
        <p class="kicker">Tools</p>
        <h2 id="pdf-features-title">What you can change in a PDF</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(null, 'Edit text in the original font', `<p>Click a text line to change wording or numbers. Font, size, style and colour come from the PDF itself, and mixed formatting stays intact across undo, saving and reopening.</p>`, { example: dateExample(assets.home, 'en') })}
        ${featureRow(media.get('pdf-replace'), 'Find and replace', `<p>Press Ctrl+H to search the whole document and replace matches one by one or all at once, optionally by matching case or whole words only. Anything that cannot be replaced is listed with the reason.</p>`)}
        ${featureRow(media.get('pdf-select-many'), 'Multi-object selection', `<p>Drag a selection box across a table or diagram to pick up every cell and rule at once. Move, group or align the selected objects together.</p>`)}
        ${featureRow(media.get('pdf-precise'), 'Exact coordinates and path points', `<p>Check and enter exact X/Y position, width, height and rotation angle in the Properties panel, align objects to the page, rotate by 90° or adjust vector path points.</p>`)}
        ${featureRow(media.get('pdf-insert'), 'Insert new elements', `<p>Add text, images, rectangles, ellipses, arrows, freehand drawings, comments or a visible signature on any page.</p>`)}
        ${featureRow([media.get('pdf-picture'), media.get('pdf-crop')], 'Replace and crop pictures', `<p>Swap a picture for another file: the new one is fitted into the old frame without distortion. Crop freely or to 1:1, 4:3 or 16:9. Cropped areas stay in the PDF unless you choose <strong>Delete cropped areas</strong>.</p>`)}
        ${featureRow(media.get('pdf-pages'), 'Page management', `<p>Drag thumbnails to reorder pages, duplicate, delete or rotate them, append pages from another file, or save a page range as a separate PDF.</p>`)}
        ${featureRow([media.get('pdf-redaction-find'), media.get('pdf-redaction')], 'Permanent redaction', `<p>Search for names or phrases, inspect every match in context and mark them all at once. On export, the underlying characters are deleted from the file instead of only being covered visually.</p>
        <p>The search does not find text inside pictures. Check links, layer names and page labels yourself as well.</p>`)}
        ${featureRow(media.get('pdf-sign'), 'Signatures', `<p>Draw, type or insert a handwritten signature on the page, or sign with a digital certificate. Signing takes place locally on your device.</p>`)}
        ${featureRow(media.get('pdf-ocr'), 'Local text recognition (OCR)', `<p>Recognises text in scanned PDFs directly in your browser (measured at 2 to 4 seconds on the sample page here) and adds a searchable, copyable text layer.</p>`)}
        ${featureRow(media.get('pdf-tools'), 'Additional document tools', `<p>Includes bookmarks, page numbers, watermarks, form filling, document metadata, file optimisation, password protection, document comparison and batch jobs.</p>`)}
      </div>
    </section>

    <section class="evidence-strip" aria-labelledby="pdf-measured-title">
      <div class="section-heading">
        <p class="kicker">Measured on 24 October 2026 (laptop, empty cache)</p>
        <h2 id="pdf-measured-title">Fast startup, local processing</h2>
      </div>
      <div class="evidence-grid">
        <article><p class="big-number">1 MB</p><h3>Initial download</h3><p>Your browser downloads about 1 MB and is ready to open a PDF after around two seconds. The PDF engine and OCR load only when a document needs them.</p></article>
        <article><p class="big-number">2–4 s</p><h3>Sample scan OCR</h3><p>On the sample scanned page above, local text recognition took 2.4 and 3.6 seconds on a laptop.</p></article>
        <article><p class="big-number">0</p><h3>File uploads</h3><p>The shared editor in Fernwork PDF Tools opens, edits and saves documents directly on your computer without uploading them.</p></article>
      </div>
    </section>

    <section class="limitations ruled-section" aria-labelledby="pdf-limits-title">
      <div class="section-heading">
        <p class="kicker">Current limitations</p>
        <h2 id="pdf-limits-title">What is still limited</h2>
      </div>
      <ul class="plain-list plain-list--compact">
        <li><strong>Multi-line paragraphs:</strong> PDF files usually store text line by line. Automatic reflow across separate lines in a paragraph is not implemented yet.</li>
        <li><strong>Text frame height:</strong> Narrowing an existing text box does not automatically increase its height.</li>
        <li><strong>Smartphones:</strong> Toolbars move out of the way while typing (also in landscape mode), and focused form fields zoom in automatically. For larger edits, a bigger screen is still easier to work on.</li>
        <li><strong>Large scans:</strong> Opening and saving very large scanned PDFs is still slow.</li>
        <li><strong>Files above 256 MB:</strong> You can only view these PDFs, not edit, save or print them.</li>
      </ul>
    </section>

    <section class="planned-panel" aria-labelledby="pdf-desktop-title">
      <div><p class="kicker">Desktop and mobile</p><h2 id="pdf-desktop-title">Standalone app</h2>${devices()}</div>
      <div>
        <p>berg:work PDF is also available as an early standalone app for ${android ? 'Windows, macOS, Linux and Android' : 'Windows, macOS and Linux (Android coming soon)'}, with its own window, native open and save dialogs, and direct opening from your file manager${android ? ' or Android’s Share menu' : ''}.</p>
        <p>On desktop computers, you can optionally connect local AI assistants such as Claude Code, Codex, Claude Desktop or VS Code to work with PDFs on your machine without a berg:work server.</p>
        <a class="button button--cream" href="/download/pdf/">Download berg:work PDF</a>
      </div>
    </section>

    <section class="cta-band" aria-labelledby="pdf-cta-title">
      <h2 id="pdf-cta-title">Try the PDF editor</h2>
      <p>Runs directly in your browser on Fernwork, with no installation and no file uploads.</p>
      <div class="cta-actions">
        <a class="button" href="https://fernwork.net/tools/pdf-tools">Open PDF Tools on Fernwork</a>
        <a class="button button--cream" href="https://fernwork.net/tools/pdf-tools?sample">Open sample PDF</a>
      </div>
    </section>`,
  };
}
