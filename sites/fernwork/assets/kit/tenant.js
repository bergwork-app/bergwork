// Fernwork One · tenant branding (ES module). Applies a company theme `{ name, logo, primary, secondary }` to the page:
// brand tokens on :root (computed in tenant-color.js; the app bar takes the primary colour, the rail the secondary one,
// the tools keep their neutral accent), the company's logo and name instead of the Fernwork mark and name in the app
// bar, page text, dialogs, <title>, favicon and share metadata. Two places:
//   tenant   `<slug>.fernwork.net` (or `?tenant=<slug>` on localhost) → `tenants/<slug>.json`; assets/theme.js applies
//            the cached CSS before the first paint and hides the page until a first visit has loaded the theme.
//   preview  the live preview inside the "For enterprise" dialog (enterprise.js): this page in an <iframe>
//            (`?fw-preview=light|dark`), themed by postMessage from the dialog. The real page is never changed.
// Legal pages keep their required text; there and in the home footer a tenant shows "powered by Fernwork".
// Setup and hosting: docs/enterprise/SETUP.md.
import { deriveColors, themeVars, normalizeHex, normalizeScheme } from './tenant-color.js';
import { $, $$, h, esc, addMoreItems, isMobile, ROOT_URL } from './shell.js';

export const CACHE_PREFIX = 'fw:tenant:';
const STYLE_ID = 'fw-tenant-style';
const PRODUCT = /fernwork(?:\.net)?/gi;
const HAS = /fernwork/i;
// Text that stays as written: legal pages (required information), the enterprise offer itself, user content.
const KEEP = '[data-tenant-keep], .legal-doc, script, style, noscript, textarea, [contenteditable=""], [contenteditable="true"], .oo-pdf-page-stack';
const ATTRS = ['title', 'aria-label', 'alt', 'placeholder', 'data-tip'];

const storage = (kind) => { try { return window[kind]; } catch { return null; } };
const read = (kind, key) => { try { return JSON.parse(storage(kind)?.getItem(key) || 'null'); } catch { return null; } };
const write = (kind, key, value) => { try { if (value == null) storage(kind)?.removeItem(key); else storage(kind)?.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

/** `{ name, logo, primary, secondary, scheme }` with a valid primary colour and a name, or null. */
export function cleanTheme(t) {
  const primary = normalizeHex(t?.primary);
  const name = String(t?.name || '').trim().slice(0, 60);
  if (!primary || !name) return null;
  return { name, primary, secondary: normalizeHex(t.secondary) || primary, scheme: normalizeScheme(t.scheme),
    logo: typeof t.logo === 'string' ? t.logo : '' };
}

/** The CSS that theme.js injects before the first paint (light, dark and `[data-theme]` subtrees). */
export function tenantCss(theme) {
  const colors = deriveColors(theme);
  if (!colors) return '';
  const block = (vars) => Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
  // Higher specificity than tokens.css / style.css (both `:root` / `:root[data-theme]`), whatever the load order.
  return `:root:root:root,:root:root [data-theme="light"]{${block(themeVars(colors, 'light'))}}`
    + `:root:root:root[data-theme="dark"],:root:root [data-theme="dark"]{${block(themeVars(colors, 'dark'))}}`;
}

/** The slug of the tenant this host belongs to (`acme.fernwork.net`, or `?tenant=acme` on a local dev server). */
export function tenantSlug(host = window.__fwHostOverride || location.hostname, search = location.search) {
  const m = /^([a-z0-9][a-z0-9-]{0,40})\.fernwork\.net$/i.exec(host || '');
  if (m && m[1].toLowerCase() !== 'www') return m[1].toLowerCase();
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    const q = new URLSearchParams(search).get('tenant');
    if (q && /^[a-z0-9][a-z0-9-]{0,40}$/.test(q)) return q;
  }
  return null;
}

// ── state ─────────────────────────────────────────────────────────────────────────────────────────────────
let active = null; // { theme, mode: 'tenant'|'preview', slug }
/** This page is the live preview inside the "For enterprise" dialog (theme.js marked it before the first paint). */
export const isPreviewFrame = () => document.documentElement.hasAttribute('data-fw-preview');
const changes = []; // [{ node, attr|null, before, after }] for reset
let observer = null;

export const activeTenant = () => active;
export const isRealTenant = () => active?.mode === 'tenant';

function injectStyle(css) {
  let el = document.getElementById(STYLE_ID);
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.append(el); }
  el.textContent = css;
}

// ── renaming ──────────────────────────────────────────────────────────────────────────────────────────────
const rename = (s, name) => s.replace(PRODUCT, name);
const kept = (el) => !!el?.closest?.(KEEP);
function setText(node, name) {
  const before = node.data; if (!HAS.test(before)) return;
  const after = rename(before, name); node.data = after; changes.push({ node, attr: null, before, after });
}
function setAttr(el, attr, name) {
  const before = el.getAttribute(attr); if (before == null || !HAS.test(before)) return;
  const after = rename(before, name); el.setAttribute(attr, after); changes.push({ node: el, attr, before, after });
}
function renameTree(root, name) {
  if (root.nodeType === 3) { if (!kept(root.parentElement)) setText(root, name); return; }
  if (root.nodeType !== 1 || kept(root)) return;
  if (!HAS.test(root.textContent) && !ATTRS.some((a) => HAS.test(root.getAttribute(a) || ''))
    && !root.querySelector?.(ATTRS.map((a) => `[${a}*="ernwork" i]`).join(','))) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && n.matches(KEEP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.currentNode; n; n = walker.nextNode()) {
    if (n.nodeType === 3) setText(n, name);
    else ATTRS.forEach((a) => setAttr(n, a, name));
  }
}
function watch(name) {
  observer?.disconnect();
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach((n) => renameTree(n, name));
      else if (r.type === 'characterData') { if (!kept(r.target.parentElement)) setText(r.target, name); }
      else if (r.type === 'attributes' && !kept(r.target)) setAttr(r.target, r.attributeName, name);
    }
    renameHead(name);
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  observer.observe(document.head, { subtree: true, childList: true, characterData: true });
}
// <title>, share and app metadata, favicons.
const META = 'meta[property="og:site_name"], meta[property="og:title"], meta[property="og:description"], meta[property="og:image:alt"], meta[name="twitter:title"], meta[name="twitter:description"], meta[name="twitter:image:alt"], meta[name="description"], meta[name="apple-mobile-web-app-title"], meta[name="application-name"], meta[name="author"]';
function renameHead(name) {
  if (HAS.test(document.title)) {
    const before = document.title; const after = rename(before, name);
    changes.push({ node: document, attr: '#title', before, after }); document.title = after;
  }
  $$(META).forEach((m) => setAttr(m, 'content', name));
}
// Without a logo the favicon is the company's initial on its colour.
function iconFor(theme) {
  if (theme.logo) return theme.logo;
  const c = deriveColors(theme).light.primary;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${c.fill}"/>`
    + `<text x="32" y="44" font-family="system-ui,sans-serif" font-size="36" font-weight="600" text-anchor="middle" fill="${c.on}">${esc(theme.name.slice(0, 1).toUpperCase())}</text></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
function setIcons(theme) {
  const href = iconFor(theme);
  $$('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="mask-icon"], link[rel="shortcut icon"]').forEach((l) => {
    if (l.getAttribute('href') === href) return;
    changes.push({ node: l, attr: 'href', before: l.getAttribute('href'), after: href });
    if (l.hasAttribute('type')) { changes.push({ node: l, attr: 'type', before: l.getAttribute('type'), after: '' }); l.removeAttribute('type'); }
    if (l.hasAttribute('sizes')) { changes.push({ node: l, attr: 'sizes', before: l.getAttribute('sizes'), after: '' }); l.removeAttribute('sizes'); }
    l.setAttribute('href', href);
  });
  $$('link[rel="mask-icon"]').forEach((l) => { changes.push({ node: l, attr: 'color', before: l.getAttribute('color'), after: theme.primary }); l.setAttribute('color', theme.primary); });
}
// App bar brand: the company's logo (or its initial) and name; other Fernwork marks on the page (404, home) too.
function setMarks(theme) {
  $$('img[src*="assets/icons/favicon.svg"]').forEach((img) => {
    if (img.closest('.fw-brand') || kept(img)) return;
    changes.push({ node: img, attr: 'src', before: img.getAttribute('src'), after: theme.logo || '' });
    if (theme.logo) img.src = theme.logo; else img.removeAttribute('src');
  });
}
function setBrand(theme) {
  setMarks(theme);
  const a = $('.fw-brand'); if (!a) return;
  a.dataset.tenantBrand = '';
  const mark = a.querySelector('.fw-brand__mark');
  const img = mark?.querySelector('img');
  if (img) {
    changes.push({ node: img, attr: 'src', before: img.getAttribute('src'), after: theme.logo });
    if (theme.logo) img.src = theme.logo; else img.removeAttribute('src');
    mark.dataset.initial = theme.name.slice(0, 1).toUpperCase();
    mark.classList.toggle('fw-brand__mark--initial', !theme.logo);
  }
}
function addPoweredBy() {
  const note = '<p class="fw-powered-by" data-tenant-keep data-tenant-added>powered by Fernwork</p>';
  [$('.fw-footer'), $('.legal-doc:not(.fw-enterprise-page)')].forEach((el) => { if (el && !el.querySelector('.fw-powered-by')) el.insertAdjacentHTML('beforeend', note); });
}
/** Shows the page theme.js hid on a tenant host (first paint already in the company's design). */
const reveal = () => document.documentElement.classList.remove('fw-tenant-loading');

// ── apply / reset ─────────────────────────────────────────────────────────────────────────────────────────
/** Applies a theme to this page (mode 'tenant' on a company host, 'preview' in the dialog's preview frame). */
export function applyTenant(input, { mode = 'preview', slug = null } = {}) {
  const theme = cleanTheme(input);
  if (!theme) return null;
  const css = tenantCss(theme);
  injectStyle(css);
  const root = document.documentElement;
  root.dataset.tenant = slug || 'preview';
  const wasActive = active;
  active = { theme, mode, slug };
  if (document.body) {
    if (wasActive) restoreDom(); // a new name or logo: start from the original texts
    renameTree(document.body, theme.name); renameHead(theme.name); setIcons(theme); setBrand(theme); addPoweredBy();
    watch(theme.name);
  }
  return { theme, css };
}
function restoreDom() {
  observer?.disconnect(); observer = null;
  for (let i = changes.length - 1; i >= 0; i--) {
    const { node, attr, before, after } = changes[i];
    if (attr === '#title') { if (document.title === after) document.title = before; continue; }
    if (!node.isConnected) continue;
    if (attr == null) { if (node.data === after) node.data = before; continue; }
    const cur = node.getAttribute(attr) ?? '';
    if (cur !== (after ?? '')) continue;
    if (before == null) node.removeAttribute(attr); else node.setAttribute(attr, before);
  }
  changes.length = 0;
  $$('[data-tenant-added]').forEach((el) => el.remove());
  const mark = $('.fw-brand__mark'); mark?.classList.remove('fw-brand__mark--initial');
  $('.fw-brand')?.removeAttribute('data-tenant-brand');
}

async function loadTenant(slug) {
  try {
    const res = await fetch(new URL(`tenants/${slug}.json`, ROOT_URL), { cache: 'no-cache' });
    if (!res.ok) return null;
    const json = await res.json();
    const theme = cleanTheme({ ...json, logo: json.logo ? new URL(`tenants/${json.logo}`, ROOT_URL).href : '' });
    return theme;
  } catch { return null; }
}
/**
 * Boot path for a tenant host when theme.js had no cached theme (first visit): load, apply, cache, show the page.
 * Also used by theme.js through `import()`; returns whether a tenant was applied.
 */
export async function bootTenant(slug) {
  const theme = await loadTenant(slug);
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  if (theme) {
    const res = applyTenant(theme, { mode: 'tenant', slug });
    write('localStorage', CACHE_PREFIX + slug, { theme: res.theme, css: res.css });
  } else {
    write('localStorage', CACHE_PREFIX + slug, null);
    if (shellReady) addEntryPoints(); // unknown slug: the normal page
  }
  window.__fwTenantPending = false;
  reveal();
  return !!theme;
}

// ── "For enterprise" entry points ─────────────────────────────────────────────────────────────────────────
const loadDialog = () => import('./enterprise.js');
export async function openEnterprise() {
  const m = await loadDialog();
  return m.openEnterpriseDialog();
}
function addEntryPoints() {
  const end = $('.fw-appbar__end');
  if (end && !$('#fw-enterprise')) {
    const b = h('<button class="fw-btn fw-btn--ghost fw-btn--sm fw-hide-mobile fw-enterprise-btn" type="button" id="fw-enterprise" data-tenant-keep>For enterprise</button>');
    b.onclick = () => openEnterprise();
    // Pointing at the button already loads the dialog's code: the dialog and its preview open sooner.
    for (const ev of ['pointerenter', 'focus']) b.addEventListener(ev, () => { loadDialog().catch(() => {}); }, { once: true });
    end.prepend(b);
  }
  addMoreItems(() => (isRealTenant() || !isMobile() ? [] : [{ group: '', items: [{ label: 'For enterprise', icon: 'building', id: 'fw-enterprise-menu', onSelect: () => openEnterprise() }] }]));
}

/**
 * Called by nav.js once the shell is mounted: re-applies the theme theme.js put in place (tenant host or preview in
 * this tab) to the DOM, refreshes a tenant's cached theme in the background and adds the "For enterprise" button.
 */
let shellReady = false;
export function initTenant() {
  shellReady = true;
  // The dialog's preview shows what a company site looks like: no "For enterprise" there.
  if (isPreviewFrame()) { listenForPreview(); return; }
  if (active) { setBrand(active.theme); addPoweredBy(); } // bootTenant ran before the shell existed
  const slug = tenantSlug();
  if (slug) {
    const cached = read('localStorage', CACHE_PREFIX + slug);
    if (cached?.theme) applyTenant(cached.theme, { mode: 'tenant', slug });
    // Cached: refresh quietly. Not cached: theme.js already started bootTenant.
    if (cached?.theme) loadTenant(slug).then((t) => {
      if (!t) return;
      const css = tenantCss(t);
      if (css !== cached.css || t.logo !== cached.theme.logo || t.name !== cached.theme.name) {
        applyTenant(t, { mode: 'tenant', slug });
        write('localStorage', CACHE_PREFIX + slug, { theme: t, css });
      }
    });
    if (cached?.theme) reveal();
    if (cached?.theme || window.__fwTenantPending) return; // a tenant site has no "For enterprise" offer
  }
  reveal();
  addEntryPoints();
}

// ── the dialog's preview frame ────────────────────────────────────────────────────────────────────────────
// The dialog (same origin, our parent) sends { type: 'fw-preview', seq, theme, scheme }; the frame applies it in place
// (no reload, no flash) and answers { type: 'fw-preview-applied', seq }. Messages from anyone else are ignored.
function listenForPreview() {
  const parentWin = window.parent;
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== parentWin || e.data?.type !== 'fw-preview') return;
    const { theme, scheme, seq } = e.data;
    if (scheme === 'light' || scheme === 'dark') window.OOTheme?.preview?.(scheme);
    if (theme) applyTenant(theme, { mode: 'preview' });
    reveal();
    parentWin.postMessage({ type: 'fw-preview-applied', seq }, location.origin);
  });
  parentWin.postMessage({ type: 'fw-preview-ready' }, location.origin);
}
