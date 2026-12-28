/**
 * Fernwork One — frame bar for the sheet editor (Tables / Sheets).
 *
 * Same look and behaviour as the viewer frame of the other viewers (geo-frame.js): a file chip with the document
 * name (menu: New · Open…), view controls, Undo / Redo and one Export ▾ menu. The editor in office.js keeps its
 * own ribbon, grid, status bar and every handler: this module only *moves* their existing quick-bar buttons
 * into the frame bar (listeners travel with the nodes) and drives the existing export select + Download button from
 * the menu, so every export still runs through the editor's own code.
 */

import { icon, openMenu } from './geo-frame.js';

/**
 * @param {HTMLElement} bar        empty element that becomes the frame bar
 * @param {object} o
 *   label, fileIcon             accessible toolbar name, chip icon
 *   nameEl                      element that shows the document name (moved into the chip)
 *   newItem: { label, button }  "New" menu entry → clicks the editor's own New button
 *   openButton                  the editor's own Open button
 *   undo, redo                  the editor's own Undo / Redo buttons (moved into the bar)
 *   tools                       HTML for the left tool slot (after the chip)
 *   formats                     () => [{ group, items: [{ value, label, icon, sub }] }]
 *   select, download            the editor's export <select> and Download button
 *   quickBar                    the editor's old quick bar (hidden once its buttons moved)
 *   beforeExport                optional async hook run before every export (e.g. bring the editor up to date)
 */
export function mountOfficeBar(bar, o) {
  bar.classList.add('fw-framebar', 'gv-bar', 'dv-officebar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', `${o.label} tools`);
  bar.innerHTML = `
    <button type="button" class="fw-filechip gv-file" aria-haspopup="menu" aria-expanded="false" title="File">
      <span class="fw-filechip__thumb">${icon(o.fileIcon || 'file', { size: 14 })}</span>
      <span class="fw-filechip__name gv-file__name" data-name-slot></span>${icon('chevron-down', { size: 14 })}
    </button>
    <span class="gv-bar__sep" aria-hidden="true"></span>
    <div class="gv-bar__tools">${o.tools || ''}</div>
    <div class="fw-spacer"></div>
    <div class="gv-bar__end">
      <span class="dv-history" role="group" aria-label="History"></span>
      <button type="button" class="fw-btn fw-btn--ghost fw-btn--sm gv-btn gv-export" data-export aria-haspopup="menu" aria-expanded="false" aria-label="Export" title="Export">
        ${icon('download')}<span class="gv-btn__label">Export</span></button>
    </div>`;

  const chip = bar.querySelector('.gv-file');
  const slot = bar.querySelector('[data-name-slot]');
  if (o.nameEl) {
    o.nameEl.classList.add('dv-name');
    slot.replaceWith(o.nameEl);
    o.nameEl.classList.add('fw-filechip__name', 'gv-file__name');
  }
  const syncTitle = () => { chip.title = (o.nameEl?.textContent || '').trim() || 'File'; };
  if (o.nameEl) new MutationObserver(syncTitle).observe(o.nameEl, { childList: true, characterData: true, subtree: true });
  syncTitle();

  chip.addEventListener('click', () => {
    openMenu(chip, [
      { label: o.newItem.label, icon: 'file-plus', id: o.newItem.id, onSelect: () => o.newItem.button?.click() },
      { label: 'Open…', icon: 'folder-open', id: o.openId, onSelect: () => o.openButton?.click() },
    ], { label: 'File' });
  });

  const history = bar.querySelector('.dv-history');
  for (const btn of [o.undo, o.redo]) {
    if (!btn) continue;
    btn.className = 'fw-iconbtn dv-history__btn';
    const name = btn.title || btn.getAttribute('aria-label') || '';
    btn.setAttribute('aria-label', name.replace(/\s*\(.*\)$/, '') || name);
    history.append(btn);
  }

  const exportBtn = bar.querySelector('[data-export]');
  exportBtn.addEventListener('click', () => {
    const groups = o.formats().map((g) => ({
      group: g.group,
      items: g.items.map((f) => ({
        label: f.label, icon: f.icon, sub: f.sub, id: f.id,
        onSelect: async () => {
          await o.beforeExport?.();
          o.select.value = f.value;
          o.select.dispatchEvent(new Event('change', { bubbles: true }));
          o.download.click();
        },
      })),
    }));
    openMenu(exportBtn, groups, { label: 'Export', placement: 'bottom-end' });
  });

  if (o.quickBar) o.quickBar.hidden = true;
  return { bar, chip, exportBtn };
}
