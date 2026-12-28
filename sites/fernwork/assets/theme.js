/* =====================================================================
 * theme.js  —  Load eagerly in <head> BEFORE style.css.
 *
 * Sets <html data-theme="light|dark"> based on (in order):
 *   1. localStorage['oo-theme']  → 'system' | 'light' | 'dark'
 *   2. OS preference via matchMedia('(prefers-color-scheme: dark)')
 *
 * Exposed on window.OOTheme with methods set(mode), get(), cycle().
 * Mode 'system' means "track OS", and keeps a live media-query listener.
 *
 * Must run BEFORE the first paint to avoid a flash of wrong theme,
 * which is why this is a non-module plain script in the document head.
 * ===================================================================== */
(function () {
  'use strict';

  var KEY = 'oo-theme';
  var mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  // The "For enterprise" dialog's live preview (assets/kit/tenant.js): this page in an <iframe> with
  // ?fw-preview=light|dark shows the scheme the dialog picks, without touching the saved choice.
  var forced = null;
  try {
    var pv = window.parent !== window ? new URLSearchParams(location.search).get('fw-preview') : null;
    if (pv !== null) {
      document.documentElement.setAttribute('data-fw-preview', '');
      forced = pv === 'dark' ? 'dark' : 'light';
    }
  } catch (_) { /* cross-origin parent: not our preview */ }

  function readStored() {
    try {
      var v = localStorage.getItem(KEY);
      if (v === 'light' || v === 'dark' || v === 'system') return v;
    } catch (_) { /* storage may be blocked */ }
    return 'system';
  }

  function effective(mode) {
    if (forced) return forced;
    if (mode === 'light' || mode === 'dark') return mode;
    return mediaQuery.matches ? 'dark' : 'light';
  }

  function apply(mode) {
    document.documentElement.setAttribute('data-theme', effective(mode));
    // Let other modules react (e.g. charts, toolbars).
    try {
      document.dispatchEvent(new CustomEvent('oo-theme-change', {
        detail: { mode: mode, effective: effective(mode) }
      }));
    } catch (_) { /* Safari older: fall back below */ }
  }

  function set(mode) {
    if (mode !== 'light' && mode !== 'dark' && mode !== 'system') mode = 'system';
    try { localStorage.setItem(KEY, mode); } catch (_) {}
    apply(mode);
  }

  function get() { return readStored(); }

  function cycle() {
    var order = ['system', 'light', 'dark'];
    var idx = order.indexOf(readStored());
    set(order[(idx + 1) % order.length]);
  }

  // Track OS preference while user is on "system".
  if (mediaQuery.addEventListener) {
    mediaQuery.addEventListener('change', function () {
      if (readStored() === 'system') apply('system');
    });
  } else if (mediaQuery.addListener) {
    mediaQuery.addListener(function () {
      if (readStored() === 'system') apply('system');
    });
  }

  apply(readStored());

  function preview(scheme) { forced = scheme === 'dark' ? 'dark' : 'light'; apply(readStored()); }

  window.OOTheme = { set: set, get: get, cycle: cycle, apply: apply, preview: preview };
})();

/* Tenant colours before the first paint (assets/kit/tenant.js, docs/enterprise/SETUP.md). On `<slug>.fernwork.net`
 * (or `?tenant=<slug>` on localhost; tests set window.__fwHostOverride) the company's cached token CSS goes in now;
 * the page stays hidden until tenant.js has put in the logo and name (first visit: until tenants/<slug>.json is
 * loaded; at most 2.5 s). The dialog's preview frame stays hidden until the dialog has sent its design. Any failure:
 * the normal page. */
(function () {
  'use strict';
  try {
    var root = document.documentElement;
    var host = window.__fwHostOverride || location.hostname;
    var m = /^([a-z0-9][a-z0-9-]{0,40})\.fernwork\.net$/i.exec(host);
    var slug = m && m[1].toLowerCase() !== 'www' ? m[1].toLowerCase() : null;
    if (!slug && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
      var q = new URLSearchParams(location.search).get('tenant');
      if (q && /^[a-z0-9][a-z0-9-]{0,40}$/.test(q)) slug = q;
    }
    var preview = root.hasAttribute('data-fw-preview');
    if (!slug && !preview) return;
    var hide = document.createElement('style');
    hide.textContent = 'html.fw-tenant-loading{visibility:hidden}';
    document.head.appendChild(hide);
    root.classList.add('fw-tenant-loading');
    setTimeout(function () { root.classList.remove('fw-tenant-loading'); }, 2500);
    if (preview) return;
    var entry = null;
    try { entry = JSON.parse(localStorage.getItem('fw:tenant:' + slug) || 'null'); } catch (_) { /* blocked */ }
    if (entry && entry.css) {
      var style = document.createElement('style');
      style.id = 'fw-tenant-style';
      style.textContent = entry.css;
      document.head.appendChild(style);
      root.setAttribute('data-tenant', slug);
    }
    if (!(entry && entry.theme)) {
      window.__fwTenantPending = true;
      var src = document.currentScript && document.currentScript.src;
      import(new URL('kit/tenant.js', src || location.href).href)
        .then(function (mod) { return mod.bootTenant(slug); })
        .catch(function () { window.__fwTenantPending = false; root.classList.remove('fw-tenant-loading'); });
    }
  } catch (_) { document.documentElement.classList.remove('fw-tenant-loading'); }
})();
