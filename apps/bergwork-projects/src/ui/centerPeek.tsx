// Notion „Center Peek“: ein Objekt (Aufgabe, Termin, Vorlage) öffnet als zentrierte Seite über der Liste.
// Esc oder Klick daneben schließt, ←/→ blättert durch die Liste dahinter, Vollbild-Schalter (gemerkt).
// Mobil ist es ein Vollbild-Blatt. Der Seitenkopf der Inhalte ist `PeekHead` (holt sich Blättern und Vollbild).

import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Maximize2, Minimize2 } from "./icons";
import { IconBtn, PopupHead } from "./primitives";
import { t as tr } from "../i18n";
import { overlayOpen } from "./keys";
import { accountPrefs } from "../domain/account-prefs";
import { trapTab } from "./focusTrap";
import { portalFence } from "./portalFence";

const FULL_KEY = "bergwork:peek-full";

interface PeekFrame {
  full: boolean;
  toggleFull: () => void;
  /** -1 / +1; fehlt = kein Blättern (Liste leer oder nur ein Eintrag) */
  step?: (dir: -1 | 1) => void;
  canPrev: boolean;
  canNext: boolean;
}

const Frame = createContext<PeekFrame | null>(null);

/** Läuft der Inhalt gerade als Center Peek? (sonst Side-Peek bzw. mobile Seite) */
export const useCenterPeek = () => useContext(Frame);

/**
 * Inhalt läuft als eigenes Fenster (shell/ItemWindow.tsx, #298): der Seitenkopf ist dann die Titelleiste – Ziehen auf
 * freien Stellen, rechts die Fensterknöpfe statt Schließen und Vollbild
 */
export const ItemWindowFrame = createContext<{ drag?: (e: ReactMouseEvent) => void; controls: ReactNode } | null>(null);
export const useItemWindow = () => useContext(ItemWindowFrame);

/** Vollbild gemerkt (folgt dem Konto, je PC/Handy) */
const readFull = () => accountPrefs().get(FULL_KEY) === true;

/** Tastatur gehört gerade jemand anderem (Eingabe, Menü, Dialog darüber)? */
function busy(target: EventTarget | null) {
  const t = target as HTMLElement | null;
  return !!t?.closest?.("input, textarea, select, [contenteditable='true']") || overlayOpen();
}

export function CenterPeek(props: {
  label: string;
  onClose: () => void;
  /** Blättern in der Liste dahinter; `index`/`count` steuern, ob es weitergeht */
  onStep?: (dir: -1 | 1) => void;
  index?: number;
  count?: number;
  children: ReactNode;
  className?: string;
}) {
  const [full, setFull] = useState(readFull);
  const ref = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // Fokus in die Seite, damit Tastenkürzel nicht die Liste dahinter treffen
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      // Tab bleibt in der Seite (nicht, solange ein Fenster oder Menü darüber liegt: dort hält dessen Falle)
      if (e.key === "Tab" && !overlayOpen()) return void trapTab(e, ref.current);
      if (e.ctrlKey || e.metaKey || e.altKey || busy(e.target)) return;
      const p = live.current;
      if (e.key === "Escape") p.onClose();
      else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && p.onStep) p.onStep(e.key === "ArrowLeft" ? -1 : 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // Capture: vor den Tastenkürzeln der Ansicht dahinter (Kalender blättert sonst die Woche)
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (prev && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, []);

  const toggleFull = () =>
    setFull((f) => {
      accountPrefs().set(FULL_KEY, !f);
      return !f;
    });

  const count = props.count ?? 0;
  const index = props.index ?? -1;
  const frame: PeekFrame = {
    full,
    toggleFull,
    step: props.onStep && count > 1 ? props.onStep : undefined,
    canPrev: index > 0,
    canNext: index >= 0 && index < count - 1,
  };

  return createPortal(
    <div
      className={`app-cpeek-backdrop${full ? " is-full" : ""}`}
      {...portalFence}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={props.label} className={`app-cpeek${full ? " is-full" : ""}${props.className ? ` ${props.className}` : ""}`}>
        <Frame.Provider value={frame}>{props.children}</Frame.Provider>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Kopf eines Inhalts, der als Center Peek oder als Seitenfläche läuft: der gemeinsame `PopupHead`, im Center Peek mit
 * Blättern (rechts) und Vollbild (direkt links neben Schließen)
 */
export function PeekHead(props: Omit<ComponentProps<typeof PopupHead>, "nav" | "expand">) {
  const f = useCenterPeek();
  const win = useContext(ItemWindowFrame);
  if (win)
    return (
      <div className="app-peek-winhead" onMouseDown={win.drag}>
        {/* ohne Fensterknöpfe (Web-Vorschau) bleibt Schließen im Kopf */}
        <PopupHead {...props} close={win.drag ? undefined : props.close} />
        {win.controls}
      </div>
    );
  return (
    <PopupHead
      {...props}
      nav={
        f?.step && (
          <>
            <IconBtn label={tr("common.previous")} shortcut="←" icon={<ChevronLeft size={16} />} disabled={!f.canPrev} onClick={() => f.step!(-1)} />
            <IconBtn label={tr("common.next2")} shortcut="→" icon={<ChevronRight size={16} />} disabled={!f.canNext} onClick={() => f.step!(1)} />
          </>
        )
      }
      expand={f ? { label: f.full ? tr("common.restoreDown") : tr("ui.fullScreen"), icon: f.full ? <Minimize2 size={15} /> : <Maximize2 size={15} />, on: f.full, onClick: f.toggleFull } : undefined}
    />
  );
}

/** Nachbar in einer Liste (für `onStep`), am Rand stehen bleiben */
export function stepIn<T>(list: T[], current: T | undefined, dir: -1 | 1): T | undefined {
  const i = current === undefined ? -1 : list.indexOf(current);
  if (i < 0) return list[0];
  return list[Math.max(0, Math.min(list.length - 1, i + dir))];
}
