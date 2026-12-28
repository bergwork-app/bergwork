// Wischzeile (Handy-Etappe 2) – Muster aus Outlook/Spark/Apple Mail: Zeile mit dem Finger seitwärts ziehen, darunter
// erscheint die Aktion der Richtung (Symbol + Wort auf Farbfläche). Ab der Schwelle rastet sie ein (kurze Vibration),
// Loslassen führt sie aus; darunter federt die Zeile zurück. Senkrecht scrollt die Liste wie immer (touch-action:
// pan-y), erst ein klar waagrechter Zug wird zum Wischen. Nur Finger – Maus und Stift ziehen weiter wie am Desktop.
// Jede Aktion ist zusätzlich im Menü bzw. in der Auswahlleiste erreichbar (Wischen ist nur eine Abkürzung).

import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

export interface SwipeAction {
  label: string;
  icon: ReactNode;
  /** Farbe der Fläche: `done` (Grün), `assign` (Akzent), `danger` (Rot), `neutral` */
  tone: "done" | "assign" | "danger" | "neutral";
  run: () => void;
}

/** Ab diesem Anteil der Breite (höchstens 120 px) gilt der Wisch */
const COMMIT = 0.32;
const COMMIT_MAX = 120;
/** so weit muss der Finger waagrecht gehen, bevor die Zeile mitgeht (sonst Scrollen bzw. Tippen) */
const START = 12;

export function SwipeRow(props: {
  children: ReactNode;
  /** nach rechts wischen (Aktion erscheint links) */
  start?: SwipeAction;
  /** nach links wischen (Aktion erscheint rechts) */
  end?: SwipeAction;
  disabled?: boolean;
  className?: string;
}) {
  const [dx, setDx] = useState(0);
  const [armed, setArmed] = useState(false);
  const [settling, setSettling] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const swiped = useRef(false);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (props.disabled || e.pointerType !== "touch" || !e.isPrimary || (!props.start && !props.end)) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const width = box.current?.offsetWidth || 360;
    const limit = Math.min(COMMIT_MAX, width * COMMIT);
    let mode: "wait" | "swipe" | "off" = "wait";
    let last = 0;
    let hit = false;
    swiped.current = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const mx = ev.clientX - x0;
      const my = ev.clientY - y0;
      if (mode === "wait") {
        if (Math.abs(my) > START && Math.abs(my) >= Math.abs(mx)) return stop();
        if (Math.abs(mx) < START) return;
        if ((mx > 0 && !props.start) || (mx < 0 && !props.end)) return stop();
        mode = "swipe";
        swiped.current = true;
        setSettling(false);
      }
      // über die Schwelle hinaus gedämpft (Gummiband)
      const sign = Math.sign(mx);
      const abs = Math.abs(mx) - START;
      last = sign * (abs <= limit ? abs : limit + (abs - limit) * 0.35);
      const now = Math.abs(last) >= limit;
      if (now !== hit) {
        hit = now;
        if (now) navigator.vibrate?.(8);
        setArmed(now);
      }
      setDx(last);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      mode = "off";
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const was = mode;
      stop();
      if (was !== "swipe") return;
      const action = last > 0 ? props.start : props.end;
      setSettling(true);
      setDx(0);
      setArmed(false);
      if (hit && action) action.run();
    };
    const cancel = () => {
      stop();
      setSettling(true);
      setDx(0);
      setArmed(false);
    };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  const action = dx > 0 ? props.start : dx < 0 ? props.end : undefined;
  return (
    <div
      ref={box}
      className={`bw-swipe${dx ? " is-moving" : ""}${props.className ? ` ${props.className}` : ""}`}
      onPointerDown={down}
      onClickCapture={(e) => {
        // der Klick nach einem Wisch gehört nicht zur Zeile
        if (!swiped.current) return;
        swiped.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {action && (
        <div className={`bw-swipe-under is-${action.tone}${dx > 0 ? " is-start" : " is-end"}${armed ? " is-armed" : ""}`} aria-hidden>
          <span className="bw-swipe-act">
            {action.icon}
            <span>{action.label}</span>
          </span>
        </div>
      )}
      <div className={`bw-swipe-top${settling ? " is-settling" : ""}`} style={dx ? { transform: `translateX(${dx}px)` } : undefined} onTransitionEnd={() => setSettling(false)}>
        {props.children}
      </div>
    </div>
  );
}
