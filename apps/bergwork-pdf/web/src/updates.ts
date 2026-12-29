/**
 * Updates of the desktop app, from the page's side (Rust: crates/bergwork-update behind the commands in
 * src-tauri/src/lib.rs; release side: scripts/release.mjs, docs/DESKTOP-RELEASE-PLAN.md). Same flow as berg:work
 * Projects (apps/bergwork-projects/src/platform/update.ts): check quietly 20 s after the start, then every 10 minutes
 * in the `test` channel (4 hours in `stable`) and on returning to the window; a newer version is downloaded and
 * verified at once, then the title bar shows "Update ready – restart". Every window runs this; Rust shares automatic
 * checks within a minute and tells every window when an update is ready.
 *
 * "Restart now" quits the way Ctrl+Q does (each window asks about unsaved changes and keeps its documents for the
 * next start); the update is installed once the last window is gone, then the new version starts.
 * In a browser nothing here runs.
 */
import { locale, onLanguageChange } from './language';
import { desktopTauri } from './platform';
import { useSyncExternalStore } from 'react';

export interface UpdateNotes { readonly de: string; readonly en: string }
export interface UpdateInfo { readonly version: string; readonly currentVersion: string; readonly date?: string; readonly notes: UpdateNotes }
export interface UpdateNotice { readonly from: string; readonly to: string; readonly notes: UpdateNotes }
export type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'current' | 'error';
/** What the update dialog shows: a ready update, the result of "Check for updates", or what changed after one */
export type UpdateDialog = 'ready' | 'current' | 'error' | 'notice';

export interface UpdateState {
  /** This installation updates itself (Windows installer, AppImage, release build with a public key) */
  readonly supported: boolean;
  /** Why not: `dev`, `package` (.deb/.rpm), `platform`, `config` (no public key yet) */
  readonly reason?: string;
  readonly channel: string;
  readonly currentVersion: string;
  readonly phase: UpdatePhase;
  readonly info?: UpdateInfo;
  /** After an update: shown once in the title bar until looked at */
  readonly notice?: UpdateNotice;
  readonly progress?: { readonly downloaded: number; readonly total?: number | null };
  readonly error?: string;
  readonly dialog?: UpdateDialog;
}

interface Status {
  supported: boolean;
  reason?: string;
  channel: string;
  currentVersion: string;
  ready?: UpdateInfo;
  justUpdated?: UpdateNotice;
}

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Listen = <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;
const tauri = desktopTauri as { core?: { invoke?: Invoke }; event?: { listen?: Listen } } | undefined;
const invoke = tauri?.core?.invoke;
const listen = tauri?.event?.listen;

const FIRST_CHECK_MS = 20_000;
const EVERY_MS = { test: 10 * 60 * 1000, stable: 4 * 60 * 60 * 1000 };
const ON_FOCUS_AFTER_MS = { test: 2 * 60 * 1000, stable: 60 * 60 * 1000 };
/** Events from crates/bergwork-update */
const EVENTS = { progress: 'bergwork://update-progress', ready: 'bergwork://update-ready', cancelled: 'bergwork://update-cancelled' };

const STRINGS = {
  de: {
    ready: 'Update bereit – neu starten',
    readyTip: (version: string) => `berg:work PDF ${version} ist geladen`,
    installing: 'Wird beendet …',
    updated: (version: string) => `Neu in ${version}`,
    check: 'Nach Updates suchen …',
    checking: 'Suche nach Updates …',
    versionChannel: (version: string, channel: string) => `Version ${version} · Kanal ${channel}`,
    reason: {
      dev: 'Entwicklungsbuild: keine Updates',
      package: 'Updates über die Paketverwaltung',
      platform: 'Auf diesem System keine Updates aus der App',
      config: 'Updates sind noch nicht eingerichtet',
    } as Record<string, string>,
    titleReady: (version: string) => `berg:work PDF ${version} ist bereit`,
    titleNotice: (version: string) => `Aktualisiert auf ${version}`,
    titleCurrent: 'Kein Update',
    titleError: 'Update nicht möglich',
    current: (version: string) => `Du hast die neueste Version (${version}).`,
    restartText: 'berg:work PDF wird beendet, aktualisiert und neu gestartet. Deine Fenster und Dokumente kommen wieder; bei ungespeicherten Änderungen fragt die App vorher.',
    later: 'Später',
    restart: 'Jetzt neu starten',
    close: 'Schließen',
    error: (detail: string) => {
      if (detail.startsWith('backup-failed')) return `Die Sicherung vor dem Update ist fehlgeschlagen; es wurde nichts installiert. (${detail.slice(15).trim()})`;
      if (detail === 'not-downloaded') return 'Das Update ist nicht mehr geladen. Bitte noch einmal nach Updates suchen.';
      if (detail === 'no-endpoint') return 'Keine Update-Adresse eingerichtet.';
      return `Die Suche nach Updates ist fehlgeschlagen: ${detail}`;
    },
  },
  en: {
    ready: 'Update ready – restart',
    readyTip: (version: string) => `berg:work PDF ${version} is downloaded`,
    installing: 'Quitting …',
    updated: (version: string) => `New in ${version}`,
    check: 'Check for updates…',
    checking: 'Checking for updates…',
    versionChannel: (version: string, channel: string) => `Version ${version} · ${channel} channel`,
    reason: {
      dev: 'Development build: no updates',
      package: 'Updates come from the package manager',
      platform: 'No updates from inside the app on this system',
      config: 'Updates are not set up yet',
    } as Record<string, string>,
    titleReady: (version: string) => `berg:work PDF ${version} is ready`,
    titleNotice: (version: string) => `Updated to ${version}`,
    titleCurrent: 'No update',
    titleError: 'Update not possible',
    current: (version: string) => `You have the latest version (${version}).`,
    restartText: 'berg:work PDF quits, updates and starts again. Your windows and documents come back; if something is unsaved, the app asks first.',
    later: 'Later',
    restart: 'Restart now',
    close: 'Close',
    error: (detail: string) => {
      if (detail.startsWith('backup-failed')) return `The backup before the update failed; nothing was installed. (${detail.slice(15).trim()})`;
      if (detail === 'not-downloaded') return 'The update is no longer downloaded. Please check for updates again.';
      if (detail === 'no-endpoint') return 'No update address is set up.';
      return `Checking for updates failed: ${detail}`;
    },
  },
};
export let updateStrings = STRINGS[locale];
onLanguageChange(() => { updateStrings = STRINGS[locale]; });

let state: UpdateState = { supported: false, channel: '', currentVersion: '', phase: 'idle' };
const listeners = new Set<() => void>();

function setState(change: Partial<UpdateState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

export function getUpdateState(): UpdateState {
  return state;
}

export function useUpdates(): UpdateState {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => state);
}

/** Is there anything to show for updates (desktop app)? */
export const updatesAvailable = Boolean(invoke);

let started = false;
let lastCheck = Date.now();

/** Call once per window in the desktop app. */
export async function startUpdates(): Promise<void> {
  if (!invoke || started) return;
  started = true;
  let status: Status;
  try {
    status = await invoke<Status>('update_status');
  } catch (error) {
    console.warn('[bergwork] update status', error);
    return;
  }
  setState({
    supported: status.supported, reason: status.reason, channel: status.channel, currentVersion: status.currentVersion,
    info: status.ready, phase: status.ready ? 'ready' : 'idle', notice: status.justUpdated,
  });
  if (listen) {
    void listen<{ downloaded: number; total?: number | null }>(EVENTS.progress, ({ payload }) => {
      if (state.phase === 'checking' || state.phase === 'downloading') setState({ phase: 'downloading', progress: payload });
    });
    void listen<UpdateInfo>(EVENTS.ready, ({ payload }) => {
      if (state.phase !== 'installing') setState({ phase: 'ready', info: payload, progress: undefined });
    });
    void listen(EVENTS.cancelled, () => {
      if (state.phase === 'installing') setState({ phase: state.info ? 'ready' : 'idle' });
    });
  }
  if (!status.supported) return;
  const testing = status.channel !== 'stable';
  setTimeout(() => void checkForUpdates({ quiet: true }), FIRST_CHECK_MS);
  setInterval(() => void checkForUpdates({ quiet: true }), testing ? EVERY_MS.test : EVERY_MS.stable);
  window.addEventListener('focus', () => {
    if (Date.now() - lastCheck > (testing ? ON_FOCUS_AFTER_MS.test : ON_FOCUS_AFTER_MS.stable)) void checkForUpdates({ quiet: true });
  });
}

/** Look for a newer version and download it. `quiet`: an automatic check without a dialog. */
export async function checkForUpdates({ quiet = false } = {}): Promise<UpdateInfo | null> {
  if (!invoke || !state.supported) return null;
  if (state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'installing') return state.info ?? null;
  lastCheck = Date.now();
  setState({ phase: 'checking', error: undefined, progress: undefined });
  try {
    const info = await invoke<UpdateInfo | null>('update_check', { force: !quiet });
    setState({ phase: info ? 'ready' : 'current', info: info ?? undefined, progress: undefined, ...(quiet ? {} : { dialog: info ? 'ready' : 'current' }) });
    return info;
  } catch (error) {
    const message = String(error);
    if (message === 'busy') {
      setState({ phase: state.info ? 'ready' : 'idle' });
      return state.info ?? null;
    }
    setState({ phase: state.info ? 'ready' : 'error', error: message, progress: undefined, ...(quiet ? {} : { dialog: 'error' }) });
    if (quiet) console.warn('[bergwork] update', message);
    return null;
  }
}

/** "Restart now": quit like Ctrl+Q; Rust installs once the last window is gone. */
export async function installUpdate(): Promise<void> {
  if (!invoke || state.phase !== 'ready') return;
  setState({ phase: 'installing', error: undefined, dialog: undefined });
  try {
    await invoke('update_install');
  } catch (error) {
    setState({ phase: 'error', error: String(error), dialog: 'error' });
  }
}

export function openUpdateDialog(dialog: UpdateDialog): void {
  setState({ dialog });
}

/** Closing the dialog; the notice after an update is gone once it was looked at. */
export function closeUpdateDialog(): void {
  setState({ dialog: undefined, ...(state.dialog === 'notice' ? { notice: undefined } : {}) });
}

/** Notes in the interface's language */
export function notesText(notes: UpdateNotes | undefined): string {
  if (!notes) return '';
  return (locale === 'en' ? notes.en : notes.de) || notes.de || notes.en;
}
