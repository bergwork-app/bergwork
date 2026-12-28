// Breite eines Elements (für Spalten, die bei wenig Platz einklappen). Rückgabe: [Callback-Ref, Breite]

import { useLayoutEffect, useState } from "react";
import { usePaneSlack } from "../../store/nav";

export function useWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1200));
  useLayoutEffect(() => {
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  // aufgeklappte Tab-Leiste: Anordnung der zugeklappten Breite behalten (store/nav.ts `usePaneSlack`)
  return [setEl, width + usePaneSlack()] as const;
}
