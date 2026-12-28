// Ansichtszustand je Ansichtsfläche (Rückmeldung 24.11.2026: eine geänderte Sortierung in einem Fenster ändert auch das
// andere Fenster; verwandte Fehler suchen).
//
// Regel wie Explorer, Outlook und Teams mit mehreren Fenstern: Ein Fenster ändert nie still, was ein anderes gerade
// zeigt. Ansichtszustand (Sortierung, Spalten und -breiten, Liste/Kacheln, Gruppierung, Filter, Aufgeklapptes,
// Teilerbreiten, Scrollstellen, Kalender-Ansicht …) gilt je **Ansichtsfläche**: das Hauptfenster, ein Projekt- bzw.
// Bereichsfenster, ein Tab rechts (store/tabs.ts, `ViewSurfaceProvider value={tab.id}`). Jede Fläche übernimmt einen
// Wert beim ersten Lesen vom zuletzt gemerkten Stand (bzw. eine neue Tab-Fläche von der öffnenden Fläche,
// `openViewSurface`) und ist danach unabhängig. Jede Änderung wird außerdem gemerkt – für den nächsten Start und neue
// Fenster gilt also der Stand des zuletzt geänderten Fensters; wo die Einstellung bisher dem Konto folgte
// (domain/account-prefs.ts, Rückmeldung 21.11.), geht der gemerkte Stand weiter übers Konto, ändert aber auch auf einem
// anderen Gerät kein offenes Fenster.
//
// Nicht hier: Einstellungen (Sprache, Design, Bild-Freigaben, Mobil-Reiter), Daten (Gelesen-Stand, Zuletzt,
// Favoriten) – die gelten sofort überall. Liegt im Startpfad: ohne Bibliotheken.

import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { accountPrefs } from "../domain/account-prefs";
import { deviceText, deviceValue, setDeviceText, setDeviceValue } from "./remember";

/** Fläche der Hauptansicht eines Fensters (jedes Fenster hat seinen eigenen Speicher) */
export const MAIN_VIEW = "main";

const SurfaceContext = createContext<string>(MAIN_VIEW);
/** Ansichtsfläche für die Komponenten darunter (Tab rechts: Tab-ID); ohne: Hauptansicht */
export const ViewSurfaceProvider = SurfaceContext.Provider;
/** Ansichtsfläche, in der die Komponente steht */
export const useViewSurface = (): string => useContext(SurfaceContext);

// ---------------------------------------------------------------- Speicher je Fläche (nur dieses Fenster)

const surfaces = new Map<string, Map<string, unknown>>();
const listeners = new Set<() => void>();
/**
 * Die Hauptansicht eines Fensters lebt nur im Speicher des Fensters (Neu laden = Neustart: der gemerkte Stand gilt).
 * Tabs (dauerhafte IDs, store/tabs.ts) liegen zusätzlich im Gerätespeicher: ein Tab behält seine Ansicht über den
 * Neustart.
 */
const TABS_KEY = "bergwork-projects:ansicht-tabs";
/** Einträge je Fläche höchstens (älteste zuerst raus: Scrollstellen vieler Ordner) */
const MAX_VALUES = 400;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let tabsTouched = false;

const plain = (m: Map<string, unknown>) => {
  const o: Record<string, unknown> = {};
  const entries = [...m].filter(([, v]) => v !== undefined);
  for (const [k, v] of entries.slice(-MAX_VALUES)) o[k] = v;
  return o;
};

function load(storage: Storage | undefined, key: string) {
  try {
    const raw = storage?.getItem(key);
    const v = raw ? (JSON.parse(raw) as Record<string, Record<string, unknown>>) : null;
    if (v && typeof v === "object") for (const [id, values] of Object.entries(v)) if (values && typeof values === "object") surfaces.set(id, new Map(Object.entries(values)));
  } catch {
    /* privat oder beschädigt: vom gemerkten Stand */
  }
}
load(typeof localStorage !== "undefined" ? localStorage : undefined, TABS_KEY);
surfaces.delete(MAIN_VIEW);

function flush() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!tabsTouched) return;
  tabsTouched = false;
  try {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [id, m] of surfaces) if (id !== MAIN_VIEW) out[id] = plain(m);
    localStorage.setItem(TABS_KEY, JSON.stringify(out));
  } catch {
    /* ohne Speicher: nur diese Sitzung */
  }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", flush);

const touched = (surface: string) => {
  if (surface === MAIN_VIEW) return;
  tabsTouched = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
};

const surfaceMap = (id: string) => {
  let m = surfaces.get(id);
  if (!m) surfaces.set(id, (m = new Map()));
  return m;
};

/**
 * Wert dieser Fläche. Beim ersten Lesen vom gemerkten Stand (`remembered`) übernommen, danach unabhängig von anderen
 * Fenstern und Flächen. Derselbe Stand liefert dasselbe Objekt (für useSyncExternalStore).
 */
export function viewValue<T>(surface: string, key: string, remembered: () => T): T {
  const m = surfaceMap(surface);
  if (!m.has(key)) m.set(key, remembered());
  return m.get(key) as T;
}

/** Wert nur dieser Fläche setzen (gemerkt wird beim Aufrufer); `quiet`: niemand zeichnet neu (Scrollstellen) */
export function setViewValue(surface: string, key: string, value: unknown, quiet = false): void {
  const m = surfaceMap(surface);
  if (m.has(key) && Object.is(m.get(key), value)) return;
  m.delete(key);
  m.set(key, value);
  touched(surface);
  if (!quiet) for (const l of listeners) l();
}

export function subscribeView(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Neue Fläche (Tab) übernimmt den Ansichtszustand der öffnenden Fläche; danach unabhängig */
export function openViewSurface(id: string, from: string = MAIN_VIEW): void {
  if (surfaces.has(id)) return;
  surfaces.set(id, new Map(surfaces.get(from) ?? []));
  touched(id);
}

/** Fläche vergessen (Tab endgültig geschlossen: aus dem Stapel „Wieder öffnen“ gefallen, eigenes Fenster, Projekt weg) */
export function closeViewSurface(id: string): void {
  if (id !== MAIN_VIEW && surfaces.delete(id)) touched(id);
}

/** Nur für Tests: alle Flächen vergessen (wie ein frisch geöffnetes Fenster) */
export function resetViewSurfaces(): void {
  surfaces.clear();
  for (const l of listeners) l();
}

// ---------------------------------------------------------------- Hooks

type Setter<T> = (next: T | ((prev: T) => T)) => void;

/** Wo der gemerkte Stand liegt */
export interface ViewBackend {
  read(key: string): unknown;
  write(key: string, value: unknown): void;
}

/** Konto (domain/account-prefs.ts): Ansichten, die bisher dem Konto folgten – Startwert für alle Geräte */
export const accountBackend: ViewBackend = {
  read: (key) => accountPrefs().get(key),
  write: (key, value) => accountPrefs().set(key, value),
};

/** Dieses Gerät (ui/remember.ts: JSON unter genau diesem Schlüssel, ohne Speicher nur diese Sitzung) */
export const deviceBackend: ViewBackend = {
  read: (key) => deviceValue<unknown>(key, undefined),
  write: (key, value) => setDeviceValue(key, value),
};

/** Dieses Gerät, Text ohne JSON (ältere Schlüssel wie `notes:last:…`) */
export const deviceTextBackend: ViewBackend = {
  read: (key) => deviceText(key) ?? undefined,
  write: (key, value) => setDeviceText(key, typeof value === "string" ? value : null),
};

const slot = (backend: ViewBackend, key: string) => `${backend === accountBackend ? "konto" : backend === deviceBackend ? "geraet" : backend === deviceTextBackend ? "text" : "x"}:${key}`;

/** Wert einer Fläche außerhalb von React (Startwert aus `backend`) */
export function readView<T>(surface: string, key: string, backend: ViewBackend): T | undefined {
  return viewValue(surface, slot(backend, key), () => backend.read(key)) as T | undefined;
}

/** Wert einer Fläche setzen und merken (Startwert für den nächsten Start und neue Fenster) */
export function writeView(surface: string, key: string, value: unknown, backend: ViewBackend): void {
  setViewValue(surface, slot(backend, key), value);
  backend.write(key, value);
}

/** Ansichtszustand dieser Fläche: wie useState, gemerkt in `backend`, ohne von anderen Fenstern umgestellt zu werden */
export function useViewState<T>(key: string, fallback: T | (() => T), backend: ViewBackend = accountBackend): [T, Setter<T>] {
  const surface = useViewSurface();
  const get = () => readView<T>(surface, key, backend);
  const raw = useSyncExternalStore(subscribeView, get, get);
  const fb = () => (typeof fallback === "function" ? (fallback as () => T)() : fallback);
  const set = useCallback<Setter<T>>(
    (next) => {
      const cur = readView<T>(surface, key, backend);
      const prev = cur === undefined ? fb() : cur;
      writeView(surface, key, typeof next === "function" ? (next as (p: T) => T)(prev) : next, backend);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [surface, key, backend],
  );
  return [raw === undefined ? fb() : raw, set];
}

/** Ansicht, deren gemerkter Stand dem Konto folgt (Board/Tabelle, Sortierung, Gruppierung, Spalten …), je Fläche */
export function useViewPref<T>(key: string, fallback: T | (() => T)): [T, Setter<T>] {
  return useViewState(key, fallback, accountBackend);
}
