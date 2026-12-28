/**
 * Fernwork — Canvas boards (Fernboard).
 *
 * Local board storage (IndexedDB `fernwork-canvas`) shared by Draw, Mind Map and Mermaid, and the per-mode board
 * manager: autosave 500 ms after a change, at most one version per minute (forced on board switch, new board,
 * restore and destructive actions), up to 20 versions per board, the current board per mode in localStorage.
 *
 * The manager renders the board bar of an editor (All boards · board name menu · version history · save state).
 * Board records may carry a small `thumb` (PNG data URL) for the board shelf.
 */

import { openMenu, openPopover, openDialog, shortAgo, icon, esc } from '../../assets/kit/shell.js';

const DB_NAME = 'fernwork-canvas';
const DB_VERSION = 1;
const BOARD_STORE = 'boards';
const VERSION_STORE = 'versions';
const MAX_VERSIONS = 20;
const VERSION_INTERVAL = 60_000;
const THUMB_INTERVAL = 4_000;

export const MODES = {
  draw: { label: 'Draw', noun: 'drawing', icon: 'pen-tool', defaultName: 'Untitled Draw' },
  mindmap: { label: 'Mind Map', noun: 'mind map', icon: 'network', defaultName: 'Untitled Mind Map' },
  mermaid: { label: 'Mermaid', noun: 'diagram', icon: 'workflow', defaultName: 'Untitled Mermaid' },
};

let databasePromise = null;

function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(BOARD_STORE)) {
        const boards = database.createObjectStore(BOARD_STORE, { keyPath: 'id' });
        boards.createIndex('mode', 'mode');
      }
      if (!database.objectStoreNames.contains(VERSION_STORE)) {
        const versions = database.createObjectStore(VERSION_STORE, { keyPath: 'id' });
        versions.createIndex('boardId', 'boardId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local board storage'));
  });
  databasePromise.catch(() => { databasePromise = null; });
  return databasePromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Local storage request failed'));
  });
}

async function transaction(storeNames, mode, run) {
  const database = await openDatabase();
  const tx = database.transaction(storeNames, mode);
  const completion = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('Local storage transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('Local storage transaction was cancelled'));
  });
  const result = await run(tx);
  await completion;
  return result;
}

async function listBoards(mode) {
  return transaction([BOARD_STORE], 'readonly', async (tx) => {
    const boards = await requestResult(tx.objectStore(BOARD_STORE).index('mode').getAll(mode));
    return boards.sort((a, b) => b.updatedAt - a.updatedAt);
  });
}

/** Every board of every mode, newest first (the board shelf). */
export async function listAllBoards() {
  return transaction([BOARD_STORE], 'readonly', async (tx) => {
    const boards = await requestResult(tx.objectStore(BOARD_STORE).getAll());
    return boards.filter((board) => MODES[board.mode]).sort((a, b) => b.updatedAt - a.updatedAt);
  });
}

export async function getBoardRecord(id) {
  return transaction([BOARD_STORE], 'readonly', tx => requestResult(tx.objectStore(BOARD_STORE).get(id)));
}

async function putBoard(board) {
  return transaction([BOARD_STORE], 'readwrite', tx => requestResult(tx.objectStore(BOARD_STORE).put(board)));
}

async function removeBoard(id) {
  return transaction([BOARD_STORE, VERSION_STORE], 'readwrite', async (tx) => {
    tx.objectStore(BOARD_STORE).delete(id);
    const versions = tx.objectStore(VERSION_STORE);
    const keys = await requestResult(versions.index('boardId').getAllKeys(id));
    keys.forEach(key => versions.delete(key));
  });
}

async function listVersions(boardId) {
  return transaction([VERSION_STORE], 'readonly', async (tx) => {
    const versions = await requestResult(tx.objectStore(VERSION_STORE).index('boardId').getAll(boardId));
    return versions.sort((a, b) => b.createdAt - a.createdAt);
  });
}

async function addVersion(board, force = false) {
  const versions = await listVersions(board.id);
  if (!force && versions[0] && Date.now() - versions[0].createdAt < VERSION_INTERVAL) return versions;
  const version = {
    id: `${board.id}:${Date.now()}:${crypto.randomUUID()}`,
    boardId: board.id,
    createdAt: Date.now(),
    content: board.content,
  };
  await transaction([VERSION_STORE], 'readwrite', tx => requestResult(tx.objectStore(VERSION_STORE).put(version)));
  const next = [version, ...versions];
  if (next.length > MAX_VERSIONS) {
    await transaction([VERSION_STORE], 'readwrite', async (tx) => {
      next.slice(MAX_VERSIONS).forEach(item => tx.objectStore(VERSION_STORE).delete(item.id));
    });
  }
  return next.slice(0, MAX_VERSIONS);
}

function createId(mode) {
  return `${mode}-${crypto.randomUUID()}`;
}

export const currentBoardKey = (mode) => `fernwork-canvas-current-${mode}`;

/** Create and store a board record (used by the shelf for boards of a mode whose editor is not open). */
export async function createBoardRecord(mode, name, content) {
  const now = Date.now();
  const board = { id: createId(mode), mode, name: name || MODES[mode].defaultName, content, createdAt: now, updatedAt: now };
  await putBoard(board);
  return board;
}

/** Rename a stored board without touching its content or its place in the list. */
export async function renameBoardRecord(id, name) {
  const board = await getBoardRecord(id);
  if (!board) return null;
  const next = { ...board, name };
  await putBoard(next);
  return next;
}

export async function deleteBoardRecord(id) {
  await removeBoard(id);
}

function formatVersion(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(timestamp));
}

/** Kit dialog prompt (stacks above other kit dialogs, unlike assets/dialog.js overlays). Resolves the text or null. */
export function promptDialog({ title, label = 'Name', value = '', confirmLabel = 'OK' }) {
  return new Promise((resolve) => {
    const body = document.createElement('form');
    body.className = 'fb-prompt';
    body.innerHTML = `<label class="fw-field"><span class="fw-field__label"></span><input class="fw-input" type="text" autocomplete="off" spellcheck="false" maxlength="120"></label>`;
    body.querySelector('.fw-field__label').textContent = label;
    const input = body.querySelector('input');
    input.value = value;
    let done = false;
    const finish = (result) => { if (!done) { done = true; resolve(result); } };
    const dialog = openDialog({
      title,
      body,
      size: 420,
      initialFocus: 'input',
      actions: [
        { label: 'Cancel', ghost: true, onClick: () => finish(null) },
        { label: confirmLabel, primary: true, onClick: () => finish(input.value) },
      ],
      onClose: () => finish(null),
    });
    input.select();
    body.addEventListener('submit', (event) => { event.preventDefault(); finish(input.value); dialog.close(); });
  });
}

/** Kit dialog confirm. Resolves true/false. */
export function confirmDialog({ title, message, confirmLabel = 'OK', destructive = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => { if (!done) { done = true; resolve(result); } };
    const body = document.createElement('p');
    body.className = 'fb-confirm';
    body.textContent = message;
    openDialog({
      title,
      body,
      size: 420,
      actions: [
        { label: 'Cancel', ghost: true, onClick: () => finish(false) },
        { label: confirmLabel, primary: !destructive, danger: destructive, onClick: () => finish(true) },
      ],
      onClose: () => finish(false),
    });
  });
}

/**
 * createBoardManager({ mode, host, defaultName, defaultContent, getContent, applyContent, getThumbnail, toast,
 *                      onNameChange, onOpenShelf }) → manager
 * `host` receives the board bar. All persistence and version logic is today's board manager.
 */
export async function createBoardManager({
  mode,
  host,
  defaultName,
  defaultContent,
  getContent,
  applyContent,
  getThumbnail = null,
  toast,
  onNameChange = () => {},
  onOpenShelf = null,
}) {
  const bar = document.createElement('div');
  bar.className = 'fb-boardbar';
  bar.dataset.boardBar = mode;
  bar.innerHTML = `
    <button type="button" class="fw-iconbtn fb-boardbar__shelf" data-board-shelf aria-label="All boards" data-tip="All boards">${icon('layout-grid')}</button>
    <button type="button" class="fb-boardname" data-board-menu aria-haspopup="menu" aria-expanded="false" aria-label="Board menu">
      <span class="fb-boardname__text" data-board-name></span>${icon('chevron-down', { size: 14 })}
    </button>
    <button type="button" class="fw-iconbtn fb-boardbar__history" data-board-history aria-haspopup="dialog" aria-expanded="false" aria-label="Version history" data-tip="Version history">${icon('history')}</button>
    <span class="fb-save" data-board-status role="status" aria-live="polite">Loading boards…</span>
  `;
  host.prepend(bar);

  const nameEl = bar.querySelector('[data-board-name]');
  const menuButton = bar.querySelector('[data-board-menu]');
  const historyButton = bar.querySelector('[data-board-history]');
  const status = bar.querySelector('[data-board-status]');
  const currentKey = currentBoardKey(mode);
  let boards = await listBoards(mode);
  let board = boards.find(item => item.id === localStorage.getItem(currentKey)) || boards[0];
  let applying = true;
  let dirty = false;
  let saveTimer = null;
  let thumbTimer = null;
  let thumbAt = 0;
  let thumbPending = null;
  let versionCount = 0;
  // A default board the manager created itself and nobody has touched yet (the shelf reuses it).
  let pristine = false;
  let missedUserEdit = false;

  if (!board) {
    board = await createBoardRecord(mode, defaultName, defaultContent());
    boards = [board];
    pristine = true;
  }

  const setStatus = (text, state = 'saved') => {
    status.textContent = text;
    status.dataset.state = state;
  };

  // Resolves when the board being applied has settled (see saveNow).
  let applyDone = Promise.resolve();
  async function applyBoard(nextBoard) {
    let settled;
    applyDone = new Promise((resolve) => { settled = resolve; });
    try { await applyBoardNow(nextBoard); } finally { settled(); }
  }
  async function applyBoardNow(nextBoard) {
    applying = true;
    clearTimeout(thumbTimer);
    board = nextBoard;
    localStorage.setItem(currentKey, board.id);
    renderName();
    await applyContent(structuredClone(board.content));
    onNameChange(board.name);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    applying = false;
    dirty = false;
    thumbAt = 0;
    setStatus('Saved');
    if (!board.thumb && getThumbnail) scheduleThumb(1200);
    // A user edit that arrived while the board was being applied must still be saved ("Saved" never lies).
    if (missedUserEdit) { missedUserEdit = false; schedule({ user: true }); }
  }

  function renderName() {
    nameEl.textContent = board.name;
    menuButton.title = board.name;
  }

  async function renderVersions() {
    versionCount = (await listVersions(board.id)).length;
    historyButton.dataset.count = String(versionCount);
  }

  async function saveNow(forceVersion = false) {
    clearTimeout(saveTimer);
    // Typing right after a board switch lands while the board is still being applied (the edit is deferred to the
    // end of applyBoard). Switching again at once used to skip the save and lose that text: wait for it instead.
    if (applying) await applyDone;
    if (!dirty || applying) return;
    setStatus('Saving…', 'saving');
    board = {
      ...board,
      content: structuredClone(getContent()),
      updatedAt: Date.now(),
    };
    await putBoard(board);
    await addVersion(board, forceVersion);
    boards = boards.map(item => item.id === board.id ? board : item)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    dirty = false;
    setStatus('Saved');
    await renderVersions();
    scheduleThumb();
  }

  /** Store the current content as a restorable version now, e.g. before a destructive action. */
  async function snapshot() {
    if (applying) return;
    pristine = false;
    dirty = true;
    await saveNow(true);
  }

  /** Mark the board changed; autosave in 500 ms. `{ user: true }` = typed by the user (never dropped). */
  function schedule({ user = false } = {}) {
    if (applying) { if (user) missedUserEdit = true; return; }
    pristine = false;
    dirty = true;
    setStatus('Unsaved changes', 'dirty');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow().catch(handleError), 500);
  }

  function handleError(error) {
    console.error(`[canvas-${mode}] autosave failed`, error);
    setStatus('Save failed', 'error');
    toast(error.message || 'Could not save board', 'error');
  }

  // Thumbnails for the shelf: at most one every few seconds, in idle time, never blocking a save.
  function scheduleThumb(delay) {
    if (!getThumbnail) return;
    clearTimeout(thumbTimer);
    // Only once the user has paused for 2 s (every save restarts the wait), never mid-stroke.
    const wait = delay ?? Math.max(2000, THUMB_INTERVAL - (Date.now() - thumbAt));
    thumbTimer = setTimeout(() => {
      const run = () => refreshThumb().catch((error) => console.warn(`[canvas-${mode}] thumbnail failed`, error));
      if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 2000 }); else run();
    }, wait);
  }

  async function refreshThumb() {
    if (!getThumbnail || applying) return;
    if (thumbPending) return thumbPending;
    const id = board.id;
    thumbPending = (async () => {
      thumbAt = Date.now();
      const thumb = await getThumbnail();
      // undefined = could not draw one right now (e.g. hidden preview): keep the stored thumbnail.
      if (thumb === undefined || board.id !== id || applying) return;
      if ((thumb || null) === (board.thumb || null)) return;
      board = { ...board, thumb: thumb || null };
      boards = boards.map(item => item.id === board.id ? board : item);
      await putBoard(board);
    })();
    try { await thumbPending; } finally { thumbPending = null; }
  }

  /** Before leaving a board (switch, shelf), make sure its thumbnail shows its latest content. */
  async function freshenThumb() {
    if (!getThumbnail) return;
    if (thumbAt && thumbAt >= (board.updatedAt || 0) && board.thumb !== undefined) return;
    clearTimeout(thumbTimer);
    try { await refreshThumb(); } catch (error) { console.warn(`[canvas-${mode}] thumbnail failed`, error); }
  }

  async function open(id) {
    if (id === board.id) return;
    pristine = false;
    await saveNow(true);
    await freshenThumb();
    const next = boards.find(item => item.id === id) || await getBoardRecord(id);
    if (!next || next.mode !== mode) return;
    if (!boards.some(item => item.id === next.id)) boards = [next, ...boards];
    await applyBoard(next);
    await renderVersions();
  }

  async function createBoard(name, content = defaultContent(), { reusePristine = false } = {}) {
    if (reusePristine && pristine) {
      // Fill the untouched default board instead of leaving an empty one behind.
      pristine = false;
      clearTimeout(saveTimer);
      board = { ...board, name: name || board.name, content: structuredClone(content), updatedAt: Date.now() };
      await putBoard(board);
      boards = boards.map(item => item.id === board.id ? board : item);
      await applyBoard(board);
      await renderVersions();
      return board;
    }
    pristine = false;
    await saveNow(true);
    await freshenThumb();
    const next = await createBoardRecord(mode, name, content);
    boards = [next, ...boards];
    await applyBoard(next);
    await renderVersions();
    return next;
  }

  async function newBoard() {
    const name = await promptDialog({ title: 'New board', label: 'Name this board', value: defaultName, confirmLabel: 'Create board' });
    if (!name?.trim()) return;
    try { await createBoard(name.trim()); } catch (error) { handleError(error); }
  }

  async function rename(id = board.id, nextName) {
    const target = id === board.id ? board : (boards.find(item => item.id === id) || await getBoardRecord(id));
    if (!target) return;
    const name = nextName ?? await promptDialog({ title: 'Rename board', label: 'Board name', value: target.name, confirmLabel: 'Rename' });
    if (!name?.trim()) return;
    try {
      if (target.id === board.id) {
        board = { ...board, name: name.trim() };
        await putBoard(board);
        boards = boards.map(item => item.id === board.id ? board : item);
        renderName();
        onNameChange(board.name);
        setStatus('Saved');
      } else {
        const renamed = await renameBoardRecord(target.id, name.trim());
        boards = boards.map(item => item.id === target.id ? renamed : item);
      }
    } catch (error) {
      handleError(error);
    }
  }

  async function remove(id = board.id, { confirmed = false } = {}) {
    const target = id === board.id ? board : (boards.find(item => item.id === id) || await getBoardRecord(id));
    if (!target) return false;
    const accepted = confirmed || await confirmDialog({
      title: 'Delete board',
      message: `Delete “${target.name}” and its saved versions from this browser?`,
      confirmLabel: 'Delete board',
      destructive: true,
    });
    if (!accepted) return false;
    try {
      if (target.id === board.id) clearTimeout(saveTimer);
      await removeBoard(target.id);
      boards = boards.filter(item => item.id !== target.id);
      if (target.id === board.id) {
        dirty = false;
        if (!boards.length) { boards = [await createBoardRecord(mode, defaultName, defaultContent())]; pristine = true; }
        await applyBoard(boards[0]);
        await renderVersions();
      }
      return true;
    } catch (error) {
      handleError(error);
      return false;
    }
  }

  async function restoreVersion(versionId) {
    const versions = await listVersions(board.id);
    const version = versions.find(item => item.id === versionId);
    if (!version) return;
    try {
      const before = await addVersion({ ...board, content: getContent() }, true);
      const undoVersion = before[0];
      const restoredId = board.id;
      await applyContent(structuredClone(version.content));
      applying = false;
      dirty = true;
      await saveNow(true);
      toast('Board version restored', 'success', 6000, undoVersion ? {
        action: {
          label: 'Undo',
          onClick: async () => {
            try {
              // Undo belongs to the board it was made on: bring that board back first.
              if (board.id !== restoredId) await open(restoredId);
              if (board.id !== restoredId) return;
              await applyContent(structuredClone(undoVersion.content));
              dirty = true;
              await saveNow(true);
            } catch (error) { handleError(error); }
          },
        },
      } : {});
    } catch (error) {
      handleError(error);
    }
  }

  async function openBoardMenu() {
    if (!isMenuOpen()) {
      try {
        const stored = await listBoards(mode);
        boards = stored.map(item => item.id === board.id ? board : item);
        if (!boards.some(item => item.id === board.id)) boards.unshift(board);
      } catch { /* keep the cached list */ }
    }
    const items = boards.slice(0, 12).map(item => ({
      label: item.name,
      checked: item.id === board.id,
      hint: item.id === board.id ? '' : shortAgo(item.updatedAt),
      onSelect: () => open(item.id).catch(handleError),
    }));
    const groups = [
      { group: `${MODES[mode].label} boards`, items },
      { items: [
        ...(boards.length > 12 || onOpenShelf ? [{ label: 'All boards…', icon: 'layout-grid', id: `${mode}-board-all`, onSelect: () => onOpenShelf?.() }] : []),
        { label: 'New board…', icon: 'plus', id: `${mode}-board-new`, onSelect: newBoard },
      ] },
      { items: [
        { label: 'Rename…', icon: 'pencil', id: `${mode}-board-rename`, onSelect: () => rename() },
        { label: 'Version history…', icon: 'history', id: `${mode}-board-versions`, onSelect: () => openHistory(historyButton) },
        { label: 'Delete board…', icon: 'trash-2', danger: true, id: `${mode}-board-delete`, onSelect: () => remove() },
      ] },
    ];
    openMenu(menuButton, groups, { label: 'Board', placement: 'bottom-start' });
  }

  async function openHistory(anchor = historyButton) {
    const versions = await listVersions(board.id);
    const panel = document.createElement('div');
    panel.className = 'fb-versions';
    panel.innerHTML = `
      <div class="fb-versions__head"><span>Version history</span><span class="fw-faint">${versions.length} of ${MAX_VERSIONS}</span></div>
      ${versions.length ? `<ul class="fb-versions__list" data-board-version-list>${versions.map((version, index) => `
        <li class="fb-versions__row" data-board-version="${esc(version.id)}">
          <span class="fb-versions__time"><span>${esc(formatVersion(version.createdAt))}</span><span class="fw-faint">${index === 0 ? 'Latest' : esc(shortAgo(version.createdAt))}</span></span>
          <button type="button" class="fw-btn fw-btn--sm" data-board-restore="${esc(version.id)}">Restore</button>
        </li>`).join('')}</ul>` : '<p class="fb-versions__empty">No versions yet.</p>'}
    `;
    const popover = openPopover(anchor, panel, { placement: 'bottom-start', width: 320, label: 'Version history', className: 'fb-versions-pop' });
    if (popover.closed) return;
    panel.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-board-restore]');
      if (!button) return;
      popover.close(true);
      await restoreVersion(button.dataset.boardRestore);
    });
  }

  function isMenuOpen() { return menuButton.getAttribute('aria-expanded') === 'true'; }

  menuButton.addEventListener('click', openBoardMenu);
  historyButton.addEventListener('click', () => openHistory(historyButton));
  bar.querySelector('[data-board-shelf]').addEventListener('click', () => onOpenShelf?.());

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow().catch(handleError);
  });
  window.addEventListener('pagehide', () => saveNow().catch(handleError));

  renderName();
  await applyBoard(board);
  await renderVersions();
  return {
    mode,
    schedule,
    saveNow,
    snapshot,
    open,
    createBoard,
    newBoard,
    rename,
    remove,
    openHistory,
    freshenThumb,
    current: () => board,
    boards: () => boards,
    versionCount: () => versionCount,
  };
}
