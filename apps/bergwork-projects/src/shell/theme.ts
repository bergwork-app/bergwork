import { useEffect, useState } from "react";
import { accountPrefs } from "../domain/account-prefs";

type Theme = "dark" | "light";

function apply(theme: Theme) {
  document.documentElement.classList.toggle("hc-theme-light", theme === "light");
  document.documentElement.classList.toggle("hc-theme-dark", theme === "dark");
}

// Design folgt dem Konto (domain/account-prefs.ts, „Nur auf diesem Gerät“ wählbar)
// Ohne eigene Wahl dunkel; nur die Demo auf der Webseite startet hell (VITE_START_THEME, sites/bergwork/build.mjs)
const saved = (): Theme => ((accountPrefs().get("theme") ?? import.meta.env.VITE_START_THEME) === "light" ? "light" : "dark");
let current: Theme = saved();

/** Android-Gerät: Handy-Skala nach Material 3 (16/14/12, kein großer Titel) statt Apple (17/15/13, großer Titel) –
 * @bergwork/schliff/mobile.css `[data-os="android"]`, Größenabgleich 21.11.2026. Knapp gehalten (Startpfad-Budget). */
export const android = /Android/.test(navigator.userAgent);
if (typeof document !== "undefined") {
  apply(current);
  if (android) document.documentElement.dataset.os = "android";
}

/** Ruhige Bedienung (UI-Bibliothek „Schliff“, docs/DESIGN-SCHLIFF.md): Werkzeugleisten zeigen nur Ansicht, Suche
 * und Hauptaktion – Filter, Sortierung und Nebenbefehle liegen in Menüs, im Kontextmenü und hinter „…“. */
export const calmUi = true;

const listeners = new Set<(t: Theme) => void>();

// Anderes Gerät (Abgleich) oder anderes Fenster (domain/account-prefs.ts) hat umgestellt: sofort übernehmen
accountPrefs().subscribe(() => {
  if (saved() === current) return;
  current = saved();
  apply(current);
  for (const l of listeners) l(current);
});

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState(current);
  useEffect(() => {
    listeners.add(setTheme);
    return () => void listeners.delete(setTheme);
  }, []);
  return [
    theme,
    () => {
      accountPrefs().set("theme", current === "dark" ? "light" : "dark");
    },
  ];
}
