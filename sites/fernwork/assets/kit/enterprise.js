// Fernwork One · "For enterprise" dialog (ES module, loaded on demand by tenant.js). A company enters its name, logo,
// a primary and a secondary colour and how they apply (tenant-color.js SCHEMES: both bars in the primary colour with
// the secondary as text, or the app bar primary and the rail secondary) and sees a live preview inside the dialog: this site in
// an <iframe> (`?fw-preview`, themed by postMessage, tenant.js), the start page or a tool, light or dark. The real page
// behind the dialog never changes; a real company design exists only on its own subdomain (docs/enterprise/SETUP.md).
// Colours can come from the logo (suggestions and a pipette). "Download preview" saves a PNG of what the preview
// shows, "Download theme" the tenants/<slug>.json for docs/enterprise/SETUP.md; "Request Fernwork for Enterprise" opens
// an email to us that already holds the design (and keeps it as form data for /enterprise). Nothing is uploaded.
import { openDialog, openPopover, h, icon, esc, enhance, toast, copyText, ROOT_URL } from './shell.js';
import { deriveColors, normalizeHex, normalizeScheme } from './tenant-color.js';
import { logoColors, suggestPair, loadImage, drawLogo, pixelAt } from './logo-colors.js';

const MAX_LOGO = 1024 * 1024;
const LOGO_TYPES = ['image/svg+xml', 'image/png', 'image/jpeg'];
/** The design the dialog hands to /enterprise (form data only: nothing applies it). */
export const REQUEST_KEY = 'fw:enterprise-request';
/** The preview frame's own viewport (CSS px): a desktop window, scaled down to the preview's width. */
export const FRAME = { width: 1100, height: 720 };
/** The pages the preview can show: the start page and one tool (the tools stay neutral in every design). */
const PAGES = { home: '', tool: 'tools/text-tools' };

/** The design saved for /enterprise, or null. */
export function readRequest() {
  try { return JSON.parse(sessionStorage.getItem(REQUEST_KEY) || 'null'); } catch { return null; }
}
function writeRequest(design) {
  try { sessionStorage.setItem(REQUEST_KEY, JSON.stringify(design)); return; } catch { /* full or blocked */ }
  try { sessionStorage.setItem(REQUEST_KEY, JSON.stringify({ ...design, logo: '' })); } catch { /* blocked */ }
}
/** The contact address of the imprint (legal/imprint.html; legal-pages.spec.ts keeps both equal). */
export const CONTACT = 'info@fernwork.net';
/** mailto: link of a request for this design (the dialog's "Request" button and the "Email us" button of /enterprise). */
export function requestMail(design) {
  const name = design?.name?.trim() || '';
  const slug = slugOf(name) || 'yourcompany';
  const subject = `Fernwork for Enterprise${name ? ` – ${name}` : ''}`;
  const body = [
    'Hello,', '', 'we would like to use Fernwork for Enterprise.', '',
    `Company: ${name}`, `Subdomain: ${slug}.fernwork.net`,
    `Primary colour: ${design?.primary || ''}`, `Secondary colour: ${design?.secondary || ''}`,
    `Colours applied as: ${normalizeScheme(design?.scheme) === 'two-bars' ? 'two bars (title bar primary, side bar secondary)' : 'fill + text (bars primary, text and icons secondary)'}`,
    `Logo: ${design?.logo ? 'please attach it to this email' : ''}`, '', 'Contact person:', '',
  ].join('\n');
  return `mailto:${CONTACT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
/** `acme-red` from "Acme Red" (subdomain and file names). */
export function slugOf(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
// Fernwork's own brand colours as the starting point, read from the tokens.
const token = (name) => normalizeHex(getComputedStyle(document.documentElement).getPropertyValue(name)) || '';

/** Where each colour goes, per scheme (shown next to the field labels). */
const WHERE = {
  'fill-text': { primary: 'title bar and side bar', secondary: 'text and icons on them' },
  'two-bars': { primary: 'title bar', secondary: 'side bar' },
};
/** tenants/<slug>.json for this design (docs/enterprise/SETUP.md); the logo goes next to it as `<slug>.<ext>`. */
export function tenantJson({ name, logo, primary, secondary, scheme }) {
  const slug = slugOf(name) || 'your-company';
  const ext = /^data:image\/(svg\+xml|png|jpeg)/.exec(logo || '')?.[1];
  const file = ext ? `${slug}.${{ 'svg+xml': 'svg', png: 'png', jpeg: 'jpg' }[ext]}` : '';
  return { name: name.trim() || 'Your company', ...(file ? { logo: file } : {}), primary, secondary, scheme: normalizeScheme(scheme) };
}
function save(blob, fileName) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = fileName;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function colorField(key, label) {
  const id = `fw-ent-${key}`;
  return `<div class="fw-field fw-enterprise__color" data-color="${key}">
    <label class="fw-field__label" for="${id}">${label} <span class="fw-enterprise__where" data-where="${key}"></span></label>
    <div class="fw-enterprise__color-row">
      <input class="fw-enterprise__swatch" type="color" id="${id}-picker" aria-label="${label}: pick">
      <input class="fw-input fw-mono" type="text" id="${id}" maxlength="7" spellcheck="false" autocomplete="off" inputmode="text">
      <button class="fw-iconbtn fw-enterprise__pipette" type="button" data-pipette="${key}" aria-pressed="false" aria-label="${label}: pick from the logo" data-tip="Pick from the logo" disabled>${icon('pipette', { size: 18 })}</button>
    </div>
    <div class="fw-enterprise__chips" data-chips="${key}" role="group" aria-label="${label}: colours from the logo" hidden></div>
  </div>`;
}

/** Opens the dialog; returns the openDialog handle. */
export function openEnterpriseDialog() {
  const defaults = { name: '', primary: token('--brand-fill'), secondary: token('--brand-2-fill'), logo: '', scheme: normalizeScheme() };
  const saved = readRequest();
  const state = { ...defaults, ...(saved || {}) };
  state.scheme = normalizeScheme(state.scheme);
  let colorsTouched = !!saved; // suggestions from a logo replace the colours only until the person sets them
  let suggestions = [];

  const body = h(`<div class="fw-enterprise">
    <div class="fw-enterprise__form">
      <p class="fw-enterprise__lede">See this site in your company's design. The preview stays in this dialog; nothing is uploaded and this page does not change. <a href="${new URL('enterprise', ROOT_URL).href}">What Fernwork for Enterprise includes</a></p>
      <div class="fw-field">
        <label class="fw-field__label" for="fw-ent-name">Company name</label>
        <input class="fw-input" type="text" id="fw-ent-name" maxlength="60" autocomplete="organization" placeholder="Your company">
      </div>
      <div class="fw-field">
        <span class="fw-field__label" id="fw-ent-logo-label">Logo</span>
        <div class="fw-enterprise__logo">
          <span class="fw-enterprise__logo-box" aria-hidden="true"><img alt="" hidden></span>
          <button class="fw-btn fw-btn--sm" type="button" data-pick aria-describedby="fw-ent-logo-label">${icon('upload', { size: 16 })}Choose logo…</button>
          <button class="fw-btn fw-btn--ghost fw-btn--sm" type="button" data-remove hidden>Remove</button>
          <input type="file" accept=".svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg" hidden data-file>
        </div>
        <div class="fw-field__hint">SVG, PNG or JPG up to 1 MB. Its colours are suggested below.</div>
        <div class="fw-field__error" data-logo-error hidden></div>
      </div>
      <div class="fw-enterprise__picker" data-picker hidden>
        <div class="fw-enterprise__picker-head"><span data-picker-label></span>
          <button class="fw-btn fw-btn--ghost fw-btn--sm" type="button" data-picker-close>Cancel</button></div>
        <canvas class="fw-enterprise__picker-canvas" data-picker-canvas></canvas>
        <div class="fw-enterprise__picker-hover"><span class="fw-enterprise__picker-dot" data-picker-dot></span><code data-picker-hex>Point at the logo</code></div>
      </div>
      <div class="fw-field">
        <span class="fw-field__label" id="fw-ent-scheme-label">Apply colours</span>
        <div class="fw-seg fw-enterprise__scheme" aria-labelledby="fw-ent-scheme-label" data-seg="scheme-apply">
          <button class="fw-seg__opt" type="button" data-value="fill-text">Fill + text</button>
          <button class="fw-seg__opt" type="button" data-value="two-bars">Two bars</button>
        </div>
      </div>
      ${colorField('primary', 'Primary colour')}
      ${colorField('secondary', 'Secondary colour')}
      <button class="fw-btn fw-btn--ghost fw-btn--sm fw-enterprise__notes" type="button" data-notes aria-haspopup="dialog" aria-expanded="false" hidden>${icon('info', { size: 16 })}<span>Adjusted for readability</span></button>
    </div>
    <div class="fw-enterprise__preview">
      <div class="fw-enterprise__preview-bar">
        <div class="fw-seg fw-seg--sm" aria-label="Preview page" data-seg="page">
          <button class="fw-seg__opt" type="button" data-value="home" aria-checked="true">${icon('house', { size: 14 })}Start page</button>
          <button class="fw-seg__opt" type="button" data-value="tool">${icon('wrench', { size: 14 })}A tool</button>
        </div>
        <div class="fw-seg fw-seg--sm" aria-label="Preview colour scheme" data-seg="scheme">
          <button class="fw-seg__opt" type="button" data-value="light">${icon('sun', { size: 14 })}Light</button>
          <button class="fw-seg__opt" type="button" data-value="dark">${icon('moon', { size: 14 })}Dark</button>
        </div>
      </div>
      <div class="fw-enterprise__stage" data-stage><div class="fw-enterprise__viewport" data-viewport></div></div>
      <div class="fw-enterprise__preview-foot">
        <p class="fw-enterprise__caption">Your colours mark the title bar, the side bar and the start page. The tools stay neutral.</p>
        <div class="fw-enterprise__downloads">
          <button class="fw-btn fw-btn--sm" type="button" data-download>${icon('download', { size: 16 })}Download preview</button>
          <button class="fw-btn fw-btn--ghost fw-btn--sm" type="button" data-download-json>${icon('file-json', { size: 16 })}Download theme</button>
        </div>
      </div>
    </div>
  </div>`);
  const $ = (s) => body.querySelector(s);

  // ── preview frames ────────────────────────────────────────────────────────────────────────────────────
  let page = 'home';
  let scheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const frames = {}; // page → { el, ready, applied }
  let seq = 0;
  const design = () => ({ ...state, name: state.name.trim() || 'Your company' });
  const send = (f) => {
    if (!f.ready) return;
    f.el.contentWindow?.postMessage({ type: 'fw-preview', seq: ++seq, theme: design(), scheme }, location.origin);
  };
  function frameFor(p) {
    if (frames[p]) return frames[p];
    const el = document.createElement('iframe');
    el.className = 'fw-enterprise__frame';
    el.title = p === 'home' ? 'Preview: start page' : 'Preview: a tool';
    el.tabIndex = -1;
    el.setAttribute('inert', '');
    el.dataset.page = p;
    el.src = new URL(`${PAGES[p]}?fw-preview=${scheme}`, ROOT_URL).href;
    const f = frames[p] = { el, ready: false, applied: 0 };
    $('[data-viewport]').append(el);
    return f;
  }
  function onMessage(e) {
    if (e.origin !== location.origin) return;
    const f = Object.values(frames).find((x) => x.el.contentWindow === e.source);
    if (!f) return;
    if (e.data?.type === 'fw-preview-ready') { f.ready = true; send(f); }
    else if (e.data?.type === 'fw-preview-applied') {
      f.applied = e.data.seq;
      f.el.classList.add('is-ready');
      f.el.dataset.applied = String(e.data.seq);
      // The other page loads in the background once the first one shows: switching is then instant.
      for (const p of Object.keys(PAGES)) if (!frames[p]) { frameFor(p).el.hidden = p !== page; break; }
    }
  }
  window.addEventListener('message', onMessage);
  const showPage = (p) => {
    page = p;
    frameFor(p);
    Object.entries(frames).forEach(([k, f]) => { f.el.hidden = k !== p; });
  };
  // The frame keeps its desktop viewport; the stage scales it to the dialog's width.
  const fit = () => {
    const w = $('[data-stage]').clientWidth;
    if (w) $('[data-stage]').style.setProperty('--k', String(w / FRAME.width));
  };
  const ro = new ResizeObserver(fit);
  ro.observe($('[data-stage]'));

  // ── form ──────────────────────────────────────────────────────────────────────────────────────────────
  $('#fw-ent-name').value = state.name;
  const img = $('.fw-enterprise__logo-box img');
  const showLogo = () => {
    img.hidden = !state.logo; if (state.logo) img.src = state.logo; else img.removeAttribute('src');
    $('[data-remove]').hidden = !state.logo;
    body.querySelectorAll('[data-pipette]').forEach((b) => { b.disabled = !state.logo; });
  };
  function renderChips() {
    for (const key of ['primary', 'secondary']) {
      const box = $(`[data-chips="${key}"]`);
      box.hidden = !suggestions.length;
      box.innerHTML = suggestions.map((c) => `<button class="fw-enterprise__chip" type="button" data-hex="${c.hex}" aria-pressed="${c.hex === state[key]}" aria-label="Use ${c.hex}" data-tip="${c.hex}"><span style="background:${c.hex}"></span></button>`).join('');
    }
  }
  const setFields = () => {
    body.querySelectorAll('[data-seg="scheme-apply"] .fw-seg__opt').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.value === state.scheme)));
    for (const key of ['primary', 'secondary']) {
      $(`[data-where="${key}"]`).textContent = WHERE[state.scheme][key];
      $(`#fw-ent-${key}`).value = state[key]; $(`#fw-ent-${key}-picker`).value = state[key];
      $(`#fw-ent-${key}`).removeAttribute('aria-invalid');
    }
    renderChips();
  };
  // Colours changed so the bars stay readable: a small button, the details in a popover (Rückmeldung 2026-11-14). Any
  // other input closes the popover, so it never shows old notes.
  let notes = [];
  $('[data-notes]').addEventListener('click', (e) => {
    openPopover(e.currentTarget, `<ul class="fw-enterprise__notes-list">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`,
      { className: 'fw-enterprise__notes-pop', label: 'Adjusted for readability', width: 320, focus: false });
  });
  let timer = 0;
  const update = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      notes = deriveColors(state)?.notes || [];
      $('[data-notes]').hidden = !notes.length;
      Object.values(frames).forEach(send);
    }, 50);
  };
  const setColor = (key, hex) => { state[key] = hex; colorsTouched = true; setFields(); update(); };
  for (const key of ['primary', 'secondary']) {
    const text = $(`#fw-ent-${key}`); const picker = $(`#fw-ent-${key}-picker`);
    picker.addEventListener('input', () => setColor(key, picker.value));
    text.addEventListener('input', () => {
      const v = normalizeHex(text.value);
      if (!v && text.value.length >= 4) text.setAttribute('aria-invalid', 'true'); else text.removeAttribute('aria-invalid');
      if (!v) return;
      picker.value = v; state[key] = v; colorsTouched = true; renderChips(); update();
    });
    $(`[data-chips="${key}"]`).addEventListener('click', (e) => {
      const b = e.target.closest('[data-hex]'); if (b) setColor(key, b.dataset.hex);
    });
  }
  $('#fw-ent-name').addEventListener('input', (e) => { state.name = e.target.value; update(); });

  // Logo: suggestions, and the primary/secondary pair while the person has not set colours.
  async function analyseLogo() {
    suggestions = state.logo ? await logoColors(state.logo).catch(() => []) : [];
    if (suggestions.length && !colorsTouched) Object.assign(state, suggestPair(suggestions));
    body.dataset.logoColors = String(suggestions.length);
    setFields(); update();
  }
  const file = $('[data-file]'); const err = $('[data-logo-error]');
  $('[data-pick]').onclick = () => file.click();
  $('[data-remove]').onclick = () => { state.logo = ''; closePicker(); showLogo(); analyseLogo(); };
  file.addEventListener('change', () => {
    const f = file.files?.[0]; file.value = '';
    if (!f) return;
    const type = f.type || (/\.svg$/i.test(f.name) ? 'image/svg+xml' : '');
    err.hidden = true;
    if (!LOGO_TYPES.includes(type)) { err.textContent = 'Choose an SVG, PNG or JPG file.'; err.hidden = false; return; }
    if (f.size > MAX_LOGO) { err.textContent = 'This logo is larger than 1 MB.'; err.hidden = false; return; }
    const reader = new FileReader();
    reader.onload = () => {
      // An SVG read as text keeps its own type; it is only ever shown through <img>, which runs no scripts.
      state.logo = type === 'image/svg+xml' && !String(reader.result).startsWith('data:image/svg+xml')
        ? 'data:image/svg+xml;base64,' + String(reader.result).split(',')[1] : String(reader.result);
      showLogo(); analyseLogo();
    };
    reader.readAsDataURL(f);
  });

  // Pipette: the logo enlarged; a click takes that pixel's colour (any browser, no EyeDropper needed).
  let picking = null; let pickCtx = null;
  async function openPicker(key) {
    if (!state.logo) return;
    picking = key;
    const canvas = $('[data-picker-canvas]');
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const { canvas: drawn } = drawLogo(await loadImage(state.logo), 240 * dpr);
    canvas.width = drawn.width; canvas.height = drawn.height;
    canvas.style.width = `${drawn.width / dpr}px`; canvas.style.height = `${drawn.height / dpr}px`;
    pickCtx = canvas.getContext('2d', { willReadFrequently: true });
    pickCtx.clearRect(0, 0, canvas.width, canvas.height);
    pickCtx.drawImage(drawn, 0, 0);
    $('[data-picker-label]').textContent = `Click a colour in the logo for the ${key} colour.`;
    $('[data-picker]').hidden = false;
    body.querySelectorAll('[data-pipette]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pipette === key)));
  }
  function closePicker() {
    picking = null; $('[data-picker]').hidden = true;
    body.querySelectorAll('[data-pipette]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  }
  const pointAt = (e) => {
    const c = e.currentTarget; const r = c.getBoundingClientRect();
    return pixelAt(pickCtx, (e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height));
  };
  $('[data-picker-canvas]').addEventListener('pointermove', (e) => {
    if (!pickCtx) return;
    const hex = pointAt(e);
    $('[data-picker-dot]').style.background = hex || 'transparent';
    $('[data-picker-hex]').textContent = hex || 'transparent';
  });
  $('[data-picker-canvas]').addEventListener('click', (e) => {
    if (!picking || !pickCtx) return;
    const hex = pointAt(e);
    if (!hex) { $('[data-picker-hex]').textContent = 'Transparent: pick a coloured part'; return; }
    const key = picking; closePicker(); setColor(key, hex);
    $(`#fw-ent-${key}`).focus();
  });
  $('[data-picker-close]').onclick = () => closePicker();
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pipette]');
    if (b && !b.disabled) { if (picking === b.dataset.pipette) closePicker(); else openPicker(b.dataset.pipette); }
  });

  // ── preview controls ─────────────────────────────────────────────────────────────────────────────────
  body.querySelector(`[data-seg="scheme"] [data-value="${scheme}"]`).setAttribute('aria-checked', 'true');
  $('[data-seg="page"]').addEventListener('fw-change', (e) => showPage(e.detail.value));
  $('[data-seg="scheme-apply"]').addEventListener('fw-change', (e) => { state.scheme = normalizeScheme(e.detail.value); setFields(); update(); });
  $('[data-download-json]').addEventListener('click', () => {
    const json = tenantJson(state);
    save(new Blob([JSON.stringify(json, null, 2) + '\n'], { type: 'application/json' }), `${slugOf(json.name) || 'your-company'}.json`);
  });
  $('[data-seg="scheme"]').addEventListener('fw-change', (e) => { scheme = e.detail.value; Object.values(frames).forEach(send); });
  $('[data-download]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const f = frames[page];
    if (!f?.applied) return;
    btn.classList.add('is-busy'); btn.disabled = true;
    try {
      const { snapshotFrame } = await import('./frame-snapshot.js');
      const blob = await snapshotFrame(f.el, { scale: 2 });
      save(blob, `${slugOf(state.name) || 'your-company'}-preview-${page === 'home' ? 'start-page' : 'tool'}-${scheme}.png`);
    } catch (error) {
      toast(error?.message || 'The preview could not be saved.', { type: 'error' });
    } finally {
      btn.classList.remove('is-busy'); btn.disabled = false;
    }
  });

  showLogo();
  setFields();
  showPage('home');
  if (state.logo) analyseLogo(); else update();

  const dlg = openDialog({
    title: 'For enterprise',
    body,
    size: 1040,
    className: 'fw-enterprise-dialog',
    initialFocus: '#fw-ent-name',
    onClose: () => { window.removeEventListener('message', onMessage); ro.disconnect(); clearTimeout(timer); },
    actions: [
      { label: 'Reset', ghost: true, close: false, onClick: () => {
        Object.assign(state, defaults); colorsTouched = false; suggestions = [];
        try { sessionStorage.removeItem(REQUEST_KEY); } catch { /* blocked */ }
        $('#fw-ent-name').value = ''; closePicker(); showLogo(); setFields(); update();
      } },
      { label: 'Close' },
      { label: 'Request Fernwork for Enterprise', primary: true, close: false,
        onClick: () => {
          const d = { name: state.name.trim(), logo: state.logo, primary: state.primary, secondary: state.secondary, scheme: state.scheme };
          writeRequest(d);
          location.href = requestMail(d);
          // A mailto: link does nothing where no email app is set up: the address stays at hand.
          toast(`Your email app opens with the request. Or write to ${CONTACT}.`, { type: 'info', duration: 10000, action: { label: 'Copy address', onClick: () => copyText(CONTACT) } });
        } },
    ],
  });
  // The dialog is Fernwork's own offer (only on fernwork.net): it keeps the product name.
  dlg.el.dataset.tenantKeep = '';
  requestAnimationFrame(fit);
  return dlg;
}
