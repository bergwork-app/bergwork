// Projekt bzw. Bereich („Ich“, Unternehmen) in eigenem Fenster (Desktop, src-tauri/src/fenster.rs): Rolle dieses
// Fensters und Öffnen.
//
// Rückmeldung 20.11.2026: ein Projekt in einem eigenen Fenster öffnen, nur mit seinen Reitern, ohne Unternehmensbereich
// und andere Projekte. Üblicher Weg wie Outlook
// (Mail im eigenen Fenster) und Explorer (Strg N): ein Programm, mehrere Fenster, ein Datenstand. Den Stand führt allein
// das Hauptfenster (Abgleich, Wächter, Speichern, Automationen – nichts doppelt); Projektfenster sind Abbilder davon
// (store/fenster-leiter.ts, store/fenster-folger.ts). Liegt im Startpfad: nur Rolle und Aufruf, ohne Bibliotheken.

import type { ID, Scope } from "../domain/types";
import { followsMainWindow, platform, windowItem, windowProject, windowScope, type WindowItemKind } from "./index";
import { deviceValue, setDeviceValue } from "../ui/remember";
import { tauriAufruf } from "./seite";

export { followsMainWindow, isOwnWindow, isProjectWindow, windowItem, windowProject, windowScope } from "./index";
export type { WindowItemKind } from "./index";

type Internals = { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
const internals = (): Internals | undefined => tauriAufruf();

/** Eigene Fenster gibt es nur in der Desktop-App (nicht im Browser, nicht am Handy) */
export function canOpenWindows(): boolean {
  return platform.kind === "tauri" && !platform.caps.mobile && !!internals();
}

// ---------------------------------------------------------------- Größe und Lage je Projekt bzw. Bereich (lokal, je Gerät)

const GEOMETRY_KEY = "bergwork-projects:fenster";
const MAX_GEOMETRIES = 100;

export interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

function geometries(): Record<ID, WindowGeometry> {
  const v = deviceValue<Record<ID, WindowGeometry> | null>(GEOMETRY_KEY, null);
  return v && typeof v === "object" ? { ...v } : {};
}

/** Schlüssel der gemerkten Lage: Projekt-ID bzw. `bereich:<personal|company>` (Bereichsfenster) */
export const scopeWindowKey = (scope: Scope): string => `bereich:${scope}`;

export const savedGeometry = (key: ID): WindowGeometry | null => geometries()[key] ?? null;

export function saveGeometry(key: ID, geo: WindowGeometry): void {
  const all = geometries();
  delete all[key];
  all[key] = geo;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_GEOMETRIES))) delete all[k];
  setDeviceValue(GEOMETRY_KEY, all);
}

// ---------------------------------------------------------------- Öffnen

/**
 * Projekt in eigenem Fenster öffnen; ist es schon offen, kommt dieses Fenster nach vorn. `hash` = Ort im Projekt
 * (store/nav.ts `projectWindowHash`: zuletzt offener Reiter, wie beim Wechsel in der Seitenleiste), Lage die zuletzt
 * gemerkte; `at` = Bildschirmposition (physisch), an der ein aus der Seitenleiste gezogenes Projekt losgelassen wurde.
 */
export function openProjectWindow(projectId: ID, title: string, hash: string, at?: { x: number; y: number }): Promise<boolean> {
  return openWindow({ kind: "project", id: projectId }, title, hash, at);
}

/**
 * Bereich „Ich“ bzw. Unternehmen in eigenem Fenster (Rückmeldung 23.11.: auch den eigenen Bereich und das Unternehmen
 * in einem eigenen Fenster öffnen können) – wie ein Projektfenster: höchstens eines je Bereich, Lage und Reiter gemerkt.
 */
export function openScopeWindow(scope: Scope, title: string, hash: string, at?: { x: number; y: number }): Promise<boolean> {
  return openWindow({ kind: "scope", scope }, title, hash, at);
}

/**
 * Aufgabe bzw. Termin in eigenem Fenster (#298, Rückmeldung 03.12.2026: eine angeklickte Aufgabe in einem eigenen
 * Fenster zeigen, dessen Größe sich ändern lässt) – wie Outlook Mails und Termine öffnet: je Objekt ein Fenster, mehrere
 * nebeneinander, erneutes Öffnen holt das vorhandene nach vorn. Größe und Lage gelten je Art (das nächste
 * Aufgabenfenster geht dort auf, wo das letzte war). `focusTitle`: neu angelegt, Titel gleich bearbeiten.
 */
export function openItemWindow(kind: WindowItemKind, id: ID, title: string, options: { focusTitle?: boolean } = {}): Promise<boolean> {
  return openWindow({ kind: "item", item: kind, id }, title, options.focusTitle ? "#/?neu=1" : "#/");
}

/** Was ein eigenes Fenster zeigt (src-tauri/src/fenster.rs `Ort`) */
export type WindowPlace = { kind: "project"; id: ID } | { kind: "scope"; scope: Scope } | { kind: "item"; item: WindowItemKind; id: ID };

/** Schlüssel der gemerkten Lage: je Projekt bzw. Bereich, bei Objekten je Art (alle Aufgabenfenster teilen eine Lage) */
export const placeKey = (place: WindowPlace): string => (place.kind === "project" ? place.id : place.kind === "scope" ? scopeWindowKey(place.scope) : `objekt:${place.item}`);

/** Ort dieses Fensters (null: Hauptfenster) */
export function thisWindowPlace(): WindowPlace | null {
  if (windowProject !== null) return { kind: "project", id: windowProject };
  if (windowItem !== null) return { kind: "item", item: windowItem.kind, id: windowItem.id };
  return windowScope ? { kind: "scope", scope: windowScope } : null;
}

async function openWindow(ort: WindowPlace, title: string, hash: string, at?: { x: number; y: number }): Promise<boolean> {
  const api = internals();
  if (!api) return false;
  // Abgleich der Fenster vorbereiten, bevor sich das neue meldet (Hauptfenster; lädt nach, nicht im Startpfad)
  if (!followsMainWindow) await import("../store/fenster-leiter").then((m) => m.listenForWindows());
  const saved = savedGeometry(placeKey(ort));
  // Losgelassen (Tab herausgezogen, Projekt aus der Seitenleiste gezogen): Lage hier rechnen, mit dem Zeiger aus Rust
  // und den Bildschirmen samt Skalierung (platform/fenster-lage.ts) – Rückmeldung 26.11. #215, zwei Bildschirme
  const placed = at ? await placeAtPointer(saved).catch(() => null) : null;
  const geometry = placed ? { ...placed, maximized: false } : saved;
  try {
    await api.invoke<string>("fenster_oeffnen", { ort, title, hash, geometry, at: at && !placed ? [Math.round(at.x), Math.round(at.y)] : null });
    return true;
  } catch (error) {
    console.error("Eigenes Fenster", error);
    void import("./hinweis-melden").then((m) => m.meldeFenster(error, () => openWindow(ort, title, hash, at)));
    return false;
  }
}

/** Lage für ein am Zeiger losgelassenes Fenster: Zeiger und Bildschirme aus Tauri (physisch), Rechnung nachgeladen */
async function placeAtPointer(saved: WindowGeometry | null) {
  const [{ availableMonitors, cursorPosition }, { placeAtCursor }] = await Promise.all([import("@tauri-apps/api/window"), import("./fenster-lage")]);
  const [cursor, monitors] = await Promise.all([cursorPosition(), availableMonitors()]);
  const screens = monitors.map((m) => ({
    x: m.position.x,
    y: m.position.y,
    width: m.size.width,
    height: m.size.height,
    scale: m.scaleFactor,
    work: m.workArea ? { x: m.workArea.position.x, y: m.workArea.position.y, width: m.workArea.size.width, height: m.workArea.size.height } : undefined,
  }));
  const r = placeAtCursor({ x: cursor.x, y: cursor.y }, screens, saved);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  void import("./applog").then((l) => l.logInfo("fenster", `am Zeiger losgelassen: Zeiger ${Math.round(cursor.x)},${Math.round(cursor.y)}, ${screens.length} Bildschirme (${screens.map((x) => `${x.x},${x.y} ${x.width}×${x.height} @${x.scale}`).join("; ")}) → ${r ? `${r.x},${r.y} ${r.width}×${r.height}` : "kein Bildschirm"}`));
  return r;
}

/** Ort (Hash) im Hauptfenster zeigen und es nach vorn holen – aus einem Projektfenster */
export function showInMain(hash: string): void {
  if (followsMainWindow) return void import("../store/fenster-start").then((m) => m.showInMain(hash));
  // Web-Vorschau: im öffnenden Tab, sonst hier als Hauptansicht
  const opener = typeof window !== "undefined" ? (window.opener as Window | null) : null;
  try {
    if (opener && !opener.closed) {
      opener.location.hash = hash;
      opener.focus();
      return;
    }
  } catch {
    /* anderer Ursprung */
  }
  location.assign(`${location.pathname}${hash}`);
}

/**
 * Eigenes Fenster wieder als Tab ins Hauptfenster (Konzept 4.3: „Zurück ins Hauptfenster“); Web-Vorschau: den Ort im
 * Hauptfenster zeigen
 */
export function backToMain(hash: string): void {
  if (followsMainWindow) return void import("../store/fenster-start").then((m) => m.backToMain(hash));
  showInMain(hash);
}

/** Projekt- bzw. Bereichsfenster schließen (Strg W) */
export function closeThisWindow(): void {
  if (followsMainWindow) void import("@tauri-apps/api/window").then((m) => m.getCurrentWindow().close());
  else window.close();
}
