import config from '../../site.config.mjs';
import { escapeHtml } from './html.mjs';
import { footerRange, mark } from './paper.mjs';

// Two languages: English at the original addresses, German under /de/. Every page names its counterpart
// (`page.alternates`, set by build.mjs); the switch in the header leads to the same page in the other language.
const text = {
  en: { skip: 'Skip to content', primary: 'Main navigation', switchLabel: 'Deutsch', switchShort: 'DE', switchLang: 'de', locale: 'en_US' },
  de: { skip: 'Zum Inhalt springen', primary: 'Hauptnavigation', switchLabel: 'English', switchShort: 'EN', switchLang: 'en', locale: 'de_DE' },
};

/** The same address in the given language: /de/… for German, the original address for English. */
export function localPath(path, lang) {
  return lang === 'de' ? `/de${path}` : path;
}

function structuredData() {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: config.siteName,
        email: config.contactEmail,
        founder: { '@type': 'Person', name: 'Florian Fischer' },
        ...(config.siteUrl ? { url: config.siteUrl } : {}),
      },
    ],
  };
}

// Kopf und Fuß aller Seiten mit den drei Registern.
const homeText = {
  en: { privacy: 'Privacy', download: 'Download', pricing: 'Pricing', gluck: 'A traditional miners’ greeting before a shift: wishing a safe return to the surface.', legal: 'Legal notice', terms: 'Terms', source: 'Source code', license: 'Licence', downloads: 'Downloads', contact: 'Contact', quiet: 'No cookies or analytics' },
  de: { privacy: 'Datenschutz', download: 'Download', pricing: 'Preise', gluck: 'Alter Bergmannsgruß vor der Schicht: sicher wieder nach oben kommen.', legal: 'Impressum', terms: 'Nutzungsbedingungen', source: 'Quellcode', license: 'Lizenz', downloads: 'Downloads', contact: 'Kontakt', quiet: 'Ohne Cookies und Tracking' },
};

function wordmark(href, here = false) {
  return `<a class="logo" href="${href}" aria-label="berg:work"${here ? ' aria-current="page"' : ''}>${mark}<span aria-hidden="true">berg<i>:</i>work</span></a>`;
}

function headerHome(page, lang) {
  const t = text[lang], h = homeText[lang], at = (path) => localPath(path, lang);
  const home = page.current === 'home';
  const other = page.switchTo ?? page.alternates?.[t.switchLang] ?? localPath('/', t.switchLang);
  const captions = { projects: 'Microsoft 365', pdf: lang === 'de' ? 'Dokumente' : 'Documents', image: lang === 'de' ? 'Bilder' : 'Images' };
  const link = (product, href, label) => {
    const here = !home && (page.current === product || page.product === product);
    return `<a class="l${here ? ' on' : ''}" href="${href}"${here && page.current === product ? ' aria-current="page"' : ''}>${label}<small>${captions[product]}</small></a>`;
  };
  return `<header class="site-header"><nav class="wrap nav" aria-label="${t.primary}">
  ${wordmark(at('/'), home)}
  <div class="register">
    ${link('projects', at('/projects/'), 'Projects')}
    ${link('pdf', at('/pdf/'), 'PDF')}
    ${link('image', at('/image/'), 'Image')}
  </div>
  <a class="l side${page.current === 'pricing' ? ' on' : ''}" href="${at('/pricing/')}"${page.current === 'pricing' ? ' aria-current="page"' : ''}>${h.pricing}</a>${config.publicSource.on ? `
  <a class="l side" href="${escapeHtml(config.publicSource.repository)}">GitHub</a>` : ''}
  <a class="l lang" href="${escapeHtml(other)}" hreflang="${t.switchLang}" lang="${t.switchLang}" title="${t.switchLabel}">${t.switchShort}</a>
  <a class="btn sm" href="${at('/download/')}"${page.path === at('/download/') ? ' aria-current="page"' : ''}>${h.download}</a>
</nav></header>`;
}

function footerHome(page, lang) {
  const { on, repository } = config.publicSource;
  const h = homeText[lang], at = (path) => localPath(path, lang);
  return `<footer class="site-footer">${footerRange}<div class="ground"><div class="wrap">
  <div class="gluck"><b>Glück auf.</b><span>${h.gluck}</span></div>
  <div class="foot">${wordmark(at('/'))}<a href="${at('/projects/')}">Projects</a><a href="${at('/pdf/')}">PDF</a><a href="${at('/image/')}">Image</a><a href="${at('/legal/')}">${h.legal}</a><a href="${at('/privacy/')}">${h.privacy}</a><a href="${at('/terms/')}">${h.terms}</a>${on ? `<a href="${at('/license/')}">${h.license}</a><a href="${escapeHtml(repository)}">${h.source}</a>` : ''}<a href="${at('/download/')}">${h.downloads}</a><a href="mailto:${escapeHtml(config.contactEmail)}">${h.contact}</a><span class="rest"><span>© 2026 Florian Fischer</span><span>${h.quiet}</span></span></div>
</div></div></footer>`;
}

export function renderLayout(page, assets) {
  const lang = page.lang || 'en';
  const t = text[lang];
  const home = page.current === 'home';
  const title = page.fullTitle || `${page.title} — ${config.siteName}`;
  const absolute = (path) => (config.siteUrl ? new URL(path, config.siteUrl).href : path);
  const canonical = config.siteUrl ? absolute(page.path) : '';
  const ogKey = page.og || 'og';
  const og = (lang === 'de' && assets[`${ogKey}De`]) || assets[ogKey] || assets.og;
  const ogImage = absolute(og);
  const alternates = page.alternates || { [lang]: page.path };
  const hreflang = [...Object.entries(alternates), ...(alternates.en ? [['x-default', alternates.en]] : [])]
    .map(([code, path]) => `<link rel="alternate" hreflang="${code}" href="${escapeHtml(absolute(path))}" />`).join('\n  ');
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(page.description)}" />
  ${page.noindex ? '<meta name="robots" content="noindex" />' : ''}
  <meta name="theme-color" content="${home ? '#c9d5d9' : config.theme.paper}" />
  <meta name="color-scheme" content="only light" />
  <meta property="og:type" content="website" />
  <meta property="og:locale" content="${t.locale}" />
  <meta property="og:site_name" content="${escapeHtml(config.siteName)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(page.description)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(page.description)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />
  ${canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}" /><meta property="og:url" content="${escapeHtml(canonical)}" />` : ''}
  ${hreflang}
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="icon" href="${assets.faviconSvg}" type="image/svg+xml" />
  <link rel="icon" href="${assets.favicon}" sizes="any" />
  <link rel="apple-touch-icon" href="${assets.appleTouch}" />
  <link rel="preload" href="${assets.displayFont}" as="font" type="font/woff2" crossorigin />
  <link rel="preload" href="${assets.inter400}" as="font" type="font/woff2" crossorigin />
  <link rel="preload" href="${assets.inter600}" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="${assets.css}" />
  ${home ? `<script src="${assets.homeJs}" defer></script>` : ''}
  <script src="${assets.siteJs}" defer></script>
  <script type="application/ld+json">${JSON.stringify(structuredData()).replaceAll('<', '\\u003c')}</script>
</head>
<body class="page-${escapeHtml(page.current)}">
  <a class="skip-link" href="#main">${t.skip}</a>
  ${headerHome(page, lang)}
  <main id="main">${page.body}</main>
  ${footerHome(page, lang)}
</body>
</html>`;
}
