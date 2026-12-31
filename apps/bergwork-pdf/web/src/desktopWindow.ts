/**
 * The Tauri window around the page, or null in a browser. The title bar is drawn by the page (the window has no
 * system decorations): dragging, double-click maximise, the window buttons and, on Linux, rounded corners drawn in
 * the transparent window (square when maximised).
 */
import { androidApp, desktopTauri } from './platform';
// @ts-expect-error plain ES module without types
import { showToast } from '../../../../packages/web-kit/src/toast.js';

interface TauriWindow {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  startDragging(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onResized(handler: () => void): Promise<() => void>;
  setTitle(title: string): Promise<void>;
  setFullscreen(fullscreen: boolean): Promise<void>;
}

interface TauriGlobal {
  window?: { getCurrentWindow?: () => TauriWindow };
  app?: { getVersion?: () => Promise<string> };
  core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
}

const tauri = desktopTauri as TauriGlobal | undefined;

export const desktopWindow: TauriWindow | null = (() => {
  try { return tauri?.window?.getCurrentWindow?.() ?? null; } catch { return null; }
})();

/** The Mac app: the system draws its window buttons over the left end of the title bar (src-tauri/tauri.macos.conf.json). */
export const macWindow = Boolean(desktopWindow) && /Mac OS X|Macintosh/.test(navigator.userAgent);
if (macWindow) document.documentElement.classList.add('bw-mac-window');

/** Runs a window call and logs (instead of throwing) a rejection such as a missing permission. */
export function windowCall(method: 'minimize' | 'toggleMaximize' | 'close' | 'startDragging'): void {
  if (!desktopWindow) return;
  Promise.resolve().then(() => desktopWindow[method]()).catch((error) => console.warn(`[bergwork] window.${method} failed`, error));
}

export function setWindowTitle(title: string): void {
  document.title = title;
  if (desktopWindow) desktopWindow.setTitle(title).catch(() => {});
}

/** Window fullscreen for the editor's toggle; the title bar goes with it (bergwork-pdf.css). */
export const setWindowFullscreen = desktopWindow ? async (fullscreen: boolean): Promise<void> => {
  await desktopWindow.setFullscreen(fullscreen);
  document.documentElement.classList.toggle('bw-window-fullscreen', fullscreen);
} : undefined;

/**
 * Opens a web or mail address in the system's browser or mail program: in the apps through the opener plugin (it allows
 * http:, https:, mailto: and tel:, src-tauri/capabilities), in a browser as a new tab or through `location` for mail. The
 * apps say so when it cannot be opened, and never fall back to the web view: it opens nothing, or leaves the editor.
 */
export async function openExternal(url: string): Promise<void> {
  if (androidApp || tauri) {
    const de = (globalThis.document?.documentElement?.lang || navigator.language).startsWith('de');
    if (!/^(https?:\/\/|mailto:|tel:)/i.test(url)) {
      showToast(de ? 'Dieser Linktyp wird nicht unterstützt.' : 'This type of link is not supported.', 'warning');
      return;
    }
    try {
      const invoke = (tauri ?? (globalThis as { __TAURI__?: TauriGlobal }).__TAURI__)?.core?.invoke;
      if (!invoke) throw new Error('No opener');
      await invoke('plugin:opener|open_url', { url });
    } catch (error) {
      console.warn('[bergwork] the link could not be opened', error);
      const mail = /^mailto:/i.test(url);
      showToast(mail ? (de ? 'Keine Mail-App konnte den Link öffnen.' : 'No mail app could open this link.')
        : (de ? 'Keine App konnte den Link öffnen.' : 'No app could open this link.'), 'error');
    }
    return;
  }
  if (url.startsWith('mailto:')) location.href = url;
  else window.open(url, '_blank', 'noopener');
}

/** A command of the desktop app (Tauri); rejects in the browser. */
export function desktopInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const invoke = tauri?.core?.invoke;
  return invoke ? (invoke(command, args) as Promise<T>) : Promise.reject(new Error('desktop app only'));
}

/** The system for an enterprise request ("Windows", "Linux", "macOS", "Android", "Web"). */
export function platformName(): string {
  const agent = navigator.userAgent;
  const system = /Android/.test(agent) ? 'Android' : /Windows/.test(agent) ? 'Windows' : /Mac OS X|Macintosh/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return tauri ? system : system ? `Web, ${system}` : 'Web';
}

export function appVersion(): Promise<string | undefined> {
  return Promise.resolve().then(() => tauri?.app?.getVersion?.()).catch(() => undefined);
}

/** Drag and double-click maximise on the title bar's empty parts; the maximised state and rounded corners. */
export function wireDesktopWindow(titleBar: HTMLElement): () => void {
  if (!desktopWindow) return () => {};
  const html = document.documentElement;
  if (/Linux/.test(navigator.userAgent)) html.classList.add('bw-rounded-window');
  const refresh = () => {
    desktopWindow.isMaximized().then((maximized) => html.classList.toggle('bw-window-maximized', maximized), () => {});
  };
  refresh();
  let stopResize: (() => void) | undefined;
  desktopWindow.onResized(refresh).then((stop) => { stopResize = stop; }, () => {});
  // Once a native drag starts the window manager owns the pointer and no dblclick arrives, so the second press of a
  // double-click is recognised on mousedown (as Tauri's own drag regions do).
  const onDown = (event: MouseEvent) => {
    if (event.button !== 0 || (event.target as Element).closest('button, [role="menu"]')) return;
    // On macOS Tauri's own drag region answers the double-click on the bar itself; a second call would undo it.
    if (macWindow && event.detail === 2 && (event.target as Element).hasAttribute('data-tauri-drag-region')) return;
    windowCall(event.detail === 2 ? 'toggleMaximize' : 'startDragging');
  };
  titleBar.addEventListener('mousedown', onDown);
  return () => { titleBar.removeEventListener('mousedown', onDown); stopResize?.(); };
}
