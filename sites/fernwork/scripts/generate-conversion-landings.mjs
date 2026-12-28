import { readFile, writeFile } from 'node:fs/promises';
import { CONVERSION_INTENTS, POPULAR_CONVERSION_SLUGS } from '../tools/js/conversion-intents.js';

const ROOT = new URL('../', import.meta.url);
const LASTMOD = '2026-06-28';
const SITE = 'https://fernwork.net';
const VERSION = '20261023t';
const KIT_VERSION = '20261023t';
const COMPONENTS_VERSION = '20261023t';

const tabIdToContainer = {
  image: 'tab-image',
  video: 'tab-video',
  audio: 'tab-audio',
  data: 'tab-data',
  'table-convert': 'tab-table-convert',
  documents: 'tab-documents',
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function relatedFor(intent) {
  const sameCategory = CONVERSION_INTENTS
    .filter((item) => item.slug !== intent.slug && item.category === intent.category)
    .slice(0, 5);
  const popular = POPULAR_CONVERSION_SLUGS
    .map((slug) => CONVERSION_INTENTS.find((item) => item.slug === slug))
    .filter((item) => item && item.slug !== intent.slug && !sameCategory.some((related) => related.slug === item.slug))
    .slice(0, Math.max(0, 6 - sameCategory.length));
  return [...sameCategory, ...popular];
}

function renderRelatedLinks(intent) {
  return relatedFor(intent).map((item) => (
    `<a class="fw-chip conversion-chip" href="./${item.slug}">${escapeHtml(item.h1.replace(' Converter', ''))}</a>`
  )).join('\n          ');
}

// Overview pages ("image converter" searches) land on the tool itself, like the pair pages.
const CATEGORY_LANDINGS = [
  {
    slug: 'image-converter',
    tab: 'image',
    category: 'Images',
    h1: 'Image Converter',
    title: 'Image Converter - Convert images locally | Fernwork',
    description: 'Convert, resize and compress images in your browser without uploads or tracking.',
    line: 'Convert, resize and compress JPG, PNG, WebP, AVIF, HEIC, TIFF and more.',
    lead: 'Convert, resize and compress images in your browser without uploads or tracking.',
    facts: ['Convert common image formats locally.', 'Resize and adjust quality before download.', 'Use Image Tools for crop, EXIF, colors and OCR workflows.'],
  },
  {
    slug: 'video-converter',
    tab: 'video',
    category: 'Video',
    h1: 'Video Converter',
    title: 'Video Converter - Convert video locally | Fernwork',
    description: 'Convert video files in your browser with local FFmpeg-powered processing.',
    line: 'Convert and trim MP4, MOV, WebM, MKV and more, or turn a clip into a GIF.',
    lead: 'Convert video files in your browser with local FFmpeg-powered processing.',
    facts: ['Convert video files locally in the browser.', "Encode with your browser's built-in video encoder, or FFmpeg.wasm where the browser cannot.", 'Keep source footage on your device.'],
  },
  {
    slug: 'audio-converter',
    tab: 'audio',
    category: 'Audio',
    h1: 'Audio Converter',
    title: 'Audio Converter - Convert audio locally | Fernwork',
    description: 'Convert audio files locally in your browser without uploading recordings.',
    line: 'Convert and trim MP3, WAV, FLAC, OGG, M4A and more.',
    lead: 'Convert audio files locally in your browser without uploading recordings.',
    facts: ['Convert common audio files locally.', 'Export to browser-supported audio formats.', 'No upload, account or tracking.'],
  },
];

function renderPage(intent) {
  const path = `/tools/${intent.slug}`;
  const containerId = tabIdToContainer[intent.tab];
  if (!containerId) throw new Error(`Unknown tab for ${intent.slug}: ${intent.tab}`);
  const intentJson = JSON.stringify({
    slug: intent.slug,
    tab: intent.tab,
    from: intent.from,
    to: intent.to,
    output: intent.output,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${escapeHtml(intent.title)}</title>
  <meta name="description" content="${escapeHtml(intent.description)}">
  <script src="../assets/theme.js?v=20260419p"></script>
  <link rel="stylesheet" href="../assets/kit/tokens.css?v=${KIT_VERSION}">
  <link rel="stylesheet" href="../assets/style.css?v=${KIT_VERSION}">
  <link rel="stylesheet" href="../assets/kit/components.css?v=${COMPONENTS_VERSION}">
  <link rel="stylesheet" href="./conversion-intent.css?v=${VERSION}">
  <link rel="canonical" href="${SITE}${path}">
  <meta property="og:site_name" content="Fernwork">
  <meta property="og:title" content="${escapeHtml(intent.title)}">
  <meta property="og:description" content="${escapeHtml(intent.description)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:image" content="${SITE}/assets/icons/og-image.png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(intent.title)}">
  <meta name="twitter:description" content="${escapeHtml(intent.description)}">
  <meta name="twitter:image" content="${SITE}/assets/icons/og-image.png">
  <link rel="icon" type="image/svg+xml" href="../assets/icons/favicon.svg">
  <link rel="manifest" href="../manifest.webmanifest">
  <meta name="theme-color" content="#0a0a0a">
  <meta name="color-scheme" content="dark light">
  <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
</head>
<body>
  <main class="main-content conversion-intent-page">
    <header class="fw-page-header cv-preset-head">
      <div class="fw-page-header__titles">
        <h1 class="fw-h1">${escapeHtml(intent.h1)}</h1>
        <p class="fw-lede">${escapeHtml(intent.line)}</p>
      </div>
    </header>

    <section class="conversion-tool-shell" aria-label="${escapeHtml(intent.h1)}">
      <div class="tab-content active" id="${containerId}"></div>
    </section>

    <nav class="conversion-related cv-related" aria-labelledby="related-conversions-title">
      <h2 class="cv-related__h" id="related-conversions-title">Related</h2>
      <div class="conversion-quick-link-row fw-chips">
          ${renderRelatedLinks(intent)}
      </div>
    </nav>

    <noscript>
      <section style="max-width:800px;margin:24px auto;padding:16px;border:1px solid #444;border-radius:8px;font-family:system-ui,sans-serif;line-height:1.5;">
        <h2 style="margin-top:0;">JavaScript required</h2>
        <p>${escapeHtml(intent.h1)} runs locally in your browser, so JavaScript has to be enabled.</p>
        <p>${escapeHtml(intent.lead)}</p>
        <ul>
          ${intent.facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join('\n          ')}
        </ul>
        <p><a href="./converters#${escapeHtml(intent.tab)}">All converters</a></p>
      </section>
    </noscript>
  </main>

  <script type="module">
    window.__fernworkNavParent = 'converters';
    window.__fernworkConversionIntent = ${intentJson};

    import { injectSeo, registerServiceWorker } from '../assets/seo.js?v=20260628c';
    import { initNav } from '../assets/nav.js?v=${VERSION}';

    injectSeo({
      pageTitle: ${JSON.stringify(intent.title)},
      pageDescription: ${JSON.stringify(intent.description)},
      pagePath: ${JSON.stringify(path)}
    });
    registerServiceWorker();
    initNav();

    const { init } = await import('./js/converters.js?v=${VERSION}');
    init({ only: [window.__fernworkConversionIntent.tab], intent: window.__fernworkConversionIntent });
  </script>
</body>
</html>
`;
}

async function writePages() {
  await Promise.all([...CONVERSION_INTENTS, ...CATEGORY_LANDINGS].map(async (intent) => {
    const url = new URL(`tools/${intent.slug}.html`, ROOT);
    await writeFile(url, renderPage(intent), 'utf8');
  }));
}

async function updateSitemap() {
  const sitemapUrl = new URL('sitemap.xml', ROOT);
  let sitemap = await readFile(sitemapUrl, 'utf8');
  const existing = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
  const additions = [...CONVERSION_INTENTS, ...CATEGORY_LANDINGS]
    .map((intent) => `${SITE}/tools/${intent.slug}`)
    .filter((loc) => !existing.has(loc))
    .map((loc) => `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${LASTMOD}</lastmod>\n  </url>`)
    .join('\n');

  if (!additions) return;
  sitemap = sitemap.replace('</urlset>', `${additions}\n</urlset>`);
  await writeFile(sitemapUrl, sitemap, 'utf8');
}

await writePages();
await updateSitemap();
console.log(`Generated ${CONVERSION_INTENTS.length + CATEGORY_LANDINGS.length} conversion landing pages.`);
