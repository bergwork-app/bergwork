// Blatt von unten (Handy-Etappe 1) – iOS Sheet / Material „Modal Bottom Sheet“: Ablegegriff oben, nach unten
// ziehen oder neben das Blatt tippen schließt, Zurück-Taste/-Geste schließt (Zurück-Stapel), sicherer Bereich unten.
// Inhalt scrollt im Blatt; höchstens bis 24 px unter den oberen Rand. Nachgeladen (nicht im Startpfad).

import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBackLayer } from "./backStack";
import "./touch.css";

/** Ab so viel Zug nach unten (bzw. schnellem Wisch) schließt das Blatt */
const CLOSE_DRAG = 80;

export function Sheet(props: {
  /** Name für Bildschirmleser (Titel des Blatts) */
  label: string;
  onClose: () => void;
  children: ReactNode;
  /** Kopf unter dem Griff (Titel, Objektkopf, Zurück einer Unterseite) */
  head?: ReactNode;
  /** volle Höhe statt nach Inhalt */
  full?: boolean;
  className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const live = useRef(props.onClose);
  live.current = props.onClose;
  useBackLayer(true, props.onClose);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      live.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (prev && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, []);

  // Am Griff bzw. Kopf nach unten ziehen: Blatt folgt dem Finger, losgelassen schließt es ab CLOSE_DRAG
  const drag = (e: ReactPointerEvent) => {
    const el = panel.current;
    if (!el || (e.target as Element).closest("button, input, a")) return;
    const y0 = e.clientY;
    const t0 = performance.now();
    let dy = 0;
    el.style.transition = "none";
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      el.style.transform = dy ? `translateY(${dy}px)` : "";
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      el.style.transition = "";
      const fast = dy > 24 && dy / Math.max(1, performance.now() - t0) > 0.6;
      if (dy > CLOSE_DRAG || fast) live.current();
      else el.style.transform = "";
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return createPortal(
    <div className="bw-sheet-scrim" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        ref={panel}
        className={`bw-sheet${props.full ? " is-full" : ""}${props.className ? ` ${props.className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.label}
        tabIndex={-1}
      >
        <div className="bw-sheet-top" onPointerDown={drag}>
          <span className="bw-sheet-grip" aria-hidden />
          {props.head}
        </div>
        <div className="bw-sheet-body">{props.children}</div>
      </div>
    </div>,
    document.body,
  );
}
