/**
 * Fernwork — Convert: shared chrome for the six converter tabs and the SEO preset pages.
 *
 * Only markup/wiring helpers live here (intake, "More options" disclosure, byte formatting, progress rows).
 * The conversion engines stay in converters.js and the per-tab modules.
 */

import { createDropzone } from '../../../assets/dropzone.js';
import { icon } from '../../../assets/kit/icons.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

/** Byte counts with a decimal point and comma grouping, never the browser locale (G5). */
export function formatByteCount(bytes) {
  return new Intl.NumberFormat('en-US').format(Number(bytes) || 0);
}

/**
 * File intake on top of the shared dropzone (drop, click, paste, accept filter, busy state).
 * Renders the kit `.fw-intake` look; `setCompact(true)` turns it into the slim "Add more …" strip once files exist.
 * Returns the dropzone API plus `setCompact(on)` and `setBusyLabel(text)`.
 */
export function createIntake(container, {
  accept,
  acceptLabel,
  multiple = true,
  onFiles,
  title,
  compactTitle,
  iconName = 'upload',
  pastePriority = 0,
} = {}) {
  const dz = createDropzone(container, { accept, acceptLabel, multiple, onFiles, pastePriority });
  const zone = dz.getElement();
  zone.classList.remove('dropzone');
  zone.classList.add('fw-intake', 'cv-intake');
  zone.setAttribute('role', 'button');
  zone.tabIndex = 0;
  zone.innerHTML = `
    <span class="fw-intake__icon cv-intake__icon">${icon(iconName, { size: 24 })}</span>
    <span class="cv-intake__text">
      <span class="fw-intake__title" data-intake-title></span>
      <span class="fw-intake__sub cv-intake__sub">
        <span class="fw-pointer-copy">Drop ${multiple ? 'files' : 'a file'} here or click to choose</span>
        <span class="fw-touch-copy">Tap to choose ${multiple ? 'files' : 'a file'}</span>
      </span>
      <span class="cv-intake__formats ${acceptLabel ? '' : 'hidden'}" data-dropzone-accept-hint>${acceptLabel ? `Supports: ${esc(acceptLabel)}` : ''}</span>
      <span class="fw-local cv-intake__local">${icon('lock')}Files stay on your device</span>
    </span>
    <span class="fw-btn fw-btn--primary cv-intake__cta" aria-hidden="true">${icon('folder-open')}<span>Choose ${multiple ? 'files' : 'file'}</span></span>
    <span class="cv-intake__add fw-btn fw-btn--ghost fw-btn--sm" aria-hidden="true">${icon('plus')}<span>Add</span></span>
    <div class="cv-intake__busy hidden" data-dropzone-busy aria-live="polite">
      <span class="fw-spinner" aria-hidden="true"></span>
      <span class="cv-intake__busy-label" data-dropzone-busy-label>Preparing file…</span>
    </div>
  `;
  const titleEl = zone.querySelector('[data-intake-title]');
  let compact = false;
  const syncTitle = () => {
    const text = compact ? (compactTitle || title) : title;
    titleEl.textContent = text || '';
    zone.setAttribute('aria-label', `${text || 'Choose files'}${acceptLabel ? ` (${acceptLabel})` : ''}`);
  };
  syncTitle();
  zone.addEventListener('keydown', (event) => {
    if (event.target !== zone) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      zone.click();
    }
  });
  const originalSetAccept = dz.setAccept;
  return {
    ...dz,
    setAccept(nextAccept, nextLabel) {
      originalSetAccept(nextAccept, nextLabel);
      acceptLabel = nextLabel;
      syncTitle();
    },
    setCompact(on) {
      compact = Boolean(on);
      zone.classList.toggle('fw-intake--slim', compact);
      zone.classList.toggle('cv-intake--slim', compact);
      syncTitle();
    },
    setTitle(nextTitle, nextCompactTitle = compactTitle) {
      title = nextTitle;
      compactTitle = nextCompactTitle;
      syncTitle();
    },
    setBusyLabel(text) {
      const label = zone.querySelector('[data-dropzone-busy-label]');
      if (label) label.textContent = text;
    },
  };
}

/** "More options" button markup (sliders icon, summary of changed settings, chevron). */
export function moreOptionsButton(id, controls) {
  return `<button type="button" class="fw-btn fw-btn--ghost cv-more" id="${id}" aria-expanded="false" aria-controls="${controls}">
    ${icon('sliders-horizontal')}<span class="cv-more__label"><span class="cv-xs-hide">More options</span><span class="cv-xs-show">Options</span></span><span class="cv-more__sum" data-more-sum></span>${icon('chevron-down', { size: 14 })}
  </button>`;
}

/**
 * Inline disclosure: the button toggles the panel (pushes content down on every width). `summary()` returns the
 * changed settings shown on the button while the panel is closed ("1920 px · quality 70").
 */
export function bindMoreOptions(button, panel, summary = () => '') {
  const sumEl = button.querySelector('[data-more-sum]');
  const set = (open) => {
    button.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    refresh();
  };
  const refresh = () => {
    const text = summary() || '';
    if (sumEl) sumEl.textContent = text ? `· ${text}` : '';
    button.title = text ? `More options: ${text}` : '';
  };
  button.addEventListener('click', () => set(button.getAttribute('aria-expanded') !== 'true'));
  panel.hidden = true;
  refresh();
  return { open: () => set(true), close: () => set(false), refresh, get isOpen() { return !panel.hidden; } };
}

/** Kit progress row with label/ETA text; `fillId`/`textId` keep today's element ids for the engines. */
export function progressRow({ id, fillId, textId, label = 'Working…', className = '' }) {
  return `<div id="${id}" class="hidden cv-progress fw-progress ${className}" role="status">
    <div class="fw-progress__row"><span class="fw-progress__label" id="${textId}" aria-live="polite">${esc(label)}</span></div>
    <div class="fw-progress__track"><div class="fw-progress__bar progress-bar-fill" id="${fillId}"></div></div>
  </div>`;
}

/** Inline error box (kit alert); the element keeps its id and gets the message as text. */
export function errorBox(id) {
  return `<div id="${id}" class="hidden fw-alert fw-alert--danger cv-error" role="alert"></div>`;
}

export { esc as escapeText, icon };
