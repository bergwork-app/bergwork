// Einstellung, die dem Microsoft-Konto folgt (domain/account-prefs.ts): wie useState, gemerkt und auf allen Geräten
// gleich, in allen offenen Fenstern sofort. Ansichten (Board/Tabelle, Gruppierung, Kalender, Sortierung) nicht hiermit,
// sondern mit `useViewPref` (ui/ansicht.ts): je Fenster bzw. Tab, das Konto ist dort nur der gemerkte Startwert.

import { useCallback, useSyncExternalStore } from "react";
import { accountPrefs } from "../domain/account-prefs";

export function useAccountPref<T>(key: string, fallback: T | (() => T)): [T, (next: T) => void] {
  const prefs = accountPrefs();
  const raw = useSyncExternalStore(prefs.subscribe, () => prefs.get(key) as T | undefined);
  const set = useCallback((next: T) => prefs.set(key, next), [prefs, key]);
  return [raw === undefined ? (typeof fallback === "function" ? (fallback as () => T)() : fallback) : raw, set];
}

/** Mehrere Felder mit gemeinsamem Anfang als ein Objekt (z. B. Gelesen-Stand je Kanal) – wie ein kleiner Store */
export function prefMap<T>(prefix: string) {
  const prefs = accountPrefs();
  const get = () => prefs.group(prefix) as Record<string, T>;
  return {
    get,
    set(next: Record<string, T>) {
      const now = get();
      for (const k of Object.keys(now)) if (!(k in next)) prefs.remove(prefix + k);
      for (const [k, v] of Object.entries(next)) if (now[k] !== v) prefs.set(prefix + k, v);
    },
    use: () => useSyncExternalStore(prefs.subscribe, get, get),
  };
}
