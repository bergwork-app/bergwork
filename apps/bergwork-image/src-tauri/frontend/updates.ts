/**
 * Updates from inside berg:work Image (desktop): the Rust side is crates/bergwork-update (commands `update_status`,
 * `update_check`, `update_install` in src-tauri/src/lib.rs). 20 s after the start, then every 10 minutes (channel
 * `test`) or 4 hours (`stable`), the app looks for a newer version and downloads it quietly. Then a small notice
 * "Update ready – restart" appears above the status bar, next to the tools; a click asks (updateWindow.tsx, with the release notes: a
 * native dialog grows with them until its buttons are off the screen) and restarts into the new version. With unsaved changes the dialog only says to save first: the restart would lose them.
 * No click goes unanswered: while the restart runs, the notice says so and the editor takes no input (work done now would be
 * lost), after 20 s it says that this takes unusually long, and everything that goes wrong is said in the notice or a dialog.
 * After an update the notice says "Updated to <v>" once. Nothing happens in development builds, .deb installs and on
 * other platforms (`supported: false`).
 */

import type { EditorHandleV2 } from '../../../../packages/image-editor/contracts-v2';
import { askInWindow } from './updateWindow';

interface Notes { de: string; en: string }
interface UpdateInfo { version: string; currentVersion: string; notes: Notes }
interface Status {
  supported: boolean;
  reason?: string;
  channel: string;
  currentVersion: string;
  ready?: UpdateInfo;
  justUpdated?: { from: string; to: string; notes: Notes };
}

const de = navigator.language.startsWith('de');
const t = de ? {
  ready: 'Update bereit – neu starten',
  updated: (v: string) => `Aktualisiert auf ${v}`,
  title: (v: string) => `berg:work Image ${v} ist bereit`,
  restart: 'Jetzt neu starten',
  later: 'Später',
  close: 'Schließen',
  unsaved: 'Beende laufende Vorgänge und speichere deine Änderungen in allen Fenstern vor dem Neustart.',
  restartText: 'berg:work Image startet danach in der neuen Version.',
  failed: (e: string) => `Das Update ließ sich nicht installieren: ${e}`,
  busy: 'Image ist gerade beschäftigt. Bitte gleich noch einmal klicken.',
  again: 'Das hat nicht geklappt. Bitte noch einmal klicken.',
  restarting: 'Wird neu gestartet …',
  slow: 'Der Neustart dauert ungewöhnlich lange. Schließe Image und öffne es neu.',
} : {
  ready: 'Update ready – restart',
  updated: (v: string) => `Updated to ${v}`,
  title: (v: string) => `berg:work Image ${v} is ready`,
  restart: 'Restart now',
  later: 'Later',
  close: 'Close',
  unsaved: 'Finish pending operations and save your changes in all windows before restarting.',
  restartText: 'berg:work Image then starts in the new version.',
  failed: (e: string) => `The update could not be installed: ${e}`,
  busy: 'Image is busy right now. Please click again in a moment.',
  again: 'That did not work. Please click again.',
  restarting: 'Restarting …',
  slow: 'The restart is taking unusually long. Close Image and open it again.',
};

type Tauri = Window['__TAURI__'];
const SLOW_RESTART_MS = 20_000;

/** Starts the checks; `hasUnsavedChanges` tells whether a restart now would lose work. */
export async function startUpdates(tauri: Tauri, hasUnsavedChanges: () => boolean | Promise<boolean>,
  editor?: Pick<EditorHandleV2, 'deferFileOpens'>, ask = askInWindow): Promise<void> {
  let status: Status;
  try {
    status = await tauri.core.invoke<Status>('update_status');
  } catch {
    return;
  }
  const updated = status.justUpdated;
  if (updated) {
    showNotice(t.updated(updated.to), async () => {
      await ask({ title: t.updated(updated.to), notes: notes(updated.notes), confirm: t.close });
    }, true);
  }
  if (!status.supported) return;
  let ready: UpdateInfo | undefined = status.ready;
  let installing = false;
  const offer = (info: UpdateInfo) => {
    ready = info;
    showNotice(t.ready, async (say) => {
      const pending = editor?.deferFileOpens?.();
      if (pending === null) {
        say(t.busy);
        setTimeout(() => { if (notice?.textContent === t.busy) say(t.ready); }, 5000);
        return false;
      }
      say(t.ready);
      const names = pending?.names ?? [];
      const documents = names.length ? '\n\n' + (names.length > 1 ? `${names.length} ${de ? 'Projekte' : 'projects'}\n` : '') + names.join('\n') : '';
      let restarting = false;
      let release: (() => void) | undefined;
      try {
        const blocked = async () => {
          if (!await hasUnsavedChanges()) return false;
          // A change in another window ruled out the restart. The warning needs the keyboard again.
          release?.();
          release = undefined;
          await ask({ title: t.title(info.version), notes: notes(info.notes), text: `${t.unsaved}${documents}`, confirm: t.close });
          return true;
        };
        if (await blocked()) return false;
        if (!await ask({ title: t.title(info.version), notes: notes(info.notes), text: `${t.restartText}${documents}`,
          confirm: t.restart, later: t.later })) return false;
        release = holdInput();
        if (await blocked()) return false;
        installing = true;
        say(t.restarting);
        const slow = setTimeout(() => {
          say(t.slow);
          pending?.finish(false); // while file opens are held back, the editor also refuses to close
        }, SLOW_RESTART_MS);
        try {
          await tauri.core.invoke('update_install');
          restarting = true;
          say(t.again); // seen only if the app is still there
        } catch (error) {
          say(t.ready);
          await tauri.dialog.message(t.failed(String(error)), { title: t.title(info.version), kind: 'error' });
        } finally { clearTimeout(slow); }
        return false;
      } catch (error) {
        console.warn('[bergwork] update', error);
        say(t.again);
        return false;
      } finally {
        installing = false;
        release?.();
        pending?.finish(restarting);
      }
    });
  };
  if (ready) offer(ready);
  const check = async () => {
    if (installing) return;
    try {
      const info = await tauri.core.invoke<UpdateInfo | null>('update_check', { force: false });
      if (info && !installing && info.version !== ready?.version) offer(info);
    } catch { /* offline or no feed yet: try again later */ }
  };
  setTimeout(() => void check(), 20_000);
  setInterval(() => void check(), status.channel === 'stable' ? 4 * 3600_000 : 10 * 60_000);
}

function notes(n: Notes): string {
  return (de ? n.de : n.en || n.de).trim();
}

let notice: HTMLButtonElement | undefined;

/** Between the last look for unsaved work and the restart nobody can add any; closing the window still works. */
function holdInput(): () => void {
  const held = [...document.body.children].filter((element) => element !== notice && !(element as HTMLElement).inert) as HTMLElement[];
  const stop = (event: Event) => {
    event.stopImmediatePropagation();
    if (!(event as KeyboardEvent).altKey) event.preventDefault();
  };
  const types = ['keydown', 'paste', 'drop'];
  for (const element of held) element.inert = true;
  for (const type of types) document.addEventListener(type, stop, true);
  return () => {
    for (const element of held) element.inert = false;
    for (const type of types) document.removeEventListener(type, stop, true);
  };
}

/**
 * A quiet button above the status bar next to the tools, where no panel, hint or short notice of the canvas is. It is
 * locked while `onClick` runs; `say` changes its words, and `true` from `onClick` means the notice may go away.
 */
function showNotice(label: string, onClick: (say: (text: string) => void) => unknown, dismissOnClick = false): void {
  notice?.remove();
  const button = document.createElement('button');
  const say = (text: string) => { button.textContent = text; button.title = text; };
  button.type = 'button';
  button.className = 'bw-image-update';
  button.setAttribute('aria-live', 'polite');
  say(label);
  button.style.cssText = [
    'position:fixed', 'left:108px', 'bottom:64px', 'z-index:2147483000', 'padding:6px 12px', 'border-radius:999px',
    'border:1px solid var(--bw-border, rgba(255,255,255,.16))', 'background:var(--bw-surface-raised, #26262b)',
    'color:var(--bw-fg-strong, #f4f4f5)', 'font:inherit', 'font-size:12px', 'cursor:pointer',
    'box-shadow:0 4px 16px rgba(0,0,0,.28)', 'max-width:calc(100vw - 120px)',
  ].join(';');
  // A click on the notice leaves the keyboard with the editor.
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await onClick(say);
      if (dismissOnClick || result === true) button.remove();
    } finally { button.disabled = false; }
  });
  document.body.append(button);
  notice = button;
}
