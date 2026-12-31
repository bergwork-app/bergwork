import { scene, devices } from '../lib/paper.mjs';
import config from '../../site.config.mjs';
import { escapeHtml, productMark } from '../lib/html.mjs';
import { featureRow } from '../lib/media.mjs';

export function render({ media }) {
  return {
    current: 'image',
    product: 'image',
    path: '/image/',
    og: 'ogImage',
    title: 'Layered image editor',
    description: 'berg:work Image is a layered image editor with local background removal, masks, adjustment layers, vector shapes, text and export preview. Runs in the browser on Fernwork or as a desktop app.',
    body: `<header class="page-band illustrated">
      <div>
        ${productMark('image', 'large')}
        <p class="kicker kicker--name">${escapeHtml(config.products.image)}</p>
        <h1>Layered <em>image editing</em></h1>
        <p>Remove backgrounds, combine photos, retouch details and export in standard web and print formats directly on your computer. Your images are never uploaded.</p>
        <p>You can try the shared editor in your browser via Fernwork Image Pro.</p>
        <p class="band-actions"><a class="button" href="/download/image/">Download berg:work Image</a> <a class="text-link" href="https://fernwork.net/tools/image-pro?sample">Try with a sample photo <span aria-hidden="true">→</span></a></p>
      </div>
      ${scene('image')}
    </header>

    <section class="showcase ruled-section" aria-labelledby="image-move-title">
      <div class="section-heading">
        <p class="kicker">Browser preview</p>
        <h2 id="image-move-title">Working with layers</h2>
      </div>
      ${featureRow(media.get('image-move'), 'Composing a poster in layers', `<p>Remove a photo’s background, place it on a new scene, scale and rotate it, add a heading with a drop shadow and warm up the colours using a Curves layer. Each element remains on its own layer so you can move, hide or edit it later.</p>`)}
    </section>

    <section class="feature-section ruled-section" aria-labelledby="image-features-title">
      <div class="section-heading">
        <p class="kicker">Tools</p>
        <h2 id="image-features-title">From masking to export</h2>
      </div>
      <div class="feature-rows">
        ${featureRow(media.get('image-cutout'), 'Local background removal', `<p>Remove backgrounds in one step directly on your computer. The output is stored as a layer mask so the original pixels stay intact and you can refine edges with a brush.</p>`)}
        ${featureRow(media.get('image-transform'), 'Transform layers', `<p>Scale and rotate layers with on-canvas handles or type exact coordinates, dimensions and rotation angles. Flipping and distortion are built in as well.</p>`)}
        ${featureRow(media.get('image-layers'), 'Layers and masks', `<p>Includes layer groups, pixel and vector masks, clipping masks, opacity and fill settings, locks, colour labels, 27 blend modes and layer search.</p>`)}
        ${featureRow(media.get('image-curves'), 'Adjustment layers', `<p>Apply curves, levels, hue and saturation, exposure, gradient maps and colour lookup tables on separate adjustment layers that remain editable at any time.</p>`)}
        ${featureRow(media.get('image-text'), 'Editable typography', `<p>Create point and area text with typography controls and OpenType features. Text remains editable directly on the canvas.</p>`)}
        ${featureRow(media.get('image-shapes'), 'Vector shapes and paths', `<p>Draw Bézier paths with the pen tool and adjust anchor points and handles with direct selection. Parametric shapes, Boolean operations and vector masks scale cleanly at any size.</p>`)}
        ${featureRow(media.get('image-styles'), 'Live layer styles', `<p>Add drop shadows, strokes, outer glow and colour or gradient overlays live on text, shapes and raster layers.</p>`)}
        ${featureRow(media.get('image-selection'), 'Selection tools', `<p>Select by colour range, rectangle, ellipse, lasso, polygon, magic wand or quick mask, with feathering and edge refinement.</p>`)}
        ${featureRow(media.get('image-export'), 'Export with live preview', `<p>Export to PNG, JPEG, WebP, AVIF or TIFF with a live preview and estimated file size before saving. Export full documents, artboards or individual layers at 1×, 2× and 3×.</p>`)}
      </div>
      <p class="also-line"><strong>Additional tools:</strong> Pressure-sensitive brush and eraser, spot healing, clone stamp, content-aware fill, dodge and burn, live filters (blur, noise, sharpen, lens correction, denoise), artboards, and import for PNG, JPEG, TIFF, HEIC, WebP, AVIF and GIF with colour profiles.</p>
    </section>

    <section class="evidence-strip" aria-labelledby="measured-title">
      <div class="section-heading">
        <p class="kicker">Benchmarks</p>
        <h2 id="measured-title">Built for large files</h2>
      </div>
      <div class="evidence-grid">
        <article><p class="big-number">200 MP</p><h3>Large documents</h3><p>A 20-layer, 200-megapixel document was saved, reopened and verified pixel by pixel in both the browser and the desktop build.</p></article>
        <article><p class="big-number">0.9 MB</p><h3>Initial download</h3><p>The browser downloads under 1 MB and the editor is usable within one to two seconds (measured 24 October 2026, laptop, empty cache).</p></article>
        <article><p class="big-number">16-bit</p><h3>Colour depth</h3><p>Documents support 16 bits per channel, and tagged PNG, JPEG and TIFF files are converted using their embedded colour profiles.</p></article>
      </div>
    </section>

    <section class="limitations ruled-section" aria-labelledby="image-limits-title">
      <div class="section-heading">
        <p class="kicker">Current limitations</p>
        <h2 id="image-limits-title">What is still limited</h2>
      </div>
      <ul class="plain-list plain-list--compact">
        <li><strong>PSD files:</strong> PSD files open with their layers, though not every effect imports accurately yet. Saving as PSD works.</li>
        <li><strong>Object selection:</strong> Click-to-select objects works locally, but currently takes 14 to 22 seconds per run.</li>
        <li><strong>RAW photos:</strong> DNG files open in the browser; other camera RAW formats require the desktop app.</li>
        <li><strong>Smartphones:</strong> The editor loads on phones, but its interface is built for a larger screen with a mouse or stylus.</li>
      </ul>
    </section>

    <section class="non-goals" aria-labelledby="non-goals-title">
      <div class="section-heading">
        <p class="kicker">Scope</p>
        <h2 id="non-goals-title">Out of scope</h2>
      </div>
      <ul class="tag-list">
        <li>3D</li><li>Video and timelines</li><li>Animation</li><li>Web layout slicing</li><li>Cloud collaboration</li><li>Stock or template store</li><li>Plug-in marketplace</li><li>Third-party editor plug-ins</li><li>Pixel-identical rendering to other editors</li><li>Print separations</li>
      </ul>
    </section>

    <section class="planned-panel" aria-labelledby="image-desktop-title">
      <div><p class="kicker">Desktop</p><h2 id="image-desktop-title">Standalone app</h2>${devices()}</div>
      <div>
        <p>berg:work Image is also available as an early desktop app for Windows, macOS and Linux, opening and saving files directly on disk in its own window.</p>
        <p>You can optionally connect local AI assistants such as Claude Code, Codex, Claude Desktop or VS Code on your computer without a berg:work server.</p>
        <a class="button button--cream" href="/download/image/">Download berg:work Image</a>
      </div>
    </section>

    <section class="cta-band" aria-labelledby="image-cta-title">
      <h2 id="image-cta-title">Try the image editor</h2>
      <p>Runs directly in your browser on Fernwork, with no installation and no file uploads.</p>
      <div class="cta-actions">
        <a class="button" href="https://fernwork.net/tools/image-pro">Open Image Pro on Fernwork</a>
        <a class="button button--cream" href="https://fernwork.net/tools/image-pro?sample">Open sample photo</a>
      </div>
    </section>`,
  };
}
