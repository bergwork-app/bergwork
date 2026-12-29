import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import config from './site.config.mjs';
import { renderLayout } from './src/lib/layout.mjs';
import { prepareMedia } from './src/lib/media.mjs';
import { homeCss } from './src/home/render.mjs';
import { render as renderHome } from './src/pages/home.mjs';
import { render as renderProjects } from './src/pages/projects.mjs';
import { render as renderIt } from './src/pages/it.mjs';
import { render as renderPdf } from './src/pages/pdf.mjs';
import { render as renderImage } from './src/pages/image.mjs';
import { render as renderDownload, renderProduct } from './src/pages/download.mjs';
import { render as renderDownloadUnavailable } from './src/pages/download-unavailable.mjs';
import { render as renderLegal } from './src/pages/legal.mjs';
import { render as renderPrivacy } from './src/pages/privacy.mjs';
import { render as renderTerms } from './src/pages/terms.mjs';
import { render as renderLicense } from './src/pages/license.mjs';
import { render as renderPricing } from './src/pages/pricing.mjs';
import { render as renderOffline } from './src/pages/offline.mjs';
import { render as renderConsent } from './src/pages/freigabe.mjs';
import { render as renderNotFound } from './src/pages/not-found.mjs';
// German edition under /de/ (src/pages/de/): the same pages, written in German, not translated word for word.
import { render as renderHomeDe } from './src/pages/de/home.mjs';
import { render as renderProjectsDe } from './src/pages/de/projects.mjs';
import { render as renderPdfDe } from './src/pages/de/pdf.mjs';
import { render as renderImageDe } from './src/pages/de/image.mjs';
import { render as renderDownloadUnavailableDe } from './src/pages/de/download-unavailable.mjs';
import { render as renderLegalDe } from './src/pages/de/legal.mjs';
import { render as renderPrivacyDe } from './src/pages/de/privacy.mjs';
import { render as renderTermsDe } from './src/pages/de/terms.mjs';
import { render as renderLicenseDe } from './src/pages/de/license.mjs';
import { render as renderOfflineDe } from './src/pages/de/offline.mjs';
import { render as renderConsentDe } from './src/pages/de/freigabe.mjs';
import { render as renderNotFoundDe } from './src/pages/de/not-found.mjs';
import { insertAddress } from '../postal.mjs';

const PRODUCTS = ['projects', 'pdf', 'image'];
const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const sourceAssets = path.join(root, 'src', 'assets');
// Logo A, the one master for berg:work as a whole. The PNG and ICO sizes in src/assets/icons are drawn from it.
const brandMark = path.join(root, '..', '..', 'branding', 'bergwork', 'logos', 'bergwork.svg');
const warnings = [];
const copiedAssets = new Set();

function digest(data, length = 10) {
  return createHash('sha256').update(data).digest('hex').slice(0, length);
}

async function ensureParent(file) {
  await mkdir(path.dirname(file), { recursive: true });
}

async function fingerprintAsset(source, preferredName) {
  const data = await readFile(source);
  const parsed = path.parse(preferredName);
  const relative = path.join(parsed.dir, `${parsed.name}.${digest(data)}${parsed.ext}`);
  const output = path.join(dist, 'assets', relative);
  await ensureParent(output);
  await writeFile(output, data);
  const url = `/assets/${relative.split(path.sep).join('/')}`;
  copiedAssets.add(url);
  return url;
}

async function writeText(relative, text) {
  const output = path.join(dist, relative);
  await ensureParent(output);
  await writeFile(output, text, 'utf8');
}

// berg:work Projects as a live sample on the home page: the app's own web build (sample data, no sign-in) under
// /demo/projects/, shown only inside the home page's window. Workers Builds runs nothing but `node build.mjs`, so a
// missing install is done here; BERGWORK_SKIP_DEMO=1 builds the site alone (the home page then shows the still).
const projectsApp = path.join(root, '..', '..', 'apps', 'bergwork-projects');
function buildProjectsDemo() {
  if (process.env.BERGWORK_SKIP_DEMO === '1') { warnings.push('BERGWORK_SKIP_DEMO=1: /demo/projects/ was not built.'); return; }
  const run = (command, args) => execFileSync(command, args, { cwd: projectsApp, env: { ...process.env, VITE_START_THEME: 'light' }, stdio: ['ignore', 'ignore', 'inherit'] });
  if (!existsSync(path.join(projectsApp, 'node_modules', 'vite'))) run('npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error']);
  run(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), 'build', '--base', '/demo/projects/', '--outDir', path.join(dist, 'demo', 'projects'), '--emptyOutDir', '--logLevel', 'error']);
}

async function build() {
  if (config.publicSource.on && !/^https:\/\//.test(config.publicSource.repository)) throw new Error('publicSource.on needs the address of the repository (site.config.mjs)');
  warnings.length = 0;
  copiedAssets.clear();
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  buildProjectsDemo();

  const monoFont = await fingerprintAsset(path.join(sourceAssets, 'fonts', 'JetBrainsMono-latin.woff2'), 'fonts/JetBrainsMono-latin.woff2');
  const logo = await fingerprintAsset(brandMark, 'icons/bergwork-mark.svg');
  const favicon = await fingerprintAsset(path.join(sourceAssets, 'icons', 'favicon.ico'), 'icons/favicon.ico');
  // The pages name these fingerprinted addresses: browsers keep a favicon for a long time and showed the old one after a change.
  const faviconSvg = await fingerprintAsset(brandMark, 'icons/favicon.svg');
  const appleTouch = await fingerprintAsset(path.join(sourceAssets, 'icons', 'apple-touch-icon.png'), 'icons/apple-touch-icon.png');
  const icon192 = await fingerprintAsset(path.join(sourceAssets, 'icons', 'icon-192.png'), 'icons/icon-192.png');
  const icon512 = await fingerprintAsset(path.join(sourceAssets, 'icons', 'icon-512.png'), 'icons/icon-512.png');
  const iconMaskable = await fingerprintAsset(path.join(sourceAssets, 'icons', 'icon-maskable-512.png'), 'icons/icon-maskable-512.png');
  // Open Graph pictures (sites/bergwork/media/og-images.mjs), also available at stable /og/ URLs.
  const ogImages = {};
  for (const [key, name] of [['og', 'og-bergwork'], ['ogProjects', 'og-projects'], ['ogPdf', 'og-pdf'], ['ogImage', 'og-image'],
    ['ogDe', 'og-bergwork-de'], ['ogProjectsDe', 'og-projects-de'], ['ogPdfDe', 'og-pdf-de'], ['ogImageDe', 'og-image-de']]) {
    const source = path.join(sourceAssets, 'img', `${name}.jpg`);
    if (!existsSync(source)) { warnings.push(`Missing Open Graph picture ${name}.jpg`); continue; }
    ogImages[key] = await fingerprintAsset(source, `img/${name}.jpg`);
    await ensureParent(path.join(dist, 'og', `${name}.jpg`));
    await cp(source, path.join(dist, 'og', `${name}.jpg`));
  }
  const og = ogImages.og;

  const siteJs = await fingerprintAsset(path.join(root, 'src', 'site.js'), 'js/site.js');

  // Bilder der Startseite, Schriften, ein Stylesheet für alle Seiten (home.css, pages.css, scene.css und die erzeugten Lagen der
  // Scheiben) und das Skript der Startseite.
  const home = {};
  for (const name of (await readdir(path.join(sourceAssets, 'img', 'home'))).filter((file) => file.endsWith('.webp'))) {
    home[name.replace(/\.webp$/, '')] = await fingerprintAsset(path.join(sourceAssets, 'img', 'home', name), `img/home/${name}`);
  }
  // Bilder der Szene im Hero (media/hero/scene.py). scene.css nennt sie hero/<name>.webp.
  const hero = {};
  for (const name of (await readdir(path.join(sourceAssets, 'img', 'hero'))).filter((file) => file.endsWith('.webp'))) {
    hero[name.replace(/\.webp$/, '')] = await fingerprintAsset(path.join(sourceAssets, 'img', 'hero', name), `img/hero/${name}`);
  }
  const displayFont = await fingerprintAsset(path.join(sourceAssets, 'fonts', 'LeagueSpartan-800.woff2'), 'fonts/LeagueSpartan-800.woff2');
  const inter = {};
  for (const weight of [400, 500, 600, 700]) {
    inter[weight] = await fingerprintAsset(path.join(sourceAssets, 'fonts', 'inter', `inter-latin-${weight}-normal.woff2`), `fonts/inter-latin-${weight}-normal.woff2`);
  }
  const homeTokens = { __DISPLAY__: displayFont, __INTER_400__: inter[400], __INTER_500__: inter[500], __INTER_600__: inter[600], __INTER_700__: inter[700], __MONO__: monoFont };
  let cssSource = await readFile(path.join(root, 'src', 'home', 'home.css'), 'utf8');
  for (const name of ['pages.css', 'scene.css']) cssSource += `\n${await readFile(path.join(root, 'src', 'home', name), 'utf8')}`;
  for (const [token, value] of Object.entries(homeTokens)) cssSource = cssSource.replaceAll(token, value);
  for (const [name, url] of Object.entries(hero)) cssSource = cssSource.replaceAll(`url(hero/${name}.webp)`, `url(${url})`);
  cssSource += `\n/* Erzeugt aus src/home/render.mjs */\n${homeCss(home)}\n`;
  const cssTemp = path.join(dist, '.site.css');
  await writeFile(cssTemp, cssSource, 'utf8');
  const css = await fingerprintAsset(cssTemp, 'css/site.css');
  await rm(cssTemp);
  const homeJs = await fingerprintAsset(path.join(root, 'src', 'home', 'home.js'), 'js/home.js');

  const mediaData = JSON.parse(await readFile(path.join(root, 'content', 'media.json'), 'utf8'));
  const media = await prepareMedia(mediaData, path.join(root, 'src', 'media'), fingerprintAsset, warnings);

  const assets = {
    css, siteJs, monoFont, home, hero, displayFont, inter400: inter[400], inter600: inter[600], homeJs, logo, favicon, faviconSvg, appleTouch, icon192, icon512, iconMaskable, og,
    ogProjects: ogImages.ogProjects || og, ogPdf: ogImages.ogPdf || og, ogImage: ogImages.ogImage || og,
    ogDe: ogImages.ogDe, ogProjectsDe: ogImages.ogProjectsDe, ogPdfDe: ogImages.ogPdfDe, ogImageDe: ogImages.ogImageDe,
  };
  // The licence page shows the repository's LICENSE (Workers Builds clones the whole repository).
  const licenseText = await readFile(path.join(root, '..', '..', 'LICENSE'), 'utf8');
  const pageContext = { assets, media, config, licenseText };
  const pagesEn = [renderHome(pageContext), renderProjects(pageContext), renderIt(pageContext), renderPdf(pageContext), renderImage(pageContext), renderDownload(pageContext), ...PRODUCTS.map((id) => renderProduct(pageContext, id)), renderDownloadUnavailable(pageContext), renderLegal(pageContext), renderPrivacy(pageContext), renderTerms(pageContext), renderPricing(pageContext), renderLicense(pageContext), renderOffline(pageContext), renderConsent(pageContext)];
  const pagesDe = [renderHomeDe(pageContext), renderProjectsDe(pageContext), renderIt(pageContext, 'de'), renderPdfDe(pageContext), renderImageDe(pageContext), renderDownload(pageContext, 'de'), ...PRODUCTS.map((id) => renderProduct(pageContext, id, 'de')), renderDownloadUnavailableDe(pageContext), renderLegalDe(pageContext), renderPrivacyDe(pageContext), renderTermsDe(pageContext), renderPricing(pageContext, 'de'), renderLicenseDe(pageContext), renderOfflineDe(pageContext), renderConsentDe(pageContext)];
  const notFound = renderNotFound(pageContext);
  const notFoundDe = renderNotFoundDe(pageContext);
  // Every page knows its counterpart: hreflang links and the language switch in the header.
  for (const [en, de] of [...pagesEn.map((page, index) => [page, pagesDe[index]]), [notFound, notFoundDe]]) {
    if (en.current !== de.current || de.path !== `/de${en.path}`) throw new Error(`German page ${de.path} does not match ${en.path}`);
    en.alternates = de.alternates = { en: en.path, de: de.path };
  }
  const pages = [...pagesEn, ...pagesDe];

  for (const page of pages) {
    const relative = page.path === '/' ? 'index.html' : path.join(page.path.slice(1), 'index.html');
    await writeText(relative, renderLayout(page, assets));
  }
  await writeText('404.html', renderLayout(notFound, assets));
  // Cloudflare answers unknown addresses with the nearest 404.html, so /de/… gets the German one.
  await writeText(path.join('de', '404.html'), renderLayout(notFoundDe, assets));

  await cp(brandMark, path.join(dist, 'favicon.svg'));
  await cp(path.join(sourceAssets, 'icons', 'favicon.ico'), path.join(dist, 'favicon.ico'));

  const manifest = {
    name: 'berg:work',
    short_name: 'berg:work',
    description: 'berg:work Projects for offices on Microsoft 365 and apps for PDF and images.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: config.theme.paper,
    theme_color: config.theme.ink,
    lang: 'en',
    icons: [
      { src: icon192, sizes: '192x192', type: 'image/png' },
      { src: icon512, sizes: '512x512', type: 'image/png' },
      { src: iconMaskable, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: logo, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
  await writeText('manifest.webmanifest', `${JSON.stringify(manifest, null, 2)}\n`);

  const routePathsEn = ['/', '/projects/', '/projects/it/', '/pdf/', '/image/', '/download/', '/download/projects/', '/download/pdf/', '/download/image/', '/legal/', '/privacy/', '/terms/', '/pricing/', '/license/', '/offline/', '/404.html'];
  const routePaths = [...routePathsEn, ...routePathsEn.map((route) => `/de${route}`)];
  // Illustrations use the image runtime cache. Do not fetch them all on install.
  const precache = [...routePaths, css, siteJs, monoFont, homeJs, displayFont, inter[400], inter[500], inter[600], inter[700], logo, icon192, icon512, iconMaskable, appleTouch, '/manifest.webmanifest', favicon, faviconSvg];
  let sw = await readFile(path.join(root, 'src', 'sw-template.js'), 'utf8');
  const swVersion = digest(JSON.stringify([...copiedAssets].sort()) + sw, 12);
  sw = sw.replace('__CACHE_VERSION__', swVersion).replace('__PRECACHE__', JSON.stringify(precache));
  await writeText('sw.js', sw);

  await cp(path.join(root, '_headers'), path.join(dist, '_headers'));
  await cp(path.join(root, '_redirects'), path.join(dist, '_redirects'));
  await writeText('robots.txt', `User-agent: *\nAllow: /\nDisallow: /demo/\n`);
  if (config.siteUrl) {
    const absolute = (route) => new URL(route, config.siteUrl).href;
    const urls = pages.filter((page) => page.current !== 'offline' && !page.noindex).map((page) => {
      const links = ['en', 'de'].map((code) => `<xhtml:link rel="alternate" hreflang="${code}" href="${absolute(page.alternates[code])}"/>`).join('');
      return `  <url><loc>${absolute(page.path)}</loc>${links}<xhtml:link rel="alternate" hreflang="x-default" href="${absolute(page.alternates.en)}"/></url>`;
    }).join('\n');
    await writeText('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`);
  } else {
    warnings.push('siteUrl is empty (CONFIRM): canonical URLs, og:url and sitemap.xml were omitted.');
  }

  await insertAddress(dist, 'bergwork');
  console.log(`Built ${pages.length + 2} HTML pages in ${path.relative(process.cwd(), dist) || 'dist'}.`);
  for (const warning of warnings) console.warn(`WARN: ${warning}`);
}

async function directoryTree(start) {
  const result = [start];
  for (const entry of await readdir(start, { withFileTypes: true })) {
    if (entry.isDirectory()) result.push(...await directoryTree(path.join(start, entry.name)));
  }
  return result;
}

let running = false;
let queued = false;
async function rebuild() {
  if (running) { queued = true; return; }
  running = true;
  try { await build(); } catch (error) { console.error(error); }
  running = false;
  if (queued) { queued = false; await rebuild(); }
}

await build();
if (process.argv.includes('--watch')) {
  const watched = [...await directoryTree(path.join(root, 'src')), path.join(root, 'content'), root];
  let timer;
  for (const directory of watched) {
    watch(directory, { persistent: true }, (_event, file) => {
      if (!file || directory === root && !['site.config.mjs'].includes(String(file))) return;
      clearTimeout(timer);
      timer = setTimeout(rebuild, 120);
    });
  }
  console.log('Watching src/, content/ and site.config.mjs…');
}
