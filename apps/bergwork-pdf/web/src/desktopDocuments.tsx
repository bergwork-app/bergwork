/**
 * The desktop app's document windows, from the host page's side: the `desktop` capability the editor is mounted with
 * (see docs/PDF-HOST-CONTRACT.md), the question before a window with unsaved changes closes, documents that change on
 * disk, and the keys a desktop app has that a page does not. Windows and routing live in src-tauri/src/windows.rs; each
 * window's documents in its workspace record (editor: pdf-editor/persistence/desktop-windows.js).
 */
import { locale, onLanguageChange } from './language';
import { clipboardImage } from '../../../../packages/host-tauri/src/clipboardImage';
import { desktopTauri } from './platform';
import { useSyncExternalStore } from 'react';
import { Button, Dialog } from '@bergwork/ui';
import { windowCall } from './desktopWindow';
// @ts-expect-error plain ES module without types
import { withSentFile } from './blocks.js';
// @ts-expect-error plain ES module without types
import { inGigabytes, openMemoryNotice, roomToSave } from './memory.js';
// @ts-expect-error plain ES module without types
import { editorReady, fileHandle, filesForDrop, nativeFileOf, openPaths, readFile, sameStamp, setDocumentPath, setDocumentShower, setOverwritePrompt, setReadOnlyPrompt, setSizeNotice, setUnknownStampNotice } from './native-files.js';

interface FileStamp { readonly modifiedMs: number; readonly size: number; readonly revision?: string }
interface NativeFile { readonly path: string; readonly stamp: FileStamp | null }
interface OpenDocument { readonly id: string; readonly name: string; readonly nativeFile: NativeFile | null; readonly unsaved: boolean; readonly saving: boolean; workUnchanged(): boolean }

/** What the editor offers the host. */
export interface EditorDocuments {
  documents(): readonly OpenDocument[];
  detach(id: string): Promise<void>;
  prepareClose(): Promise<void>;
  setWorkspaceClosing(closing: boolean): void;
  saveUnsaved(signal: AbortSignal): Promise<'saved' | 'changed' | 'cancelled'>;
  closeWindow(options: {
    readonly keepSession: boolean;
    readonly discard: readonly OpenDocument[];
    saveRecovery(write: (signal: AbortSignal) => Promise<void>): Promise<boolean>;
  }): Promise<boolean>;
  reload(id: string, file: File, options: {
    expected: OpenDocument; discard: boolean; stillCurrent(): Promise<boolean>;
  }): Promise<'reloaded' | 'changed' | 'stale'>;
  show(id: string, page: number | null): void;
  closeActive(): boolean;
  cycle(delta: number): void;
  toggleFullscreen(): void;
}

const tauri = desktopTauri;
const invoke: (<T>(command: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<T>) | undefined = tauri?.core?.invoke;
const appWindow = tauri?.webviewWindow?.getCurrentWebviewWindow?.();
const label: string = appWindow?.label ?? 'main';

const WATCH_INTERVAL_MS = 3000;
const SETTLE_RECHECK_MS = 700;
const NOTICE_MS = 5000;
const LONG_NOTICE_MS = 12_000;

const STRINGS = {
  de: {
    openDialog: 'PDFs, Bilder und Projekte',
    closeTitle: 'Änderungen speichern?',
    saving: 'Speichern läuft noch', keepWorking: 'Weiterarbeiten', wait: 'Weiter warten',
    waiting: 'Du kannst weiterarbeiten. Das Speichern läuft im Hintergrund weiter.',
    recoveryFailed: 'Entwürfe konnten nicht gesichert werden', skip: 'Trotzdem schließen',
    recoveryWarning: 'Wenn du jetzt schließt, können beim nächsten Start ältere oder verworfene Entwürfe wieder auftauchen.',
    closeFailed: 'Schließen fehlgeschlagen. Prüfe deine Änderungen und speichere erneut.',
    closeOne: (name: string) => `„${name}“ hat ungespeicherte Änderungen.`,
    closeMany: (count: number) => `${count} Dokumente haben ungespeicherte Änderungen.`,
    cancel: 'Abbrechen', discard: 'Nicht speichern', save: 'Speichern',
    conflictTitle: 'Datei wurde außerhalb geändert',
    conflictBody: (name: string) => `„${name}“ wurde seit dem Öffnen von einem anderen Programm geändert. Überschreiben ersetzt diese Fassung.`,
    overwrite: 'Überschreiben',
    downloadFailed: (name: string) => `„${name}“ konnte nicht gespeichert werden.`,
    unknownStamp: (name: string) => `„${name}“ wurde geschrieben. Der Dateistand ließ sich nicht prüfen. Vor dem nächsten Überschreiben fragt die App nach.`,
    alreadyOpen: 'Datei bereits geöffnet', openBody: 'Diese Datei ist gerade geöffnet. Wähle einen anderen Namen.',
    readOnly: 'Datei kann hier nicht ersetzt werden', saveAs: 'Speichern unter…',
    readOnlyBody: (name: string) => `„${name}“ kann hier nicht ersetzt werden. Speichere eine Kopie.`,
    folderLocked: 'In diesem Ordner kann nicht gespeichert werden',
    folderLockedBody: (name: string) => `„${name}“ wurde noch nicht gespeichert. Wähle einen anderen Ordner.`,
    memoryTitle: 'Wenig Arbeitsspeicher frei', memoryAgain: 'Noch einmal prüfen', memoryAnyway: 'Trotzdem speichern',
    memoryBody: (name: string, needed: string, free: string) =>
      `Zum Speichern von „${name}“ brauchst du voraussichtlich ${needed} GB Arbeitsspeicher. Frei sind ${free} GB. Schließe andere Programme und prüfe noch einmal.`,
    memoryOpen: (name: string, needed: string, free: string) =>
      `Zum Bearbeiten und Speichern von „${name}“ brauchst du voraussichtlich ${needed} GB Arbeitsspeicher. Frei sind ${free} GB. Schließe andere Programme.`,
    changed: (name: string) => `„${name}“ wurde außerhalb geändert.`,
    missing: (name: string) => `„${name}“ ist am Speicherort nicht mehr vorhanden.`,
    reloaded: (name: string) => `„${name}“ wurde neu geladen.`,
    reloadFailed: (name: string) => `„${name}“ konnte nicht neu geladen werden.`,
    reload: 'Neu laden', keep: 'Behalten',
    discardTitle: 'Änderungen verwerfen?',
    discardBody: (name: string) => `Neu laden ersetzt „${name}“ durch die Fassung auf der Platte. Deine ungespeicherten Änderungen gehen verloren.`,
  },
  en: {
    openDialog: 'PDFs, images and projects',
    closeTitle: 'Save changes?',
    saving: 'Still saving', keepWorking: 'Keep working', wait: 'Keep waiting',
    waiting: 'You can keep working while the file saves in the background.',
    recoveryFailed: 'Could not save drafts', skip: 'Close anyway',
    recoveryWarning: 'If you close now, older or discarded drafts may reappear the next time you open the app.',
    closeFailed: 'Could not close the window. Check your changes and save again.',
    closeOne: (name: string) => `“${name}” has unsaved changes.`,
    closeMany: (count: number) => `${count} documents have unsaved changes.`,
    cancel: 'Cancel', discard: 'Don’t save', save: 'Save',
    conflictTitle: 'File changed outside the app',
    conflictBody: (name: string) => `“${name}” was changed by another program since it was opened. Overwriting replaces that version.`,
    overwrite: 'Overwrite',
    downloadFailed: (name: string) => `Could not save “${name}”.`,
    unknownStamp: (name: string) => `“${name}” was written, but its version could not be checked. The app will ask before overwriting it again.`,
    alreadyOpen: 'File already open', openBody: 'This file is open. Choose a different name.',
    readOnly: 'Cannot replace this file', saveAs: 'Save as…',
    readOnlyBody: (name: string) => `“${name}” cannot be replaced here. Save a copy instead.`,
    folderLocked: 'Cannot save in this folder',
    folderLockedBody: (name: string) => `“${name}” is not saved yet. Choose another folder.`,
    memoryTitle: 'Little free memory', memoryAgain: 'Check again', memoryAnyway: 'Save anyway',
    memoryBody: (name: string, needed: string, free: string) =>
      `Saving “${name}” may need ${needed} GB of memory. You have ${free} GB available. Close other programs and check again.`,
    memoryOpen: (name: string, needed: string, free: string) =>
      `Editing and saving “${name}” may need ${needed} GB of memory. You have ${free} GB available. Close other apps to free up memory.`,
    changed: (name: string) => `“${name}” changed outside the app.`,
    missing: (name: string) => `“${name}” is no longer where it was.`,
    reloaded: (name: string) => `“${name}” was reloaded.`,
    reloadFailed: (name: string) => `“${name}” could not be reloaded.`,
    reload: 'Reload', keep: 'Keep',
    discardTitle: 'Discard changes?',
    discardBody: (name: string) => `Reloading replaces “${name}” with the version on disk. Your unsaved changes will be lost.`,
  },
};
let strings = STRINGS[locale];
onLanguageChange(() => { strings = STRINGS[locale]; });
const availableMemory = () => invoke!<number | null>('available_memory_bytes');

export const openDialogDescription = () => strings.openDialog;

let editor: EditorDocuments | null = null;

// What the overlays show; changed through `update`.
interface Notice { readonly key: string; readonly error?: boolean; readonly text: string; readonly reload?: () => void; readonly keep?: () => void }
interface Question {
  readonly progress: boolean;
  readonly title: string;
  readonly body: string;
  readonly choices: readonly { readonly id: string; readonly label: string; readonly primary?: boolean }[];
  readonly answer: (id: string) => void;
}
let overlays: { readonly notices: readonly Notice[]; readonly question: Question | null } = { notices: [], question: null };
// Only the app surface becomes inert. Dialogs are portals in document.body.
let sealing = false;
const fileActionsBlocked = () => sealing || Boolean(overlays.question);
function syncSurface() {
  const surface = document.querySelector<HTMLElement>('.bw-window');
  if (surface) surface.inert = fileActionsBlocked();
}
const subscribers = new Set<() => void>();
const update = (change: Partial<typeof overlays>) => {
  overlays = { ...overlays, ...change };
  syncSurface();
  for (const subscriber of subscribers) subscriber();
};
const ask = (title: string, body: string, choices: Question['choices'], progress = false) => new Promise<string>((resolve) => {
  // A slow export can still need permission. Yield the progress prompt to that decision.
  if (!progress && !sealing && overlays.question?.progress) overlays.question.answer('wait');
  // A second question must never orphan the promise of a write waiting for the first one.
  if (overlays.question || (sealing && !progress)) { resolve('cancel'); return; }
  const question: Question = { title, body, choices, progress, answer: id => {
    if (overlays.question !== question) return;
    update({ question: null });
    resolve(id);
  } };
  update({ question });
});

const showNotice = (notice: Notice) => update({ notices: [...overlays.notices.filter((item) => item.key !== notice.key), notice] });
const dropNotice = (key: string) => {
  if (overlays.notices.some((item) => item.key === key)) update({ notices: overlays.notices.filter((item) => item.key !== key) });
};

export function reportDownloadError(name: string, reason: string): void {
  showNotice({ key: `download:${name}`, error: true, text: `${strings.downloadFailed(name)} ${reason}` });
}

interface Shortage { readonly needed: number; readonly free: number }

/** Asks before a save the computer may have no room for; `false`: not now. */
async function confirmRoomToSave(name: string, bytes: number): Promise<boolean> {
  return roomToSave(bytes, availableMemory, (shortage: Shortage) => {
    const { needed, free } = inGigabytes(shortage, locale);
    return ask(strings.memoryTitle, strings.memoryBody(name, needed, free), [
      { id: 'cancel', label: strings.cancel }, { id: 'anyway', label: strings.memoryAnyway }, { id: 'again', label: strings.memoryAgain, primary: true },
    ]);
  });
}

function noteLargeFile(name: string, shortage: Shortage): void {
  const { needed, free } = inGigabytes(shortage, locale), key = `memory:${name}`;
  showNotice({ key, text: strings.memoryOpen(name, needed, free) });
  setTimeout(() => dropNotice(key), LONG_NOTICE_MS);
}

let reportedPaths = '';

/** The capability handed to the editor; undefined in a browser. */
export const desktop = invoke ? {
  workspaceId: label === 'main' ? 'default' : label,
  connect(documents: EditorDocuments) {
    editor = documents;
    return () => { editor = null; };
  },
  detach: (id: string) => editor?.detach(id),
  newWindowId: () => `doc-${crypto.randomUUID()}`,
  openWindow: (windowLabel: string) => invoke('open_window', { label: windowLabel }),
  newWindow: () => invoke('open_window', { label: `doc-${crypto.randomUUID()}` }),
  documentsChanged(paths: readonly string[]) {
    const key = JSON.stringify(paths);
    if (key === reportedPaths) return;
    reportedPaths = key;
    invoke('window_documents', { paths }).catch((error) => console.warn('[bergwork] window documents', error));
  },
  documentShown: (path: string | null) => setDocumentPath(path),
  recentFiles: async () => (await invoke<string[]>('recent_files')).map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path })),
  openRecent: (path: string) => invoke('open_recent', { path }),
  saveHandle: (nativeFile?: NativeFile | null) => (nativeFile ? fileHandle(nativeFile.path, nativeFile.stamp, true) : null),
  nativeFileOf, filesForDrop, fileActionsBlocked, confirmRoomToSave,
  readClipboardImage: /Linux|Windows/u.test(navigator.userAgent) ? () => clipboardImage(invoke) : undefined,
  // The web view of the Linux app cannot print (src-tauri/src/print.rs): it takes the pages as images, one after the other.
  ...(/Linux/u.test(navigator.userAgent) && !/Android/u.test(navigator.userAgent) ? { printer: {
    sheet: (picture: Uint8Array, index: number, width: number, height: number) =>
      withSentFile(invoke, new Blob([picture as BlobPart]), (run: (command: string, headers: Record<string, string>) => Promise<unknown>) =>
        run('print_sheet', { 'x-bergwork-sheet': `${index} ${width} ${height}` })),
    print: (title: string) => invoke<boolean>('print_sheets', { title }),
    discard: () => invoke('print_discard'),
  } } : {}),
} : undefined;

/** The Mac app: the print dialog of the system with the finished PDF (src-tauri/src/print_mac.rs); a web view prints no PDF. */
export const macPrint = {
  async send(name: string, pdf: Uint8Array): Promise<void> {
    await withSentFile(invoke, new Blob([pdf as BlobPart]), (run: (command: string, headers: Record<string, string>) => Promise<unknown>) =>
      run('print_pdf', { 'x-bergwork-title': encodeURIComponent(name) }));
  },
};

/** The windows of the last run other than this one's own: reopened once this window's documents are in. */
export async function reopenWindows(labels: readonly string[]): Promise<void> {
  if (!invoke || !labels.length) return;
  await editorReady();
  for (const windowLabel of labels) await invoke('open_window', { label: windowLabel });
}

/** After a restart a workspace-less start must not look for orphans again; only the first page of a run does. */
export async function shouldClaimOrphans(): Promise<boolean> {
  return Boolean(invoke && label === 'main' && await invoke<boolean>('take_restore_scan'));
}

let closing = false;

const keepWorking = Symbol('keep working');
const skipRecovery = Symbol('skip recovery');

function recoveryQuestion(slow: boolean) {
  return ask(slow ? strings.saving : strings.recoveryFailed, strings.recoveryWarning, [
    { id: 'cancel', label: strings.keepWorking, primary: true },
    ...(slow ? [{ id: 'wait', label: strings.wait }] : []),
    { id: 'skip', label: strings.skip },
  ], true);
}

// One reminder for any slow step. Dismissing a close never aborts a file export.
// The same operation remains in flight while the user decides or keeps waiting.
async function waitForClose<T>(work: Promise<T>, recovery = false): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  const decision = new Promise<never>((_, reject) => {
    const remind = async () => {
      if (!active) return;
      if (!overlays.question) {
        const choice = await (recovery ? recoveryQuestion(true) : ask(strings.saving, strings.waiting, [
          { id: 'cancel', label: strings.keepWorking, primary: true }, { id: 'wait', label: strings.wait },
        ], true));
        if (!active) return;
        if (recovery && choice === 'skip') { reject(skipRecovery); return; }
        if (choice !== 'wait') { reject(keepWorking); return; }
      }
      timer = setTimeout(remind, 5_000);
    };
    timer = setTimeout(remind, 5_000);
  });
  try {
    return await Promise.race([work, decision]);
  } finally {
    active = false;
    clearTimeout(timer);
    if (overlays.question?.progress) overlays.question.answer('wait');
  }
}

/** A close request (title bar, Alt+F4, window manager): asks when something is unsaved, then ends the window. */
async function onCloseRequested(serial: number): Promise<void> {
  if (!invoke) return;
  if (closing) {
    document.querySelector<HTMLElement>('.bw-dialog button')?.focus({ preventScroll: true });
    return;
  }
  closing = true;
  const owner = editor;
  const request = new AbortController();
  const seal = (value: boolean) => {
    if (sealing === value) return;
    sealing = value;
    owner?.setWorkspaceClosing(value);
    syncSurface();
  };
  let confirmed = false;
  let skipped = false;
  // This is reached only after saving the files or confirming the exact changes to discard.
  const saveRecovery = async (write: (signal: AbortSignal) => Promise<void>) => {
    const controller = new AbortController();
    try {
      await waitForClose(write(controller.signal), true);
      return true;
    } catch (error) {
      controller.abort();
      if (error === keepWorking) throw error;
      if (error !== skipRecovery && await recoveryQuestion(false) !== 'skip') throw keepWorking;
      skipped = true;
      return false;
    }
  };
  const answer = () => invoke<boolean | null>('window_close_answered', { serial });
  try {
    if (await answer() === null) return;
    if (overlays.question) {
      document.querySelector<HTMLElement>('.bw-dialog button')?.focus({ preventScroll: true });
      return;
    }
    if (!owner) throw new Error('Editor unavailable');
    for (;;) {
      await waitForClose(owner.prepareClose());
      if (owner !== editor || overlays.question) return;
      const unsaved = owner.documents().filter(doc => doc.unsaved);
      let discard: readonly OpenDocument[] = [];
      if (unsaved.length) {
        const body = unsaved.length === 1 ? strings.closeOne(unsaved[0].name) : strings.closeMany(unsaved.length);
        const choice = await ask(strings.closeTitle, body, [
          { id: 'cancel', label: strings.cancel }, { id: 'discard', label: strings.discard }, { id: 'save', label: strings.save, primary: true },
        ]);
        if (choice === 'cancel') return;
        if (choice === 'save') {
          const result = await waitForClose(owner.saveUnsaved(request.signal));
          if (result === 'cancelled') return;
          if (result === 'changed') continue;
        } else discard = unsaved;
      }
      if (owner !== editor || overlays.question) return;
      // A file action might have started while waiting for the decision. Let it finish,
      // including its own prompts, before blocking input for the last workspace write.
      await waitForClose(owner.prepareClose());
      if (owner !== editor || overlays.question) return;
      // Another window may have cancelled the quit while this one was asking.
      const keepSession = await waitForClose(answer());
      if (keepSession === null || owner !== editor || overlays.question) return;
      seal(true);
      skipped = false;
      if (await owner.closeWindow({ keepSession, discard, saveRecovery })) break;
      seal(false);
    }
    confirmed = await invoke<boolean>('window_close_confirmed', { serial, skipRecovery: skipped });
  } catch (error) {
    if (error === keepWorking) return;
    console.error('[bergwork] closing the window', error);
    showNotice({ key: 'close', text: strings.closeFailed, keep: () => dropNotice('close') });
  } finally {
    if (!confirmed) {
      request.abort();
      seal(false);
      closing = false;
      await invoke('window_close_cancelled', { serial }).catch(error => console.warn('[bergwork] cancelling close', error));
    }
  }
}

// Files on disk. Polling, not a file system watcher: it also works on network drives, and a stat per open document
// every few seconds costs nothing. Editors and exporters replace files in several steps, so a change counts once two
// checks in a row see the same stamp.
const candidates = new Map<string, FileStamp>();
const dismissed = new Map<string, FileStamp>();
const gone = new Set<string>();
let recheck = 0;

const reloading = new Set<string>();

function currentDocument(doc: OpenDocument) {
  return editor?.documents().find(item => item.id === doc.id && item.nativeFile === doc.nativeFile);
}

function offerReload(doc: OpenDocument, now: FileStamp): void {
  const path = doc.nativeFile!.path;
  showNotice({
    key: path,
    text: strings.changed(doc.name),
    reload: async () => {
      const expected = currentDocument(doc);
      if (!expected || closing || reloading.has(doc.id)) return;
      const choice = await ask(strings.discardTitle, strings.discardBody(doc.name), [
        { id: 'cancel', label: strings.cancel }, { id: 'reload', label: strings.reload, primary: true },
      ]);
      if (choice === 'reload') await reloadDocument(expected, now, true);
    },
    keep: () => { dismissed.set(path, now); dropNotice(path); },
  });
}

async function reloadDocument(doc: OpenDocument, now: FileStamp, discard = false): Promise<void> {
  const path = doc.nativeFile!.path;
  const owner = editor;
  if (!owner || !invoke || closing || reloading.has(doc.id) || !currentDocument(doc)) return;
  reloading.add(doc.id);
  try {
    const file = await readFile(path);
    // Compare the settled stamp both before reading and after parsing. A newer write needs two fresh samples.
    if (!sameStamp(nativeFileOf(file)?.stamp, now) || owner !== editor || !currentDocument(doc)) return;
    const result = await owner.reload(doc.id, file, {
      expected: doc, discard,
      stillCurrent: async () => sameStamp(await invoke('file_stamp', { path }), now) && owner === editor && !closing,
    });
    if (result === 'changed') { offerReload(doc, now); return; }
    if (result !== 'reloaded') return;
    dropNotice(path);
    const key = `${path}:reloaded`;
    showNotice({ key, text: strings.reloaded(doc.name) });
    setTimeout(() => dropNotice(key), NOTICE_MS);
  } catch (error) {
    if (!currentDocument(doc)) return;
    console.warn('[bergwork] reload', error);
    showNotice({ key: path, text: strings.reloadFailed(doc.name), keep: () => { dismissed.set(path, now); dropNotice(path); } });
  } finally {
    reloading.delete(doc.id);
  }
}

async function checkDocument(doc: OpenDocument): Promise<void> {
  const known = doc.nativeFile;
  // The write can be on disk before the saving document has taken over the new stamp.
  // Leave this sample out. The next check still compares the disk with the accepted stamp.
  if (!invoke || !known?.stamp || doc.saving) return;
  const { path, stamp } = known;
  const now = await invoke<FileStamp | null>('file_stamp', { path }).catch(() => undefined);
  const current = currentDocument(doc);
  if (now === undefined || closing || reloading.has(doc.id) || !current || current.saving) return;
  if (now === null) {
    if (!gone.has(path)) {
      gone.add(path);
      showNotice({ key: path, text: strings.missing(doc.name), keep: () => dropNotice(path) });
    }
    return;
  }
  if (gone.delete(path)) dropNotice(path);
  if (sameStamp(now, stamp)) {
    candidates.delete(path);
    dismissed.delete(path);
    dropNotice(path);
    return;
  }
  if (sameStamp(now, dismissed.get(path))) return;
  if (!sameStamp(now, candidates.get(path))) {
    candidates.set(path, now);
    clearTimeout(recheck);
    recheck = window.setTimeout(() => void checkFiles(), SETTLE_RECHECK_MS);
    return;
  }
  candidates.delete(path);
  if (doc.unsaved || current.unsaved) offerReload(doc, now);
  else await reloadDocument(doc, now);
}

let checking = false;
async function checkFiles(): Promise<void> {
  if (checking || !editor) return;
  checking = true;
  try {
    for (const doc of editor.documents()) await checkDocument(doc);
  } finally {
    checking = false;
  }
}

/** Keys of a desktop app; Reload does nothing, it would only throw away the page's state. */
function onKey(event: KeyboardEvent): void {
  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const take = () => { event.preventDefault(); event.stopPropagation(); };
  if (fileActionsBlocked() && modifier) { take(); event.stopImmediatePropagation(); return; }
  if (event.key === 'F5' || (modifier && !event.altKey && key === 'r')) { take(); return; }
  if (event.key === 'F11') { take(); editor?.toggleFullscreen(); return; }
  if (!modifier || event.altKey || event.repeat) return;
  if (key === 'tab') { take(); editor?.cycle(event.shiftKey ? -1 : 1); return; }
  if (key === 'w') {
    take();
    if (event.shiftKey || !editor?.closeActive()) windowCall('close');
    return;
  }
  if (key === 'q' && !event.shiftKey) { take(); void invoke?.('quit_app'); return; }
  if (key === 'n' && event.shiftKey) { take(); void desktop?.newWindow(); }
}

/** The WebView's own menu (Reload, Inspect) has no place in the app; text fields and selected text keep theirs. */
function onContextMenu(event: MouseEvent): void {
  const target = event.target as Element | null;
  if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
  if (!(window.getSelection()?.isCollapsed ?? true)) return;
  event.preventDefault();
}

/** Call once the editor is mounted. */
export function installDesktopDocuments(): void {
  if (!invoke) return;
  setSizeNotice(openMemoryNotice(availableMemory, noteLargeFile));
  setUnknownStampNotice((name: string) => showNotice({
    key: 'unknown-stamp', text: strings.unknownStamp(name), keep: () => dropNotice('unknown-stamp'),
  }));
  setReadOnlyPrompt(async (name: string, isNew: boolean, open: boolean) => (await ask(
    open ? strings.alreadyOpen : isNew ? strings.folderLocked : strings.readOnly,
    open ? strings.openBody : isNew ? strings.folderLockedBody(name) : strings.readOnlyBody(name), [
    { id: 'cancel', label: strings.cancel }, { id: 'saveAs', label: strings.saveAs, primary: true },
  ])) === 'saveAs');
  setOverwritePrompt(async (name: string) => (await ask(strings.conflictTitle, strings.conflictBody(name), [
    { id: 'cancel', label: strings.cancel }, { id: 'overwrite', label: strings.overwrite, primary: true },
  ])) === 'overwrite');
  setDocumentShower((path: string, page: number | null) => {
    const doc = editor?.documents().find((item) => item.nativeFile?.path === path);
    if (doc) editor?.show(doc.id, page);
    return Boolean(doc);
  });
  void appWindow.listen('bergwork://close-requested', ({ payload }: { payload: number }) => void onCloseRequested(payload));
  void appWindow.listen('bergwork://show-document', ({ payload }: { payload: [string, number | null] }) => {
    const [path, page] = payload;
    const doc = editor?.documents().find((item) => item.nativeFile?.path === path);
    if (doc) editor?.show(doc.id, page);
    else openPaths([payload]); // known from an old session only: the editor looks whether it is that file
  });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('focus', () => void checkFiles());
  window.setInterval(() => void checkFiles(), WATCH_INTERVAL_MS);
}

/** The questions and notices above the editor. */
export function DesktopOverlays() {
  const { notices, question } = useSyncExternalStore((subscriber) => {
    subscribers.add(subscriber);
    return () => { subscribers.delete(subscriber); };
  }, () => overlays);
  return (
    <>
      {notices.length ? (
        <div className="bw-file-notices" role="status">
          {notices.map((notice) => (
            <div className="bw-file-notice" key={notice.key} role={notice.error ? 'alert' : undefined}>
              <span>{notice.text}</span>
              {notice.error ? <Button onClick={() => dropNotice(notice.key)}>OK</Button> : null}
              {notice.reload ? <Button onClick={notice.reload}>{strings.reload}</Button> : null}
              {notice.keep ? <Button variant="quiet" onClick={notice.keep}>{strings.keep}</Button> : null}
            </div>
          ))}
        </div>
      ) : null}
      {question ? (
        <Dialog key={question.title} title={question.title} onCancel={() => question.answer('cancel')} buttons={question.choices.map((choice) => (
          <Button key={choice.id} variant={choice.primary ? 'primary' : 'default'} onClick={() => question.answer(choice.id)}>{choice.label}</Button>
        ))}>
          <p className="bw-dialog-text">{question.body}</p>
        </Dialog>
      ) : null}
    </>
  );
}
