/**
 * Fernwork — Fernboard shelf: every board of Draw, Mind Map and Mermaid in one place.
 *
 * Opens from the board bar (All boards). Cards show the stored thumbnail, name, type and age. New boards start
 * blank or from a template; files open as new boards. Opening a board switches to its editor (`#draw`,
 * `#mindmap`, `#mermaid`) and loads it there through that editor's board manager.
 */

import { openDialog, openMenu, shortAgo, icon, esc, enhance } from '../../assets/kit/shell.js';
import { listAllBoards, MODES, renameBoardRecord, deleteBoardRecord, currentBoardKey, promptDialog, confirmDialog } from './canvas-store.js';

const FILTERS = [['all', 'All'], ['draw', 'Draw'], ['mindmap', 'Mind Map'], ['mermaid', 'Mermaid']];
const NEW_CARDS = [
  { mode: 'draw', title: 'Drawing', sub: 'Blank whiteboard' },
  { mode: 'mindmap', title: 'Mind map', sub: 'From a Markdown outline' },
  { mode: 'mermaid', title: 'Diagram', sub: 'Mermaid flowchart' },
];

/**
 * openBoardShelf({ mode, managers, templates, openBoard(board), createBoard(mode, { name, content }), openFile(file) })
 *   templates: { mindmap: [{ id, label, content }], mermaid: [...] }
 */
export function openBoardShelf({ mode, managers, templates, openBoard, createBoard, openFile }) {
  let filter = 'all';
  let boards = [];

  const body = document.createElement('div');
  body.className = 'fb-shelf';
  body.innerHTML = `
    <div class="fb-shelf__new" role="group" aria-label="New board">
      ${NEW_CARDS.map(card => `
        <button type="button" class="fb-newcard" data-shelf-new="${card.mode}">
          <span class="fb-newcard__icon">${icon(MODES[card.mode].icon, { size: 20 })}</span>
          <span class="fb-newcard__text"><span class="fb-newcard__title">${esc(card.title)}</span><span class="fb-newcard__sub">${esc(card.sub)}</span></span>
        </button>`).join('')}
      <button type="button" class="fb-newcard fb-newcard--more" data-shelf-templates aria-haspopup="menu" aria-expanded="false">
        <span class="fb-newcard__icon">${icon('layout-grid', { size: 20 })}</span>
        <span class="fb-newcard__text"><span class="fb-newcard__title">From template</span><span class="fb-newcard__sub">Mind maps and diagrams</span></span>
      </button>
    </div>
    <div class="fb-shelf__bar">
      <h3 class="fb-shelf__h" id="fb-shelf-boards-h">Your boards</h3>
      <div class="fw-seg fw-seg--sm fb-shelf__filter" aria-label="Show boards">
        ${FILTERS.map(([id, label]) => `<button type="button" class="fw-seg__opt" data-value="${id}" aria-checked="${id === filter}">${esc(label)}</button>`).join('')}
      </div>
      <span class="fw-spacer"></span>
      <button type="button" class="fw-btn fw-btn--sm" data-shelf-open>${icon('folder-open')}<span>Open file…</span></button>
      <input type="file" class="oo-file-input" data-shelf-file accept=".excalidraw,.json,.md,.markdown,.txt,.mmd,.mermaid" hidden>
    </div>
    <div class="fb-shelf__grid" role="list" aria-labelledby="fb-shelf-boards-h" data-shelf-grid>
      <div class="fb-shelf__loading">${'<div class="fw-skel fb-card-skel"></div>'.repeat(4)}</div>
    </div>
  `;
  const grid = body.querySelector('[data-shelf-grid]');
  const fileInput = body.querySelector('[data-shelf-file]');

  const dialog = openDialog({ title: 'Boards', body, size: 1040, className: 'fb-shelf-dialog' });

  body.querySelector('.fb-shelf__filter').addEventListener('fw-change', (event) => {
    filter = event.detail.value;
    render();
  });
  body.querySelectorAll('[data-shelf-new]').forEach((button) => {
    button.addEventListener('click', () => {
      dialog.close();
      createBoard(button.dataset.shelfNew, {});
    });
  });
  const templatesButton = body.querySelector('[data-shelf-templates]');
  templatesButton.addEventListener('click', () => {
    openMenu(templatesButton, [
      { group: 'Mind map', items: templates.mindmap.map(t => ({ label: t.label, icon: MODES.mindmap.icon, onSelect: () => { dialog.close(); createBoard('mindmap', { name: t.label, content: t.content }); } })) },
      { group: 'Mermaid', items: templates.mermaid.map(t => ({ label: t.label, icon: MODES.mermaid.icon, onSelect: () => { dialog.close(); createBoard('mermaid', { name: t.label, content: t.content }); } })) },
    ], { label: 'Templates', placement: 'bottom-end' });
  });
  body.querySelector('[data-shelf-open]').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    dialog.close();
    openFile(file);
  });

  grid.addEventListener('click', (event) => {
    const menuButton = event.target.closest('[data-card-menu]');
    if (menuButton) { openCardMenu(menuButton); return; }
    const open = event.target.closest('[data-card-open]');
    if (!open) return;
    const board = boards.find(item => item.id === open.dataset.cardOpen);
    if (!board) return;
    dialog.close();
    openBoard(board);
  });

  load();

  async function load() {
    try {
      // Make the open boards' thumbnails current before listing them.
      await Promise.all(Object.values(managers).map(manager => manager?.saveNow?.().then(() => manager.freshenThumb?.()).catch(() => {})));
      boards = await listAllBoards();
    } catch (error) {
      console.error('[canvas-shelf] list failed', error);
      grid.innerHTML = '<p class="fb-shelf__empty">Local board storage is unavailable.</p>';
      return;
    }
    render();
  }

  function isCurrent(board) {
    const manager = managers[board.mode];
    if (manager) return manager.current().id === board.id;
    try { return localStorage.getItem(currentBoardKey(board.mode)) === board.id; } catch { return false; }
  }

  function render() {
    const list = boards.filter(board => filter === 'all' || board.mode === filter);
    if (!list.length) {
      grid.innerHTML = `<p class="fb-shelf__empty">${filter === 'all' ? 'No boards yet.' : `No ${esc(MODES[filter].label)} boards yet.`}</p>`;
      return;
    }
    grid.innerHTML = list.map(board => {
      const info = MODES[board.mode];
      const current = isCurrent(board) && board.mode === mode;
      return `
        <article class="fb-card ${current ? 'is-current' : ''}" role="listitem" data-board-card="${esc(board.id)}" data-mode="${board.mode}">
          <button type="button" class="fb-card__open" data-card-open="${esc(board.id)}" aria-label="Open ${esc(board.name)} (${esc(info.label)})">
            <span class="fb-card__thumb">${board.thumb && /^data:image\/(png|jpeg);base64,/.test(board.thumb)
              ? `<img src="${board.thumb}" alt="" loading="lazy" decoding="async">`
              : `<span class="fb-card__placeholder">${icon(info.icon, { size: 28 })}</span>`}</span>
          </button>
          <div class="fb-card__meta">
            <span class="fb-card__text">
              <span class="fb-card__name">${esc(board.name)}</span>
              <span class="fb-card__sub">${icon(info.icon, { size: 14 })}<span>${esc(info.label)} · ${esc(shortAgo(board.updatedAt))}</span>${current ? '<span class="fw-badge fb-card__badge">Open</span>' : ''}</span>
            </span>
            <button type="button" class="fw-iconbtn fw-iconbtn--sm" data-card-menu="${esc(board.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More for ${esc(board.name)}">${icon('ellipsis')}</button>
          </div>
        </article>`;
    }).join('');
    enhance(grid);
  }

  function openCardMenu(button) {
    const board = boards.find(item => item.id === button.dataset.cardMenu);
    if (!board) return;
    openMenu(button, [
      { label: 'Open', icon: 'arrow-right', onSelect: () => { dialog.close(); openBoard(board); } },
      { label: 'Rename…', icon: 'pencil', onSelect: () => renameCard(board) },
      { label: 'Delete…', icon: 'trash-2', danger: true, onSelect: () => deleteCard(board) },
    ], { label: board.name, placement: 'bottom-end' });
  }

  async function renameCard(board) {
    const name = await promptDialog({ title: 'Rename board', label: 'Board name', value: board.name, confirmLabel: 'Rename' });
    if (!name?.trim()) return;
    const manager = managers[board.mode];
    if (manager) await manager.rename(board.id, name.trim());
    else await renameBoardRecord(board.id, name.trim());
    boards = boards.map(item => item.id === board.id ? { ...item, name: name.trim() } : item);
    render();
  }

  async function deleteCard(board) {
    const ok = await confirmDialog({
      title: 'Delete board',
      message: `Delete “${board.name}” and its saved versions from this browser?`,
      confirmLabel: 'Delete board',
      destructive: true,
    });
    if (!ok) return;
    const manager = managers[board.mode];
    if (manager) {
      await manager.remove(board.id, { confirmed: true });
    } else {
      await deleteBoardRecord(board.id);
      try { if (localStorage.getItem(currentBoardKey(board.mode)) === board.id) localStorage.removeItem(currentBoardKey(board.mode)); } catch {}
    }
    boards = await listAllBoards();
    render();
  }

  return dialog;
}
