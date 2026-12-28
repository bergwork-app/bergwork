// Generates the unit conversion-pair landing pages (tools/<slug>.html, e.g. tools/lbs-to-kg.html) from
// tools/js/unit-pairs.js, using the real unit-converter engine for every number on the page, and adds them to
// sitemap.xml. Run after changing unit-pairs.js:  node scripts/generate-unit-pair-pages.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { UNIT_PAIRS, pairBySlug, relatedPairs } from '../tools/js/unit-pairs.js';
import { CATEGORIES, convert, conversionFormula, formatEditableNumber } from '../tools/js/unit-converter.js';

const ROOT = new URL('../', import.meta.url);
const LASTMOD = '2026-10-14';
const SITE = 'https://fernwork.net';
const VERSION = '20261023t';
const CSS_VERSION = '20261023t';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const lowerFirst = (text) => text.charAt(0).toLowerCase() + text.slice(1);

/** Table numbers: at most 6 significant digits, decimal point, no grouping (G5). */
function tableNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return formatEditableNumber(value);
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e15 || abs < 1e-6) return value.toExponential(4);
  return String(Number.parseFloat(value.toPrecision(6)));
}

const CATEGORY_NOTES = {
  volume: 'These pages use US customary units (US fluid ounce, US gallon). UK gallons and the other volume units are in the Volume converter.',
  data: 'MB and GB here are SI (decimal) units: 1 GB = 1000 MB. Binary units such as MiB and GiB are in the Data converter.',
  fuel: 'mpg here means miles per US gallon. UK mpg and km/L are in the Fuel Economy converter.',
};

function pairFacts(pair) {
  const cat = CATEGORIES[pair.category];
  const from = cat.units[pair.from];
  const to = cat.units[pair.to];
  const linear = !cat.custom && from.factor && to.factor;
  const factor = convert(1, pair.from, pair.to, pair.category);
  const back = convert(1, pair.to, pair.from, pair.category);
  const example = pair.values[Math.min(pair.values.length - 1, 3)];
  return {
    cat, from, to, linear, example,
    factor: formatEditableNumber(factor),
    back: formatEditableNumber(back),
    exampleResult: tableNumber(convert(example, pair.from, pair.to, pair.category)),
    formula: conversionFormula(pair.from, pair.to, pair.category),
  };
}

function lede(pair) {
  return `${pair.fromLabel} to ${lowerFirst(pair.toLabel)}`;
}

function title(pair) {
  return `${pair.h1} — ${lede(pair)} converter | Fernwork`;
}

function description(pair) {
  const f = pairFacts(pair);
  const fact = f.linear
    ? `1 ${f.from.symbol} = ${f.factor} ${f.to.symbol}`
    : `${f.example} ${f.from.symbol} = ${f.exampleResult} ${f.to.symbol}`;
  return `Convert ${lowerFirst(pair.fromLabel)} (${f.from.symbol}) to ${lowerFirst(pair.toLabel)} (${f.to.symbol}): ${fact}. Common values, the formula and the reverse conversion, right in your browser.`;
}

function faq(pair) {
  const f = pairFacts(pair);
  const reverse = pairBySlug(pair.reverse);
  const items = [];
  items.push({
    q: `How do I convert ${lowerFirst(pair.fromLabel)} to ${lowerFirst(pair.toLabel)}?`,
    a: f.linear
      ? `Multiply the value in ${f.from.symbol} by ${f.factor}. The formula is ${f.formula}. For example, ${f.example} ${f.from.symbol} = ${f.exampleResult} ${f.to.symbol}.`
      : `Use the formula ${f.formula}. For example, ${f.example} ${f.from.symbol} = ${f.exampleResult} ${f.to.symbol}.`,
  });
  items.push(f.linear
    ? { q: `How many ${f.to.symbol} is 1 ${f.from.symbol}?`, a: `1 ${f.from.symbol} = ${f.factor} ${f.to.symbol}.` }
    : { q: `What is ${pair.values[0]} ${f.from.symbol} in ${f.to.symbol}?`, a: `${pair.values[0]} ${f.from.symbol} = ${tableNumber(convert(pair.values[0], pair.from, pair.to, pair.category))} ${f.to.symbol}.` });
  if (reverse) {
    items.push({
      q: `How do I convert ${f.to.symbol} back to ${f.from.symbol}?`,
      a: f.linear
        ? `Press the swap button above, or open ${reverse.h1}: 1 ${f.to.symbol} = ${f.back} ${f.from.symbol}.`
        : `Press the swap button above, or open ${reverse.h1}. The formula is ${conversionFormula(pair.to, pair.from, pair.category)}.`,
      link: reverse,
    });
  }
  if (CATEGORY_NOTES[pair.category]) {
    items.push({ q: 'Which units does this page use?', a: CATEGORY_NOTES[pair.category] });
  }
  return items;
}

function renderPage(pair) {
  const path = `/tools/${pair.slug}`;
  const f = pairFacts(pair);
  const pageTitle = title(pair);
  const pageDescription = description(pair);
  const questions = faq(pair);
  const related = relatedPairs(pair);
  const faqJson = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: questions.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  };
  const rows = pair.values.map((value) => {
    const result = convert(value, pair.from, pair.to, pair.category);
    return `            <tr data-pair-value="${value}"><td><button type="button" class="uc-pair__use" aria-label="Use ${value} ${escapeHtml(f.from.symbol)}">${value}</button></td><td class="is-num">${escapeHtml(tableNumber(result))}</td></tr>`;
  }).join('\n');
  const answer = (item) => item.link
    ? escapeHtml(item.a).replace(escapeHtml(item.link.h1), `<a href="./${item.link.slug}">${escapeHtml(item.link.h1)}</a>`)
    : escapeHtml(item.a);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(pageDescription)}">
  <script src="../assets/theme.js?v=20260419p"></script>
  <link rel="stylesheet" href="../assets/kit/tokens.css?v=${CSS_VERSION}">
  <link rel="stylesheet" href="../assets/style.css?v=${CSS_VERSION}">
  <link rel="stylesheet" href="../assets/kit/components.css?v=${CSS_VERSION}">
  <link rel="stylesheet" href="./unit-converter.css?v=${CSS_VERSION}">
  <!-- oo:seo-block -->
  <link rel="canonical" href="${SITE}${path}">
  <meta property="og:site_name" content="Fernwork">
  <meta property="og:title" content="${escapeHtml(pageTitle)}">
  <meta property="og:description" content="${escapeHtml(pageDescription)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:locale" content="en_US">
  <meta property="og:image" content="${SITE}/assets/icons/og-image.png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(pageTitle)}">
  <meta name="twitter:description" content="${escapeHtml(pageDescription)}">
  <meta name="twitter:image" content="${SITE}/assets/icons/og-image.png">
  <link rel="icon" type="image/svg+xml" href="../assets/icons/favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="../assets/icons/icon-32.png">
  <link rel="icon" type="image/png" sizes="192x192" href="../assets/icons/icon-192.png">
  <link rel="shortcut icon" href="../assets/icons/favicon.ico">
  <link rel="apple-touch-icon" sizes="180x180" href="../assets/icons/apple-touch-icon.png">
  <link rel="manifest" href="../manifest.webmanifest">
  <meta name="theme-color" content="#0a0a0a">
  <meta name="color-scheme" content="dark light">
  <meta name="format-detection" content="telephone=no">
  <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <script type="application/ld+json">${JSON.stringify(faqJson).replace(/</g, '\\u003c')}</script>
</head>
<body>
  <main class="main-content uc-pair-main">
    <!-- oo:seo-content -->
    <article class="uc-pair" data-pair="${pair.slug}">
      <header class="uc-pair__head">
        <h1>${escapeHtml(pair.h1)}</h1>
        <p class="uc-pair__lede">${escapeHtml(lede(pair))}</p>
      </header>
      <div class="uc-pair__grid">
        <div class="uc-pair__main">
          <div class="tab-content active" id="tab-${pair.category}"></div>
          <noscript>
            <p>${escapeHtml(f.linear ? `1 ${f.from.symbol} = ${f.factor} ${f.to.symbol}` : f.formula)}. The live converter needs JavaScript.</p>
          </noscript>
          <nav class="uc-pair__related" aria-labelledby="uc-related-title">
            <h2 id="uc-related-title">Related</h2>
            <div class="fw-chips">
${related.map((item) => `              <a class="fw-chip" href="./${item.slug}">${escapeHtml(item.h1)}</a>`).join('\n')}
              <a class="fw-chip uc-pair__all" href="./unit-converter#${pair.category}">All ${escapeHtml(lowerFirst(f.cat.name))} units →</a>
            </div>
          </nav>
        </div>
        <section class="uc-pair__table" aria-labelledby="uc-common-title">
          <h2 id="uc-common-title">Common values</h2>
          <div class="fw-table-wrap">
            <table class="fw-table" data-pair-table>
              <thead><tr><th scope="col">${escapeHtml(f.from.symbol)}</th><th scope="col" class="is-num">${escapeHtml(f.to.symbol)}</th></tr></thead>
              <tbody>
${rows}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <section class="uc-pair__faq" aria-labelledby="uc-faq-title">
        <h2 id="uc-faq-title">Questions</h2>
${questions.map((item) => `        <div>
          <h3>${escapeHtml(item.q)}</h3>
          <p>${answer(item)}</p>
        </div>`).join('\n')}
      </section>
    </article>
  </main>
  <script type="module">
    import { injectSeo, registerServiceWorker } from '../assets/seo.js?v=20260628c';
    import { initNav } from '../assets/nav.js?v=${CSS_VERSION}';
    injectSeo({
      pageTitle: ${JSON.stringify(pageTitle)},
      pageDescription: ${JSON.stringify(pageDescription)},
      pagePath: ${JSON.stringify(path)}
    });
    registerServiceWorker();
    initNav();
    try {
      await window.__ooServiceWorkerReady;
    } catch (_) {}
    const { initPair } = await import('./js/unit-converter.js?v=${VERSION}');
    initPair(${JSON.stringify(pair.slug)});
  </script>
</body>
</html>
`;
}

async function writePages() {
  await Promise.all(UNIT_PAIRS.map((pair) => writeFile(new URL(`tools/${pair.slug}.html`, ROOT), renderPage(pair), 'utf8')));
}

async function updateSitemap() {
  const sitemapUrl = new URL('sitemap.xml', ROOT);
  let sitemap = await readFile(sitemapUrl, 'utf8');
  const existing = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
  const additions = UNIT_PAIRS
    .map((pair) => `${SITE}/tools/${pair.slug}`)
    .filter((loc) => !existing.has(loc))
    .map((loc) => `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${LASTMOD}</lastmod>\n  </url>`)
    .join('\n');
  if (!additions) return;
  sitemap = sitemap.replace('</urlset>', `${additions}\n</urlset>`);
  await writeFile(sitemapUrl, sitemap, 'utf8');
}

await writePages();
await updateSitemap();
console.log(`Generated ${UNIT_PAIRS.length} unit conversion-pair pages.`);
