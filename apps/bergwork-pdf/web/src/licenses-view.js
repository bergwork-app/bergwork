// Settings → Licences: every component the app ships with its licence and full licence text.
// Data: licenses.json, generated at build time by scripts/collect-licenses.mjs.

import { createI18n } from '../../../../packages/web-kit/src/i18n.js';
import de from './de.js';

const { t, locale, setLocale, fmt } = createI18n(de);
let dialog = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** One entry; its licence texts are only rendered when it is opened (the full set is several MB). */
function entry(item) {
  const details = element('details', 'bw-licence-entry');
  const summary = element('summary');
  const label = t(item.name);
  const licence = t(item.licence || '');
  summary.append(
    element('span', 'bw-licence-name', `${label}${item.version ? ` ${item.version}` : ''}`),
    element('span', 'bw-licence-spdx', licence),
  );
  details.append(summary);
  details.dataset.search = `${label} ${item.name} ${licence}`.toLowerCase();
  details.addEventListener('toggle', () => {
    if (!details.open || details.dataset.rendered) return;
    details.dataset.rendered = 'true';
    if (item.url) {
      const link = element('a', 'bw-licence-link', item.url);
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      details.append(link);
    }
    if (!item.texts?.length) {
      details.append(element('p', 'bw-licence-missing', t('This package ships no licence file; its licence is the SPDX expression above.')));
    }
    for (const text of item.texts || []) {
      details.append(element('div', 'bw-licence-file', text.file), element('pre', 'bw-licence-text', text.text));
    }
  });
  return details;
}

function section(title, items, note = '') {
  const wrapper = element('section', 'bw-licence-section');
  const heading = element('h3', null, title);
  if (note) heading.append(' ', element('span', 'bw-licence-note', note));
  wrapper.append(heading);
  for (const item of items) wrapper.append(entry(item));
  return wrapper;
}

async function build() {
  const root = element('div', 'bw-licences-backdrop');
  root.setAttribute('role', 'presentation');
  const box = element('section', 'bw-licences');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', t('Licences'));
  const head = element('div', 'bw-licences-head');
  const close = element('button', 'bw-titlebar-button', '×');
  close.type = 'button';
  close.setAttribute('aria-label', t('Close licences'));
  const search = element('input', 'bw-licences-search');
  search.type = 'search';
  search.placeholder = t('Find a component…');
  search.setAttribute('aria-label', t('Find a component'));
  head.append(element('h2', null, t('Licences')), search, close);
  const body = element('div', 'bw-licences-body', t('Loading…'));
  box.append(head, body);
  root.append(box);

  const hide = () => { root.hidden = true; };
  close.addEventListener('click', hide);
  root.addEventListener('mousedown', (event) => { if (event.target === root) hide(); });
  root.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); hide(); } });
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    body.querySelectorAll('.bw-licence-entry').forEach((node) => {
      node.hidden = Boolean(query) && !node.dataset.search.includes(query);
    });
  });

  try {
    const data = await (await fetch('./licenses.json')).json();
    body.textContent = '';
    body.append(
      element('p', 'bw-licences-intro', t('{app} and its {editor} are licensed under the Business Source License 1.1. They include the components below; each is listed with its licence and the licence text it ships.', { app: data.app.name, editor: t(data.editor.name) })),
      section('berg:work PDF', [data.app]),
      ...(data.host?.length ? [section(t('Window and design base'), data.host)] : []),
      section(t(data.editor.name), data.editor.components, data.editor.commit ? `(${String(data.editor.commit).slice(0, 7)})` : ''),
      ...(data.rust.length ? [section(t('Native app: Rust crates ({n})', { n: fmt.number(data.rust.length) }), data.rust, data.generatedFor)] : []),
    );
  } catch (error) {
    body.textContent = t('The licence list could not be loaded ({error}).', { error: error.message });
  }
  document.body.append(root);
  return root;
}

export async function showLicences(openExternal) {
  if (locale() !== document.documentElement.lang) {
    dialog?.remove();
    dialog = null;
    setLocale(document.documentElement.lang);
  }
  if (!dialog) {
    dialog = await build();
    const open = (event) => {
      const link = event.target.closest('a.bw-licence-link');
      if (!link || event.button > 1) return; // auxclick is the right button too
      event.preventDefault();
      void openExternal(link.href);
    };
    if (openExternal) for (const type of ['click', 'auxclick']) dialog.addEventListener(type, open);
  }
  dialog.hidden = false;
  dialog.querySelector('.bw-licences-search')?.focus();
}
