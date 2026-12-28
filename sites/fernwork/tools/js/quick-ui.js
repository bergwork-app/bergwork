/**
 * Fernwork One — shared chrome helpers for the Text, Security and Utilities tool bodies.
 * Pure UI glue around the existing engines: icon buttons, the "More options" disclosure
 * (inline on wide screens, bottom sheet on phones), copy feedback and file-drop highlighting.
 */

import { copyText, hydrateIcons, pushLayer, store, toast, trapFocus } from '../../assets/kit/shell.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Icon-only button. The accessible name comes from a visually hidden span (not aria-label),
 * so `getByLabel()` lookups for nearby fields never collide with button names.
 */
export function iconBtn({ id = '', icon, label, tip = label, kbd = '', cls = '', attrs = '', copy = false }) {
  // Copy buttons swap their content for a check mark while "Copied" shows, so they keep their name in aria-label.
  const name = copy ? ` aria-label="${esc(label)}"` : '';
  const sr = copy ? '' : `<span class="fw-sr">${esc(label)}</span>`;
  return `<button type="button" class="fw-iconbtn fw-iconbtn--sm ${cls}"${id ? ` id="${id}"` : ''}${name} data-tip="${esc(tip)}"${kbd ? ` data-tip-kbd="${esc(kbd)}"` : ''} ${attrs}><span data-icon="${icon}" aria-hidden="true"></span>${sr}</button>`;
}

/** Text button with a leading icon. */
export function btn({ id = '', icon = '', label, more = '', pre = '', cls = '', attrs = '', tip = '', kbd = '' }) {
  // `more`: words that complete the label on wide screens and stay in the accessible name on phones.
  // `pre`: words that only screen readers hear before the visible label (e.g. "Download" before ".txt").
  const tail = more ? `<span class="qt-label-more">${esc(more)}</span>` : '';
  const head = pre ? `<span class="fw-sr">${esc(pre)}</span>` : '';
  return `<button type="button" class="fw-btn ${cls}"${id ? ` id="${id}"` : ''}${tip ? ` data-tip="${esc(tip)}"` : ''}${kbd ? ` data-tip-kbd="${esc(kbd)}"` : ''} ${attrs}>${icon ? `<span data-icon="${icon}" aria-hidden="true"></span>` : ''}<span>${head}${esc(label)}${tail}</span></button>`;
}

/** "More options" trigger + its panel markup. Content stays in the DOM (ids, saved state and handlers keep working). */
export function moreOptions(id, inner, { label = 'More options', stack = false } = {}) {
  return {
    button: `<button type="button" class="fw-btn fw-btn--ghost fw-btn--sm qt-more-btn" data-qt-more aria-expanded="false" aria-controls="${id}"><span data-icon="sliders-horizontal" aria-hidden="true"></span><span class="qt-more-btn__label">${esc(label)}</span><span class="qt-more-btn__sum"></span></button>`,
    panel: `<div class="qt-more${stack ? ' qt-more--stack' : ''}" id="${id}" hidden role="group" aria-label="${esc(label)}">
      <div class="qt-more__head"><span class="qt-more__title">${esc(label)}</span><button type="button" class="fw-iconbtn" data-qt-more-close><span data-icon="x" aria-hidden="true"></span><span class="fw-sr">Close</span></button></div>
      ${inner}</div>`,
  };
}

const sheetQuery = typeof matchMedia === 'function' ? matchMedia('(max-width: 639px)') : { matches: false };

function changedCount(panel) {
  let changed = 0;
  panel.querySelectorAll('input, select').forEach((el) => {
    if (el.type === 'file') return;
    // Skip fields hidden *inside* the panel (e.g. per-action options); the closed panel itself still counts,
    // otherwise restored settings would be invisible on the closed button.
    const hiddenBy = el.closest('[hidden], .hidden');
    if (hiddenBy && hiddenBy !== panel && panel.contains(hiddenBy)) return;
    if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked !== el.defaultChecked) changed++; }
    else if (el.tagName === 'SELECT') {
      const def = [...el.options].find((o) => o.defaultSelected) || el.options[0];
      if (def && el.value !== def.value) changed++;
    } else if (el.type === 'range' || el.type === 'number') {
      if (Number(el.value) !== Number(el.defaultValue)) changed++;   // "1" equals "1.0"
    } else if (el.value !== el.defaultValue) changed++;
  });
  return changed;
}

/** Wire every `[data-qt-more]` trigger inside root. Returns a refresh() that updates the "· N changed" summaries. */
export function setupMoreOptions(root) {
  const triggers = [...root.querySelectorAll('[data-qt-more]')];
  const refreshers = triggers.map((trigger) => {
    const panel = root.querySelector(`#${trigger.getAttribute('aria-controls')}`);
    if (!panel) return () => {};
    let scrim = null;
    let popLayer = null;
    const sum = trigger.querySelector('.qt-more-btn__sum');
    const refresh = () => {
      const n = changedCount(panel);
      sum.textContent = n ? ` · ${n} changed` : '';
    };
    let releaseTrap = null;
    const leaveSheet = () => {
      panel.classList.remove('is-sheet');
      panel.removeAttribute('aria-modal');
      panel.setAttribute('role', 'group');
      scrim?.remove(); scrim = null;
      popLayer?.(); popLayer = null;
      releaseTrap?.(); releaseTrap = null;
    };
    const close = ({ focus = true } = {}) => {
      if (panel.hidden) return;
      panel.hidden = true;
      leaveSheet();
      trigger.setAttribute('aria-expanded', 'false');
      if (focus) trigger.focus({ preventScroll: true });
    };
    const enterSheet = () => {
      panel.classList.add('is-sheet');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      scrim = document.createElement('div');
      scrim.className = 'qt-sheet-scrim';
      scrim.addEventListener('click', () => close());
      panel.before(scrim);
      popLayer = pushLayer(() => close(), panel);
      releaseTrap = trapFocus(panel);   // modal: Tab / Shift+Tab stay inside the sheet
    };
    const open = () => {
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      refresh();
      if (sheetQuery.matches) {
        enterSheet();
        panel.querySelector('input, select, textarea, button:not([data-qt-more-close])')?.focus({ preventScroll: true });
      }
    };
    // Rotating / widening across 640 px turns an open sheet into the inline panel (and back) — never a stray scrim.
    sheetQuery.addEventListener?.('change', () => {
      if (panel.hidden) return;
      if (sheetQuery.matches && !panel.classList.contains('is-sheet')) enterSheet();
      else if (!sheetQuery.matches && panel.classList.contains('is-sheet')) leaveSheet();
    });
    trigger.addEventListener('click', () => (panel.hidden ? open() : close()));
    panel.querySelector('[data-qt-more-close]')?.addEventListener('click', () => close());
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && panel.classList.contains('is-sheet')) { event.preventDefault(); close(); }
    });
    panel.addEventListener('input', refresh);
    panel.addEventListener('change', refresh);
    // Hash/tab switches hide the panel's tool: a sheet must not stay over the next tool.
    window.addEventListener('hashchange', () => { if (panel.classList.contains('is-sheet')) close({ focus: false }); });
    refresh();
    return refresh;
  });
  return () => refreshers.forEach((fn) => fn());
}

/** Hydrate kit icons and wire More options for a freshly rendered tool body. */
export function enhanceTool(root) {
  hydrateIcons(root);
  return setupMoreOptions(root);
}

/** Copy with inline "Copied ✓" feedback on the button (no toast covering the content). */
export function copyFrom(button, getText) {
  button.addEventListener('click', () => {
    const text = typeof getText === 'function' ? getText() : getText;
    // An empty result: say so instead of a silent click on an enabled button.
    if (text == null || text === '') { toast('Nothing to copy yet', { type: 'info' }); return; }
    copyText(String(text), button);
  });
}

/**
 * After an explicit action (Format, Compare, Generate…) bring its result into view when it landed below the fold or
 * above it — on phones the panes stack and the output is often a screen further down, so the button seemed to do
 * nothing. A result that is already visible leaves the page where it is.
 */
export function revealResult(el) {
  if (!el) return;
  requestAnimationFrame(() => {
    const target = el.closest?.('.qt-pane, .qt-card') || el;
    if (!target.isConnected || !target.getClientRects().length) return;
    const r = target.getBoundingClientRect();
    const top = (document.querySelector('.fw-appbar')?.getBoundingClientRect().bottom || 0) + 8;
    const bottom = (window.visualViewport?.height || window.innerHeight) - 8;
    // Visible enough: its head and a first part of the content (or all of it) are on screen.
    if (r.top >= top - 1 && (r.bottom <= bottom || r.top + 120 <= bottom)) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollBy({ top: r.top - top, behavior: reduce ? 'auto' : 'smooth' });
  });
}

/** Enter in these single-line fields runs the panel's action (like submitting a form; the phone keyboard's Go key). */
export function enterRuns(fields, button) {
  fields.filter(Boolean).forEach((field) => field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (!button.disabled) button.click();
  }));
}

/** Highlight a drop target while a file is dragged over it (visual only). */
export function dropHighlight(el, on) {
  (el.closest('.qt-pane') || el).classList.toggle('is-drop', on);
}

/** Small remembered UI preference (never content). */
export const prefs = {
  get: (key, fallback) => { const v = store.get(key); return v == null ? fallback : v; },
  set: (key, value) => store.set(key, value),
};
