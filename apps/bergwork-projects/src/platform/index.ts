// Die eine Plattform dieser Sitzung. `initPlatform()` läuft in main.tsx vor dem ersten Rendern
// (Gerätedaten und gespeicherter Zustand werden asynchron geladen, der Store liest sie danach synchron).

import { isTauri } from "@tauri-apps/api/core";
import type { BootState, Platform } from "./types";
import { webPlatform } from "./web";

export const isNative = isTauri();

// ---------------------------------------------------------------- Projekt bzw. Bereich in eigenem Fenster (platform/fenster.ts)
// Rolle des Fensters hier (in jedem Chunk ohnehin geladen), damit kein Teil der App dafür einen eigenen Chunk zieht.

const windowQuery = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
/** Projekt dieses Fensters (`index.html?fenster=<id>`); null = Hauptfenster bzw. Bereichsfenster */
export const windowProject: string | null = windowQuery?.get("fenster") || null;
/** Bereich dieses Fensters (`index.html?bereich=personal|company`, Rückmeldung 23.11.: auch den eigenen Bereich und das Unternehmen in einem eigenen Fenster) */
export const windowScope: "personal" | "company" | null = windowProject === null && (windowQuery?.get("bereich") === "personal" || windowQuery?.get("bereich") === "company") ? (windowQuery.get("bereich") as "personal" | "company") : null;
/** Ist dies ein Projektfenster? (Ansicht: nur das Projekt mit seinen Reitern) */
export const isProjectWindow = windowProject !== null;
/** Art eines Objekts im eigenen Fenster (#298: Aufgabe, Termin – wie Outlook Mails und Termine) */
export type WindowItemKind = "task" | "event";
const itemQuery = /^(task|event):(.+)$/.exec(windowQuery?.get("objekt") ?? "");
/** Objekt dieses Fensters (`index.html?objekt=task:<id>`); null = kein Objektfenster */
export const windowItem: { kind: WindowItemKind; id: string } | null =
  windowProject === null && windowScope === null && itemQuery ? { kind: itemQuery[1] as WindowItemKind, id: itemQuery[2]! } : null;
/** Eigenes Fenster (Projekt, Bereich oder Objekt): ohne Seitenleiste, Abbild des Hauptfensters */
export const isOwnWindow = isProjectWindow || windowScope !== null || windowItem !== null;
/**
 * Projekt- bzw. Bereichsfenster der Desktop-App: Abbild des Hauptfensters (store/fenster-folger.ts). In der
 * Web-Vorschau zeigt `?fenster=<id>` bzw. `?bereich=` nur die Ansicht (Prüfungen, Bilder); Browser-Tabs gleichen dort
 * wie bisher über den Speicher ab.
 */
export const followsMainWindow = isOwnWindow && isNative;

/**
 * App (Tauri): bis `initPlatform()` ein Platzhalter, den der nachgeladene Tauri-Teil befüllt – die Web-Vorschau lädt
 * die Tauri-Bibliotheken (Fenster, Pfade, Ereignisse) so gar nicht erst.
 */
export const platform: Platform = isNative
  ? {
      kind: "tauri",
      caps: { localFiles: true, windowControls: true, reveal: true, mobile: false },
      info: { deviceId: "", hostName: "", userName: "", platform: "linux", version: "", sep: "/", mobile: false },
      init: async () => undefined,
      loadState: async () => null,
      saveState: async () => undefined,
      openUrl: async () => undefined,
    }
  : webPlatform();

let boot: BootState | null = null;
let bootJournal: string[] | null = null;

export async function initPlatform(): Promise<void> {
  if (isNative) (await import("./tauri")).tauriPlatform(platform);
  await platform.init();
  boot = await platform.loadState();
  // Großer Zustand: Schnappschuss (Web: IndexedDB) und Journal dazu (Desktop: neben state.json)
  let fromJournal = platform.kind !== "web";
  if (!boot && platform.journal) {
    boot = await platform.journal.loadSnapshot().catch((error: unknown) => ((bootError = error), null));
    fromJournal = !!boot;
  }
  if (boot && fromJournal && platform.journal) bootJournal = await platform.journal.load().catch((error: unknown) => ((bootError = error), []));
}

/**
 * Gespeicherter Stand bzw. Journal nicht lesbar (früher still: die App begann leer bzw. ohne die letzten Änderungen).
 * main.tsx meldet es nach dem Laden der Sprache als Hinweis; Rust hält Sicherungen (src-tauri/src/statefile.rs).
 */
let bootError: unknown = null;
export const takeBootError = (): unknown => {
  const e = bootError;
  bootError = null;
  return e;
};

/** Gibt es einen gespeicherten Zustand (vor `takeBootState`)? Sonst braucht der Start Beispieldaten. */
export const hasBootState = () => boot !== null;

/** Beim Start geladener Zustand (roh, einmalig) */
export function takeBootState(): BootState | null {
  const out = boot;
  boot = null;
  return out;
}

/** Journalzeilen zum geladenen Schnappschuss (einmalig); null = Zustand stammt nicht aus dem Journalspeicher */
export function takeBootJournal(): string[] | null {
  const out = bootJournal;
  bootJournal = null;
  return out;
}

export type * from "./types";
