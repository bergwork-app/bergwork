// Gemerkter Ansichtszustand (Rückmeldung 20.11.2026: Scrollposition und Aufklappen immer merken):
// Auf-/Zugeklapptes und Scrollstellen je Ansicht, auch über Neustarts. Nur Bequemlichkeit dieses Geräts – liegt im
// Speicher des Fensters (localStorage); fehlt der (privat, gesperrt), gilt es nur für diese Sitzung.
//
// Ein Helfer für allen Gerätespeicher der Oberfläche (Wahrheitsquellen-Plan Schritt 12, Karte #7): Fenstergröße,
// Spaltenbreiten, aufgeklappte Bäume, zuletzt offene Seite, Vorschau-Stufe, Benachrichtigungsziele, Filter. Eine Regel
// (Schritt 9, Karte #6): Filter gelten je Gerät (hier), Ansichten (Board/Tabelle, Sortierung, Gruppierung) übers Konto
// (`ui/useAccountPref.ts`). Schlüssel bleiben, wie sie die einzelnen Stellen schon hatten – gemerkte Werte gelten weiter.
// Gezeigt wird je Fenster bzw. Tab (ui/ansicht.ts, Rückmeldung 24.11.2026): das Gemerkte ist nur der Startwert, ein anderes
// Fenster stellt nichts um.

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { MAIN_VIEW, deviceBackend, setViewValue, useViewState, useViewSurface, viewValue } from "./ansicht";

const PREFIX = "bergwork-projects:ui:";
const SCROLL_KEY = `${PREFIX}scroll`;
const MAX_SCROLL_KEYS = 300;

// ---------------------------------------------------------------- Gerätespeicher (ein Helfer für alle Stellen)

/** Schlüssel unter dem gemeinsamen Präfix der Oberfläche (`bergwork-projects:ui:…`) */
export const uiKey = (key: string) => PREFIX + key;

/** Was in dieser Sitzung nicht in den Speicher kam (privat, voll): gilt bis zum Schließen; null = entfernt */
const session = new Map<string, string | null>();
const listeners = new Set<() => void>();

/** Auf Änderungen im Gerätespeicher hören (alle Schlüssel) */
export const subscribeDevice = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Gemerkter Text dieses Geräts unter genau diesem Schlüssel (null = nichts gemerkt) */
export function deviceText(key: string): string | null {
  if (session.has(key)) return session.get(key)!;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Text merken (null = vergessen); ohne Speicher nur für diese Sitzung */
export function setDeviceText(key: string, text: string | null) {
  try {
    if (text === null) localStorage.removeItem(key);
    else localStorage.setItem(key, text);
    session.delete(key);
  } catch {
    session.set(key, text);
  }
  for (const l of listeners) l();
}

const parsed = new Map<string, { raw: string; value: unknown }>();

/** Gemerkter JSON-Wert (kaputt oder nie gemerkt: `fallback`); derselbe Stand liefert dasselbe Objekt */
export function deviceValue<T>(key: string, fallback: T): T {
  const raw = deviceText(key);
  if (raw === null) return fallback;
  const hit = parsed.get(key);
  if (hit && hit.raw === raw) return hit.value as T;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fallback;
  }
  parsed.set(key, { raw, value });
  return value as T;
}

/** JSON-Wert merken (undefined = vergessen) */
export const setDeviceValue = (key: string, value: unknown) => setDeviceText(key, value === undefined ? null : JSON.stringify(value));

/** Gemerkter Wert als Zustand: alle Stellen mit demselben Schlüssel sehen jede Änderung sofort */
export function useDeviceValue<T>(key: string, fallback: T): [T, (next: T | ((prev: T) => T)) => void] {
  const raw = useSyncExternalStore(subscribeDevice, () => deviceText(key), () => deviceText(key));
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo(() => (raw === null ? fallback : deviceValue(key, fallback)), [raw, key]);
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const prev = deviceValue(key, fallbackRef.current);
      setDeviceValue(key, typeof next === "function" ? (next as (p: T) => T)(prev) : next);
    },
    [key],
  );
  return [value, set];
}

/** Zustand, der sich gemerkt wird (je Schlüssel; wechselt der Schlüssel, gilt dessen Stand) */
export function useRemembered<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  // je Fenster bzw. Tab (ui/ansicht.ts), Startwert und gemerkt im Gerätespeicher unter demselben Schlüssel
  return useViewState<T>(uiKey(key), initial, deviceBackend);
}

/** Viele kleine Einträge unter einem Schlüssel, die ältesten fallen heraus; gespeichert gebündelt nach `delayMs` */
export function boundedMap<V>(key: string, max: number, delayMs: number) {
  let map: Record<string, V> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const all = (): Record<string, V> => {
    if (!map) {
      const v = deviceValue<unknown>(key, null);
      map = v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, V>) } : {};
    }
    return map;
  };
  return {
    all,
    get: (k: string): V | undefined => all()[k],
    set(k: string, value: V | undefined) {
      const m = all();
      delete m[k];
      if (value !== undefined) m[k] = value;
      const keys = Object.keys(m);
      for (const x of keys.slice(0, Math.max(0, keys.length - max))) delete m[x];
      clearTimeout(timer);
      if (delayMs <= 0) setDeviceValue(key, m);
      else timer = setTimeout(() => setDeviceValue(key, m), delayMs);
    },
  };
}

// ---------------------------------------------------------------- Scrollstellen

const scrolls = boundedMap<number>(SCROLL_KEY, MAX_SCROLL_KEYS, 400);

/** Gemerkte Scrollstelle (für Tests und eigene Listen); je Fenster bzw. Tab, Startwert die zuletzt gemerkte */
export const rememberedScroll = (key: string, surface: string = MAIN_VIEW): number => viewValue(surface, `scroll:${key}`, () => scrolls.get(key) ?? 0);

export function rememberScroll(key: string, top: number, surface: string = MAIN_VIEW) {
  setViewValue(surface, `scroll:${key}`, top > 0 ? Math.round(top) : 0, true);
  scrolls.set(key, top > 0 ? Math.round(top) : undefined);
}

/**
 * Ref für einen Scroll-Container: stellt die gemerkte Stelle wieder her (auch bei nachträglich gezeichneten,
 * gefensterten Listen – einige Bilder lang, bis die Höhe reicht) und merkt jede Änderung. Verträgt, dass React die Ref
 * bei jedem Zeichnen neu setzt (zusammengesetzte Refs): wiederhergestellt wird nur bei neuem Element oder Schlüssel.
 */
export function useRememberedScroll(key: string): (el: HTMLElement | null) => void {
  const surface = useViewSurface();
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const keyRef = useRef(key);
  keyRef.current = key;
  const last = useRef<{ el: HTMLElement | null; key: string }>({ el: null, key: "" });
  const restore = (el: HTMLElement, k: string) => {
    const want = rememberedScroll(k, surfaceRef.current);
    let tries = 0;
    const step = () => {
      if (last.current.el !== el || last.current.key !== k) return;
      el.scrollTop = want;
      tries += 1;
      if (Math.abs(el.scrollTop - want) > 2 && tries < 20) requestAnimationFrame(step);
    };
    if (want > 0) requestAnimationFrame(step);
    else el.scrollTop = 0;
  };
  // Schlüssel wechselt bei gleichem Element (anderer Ordner, anderes Projekt): dessen Stelle
  useEffect(() => {
    const el = last.current.el;
    if (el && last.current.key !== key) {
      last.current = { el, key };
      restore(el, key);
    }
  }, [key]);
  return useCallback((el: HTMLElement | null) => {
    if (!el || (last.current.el === el && last.current.key === keyRef.current)) return;
    if (last.current.el !== el) el.addEventListener("scroll", () => last.current.el === el && rememberScroll(last.current.key, el.scrollTop, surfaceRef.current), { passive: true });
    last.current = { el, key: keyRef.current };
    restore(el, keyRef.current);
  }, []);
}

/** Mehrere Refs zu einer (z. B. Ablagezone + Scrollstelle) */
export function mergeRefs<T>(...refs: (((el: T | null) => void) | { current: T | null } | null | undefined)[]): (el: T | null) => void {
  return (el) => {
    for (const r of refs) {
      if (typeof r === "function") r(el);
      else if (r) r.current = el;
    }
  };
}

// ---------------------------------------------------------------- Viele kleine Werte (je Eintrag, begrenzt)

const VALUES_KEY = `${PREFIX}values`;
const MAX_VALUES = 300;
const values = boundedMap<unknown>(VALUES_KEY, MAX_VALUES, 300);

/** Gemerkter Wert je Eintrag (z. B. aufgeklappte Nachrichten je Konversation); undefined = nie gemerkt. Je Fenster bzw. Tab */
export const recall = <T>(key: string, surface: string = MAIN_VIEW): T | undefined => viewValue(surface, `wert:${key}`, () => values.get(key)) as T | undefined;

/** Wert je Eintrag merken – die ältesten fallen nach 300 Einträgen heraus */
export function remember(key: string, value: unknown, surface: string = MAIN_VIEW) {
  setViewValue(surface, `wert:${key}`, value);
  values.set(key, value);
}
