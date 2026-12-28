// Ist gerade ein Fenster der App sichtbar? (Rückmeldung 26.11.2026 zu #199/#198: Ablage- und Planner-Puls fragen alle
// 15 s – minimiert bzw. nur im Infobereich wären das je Büro-PC 480 Anfragen in der Stunde für niemanden.) Sichtbar =
// das Hauptfenster oder ein Projektfenster ist weder minimiert noch versteckt, und die Webview meldet sich nicht als
// verborgen. Projektfenster melden ihren Stand ans Hauptfenster (Tauri-Ereignis `bw-fenster:sichtbar`, wie die übrigen
// `bw-fenster:*`, store/fenster-leiter.ts); dort läuft der Abgleich (graph/sync.ts). Wird eins wieder sichtbar, laufen
// die Pulse sofort (`onAppShown`), damit eine eben zugewiesene Aufgabe beim Hinschauen schon da ist.

import { appLog } from "./applog";

type Win = { isVisible(): Promise<boolean>; isMinimized(): Promise<boolean> };

/** Projektfenster → zuletzt gemeldet sichtbar */
const others = new Map<string, boolean>();
const shownListeners = new Set<() => void>();
let lastVisible: boolean | undefined;

async function tauriWindow(): Promise<Win | null> {
  try {
    const core = await import("@tauri-apps/api/core");
    if (!core.isTauri()) return null;
    return (await import("@tauri-apps/api/window")).getCurrentWindow();
  } catch {
    return null;
  }
}

/** Dieses Fenster sichtbar? (Webview verborgen, Fenster versteckt oder minimiert = nein; nicht feststellbar = ja) */
export async function thisWindowVisible(): Promise<boolean> {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  const w = await tauriWindow();
  if (!w) return true;
  try {
    const [visible, minimized] = await Promise.all([w.isVisible(), w.isMinimized()]);
    return visible && !minimized;
  } catch {
    return true;
  }
}

/** Irgendein Fenster der App sichtbar (Hauptfenster oder ein Projektfenster)? */
export async function appVisible(): Promise<boolean> {
  return [...others.values()].some(Boolean) || (await thisWindowVisible());
}

/** Ein Fenster der App ist wieder sichtbar geworden (vorher keins) */
export function onAppShown(listener: () => void): () => void {
  shownListeners.add(listener);
  return () => void shownListeners.delete(listener);
}

/** Stand eines Projektfensters (Ereignis vom Fenster; geschlossen = `false`) */
export function noteWindowVisible(label: string, visible: boolean): void {
  if (visible) others.set(label, true);
  else others.delete(label);
  void recheck();
}

/** neu bewerten und bei „wieder sichtbar“ die Zuhörer rufen */
export async function recheck(): Promise<void> {
  const now = await appVisible();
  const was = lastVisible;
  lastVisible = now;
  if (now && was === false) for (const l of [...shownListeners]) l();
}

const watchSelf = async (changed: () => void): Promise<void> => {
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", changed);
  if (typeof window !== "undefined") window.addEventListener("focus", changed);
  const w = (await tauriWindow()) as (Win & { onResized?(f: () => void): Promise<unknown>; onFocusChanged?(f: () => void): Promise<unknown> }) | null;
  // Minimieren/Wiederherstellen ändert die Größe; Anzeigen aus dem Infobereich bringt den Fokus
  await w?.onResized?.(changed);
  await w?.onFocusChanged?.(changed);
};

/** Hauptfenster: eigenen Stand und die Meldungen der Projektfenster verfolgen */
export async function startVisibilityLeader(): Promise<void> {
  await watchSelf(() => void recheck());
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<{ label: string; visible: boolean }>("bw-fenster:sichtbar", (e) => noteWindowVisible(e.payload.label, e.payload.visible));
    await listen<{ label: string }>("bw-fenster:tschuess", (e) => noteWindowVisible(e.payload.label, false));
    await listen<string>("bw-fenster:zu", (e) => noteWindowVisible(e.payload, false));
  } catch (error) {
    appLog("warn", "fenster", `Sichtbarkeit der Projektfenster nicht verfolgt: ${String(error).slice(0, 120)}`); // i18n-ignore (Protokoll)
  }
  lastVisible = await appVisible();
}

/** Projektfenster: eigenen Stand ans Hauptfenster melden (nur bei Änderung) */
export async function startVisibilityReporter(label: string): Promise<void> {
  let sent: boolean | undefined;
  const report = async () => {
    const visible = await thisWindowVisible();
    if (visible === sent) return;
    sent = visible;
    const { emitTo } = await import("@tauri-apps/api/event");
    await emitTo("main", "bw-fenster:sichtbar", { label, visible }).catch(() => undefined);
  };
  await watchSelf(() => void report());
  await report();
}

/** Tests */
export function resetAppVisible(): void {
  others.clear();
  shownListeners.clear();
  lastVisible = undefined;
}
