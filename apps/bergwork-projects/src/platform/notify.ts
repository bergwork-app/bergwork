// Systembenachrichtigungen an einer Stelle: Handy-App über das Tauri-Plugin, Windows über eigene Toasts
// (platform.notifications, src-tauri/src/toast.rs, #250), sonst die Notification-API der Webview (Linux, Browser). Nur von nachgeladenen Teilen benutzt (Beobachter,
// Einstellungen) – nicht im Startpfad.

import { platform } from ".";
import { appLog } from "./applog";
import { deviceValue, setDeviceValue } from "../ui/remember";

export type NotifyPermission = "granted" | "denied" | "default" | "unsupported";

/** Stand der Berechtigung; `request` fragt, falls noch nicht entschieden */
export async function notifyPermission(request = false): Promise<NotifyPermission> {
  const native = platform.notifications;
  if (native) return native.permission(request).catch((): NotifyPermission => "unsupported");
  if (typeof Notification === "undefined") return "unsupported";
  if (request && Notification.permission === "default") return Notification.requestPermission().catch((): NotifyPermission => "denied");
  return Notification.permission;
}

/** Kann dieses Gerät überhaupt melden? (Handy-App immer; Webview nur mit Notification-API) */
export const canNotify = () => !!platform.notifications || typeof Notification !== "undefined";

/** Feste Zahl je Kennung (Android: gleiche Zahl ersetzt die Meldung statt sie zu doppeln) */
export function notifyId(tag: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < tag.length; i += 1) h = Math.imul(h ^ tag.charCodeAt(i), 0x01000193);
  return (h >>> 1) || 1;
}

export interface SystemNotice {
  tag: string;
  title: string;
  body: string;
  /** Ziel in der App (Hash-Pfad) beim Antippen */
  href: string;
  silent?: boolean;
}

/** Meldung sofort zeigen (Webview: nur, wenn erlaubt; Handy: das System verwirft sie ohne Erlaubnis) */
export function systemNotify(e: SystemNotice): void {
  const native = platform.notifications;
  if (native) {
    const id = notifyId(e.tag);
    rememberTargets([{ id, href: e.href }]);
    // nicht gezeigt (Windows ohne Verknüpfung im Startmenü, Benachrichtigungen aus): die Zahl am Reiter bleibt, das
    // Protokoll sagt warum (einmal je Sitzung)
    void native.show({ id, title: e.title, body: e.body }).then(
      () => noteShown(e.tag),
      (error: unknown) => noteFailed(error),
    );
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const n = new Notification(e.title, { body: e.body, tag: e.tag, silent: e.silent ?? false });
  n.onclick = () => {
    window.focus();
    location.hash = e.href;
    n.close();
  };
}

let shownLogged = false;
let failedLogged = false;
function noteShown(tag: string) {
  if (shownLogged) return;
  shownLogged = true;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "meldung", `Systemmeldung gezeigt (${tag.split("-")[1] ?? "?"}; weitere ohne Zeile)`);
}
function noteFailed(error: unknown) {
  if (failedLogged) return;
  failedLogged = true;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "meldung", `Systemmeldung nicht gezeigt: ${String(error instanceof Error ? error.message : error).slice(0, 160)}`);
}

/** Klick auf einen Toast (Windows, src-tauri/src/toast.rs): zum gemerkten Ziel */
export function openTarget(id: number): void {
  const href = targetOf(id);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "meldung", `Meldung ${id} geklickt, Ziel ${href ? "gefunden" : "unbekannt"}`);
  if (href) location.hash = href;
}

// ---------------------------------------------------------------- Antippen (Handy-App)
// Das System kennt nur die Kennung der Meldung; das Ziel (Hash-Pfad) merkt sich die Seite beim Melden bzw. Planen.

const TARGETS = "bergwork-projects:notify-targets";
/** so viele Ziele bleiben gemerkt (64 geplante + zuletzt sofort gemeldete) */
const KEEP = 200;

function readTargets(): [number, string][] {
  const v = deviceValue<unknown>(TARGETS, []);
  return Array.isArray(v) ? (v as [number, string][]) : [];
}

/** Ziele zu Kennungen merken (neueste zuletzt, älteste fallen heraus) */
export function rememberTargets(list: { id: number; href: string }[]): void {
  const ids = new Set(list.map((x) => x.id));
  const next = [...readTargets().filter(([id]) => !ids.has(id)), ...list.map((x): [number, string] => [x.id, x.href])].slice(-KEEP);
  // ohne Speicher öffnet Antippen nach einem Neustart nur die App
  setDeviceValue(TARGETS, next);
}

/** Ziel einer Kennung (null = unbekannt) */
export function targetOf(id: number): string | null {
  return readTargets().find(([x]) => x === id)?.[1] ?? null;
}

/** Angetippte Meldung abholen und zu ihrem Ziel springen (beim Start und beim Zurückkehren in die App). `resolve`
 * rechnet das Ziel aus dem Zustand nach, falls es nicht gemerkt ist – der Webview schreibt `localStorage` verzögert,
 * beendet Android die App kurz nach dem Planen, fehlt der letzte Eintrag. */
export async function openTapped(resolve?: (id: number) => string | null | undefined): Promise<void> {
  // still: kein angetippter Eintrag
  const id = await platform.notifications?.take().catch(() => null);
  if (id == null) return;
  const href = targetOf(id) ?? resolve?.(id);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "meldung", `Meldung ${id} angetippt, Ziel ${href ? "gefunden" : "unbekannt"}`);
  if (href) location.hash = href;
}
