// Farben der Fläche für Mails im Dunkelmodus (domain/mail-farben.ts): berechnete Token-Werte (im srcdoc und beim
// Bereinigen gibt es keine CSS-Variablen) und je Mail „Original hell anzeigen“ für diese Sitzung (Sonnen-Knopf).

import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { Farben } from "../../domain/mail-farben";
import { useTheme } from "../../shell/theme";

/** Farbe eines CSS-Ausdrucks (auch var()/color-mix()) als berechneter Wert */
function resolve(expr: string, prop: "color" | "backgroundColor" = "color"): string {
  if (typeof document === "undefined") return "";
  const el = document.createElement("span");
  el.style[prop] = expr;
  el.style.display = "none";
  document.body.appendChild(el);
  const v = getComputedStyle(el)[prop];
  el.remove();
  return v;
}

const transparent = (c: string) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);

/** Hintergrund, auf dem ein Element tatsächlich steht (erster nicht durchsichtiger Vorfahr) */
function wirksamerGrund(el: HTMLElement | null): string {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const c = getComputedStyle(n).backgroundColor;
    if (!transparent(c)) return c;
  }
  return resolve("var(--ui-bg-view)");
}

/**
 * Farben für eine Mail an dieser Stelle: im Dunkelmodus Grund, Schrift und Stahlblau der Fläche (gemessen, auch getönte
 * eigene Karten), im Hellmodus null (die Mail bleibt, wie sie ist)
 */
export function useMailFarben(ref: RefObject<HTMLElement | null>): Farben | null {
  const [theme] = useTheme();
  const [farben, setFarben] = useState<Farben | null>(null);
  useLayoutEffect(() => {
    if (theme !== "dark") return setFarben(null);
    const el = ref.current;
    const next = { bg: wirksamerGrund(el), fg: el ? getComputedStyle(el).color : resolve("var(--ui-fg-primary)"), link: resolve("var(--app-accent)") };
    setFarben((cur) => (cur && cur.bg === next.bg && cur.fg === next.fg && cur.link === next.link ? cur : next));
  }, [theme, ref]);
  return theme === "dark" ? farben : null;
}

/** Dunkelmodus an? (ohne Messung: zum Ein- und Ausblenden des Sonnen-Knopfs) */
export const useDunkel = () => useTheme()[0] === "dark";

// ---------------------------------------------------------------- „Original hell anzeigen“ je Mail (Sitzung)

const hell = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

export function useOriginalHell(id: string): [boolean, () => void] {
  const on = useSyncExternalStore(subscribe, () => hell.has(id), () => false);
  return [
    on,
    () => {
      if (hell.has(id)) hell.delete(id);
      else hell.add(id);
      for (const l of listeners) l();
    },
  ];
}
