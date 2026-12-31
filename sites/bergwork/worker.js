// Serve the brand and download site; legacy browser-app URLs redirect to Fernwork.
// run_worker_first also keeps plain-HTTP page visits on HTTPS.
//
// Downloads: the pages follow the stable channel of each product by themselves (Florian, 2026-12-22). The update server
// (updates.bergwork.app, R2) keeps only the newest versions, so the site never links a versioned file:
// /download/<product>/<platform> reads the channel's latest.json, then that version's SHA256SUMS, picks the file by its
// ending and answers 302 (Android: the APK list of the product). No feed, or no file for a platform, means “coming soon”:
// the page says so and the address leads back to it; as soon as the feed is there, the download appears. An update server
// that fails is something else: then the page stays as built, with links only for the packages known to be out
// (`published` in downloads.config.mjs), and the addresses answer 503. /download/<product>/SHA256SUMS and
// latest.json give the same data for checking. downloads.config.mjs lists the products and platforms.
// The German pages (/de/…) have the same addresses under /de/download/….
import { CHANNEL, DOWNLOADS, openPlatforms, PACKAGES } from './downloads.config.mjs';

const UPSTREAM = { cf: { cacheTtl: 60, cacheEverything: true } };
const TIMEOUT_MS = 4000;

class ReleaseError extends Error {}
/** The channel has nothing (yet): 404 on its manifest. */
class NoFeed extends ReleaseError {}

async function upstream(url, init = {}) {
  const response = await fetch(url, { ...UPSTREAM, ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status === 404 && url.endsWith('/latest.json')) throw new NoFeed(url);
  if (!response.ok) throw new ReleaseError(`${url}: ${response.status}`);
  return response;
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const isoDate = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value ?? '')) ? String(value).slice(0, 10) : null);

/** The current desktop release of a product: version, date, English/German notes and its open packages with their digests. */
async function desktopRelease({ updates }, platforms) {
  const manifest = await (await upstream(`${updates}/latest.json`)).json();
  const version = String(manifest?.version ?? '');
  if (!VERSION.test(version)) throw new ReleaseError(`unexpected version ${version}`);
  const sums = await (await upstream(`${updates}/${version}/SHA256SUMS`)).text();
  const listed = [];
  for (const line of sums.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?([A-Za-z0-9._-]+)$/.exec(line.trim());
    if (match) listed.push({ sha256: match[1], name: match[2] });
  }
  const files = {};
  for (const platform of platforms) {
    const { ending } = PACKAGES[platform];
    const matches = listed.filter((entry) => entry.name.endsWith(ending));
    if (matches.length > 1) throw new ReleaseError(`${matches.length} files end with ${ending}`);
    if (matches.length) files[platform] = { ...matches[0], url: `${updates}/${version}/${matches[0].name}` };
  }
  const notes = { en: String(manifest.notesI18n?.en ?? ''), de: String(manifest.notesI18n?.de ?? manifest.notes ?? '') };
  return { version, date: isoDate(manifest.pub_date), notes, files, sums: `${updates}/${version}/SHA256SUMS` };
}

/** The current APK of a product from its own list (packages/desktop-release/android.mjs); it may have another version. */
async function androidRelease({ android }) {
  const list = await (await upstream(android)).json();
  const version = String(list?.version ?? '');
  const file = (list?.files ?? []).find((entry) => entry.abi === PACKAGES.android.abi);
  const folder = android.slice(0, android.lastIndexOf('/') + 1);
  if (!VERSION.test(version) || !file || !String(file.url).startsWith(folder) || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new ReleaseError('unexpected APK list');
  return { version, date: isoDate(list.date), file: { name: file.url.slice(folder.length), url: file.url, sha256: file.sha256, size: Number(file.size) || undefined } };
}

const orNone = (error) => { if (error instanceof NoFeed) return null; throw error; };

/** What the public can download of a product right now (`files` by platform), or null when its channel has nothing yet. */
export async function currentRelease(product, downloads = DOWNLOADS) {
  const open = openPlatforms(product, downloads);
  if (!open.length) return null;
  const desktop = open.filter((platform) => platform !== 'android' && platform !== 'macos');
  const [release, apk, mac] = await Promise.all([
    desktop.length ? desktopRelease(downloads[product], desktop).catch(orNone) : null,
    open.includes('android') ? androidRelease(downloads[product]).catch(orNone) : null,
    open.includes('macos') ? desktopRelease({ updates: downloads[product].mac }, ['macos']).catch(orNone) : null,
  ]);
  if (!release && !apk && !mac) return null;
  const base = release ?? { version: (mac ?? apk).version, date: (mac ?? apk).date, notes: { en: '', de: '' }, files: {}, sums: null };
  if (apk) base.files.android = { ...apk.file, version: apk.version };
  if (mac?.files.macos) base.files.macos = { ...mac.files.macos, version: mac.version };
  return base;
}

/** File sizes from HEAD requests; a size that cannot be read is left out. */
async function withSizes(release) {
  await Promise.all(Object.values(release.files).filter((file) => !file.size).map(async (file) => {
    try {
      const length = Number((await upstream(file.url, { method: 'HEAD' })).headers.get('content-length'));
      if (length > 0) file.size = length;
    } catch { /* the page shows no size */ }
  }));
  return release;
}

function escapeHtml(value = '') {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function formatSize(bytes, lang = 'en') {
  const number = (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0);
  return `${lang === 'de' ? number.replace('.', ',') : number} MB`;
}

const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  de: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
};

export function formatDate(isoDate, lang = 'en') {
  const [year, month, day] = isoDate.split('-').map(Number);
  return lang === 'de' ? `${day}. ${MONTHS.de[month - 1]} ${year}` : `${day} ${MONTHS.en[month - 1]} ${year}`;
}

/** One line of release notes: plain text, with `commands` in backticks as code. */
const noteLine = (text) => escapeHtml(text).replace(/`([^`]+)`/g, '<code>$1</code>');

function notesHtml(text) {
  const items = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!items.length) return '';
  const list = items.filter((line) => line.startsWith('- ')).map((line) => `<li>${noteLine(line.slice(2))}</li>`);
  const paragraphs = items.filter((line) => !line.startsWith('- ')).map((line) => `<p>${noteLine(line)}</p>`);
  return `${paragraphs.join('')}${list.length ? `<ul>${list.join('')}</ul>` : ''}`;
}

/**
 * Writes the release into elements marked `data-release="…"`: the element's content is replaced, or the whole
 * element when the value has `outer`. Marked elements must not contain an element of the same tag.
 */
export function injectRelease(html, release, lang = 'en') {
  const values = {
    version: { inner: escapeHtml(release.version) },
  };
  if (release.date) values.date = { outer: `<time datetime="${release.date}">${formatDate(release.date, lang)}</time>` };
  for (const [platform, file] of Object.entries(release.files)) {
    values[`sha256-${platform}`] = { inner: `<code>${escapeHtml(file.sha256)}</code>` };
    values[`file-${platform}`] = { inner: escapeHtml(file.name) };
    if (file.version) values[`version-${platform}`] = { inner: escapeHtml(file.version) };
    if (file.size) values[`size-${platform}`] = { inner: escapeHtml(formatSize(file.size, lang)) };
  }
  const notes = notesHtml(lang === 'de' ? release.notes.de : release.notes.en);
  const heading = lang === 'de' ? `Neu in ${escapeHtml(release.version)}` : `What is new in ${escapeHtml(release.version)}`;
  if (notes) values.notes = { outer: `<div class="release-notes"><h3>${heading}</h3>${notes}</div>` };
  return html.replace(/<([a-z0-9]+)\b([^>]*)\sdata-release="([a-z0-9-]+)"([^>]*)>([\s\S]*?)<\/\1>/g, (whole, tag, before, key, after) => {
    const value = values[key];
    if (!value) return whole;
    return value.outer ?? `<${tag}${before}${after}>${value.inner}</${tag}>`;
  });
}

async function unavailable(request, env, lang) {
  const path = lang === 'de' ? '/de/download/unavailable/' : '/download/unavailable/';
  const page = await env.ASSETS.fetch(new Request(new URL(path, request.url), { headers: request.headers }));
  const headers = new Headers(page.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Retry-After', '300');
  headers.delete('ETag');
  return new Response(request.method === 'HEAD' ? null : page.body, { status: 503, headers });
}

function redirect(location) {
  return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

async function download(request, env, product, name, lang, downloads) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  // Nothing there (yet): the page of this product says so, never the one of another product.
  const page = () => redirect(new URL(`${lang === 'de' ? '/de' : ''}/download/${product}/`, request.url).href);
  let release;
  try {
    release = await currentRelease(product, downloads);
  } catch {
    return unavailable(request, env, lang);
  }
  if (!release || (name === 'SHA256SUMS' ? !release.sums : name !== 'latest.json' && !release.files[name])) return page();
  if (name === 'SHA256SUMS') return redirect(release.sums);
  if (name === 'latest.json') {
    await withSizes(release);
    const body = {
      product: `berg:work ${{ projects: 'Projects', pdf: 'PDF', image: 'Image' }[product]}`,
      channel: CHANNEL,
      version: release.version,
      date: release.date,
      notes: release.notes,
      ...(release.sums ? { sha256sums: `/download/${product}/SHA256SUMS` } : {}),
      files: Object.entries(release.files).map(([platform, entry]) => ({
        platform, label: PACKAGES[platform].label, name: entry.name, sha256: entry.sha256,
        ...(entry.version ? { version: entry.version } : {}), ...(entry.size ? { size: entry.size } : {}), download: `/download/${product}/${platform}`,
      })),
    };
    return new Response(request.method === 'HEAD' ? null : `${JSON.stringify(body, null, 2)}\n`, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  return redirect(release.files[name].url);
}

/** Shows of every package either the download or “coming soon” (both are in the page, src/pages/download.mjs). */
export function showPackages(html, release) {
  const files = release?.files ?? {};
  const switched = html.replace(/<div data-package="([a-z]+)" data-when="(ready|soon)"( hidden)?>/g, (whole, platform, when) => (
    `<div data-package="${platform}" data-when="${when}"${(when === 'ready') === Boolean(files[platform]) ? '' : ' hidden'}>`));
  const some = Object.keys(files).length > 0;
  return switched.replace(/<div data-any="(ready|soon)"( hidden)?>/g, (whole, when) => `<div data-any="${when}"${(when === 'ready') === some ? '' : ' hidden'}>`);
}

async function withRelease(request, env, product, lang, downloads) {
  const page = await env.ASSETS.fetch(request);
  if (request.method !== 'GET' || page.status !== 200 || !(page.headers.get('content-type') || '').includes('text/html')) return page;
  let release;
  try {
    release = await currentRelease(product, downloads);
    if (release) await withSizes(release);
  } catch {
    return page;
  }
  const headers = new Headers(page.headers);
  headers.delete('Content-Length');
  headers.delete('ETag');
  const html = showPackages(await page.text(), release);
  return new Response(release ? injectRelease(html, release, lang) : html, { status: 200, headers });
}

// ---------------------------------------------------------------- Freigabe nach Admin-Zustimmung (berg:work Projects)

/** Deutsch, wenn der Browser Deutsch vor Englisch nennt (Microsoft leitet immer auf dieselbe Adresse zurück) */
export function prefersGerman(acceptLanguage) {
  const langs = String(acceptLanguage || '').split(',').map((part) => {
    const [tag, ...params] = part.trim().toLowerCase().split(';');
    const q = Number((params.find((x) => x.trim().startsWith('q=')) || 'q=1').trim().slice(2));
    return { tag, q: Number.isFinite(q) ? q : 0 };
  }).filter((x) => x.tag).sort((a, b) => b.q - a.q);
  const first = langs.find((x) => x.tag.startsWith('de') || x.tag.startsWith('en'));
  return !!first && first.tag.startsWith('de');
}

/**
 * Ergebnis aus der Query einsetzen (Microsoft identity platform: admin_consent=True&tenant=… bzw.
 * error=…&error_description=…). Abgelehnt ist alles mit `error` und jedes admin_consent außer True.
 */
export function injectConsent(html, params) {
  const consent = params.get('admin_consent');
  const error = params.get('error');
  const ok = !error && String(consent).toLowerCase() === 'true';
  const state = ok ? 'ok' : error || consent !== null ? 'error' : 'none';
  let out = html.replace(/<div data-consent="(none|ok|error)"( hidden)?>/g, (whole, key) => `<div data-consent="${key}"${key === state ? '' : ' hidden'}>`);
  const fill = (attribute, text) => {
    out = out.replace(new RegExp(`(<p class="[^"]*" ${attribute}) hidden(>[^<]*<code>)(</code>)`), (whole, open, middle, close) => `${open}${middle}${escapeHtml(text)}${close}`);
  };
  const tenant = params.get('tenant');
  if (ok && tenant) fill('data-consent-tenant', tenant.slice(0, 120));
  if (state === 'error') {
    // Microsoft hängt Trace-/Korrelations-IDs und Zeitstempel an – für Menschen reicht der erste Satz samt AADSTS-Code
    const text = String(params.get('error_description') || error || '').split(/\r?\n|\s+Trace ID:/)[0].trim().slice(0, 600);
    if (text) fill('data-consent-message', text);
  }
  return out;
}

/** Sprachumschalter behält das Ergebnis: dieselbe Query an die Adresse der anderen Sprache */
function keepQueryInSwitch(html, search) {
  if (!search) return html;
  return html.replace(/(<a class="l lang" href="(?:\/de)?\/freigabe\/)(")/, (whole, open, close) => `${open}${escapeHtml(search)}${close}`);
}

// /freigabe (die bei Microsoft eingetragene Adresse) wählt die Sprache nach dem Browser; /freigabe/ ist fest Englisch,
// /de/freigabe/ fest Deutsch – dorthin zeigt der Sprachumschalter.
async function consentPage(request, env, url, forcedLang) {
  const lang = forcedLang || (prefersGerman(request.headers.get('accept-language')) ? 'de' : 'en');
  const path = lang === 'de' ? '/de/freigabe/' : '/freigabe/';
  const page = await env.ASSETS.fetch(new Request(new URL(path, request.url), { headers: request.headers }));
  if (request.method !== 'GET' || page.status !== 200 || !(page.headers.get('content-type') || '').includes('text/html')) return page;
  const headers = new Headers(page.headers);
  headers.delete('Content-Length');
  headers.delete('ETag');
  headers.set('Cache-Control', 'no-store');
  headers.set('Content-Language', lang);
  if (!forcedLang) headers.set('Vary', 'Accept-Language');
  return new Response(keepQueryInSwitch(injectConsent(await page.text(), url.searchParams), url.search), { status: 200, headers });
}

/**
 * Bestätigung der Herausgeber-Domain für die App-Registrierung von berg:work Projects (Microsoft Entra, „Branding und
 * Eigenschaften › Herausgeberdomäne“): Microsoft liest diese Datei über HTTPS, ohne Weiterleitung, als JSON. Kein
 * Gewerbe nötig (anders als die Herausgeber-Verifizierung); im Zustimmungsfenster steht danach bergwork.app.
 * https://learn.microsoft.com/en-us/entra/identity-platform/howto-configure-publisher-domain
 */
export const PUBLISHER_DOMAIN_FILE = '/.well-known/microsoft-identity-association.json';
export const PROJECTS_CLIENT_ID = '2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }
    if (url.pathname === PUBLISHER_DOMAIN_FILE) {
      return new Response(`${JSON.stringify({ associatedApplications: [{ applicationId: PROJECTS_CLIENT_ID }] }, null, 2)}\n`, {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    const tool = /^\/app\/pdf(?:\/|$)/.test(url.pathname) ? 'pdf-tools'
      : /^\/app\/image(?:\/|$)/.test(url.pathname) ? 'image-pro' : null;
    if (tool) return Response.redirect(`https://fernwork.net/tools/${tool}${url.search}`, 301);
    // The roadmap is gone (2026-12-22); old links lead to the home page of their language.
    const roadmap = /^(\/de)?\/roadmap\/?$/.exec(url.pathname);
    if (roadmap) return Response.redirect(new URL(roadmap[1] ? '/de/' : '/', url).href, 301);
    // The Projects demo shows the general office of the website unless the address asks for another sample.
    if (/^\/demo\/projects\/?$/.test(url.pathname) && !url.searchParams.has('seed')) {
      url.pathname = '/demo/projects/';
      url.searchParams.set('seed', 'allgemein');
      return Response.redirect(url.href, 302);
    }
    // Tests hand in their own switches (env.DOWNLOADS); the deployed Worker has only the ones of downloads.config.mjs.
    const downloads = env.DOWNLOADS ?? DOWNLOADS;
    const file = /^(\/de)?\/download\/(projects|pdf|image)\/(windows|linux|deb|android|macos|SHA256SUMS|latest\.json)$/.exec(url.pathname);
    if (file) return download(request, env, file[2], file[3], file[1] ? 'de' : 'en', downloads);
    // Rücksprung nach der Admin-Zustimmung (App: domain/access.ts CONSENT_PAGE_URL), Sprache nach dem Browser
    const consent = /^(\/de)?\/freigabe(\/)?$/.exec(url.pathname);
    if (consent) return consentPage(request, env, url, consent[1] ? 'de' : consent[2] ? 'en' : null);
    const releasePage = /^(\/de)?\/download\/(projects|pdf|image)\/$/.exec(url.pathname);
    if (releasePage) return withRelease(request, env, releasePage[2], releasePage[1] ? 'de' : 'en', downloads);
    return env.ASSETS.fetch(request);
  },
};
