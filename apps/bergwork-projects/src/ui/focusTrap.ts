// Tab-Falle für alles, was sich über die App legt (Fenster, Center Peek, Datei-Vollansicht; WAI-ARIA Dialog Pattern):
// Tab und Umschalt Tab laufen im Fenster rundum statt in die Liste dahinter. Ein Baustein statt je Fenster eigener Listen.

import { useEffect, type RefObject } from "react";
import { overlayOpen } from "./keys";

const TABBABLE = "a[href], button, input, textarea, select, summary, [tabindex], [contenteditable='true']";

/** Per Tab erreichbare Elemente in `root`, in Dokumentreihenfolge (sichtbar, nicht gesperrt, nicht tabindex=-1) */
export function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute("disabled") && !el.closest("[inert], [aria-hidden='true']") && el.getClientRects().length > 0,
  );
}

/**
 * Für einen keydown-Zuhörer: hält Tab in `root`. Liefert true, wenn er den Fokus selbst gesetzt hat. Steht der Fokus
 * noch außerhalb (Fenster eben geöffnet, Klick daneben), holt Tab ihn hinein.
 */
export function trapTab(e: KeyboardEvent, root: HTMLElement | null): boolean {
  if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey || !root) return false;
  const items = tabbables(root);
  const active = document.activeElement;
  if (!items.length) {
    e.preventDefault();
    root.focus({ preventScroll: true });
    return true;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const inside = active instanceof Node && root.contains(active);
  if (!inside || active === root) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return true;
  }
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
    return true;
  }
  if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/**
 * Tab-Falle für eine Ebene, die über der Hülle liegt, ohne ein `Dialog` zu sein (Einrichtung beim ersten Start).
 * Liegt ein Fenster oder Menü darüber, hält dessen eigene Falle.
 */
export function useTabTrap(ref: RefObject<HTMLElement>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!overlayOpen()) trapTab(e, ref.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ref]);
}
