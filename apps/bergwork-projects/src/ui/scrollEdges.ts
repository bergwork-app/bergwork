// Waagrecht scrollende Leisten (Reiter, Filter, Segmente): Ränder blenden aus, solange dort noch etwas liegt,
// das Mausrad scrollt quer, und das gewählte Element wird ganz in Sicht geholt (nicht unter die Ausblendung).

import { useCallback, useRef, useState } from "react";

export interface Edges {
  start: boolean;
  end: boolean;
}

/** const [ref, edges] = useScrollEdges(); <div ref={ref} className="app-fade-x"> – setzt data-edge-start/-end */
export function useScrollEdges<T extends HTMLElement>() {
  const [edges, setEdges] = useState<Edges>({ start: false, end: false });
  const last = useRef<Edges>(edges);
  const cleanup = useRef<(() => void) | null>(null);
  const node = useRef<T | null>(null);
  const ref = useCallback((el: T | null) => {
    // dasselbe Element erneut (Ref-Funktion neu erzeugt): nichts tun – sonst Zustand im Commit → Endlosschleife
    if (el && el === node.current) return;
    cleanup.current?.();
    cleanup.current = null;
    node.current = el;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      el.toggleAttribute("data-edge-start", start);
      el.toggleAttribute("data-edge-end", end);
      if (last.current.start === start && last.current.end === end) return;
      last.current = { start, end };
      setEdges(last.current);
    };
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    // erste Messung nach dem Commit (kein setState während React Refs setzt)
    const raf = requestAnimationFrame(update);
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
    cleanup.current = () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", wheel);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  return [ref, edges] as const;
}

/** Holt `el` ganz in den sichtbaren Bereich seiner waagrechten Leiste, mit Abstand zur Randausblendung */
export function revealInStrip(el: HTMLElement | null | undefined, margin = 32, smooth = true) {
  const strip = el?.parentElement;
  if (!el || !strip || strip.scrollWidth <= strip.clientWidth) return;
  const left = el.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
  const right = left + el.getBoundingClientRect().width;
  let to = strip.scrollLeft;
  if (left - margin < strip.scrollLeft) to = left - margin;
  else if (right + margin > strip.scrollLeft + strip.clientWidth) to = right + margin - strip.clientWidth;
  // nahe am Anfang/Ende ganz hin, damit dort keine Ausblendung über dem Element liegt
  const max = strip.scrollWidth - strip.clientWidth;
  to = to < margin ? 0 : to > max - margin ? max : to;
  if (Math.abs(to - strip.scrollLeft) > 0.5) strip.scrollTo({ left: to, behavior: smooth ? "smooth" : "auto" });
}

/** Elemente einer Leiste, die nicht ganz sichtbar sind (für ein „Mehr“-Menü) */
export function hiddenInStrip(strip: HTMLElement | null, margin = 16): HTMLElement[] {
  if (!strip) return [];
  const box = strip.getBoundingClientRect();
  return [...strip.children].filter((c): c is HTMLElement => {
    const r = c.getBoundingClientRect();
    return r.left < box.left + margin - 1 || r.right > box.right - margin + 1;
  });
}
