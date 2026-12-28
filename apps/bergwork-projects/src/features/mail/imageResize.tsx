// Bildgröße im Mail-Editor ändern (#266, Rückmeldung 27.11.2026: die Bildgröße lässt sich nicht ändern, vor allem in der Signatur),
// wie Outlook: Bild anklicken → Rahmen mit Anfassern an den Ecken, Ziehen ändert die Größe bei festem Seitenverhältnis
// (Outlook lässt Ecken nie verzerren, auch nicht mit Umschalt); Rechtsklick → Klein (25 %), Mittel (50 %), Optimale Größe,
// Originalgröße (Outlook im Web: Small/Medium/Best fit/Full size). Tastatur: Bild auswählen (Klick bzw. Umschalt+Pfeil),
// dann + / − in Schritten von 10 %, Esc hebt die Auswahl auf. Nur die Anzeigegröße ändert sich (`width`/`height` als
// Attribut und im Stil, damit Outlook, OWA und Handy-Mail dieselbe Größe zeigen); die Bilddaten bleiben unverändert.
// Rahmen und Menü liegen außerhalb des Editors (Portal), damit sein HTML nur das Bild selbst trägt.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { t } from "../../i18n";
import "../../i18n/mail-bild";

const MIN = 16;
const MAX = 4000;
const STEP = 0.1;

/** Seitenverhältnis des Bildes (Höhe/Breite): aus den Bilddaten, sonst aus der jetzigen Anzeige */
function ratioOf(img: HTMLImageElement): number {
  if (img.naturalWidth && img.naturalHeight)
    return img.naturalHeight / img.naturalWidth;
  const r = img.getBoundingClientRect();
  return r.width ? r.height / r.width : 1;
}

/** Anzeigegröße setzen – Attribute und Stil, wie Outlook sie schreibt; die Höhe folgt dem Seitenverhältnis */
export function setImageWidth(img: HTMLImageElement, width: number): void {
  const w = Math.round(Math.max(MIN, Math.min(MAX, width)));
  const h = Math.max(1, Math.round(w * ratioOf(img)));
  img.setAttribute("width", String(w));
  img.setAttribute("height", String(h));
  img.style.width = `${w}px`;
  img.style.height = `${h}px`;
}

const naturalWidth = (img: HTMLImageElement) =>
  img.naturalWidth || img.getBoundingClientRect().width;

type Corner = "nw" | "ne" | "sw" | "se";

export function useImageResize(
  root: RefObject<HTMLElement>,
  onChange: () => void,
): ReactNode {
  const [sel, setSelState] = useState<HTMLImageElement | null>(null);
  // Ereignisse lesen die Auswahl synchron (preventDefault muss im Ereignis selbst fallen)
  const selRef = useRef<HTMLImageElement | null>(null);
  const setSel = useCallback((img: HTMLImageElement | null) => {
    selRef.current = img;
    setSelState(img);
  }, []);
  const [, setTick] = useState(0);
  const menu = useMenu();
  const redraw = useCallback(() => setTick((n) => n + 1), []);

  // Breite für „Optimale Größe“: Inhaltsbreite des Editors, höchstens die Bildbreite
  const fitWidth = (img: HTMLImageElement) => {
    const el = root.current;
    if (!el) return naturalWidth(img);
    const cs = getComputedStyle(el);
    const inner =
      el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    return Math.min(naturalWidth(img), inner);
  };
  const apply = (img: HTMLImageElement, width: number) => {
    setImageWidth(img, width);
    onChange();
    redraw();
  };
  const sizes = (img: HTMLImageElement): MenuEntry[] => [
    {
      label: t("bild.small"),
      onSelect: () => apply(img, naturalWidth(img) * 0.25),
    },
    {
      label: t("bild.medium"),
      onSelect: () => apply(img, naturalWidth(img) * 0.5),
    },
    { label: t("bild.fit"), onSelect: () => apply(img, fitWidth(img)) },
    { label: t("bild.full"), onSelect: () => apply(img, naturalWidth(img)) },
  ];

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const imgOf = (target: EventTarget | null) =>
      target instanceof HTMLImageElement && el.contains(target) ? target : null;
    // Bild als einzelnes Element markieren (Tippen ersetzt es wie in Outlook, + / − ändern die Größe)
    const selectNode = (img: HTMLImageElement) => {
      const range = document.createRange();
      range.selectNode(img);
      const s = window.getSelection();
      s?.removeAllRanges();
      s?.addRange(range);
    };
    const onClick = (e: MouseEvent) => {
      const img = imgOf(e.target);
      if (img) selectNode(img);
      setSel(img);
    };
    const onSelection = () => {
      const s = window.getSelection();
      if (!s?.rangeCount) return;
      const r = s.getRangeAt(0);
      const node =
        r.startContainer === r.endContainer && r.endOffset - r.startOffset === 1
          ? r.startContainer.childNodes[r.startOffset]
          : null;
      const img =
        node instanceof HTMLImageElement && el.contains(node) ? node : null;
      if (img) setSel(img);
      else if (selRef.current && el.contains(r.commonAncestorContainer))
        setSel(null);
    };
    const onKey = (e: KeyboardEvent) => {
      const cur = selRef.current;
      if (!cur) return;
      if (!el.contains(cur)) return setSel(null);
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") {
        e.preventDefault();
        e.stopPropagation();
        const grow = e.key === "+" || e.key === "=";
        setImageWidth(
          cur,
          cur.getBoundingClientRect().width * (grow ? 1 + STEP : 1 - STEP),
        );
        onChange();
        redraw();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        const range = document.createRange();
        range.setStartAfter(cur);
        range.collapse(true);
        const s = window.getSelection();
        s?.removeAllRanges();
        s?.addRange(range);
        setSel(null);
      }
    };
    // Fokus verlässt den Editor (Klick daneben, Tab) → Auswahl weg; ins Größenmenü bzw. beim Fensterwechsel bleibt sie
    const onFocusOut = (e: FocusEvent) => {
      const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (!selRef.current || (to && (el.contains(to) || to.closest('.ir-frame, [role="menu"]'))) || !document.hasFocus()) return;
      setSel(null);
    };
    const onContext = (e: MouseEvent) => {
      const img = imgOf(e.target);
      if (!img) return;
      e.preventDefault();
      selectNode(img);
      setSel(img);
      menu.openAt(e, () => sizes(img), t("bild.size"));
    };
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKey, true);
    el.addEventListener("contextmenu", onContext);
    document.addEventListener("selectionchange", onSelection);
    el.addEventListener("focusout", onFocusOut);
    return () => {
      el.removeEventListener("focusout", onFocusOut);
      el.removeEventListener("click", onClick);
      el.removeEventListener("keydown", onKey, true);
      el.removeEventListener("contextmenu", onContext);
      document.removeEventListener("selectionchange", onSelection);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  // Rahmen folgt dem Bild (Scrollen, Fenstergröße, Tippen davor, Bild lädt nach)
  useEffect(() => {
    if (!sel) return;
    const on = () => redraw();
    window.addEventListener("scroll", on, true);
    window.addEventListener("resize", on);
    const ro = new ResizeObserver(on);
    ro.observe(sel);
    if (root.current) ro.observe(root.current);
    const mo = root.current
      ? new MutationObserver(() => (sel.isConnected ? on() : setSel(null)))
      : null;
    if (mo && root.current)
      mo.observe(root.current, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    return () => {
      window.removeEventListener("scroll", on, true);
      window.removeEventListener("resize", on);
      ro.disconnect();
      mo?.disconnect();
    };
  }, [sel, root, redraw, setSel]);

  const startDrag =
    (corner: Corner) => (e: ReactPointerEvent<HTMLSpanElement>) => {
      if (!sel || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const x0 = e.clientX;
      const y0 = e.clientY;
      const r0 = sel.getBoundingClientRect();
      const ratio = r0.width ? r0.height / r0.width : 1;
      // linke bzw. obere Ecken wachsen nach außen; es zählt die stärkere Richtung (waagrecht oder senkrecht)
      const sx = corner === "ne" || corner === "se" ? 1 : -1;
      const sy = corner === "sw" || corner === "se" ? 1 : -1;
      const move = (ev: PointerEvent) => {
        const dx = sx * (ev.clientX - x0);
        const dy = (sy * (ev.clientY - y0)) / (ratio || 1);
        setImageWidth(sel, r0.width + (Math.abs(dx) >= Math.abs(dy) ? dx : dy));
        redraw();
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        onChange();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    };

  const r = sel?.isConnected ? sel.getBoundingClientRect() : null;
  return createPortal(
    <>
      {r && r.width > 0 && (
        <div
          className="ir-frame"
          style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
          aria-hidden
        >
          {(["nw", "ne", "sw", "se"] as const).map((c) => (
            <span
              key={c}
              className={`ir-handle is-${c}`}
              onPointerDown={startDrag(c)}
            />
          ))}
        </div>
      )}
      {menu.element}
    </>,
    document.body,
  );
}
