// Native files for the editor inside the app (no-ops in a plain browser).
//
// - Save / Save as / Export: the editor uses the File System Access API when `showSaveFilePicker` exists. This
//   module provides it on top of the native save dialog, so Save overwrites the chosen file and Save as asks again.
//   A document opened from a file writes back to that file without a dialog (`fileHandle`); a file changed from
//   outside since then is overwritten only after asking.
// - Other exports (page ranges, OCR text, …) are browser downloads of blob URLs; they are routed through the same
//   save dialog instead of silently landing in a downloads folder.
// - Documents the app is opened with (file manager, "Open with", a second launch), the open dialog and drops from
//   other programs are handed to the editor like a dropped file, carrying their path and stamp.

import { receiveFile, withSentFile } from './blocks.js';

// Not in the Android app (Tauri there too): its files go through android-files.ts.
const tauri = globalThis.__TAURI__ && !/Android/i.test(navigator.userAgent) ? globalThis.__TAURI__ : undefined;
const invoke = tauri?.core?.invoke;
// This window's own events: a plain `listen` would also receive the events meant for other windows.
const currentWindow = tauri?.webviewWindow?.getCurrentWebviewWindow?.();
const listen = currentWindow ? (name, handler) => currentWindow.listen(name, handler) : undefined;

const PROJECT_TYPE = 'application/vnd.fernwork.pdf-project+json';
const FILE_TYPES = {
  pdf: 'application/pdf', bwpdf: PROJECT_TYPE, fwdoc: PROJECT_TYPE,
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif',
  bmp: 'image/bmp', svg: 'image/svg+xml', heic: 'image/heic', heif: 'image/heif', hif: 'image/heif',
};

const basename = (path) => path.split(/[\\/]/).pop() || path;
const extensionOf = (name) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase();
const isImage = (path) => FILE_TYPES[extensionOf(basename(path))]?.startsWith('image/') ?? false;

export const sameStamp = (a, b) => a?.modifiedMs === b?.modifiedMs && a?.size === b?.size &&
  (a?.revision === undefined || b?.revision === undefined || a.revision === b.revision);

function aborted() {
  return new DOMException('The user aborted a request.', 'AbortError');
}

async function writePath(path, parts, expected, onTarget, owner) {
  if (expected === undefined) expected = await invoke('file_stamp', { path });
  return withSentFile(invoke, new Blob(parts), async run => {
    for (;;) {
      try {
        const stamp = await run('write_file', {
          'x-bergwork-save-as': path === owner?.path ? '0' : '1',
          'x-bergwork-path': encodeURIComponent(path), 'x-bergwork-expected': JSON.stringify(expected),
        });
        if (!stamp) reportUnknownStamp(basename(path));
        return { path, stamp, bindingVersion: 1 };
      } catch (error) {
        const name = basename(path);
        if (String(error) === 'target-changed') {
          expected = await invoke('file_stamp', { path });
          if (!await confirmOverwrite(name)) throw aborted();
          continue;
        }
        const open = String(error) === 'target-open';
        if (!open && String(error) !== 'target-read-only') throw error;
        if (!await confirmSaveAs(name, !expected, open)) throw aborted(); // no stamp: a new file, only the folder is locked
        const extension = extensionOf(name);
        path = await chooseSavePath(name, extension ? [extension] : [], fileDescription(extension), path);
        if (!path) throw aborted();
        onTarget?.(path);
        expected = await invoke('file_stamp', { path });
        if (path === owner?.path && (!owner.stamp || !sameStamp(expected, owner.stamp))
          && !await confirmOverwrite(basename(path))) throw aborted();
      }
    }
  });
}

let blocked = () => false;
// Hold external open requests until the user finishes the current modal decision.
async function waitForSurface() {
  while (blocked()) await new Promise(resolve => setTimeout(resolve, 100));
}

let reportUnknownStamp = () => {};
export function setUnknownStampNotice(notice) {
  reportUnknownStamp = notice;
}

function fileDescription(extension) {
  const de = globalThis.document?.documentElement?.lang === 'de';
  if (!extension) return de ? 'Datei' : 'File';
  return extension.toUpperCase() + (de ? '-Datei' : ' file');
}

const german = () => (globalThis.document?.documentElement?.lang || navigator.language).startsWith('de');
const saveFailed = (name, reason) => (german()
  ? `„${name}“ konnte nicht gespeichert werden. ${reason}` : `“${name}” could not be saved. ${reason}`);

let noteSize = () => {};
/** Told the path, name and size of each PDF as it is opened or reloaded. */
export function setSizeNotice(notice) {
  noteSize = notice;
}

let confirmOverwrite = async () => false;
let confirmSaveAs = async () => false;

export function setReadOnlyPrompt(prompt) {
  confirmSaveAs = prompt;
}

/** The question before overwriting a file that changed from outside: `(name) => Promise<boolean>`. */
export function setOverwritePrompt(prompt) {
  confirmOverwrite = prompt;
}

/**
 * A minimal FileSystemFileHandle for a path. With a `stamp` the file is the one the document came from: it must still be
 * as it was then. `nativeFile` is what the document keeps after a save.
 */
export function fileHandle(path, stamp = null, opened = false, source = null) {
  const handle = {
    kind: 'file',
    name: basename(path),
    nativeFile: { path, stamp, ...(opened ? { bindingVersion: 1 } : {}) },
    async createWritable() {
      const parts = [];
      return {
        async write(data) {
          parts.push(data instanceof Blob ? data : new Blob([data?.data ?? data]));
        },
        async close() {
          const { path, stamp: known } = handle.nativeFile;
          const current = await invoke('file_stamp', { path });
          const unknown = !known && handle.nativeFile.bindingVersion === 1;
          if ((unknown || !sameStamp(current, known)) && !await confirmOverwrite(handle.name)) throw aborted();
          try {
            handle.nativeFile = await writePath(path, parts, current, undefined, handle.nativeFile.bindingVersion === 1 ? handle.nativeFile : source);
          } catch (error) {
            if (error?.name === 'AbortError') throw error;
            throw new Error(saveFailed(handle.name, String(error?.message ?? error)));
          }
          handle.name = basename(handle.nativeFile.path);
        },
        async abort() {
          parts.length = 0;
        },
      };
    },
  };
  return handle;
}

// The file of the document in front, where it has one. On Linux the save dialog starts next to it.
let documentPath = null;
export function setDocumentPath(path) {
  documentPath = path;
}

async function chooseSavePath(suggestedName, extensions, description, document = documentPath) {
  return invoke('choose_save_path', { title: german() ? 'Speichern unter' : 'Save as', suggestedName, extensions, description, document });
}

function installSavePicker() {
  window.showSaveFilePicker = async (options = {}) => {
    if (blocked()) throw aborted();
    const type = options.types?.[0];
    const extensions = type
      ? Object.values(type.accept || {}).flat().map((extension) => String(extension).replace(/^\./, ''))
      : [];
    const path = await chooseSavePath(options.suggestedName || 'document', extensions, type?.description || fileDescription());
    if (!path) throw aborted();
    const owner = options.nativeFile?.bindingVersion === 1 ? options.nativeFile : null;
    if (path === owner?.path) return fileHandle(path, owner.stamp, true);
    return fileHandle(path, await invoke('file_stamp', { path }), false, owner);
  };
}

// A command with a success message must await the host. A synthetic click only says that
// the dialog was requested, even if it is cancelled or the final write fails.
export async function saveDownload(blob, name, reportDownloadError) {
  if (blocked()) return false;
  const extension = extensionOf(name);
  let target = name;
  try {
    const path = await chooseSavePath(name, extension ? [extension] : [], fileDescription(extension));
    if (!path) return false;
    target = path;
    await writePath(path, [blob], undefined, next => { target = next; });
    return true;
  } catch (error) {
    if (error?.name !== 'AbortError') reportDownloadError(basename(target), String(error?.message ?? error));
    return false;
  }
}

/** Keeps the blobs behind object URLs, so a download can still be read after the page revoked its URL. */
function installDownloads(reportDownloadError) {
  const blobs = new Map();
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    const url = createObjectURL(object);
    if (object instanceof Blob) {
      blobs.set(url, object);
      setTimeout(() => blobs.delete(url), 60_000);
    }
    return url;
  };
  document.addEventListener('click', async (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[download]') : null;
    const blob = link && blobs.get(link.href);
    if (!blob) return;
    event.preventDefault();
    await saveDownload(blob, link.download || 'download', reportDownloadError);
  }, true);
}

/** Resolves once the editor has restored its workspace and listens for opened files. */
export async function editorReady() {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const shell = document.querySelector('.oo-pdf-shell');
    const restoring = document.querySelectorAll('.oo-pdf-restore-progress').length > 0;
    if (shell && !restoring) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// A WebView can wrap a File anew in DataTransfer. Keep the originals with this particular drop,
// including their order. A copy from any other source has no authority to overwrite a path.
const nativeFiles = new WeakMap();
const droppedFiles = new WeakMap();

export function nativeFileOf(file) {
  return nativeFiles.get(file) ?? null;
}

export function filesForDrop(event) {
  return droppedFiles.get(event);
}

/** Reads a file the app may read; the stamp comes first, so a change during the read shows as a change. */
export async function readFile(path) {
  const stamp = await invoke('file_stamp', { path });
  const name = basename(path);
  const extension = extensionOf(name);
  if (extension === 'pdf' && stamp) noteSize(path, name, stamp.size);
  const blocks = await receiveFile(invoke, await invoke('read_file', { path }));
  // No type for the rest: the editor knows an image by its content and answers anything else with a message.
  const file = new File(blocks, name, { type: FILE_TYPES[extension] ?? '' });
  if (extension === 'pdf') nativeFiles.set(file, { path, stamp, bindingVersion: 1 });
  return file;
}

let showOpenDocument = () => false;

/** `(path, page) => boolean`: shows a document this window has open already. */
export function setDocumentShower(shower) {
  showOpenDocument = shower;
}

// One at a time, so a request for a document this window already opens finds it open.
let openQueue = Promise.resolve();

// Documents arrive as [path, page] pairs (page 1-based, or null; `--page N` / `file.pdf#page=N`).
export function openPaths(documents) {
  if (!documents?.length) return;
  openQueue = openQueue.then(async () => {
    await editorReady();
    const entries = documents.map((entry) => (Array.isArray(entry) ? entry : [entry, null]));
    // The images of one request become one document, at the place of the first, so they travel in one event.
    const images = entries.filter(([path]) => isImage(path));
    for (const [path, page] of entries) {
      if (isImage(path) && path !== images[0][0]) continue;
      await waitForSurface();
      if (!isImage(path) && showOpenDocument(path, page)) continue;
      try {
        const detail = isImage(path)
          ? { files: await Promise.all(images.map(([image]) => readFile(image))) }
          : { file: await readFile(path), page };
        await waitForSurface();
        await new Promise((opened) => {
          document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { ...detail, opened } }));
        });
      } catch (error) {
        console.error(`[bergwork] could not open ${path}`, error);
      }
    }
  });
}

/** The editor's "Open" input gets the native dialog, which knows paths. Its other file inputs stay as they are. */
function installOpenDialog(description) {
  document.addEventListener('click', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.accept.includes('.bwpdf')) return;
    event.preventDefault();
    if (blocked()) return;
    invoke('choose_open_paths', { title: german() ? 'Öffnen' : 'Open', description: typeof description === 'function' ? description() : description }).then(openPaths, (error) => console.error('[bergwork] open dialog', error));
  }, true);
}

/**
 * Files dropped from other programs arrive with their paths from the native side, not as a DOM drop. They are
 * dispatched as that drop at the same place, so the editor treats them as it treats any drop.
 */
async function dropFiles([paths, x, y]) {
  const files = await Promise.all(paths.map(readFile));
  await waitForSurface();
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  const [clientX, clientY] = [x / devicePixelRatio, y / devicePixelRatio];
  const target = document.elementFromPoint(clientX, clientY) ?? document.body;
  const drop = new DragEvent('drop', { bubbles: true, cancelable: true, composed: true, clientX, clientY, dataTransfer: transfer });
  droppedFiles.set(drop, files);
  target.dispatchEvent(drop);
}

/** Call before the editor bundle loads (downloads must be intercepted from the first object URL on). */
export function installNativeFiles({ openDialogDescription, fileActionsBlocked, reportDownloadError }) {
  if (!invoke) return;
  if (fileActionsBlocked) blocked = fileActionsBlocked;
  installSavePicker();
  installDownloads(reportDownloadError);
  installOpenDialog(openDialogDescription);
}

/** Call after mounting: opens the launch documents and those of later launches, and takes drops. */
export async function openDocumentsFromSystem() {
  if (!invoke) return;
  // Listening first: whatever arrives after `take_launch_files` comes as an event.
  await listen?.('bergwork://open-files', (event) => openPaths(event.payload));
  await listen?.('bergwork://dropped-files', (event) => {
    dropFiles(event.payload).catch((error) => console.error('[bergwork] dropped files', error));
  });
  invoke('take_launch_files').then(openPaths, (error) => console.error('[bergwork] launch files', error));
}
