// Notion-Popover: angedockt an ein Element, schließt bei Klick daneben und Esc. Für Inhalte, die kein
// Listenmenü sind (Symbolwahl, Farbwahl, kleine Formulare). Listenmenüs bleiben bei ui/menu.tsx.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Search } from "./icons";
import type { TaskColor } from "../domain/types";
import { NamedIcon, PROJECT_ICONS, TASK_COLORS, colorVar, iconLabel } from "./primitives";
import { t } from "../i18n";
import { focusFirstIn, markExpanded, noteFocusReturn, triggerOf } from "./trigger";
import { portalFence } from "./portalFence";

type Rect = { left: number; top: number; right: number; bottom: number };

export function Popover(props: { anchor: Rect; onClose: () => void; children: ReactNode; className?: string; label: string; align?: "start" | "end"; trigger?: HTMLElement; keyboard?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  /** Klick in eigenen Inhalt – auch in verschachtelte Popover/Menüs, die per Portal woanders im DOM hängen */
  const inside = useRef(false);
  const { onClose, trigger, keyboard } = props;

  /** Fokus steht im Popover (nicht: daneben geklickt) – nur dann holt der Auslöser ihn beim Schließen zurück */
  const focusInside = useRef(false);
  // Per Tastatur geöffnet: Fokus ins Popover; beim Schließen zurück zum Auslöser, falls er sonst verloren ginge
  useEffect(() => {
    if (keyboard) focusFirstIn(ref.current);
    if (!trigger) return;
    const unmark = markExpanded(trigger, "dialog");
    return () => {
      unmark();
      noteFocusReturn(trigger);
      if (!focusInside.current) return;
      queueMicrotask(() => {
        const active = document.activeElement;
        if ((!active || active === document.body) && trigger.isConnected) trigger.focus({ preventScroll: true });
      });
    };
  }, [trigger, keyboard]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const margin = 8;
    let left = props.align === "end" ? props.anchor.right - w : props.anchor.left;
    left = Math.max(margin, Math.min(window.innerWidth - w - margin, left));
    let top = props.anchor.bottom + 4;
    if (top + h > window.innerHeight - margin) top = Math.max(margin, props.anchor.top - h - 4);
    setPos({ left, top });
  }, [props.anchor, props.align]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current || ref.current.contains(e.target as Node)) return;
      // Druck auf den eigenen Auslöser: dessen Klick schließt (Umschalten), nicht schließen und gleich wieder öffnen
      if (trigger && trigger.contains(e.target as Node)) return;
      // React meldet Ereignisse aus Portalen an die Vorfahren im React-Baum: erst danach entscheiden
      inside.current = false;
      setTimeout(() => {
        if (!inside.current) onClose();
      }, 0);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose, trigger]);

  return createPortal(
    <div ref={ref} role="dialog" aria-label={props.label} {...portalFence} onFocus={() => (focusInside.current = true)} onBlur={(e) => (focusInside.current = !!ref.current?.contains(e.relatedTarget as Node | null))} onPointerDownCapture={() => (inside.current = true)} className={`app-popover${props.className ? ` ${props.className}` : ""}`} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
      {props.children}
    </div>,
    document.body,
  );
}

/** const pop = usePopover(); <button onClick={(e) => pop.open(e.currentTarget)} /> {pop.render((close) => …)} */
export function usePopover() {
  const [state, setState] = useState<{ anchor: Rect; trigger: HTMLElement; keyboard: boolean } | null>(null);
  const current = useRef(state);
  current.current = state;
  const close = useCallback(() => {
    current.current = null;
    setState(null);
  }, []);
  const open = useCallback((el: HTMLElement) => {
    const { element, keyboard } = triggerOf(el);
    // Zweiter Klick auf denselben Auslöser schließt (WAI-ARIA Disclosure, Rückmeldung 20.11.2026)
    if (current.current?.trigger === element) return close();
    const r = el.getBoundingClientRect();
    setState({ anchor: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, trigger: element, keyboard });
  }, [close]);
  const render = (content: (close: () => void) => ReactNode, options: { label: string; className?: string; align?: "start" | "end" }) =>
    state ? (
      <Popover anchor={state.anchor} trigger={state.trigger} keyboard={state.keyboard} onClose={close} label={options.label} className={options.className} align={options.align}>
        {content(close)}
      </Popover>
    ) : null;
  return { open, close, render, isOpen: state !== null };
}

/**
 * Notion-Symbolwahl: Farbe oben, Suche, Raster aller Projektsymbole. Andere Symbolsätze (Status) über `icons`,
 * `labelOf` und `renderIcon`; `children` steht unter dem Raster (z. B. „Auf Standard“).
 */
export function IconPicker(props: {
  icon: string;
  color: TaskColor;
  onIcon: (icon: string) => void;
  onColor: (color: TaskColor) => void;
  icons?: string[];
  labelOf?: (name: string) => string;
  renderIcon?: (name: string, color: TaskColor) => ReactNode;
  /** Farbreihe zeigen (Status); Projektarten zeigen ihr Emoji und haben keine Farbe mehr (Studie 8) */
  colors?: boolean;
  children?: ReactNode;
}) {
  const [q, setQ] = useState("");
  const all = props.icons ?? PROJECT_ICONS;
  const labelOf = props.labelOf ?? iconLabel;
  const icons = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter((i) => !needle || i.includes(needle) || labelOf(i).toLowerCase().includes(needle));
  }, [q, all, labelOf]);
  return (
    <div className="icon-picker">
      {props.colors !== false && <div className="icon-picker-colors" role="radiogroup" aria-label={t("common.color")}>
        {TASK_COLORS.map((c) => (
          <button
            key={c.color}
            type="button"
            role="radio"
            aria-checked={props.color === c.color}
            aria-label={c.label}
            data-tip={c.label}
            className={props.color === c.color ? "is-on" : undefined}
            onClick={() => props.onColor(c.color)}
          >
            <span style={{ background: c.color === "default" ? "var(--ui-fg-secondary)" : colorVar(c.color) }} />
          </button>
        ))}
      </div>}
      <label className="icon-picker-search">
        <Search size={14} />
        <input autoFocus value={q} placeholder={t("ui.searchIcons")} aria-label={t("ui.searchIcons")} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="icon-picker-grid" role="listbox" aria-label={t("common.icon")} data-roving="grid">
        {icons.map((i) => (
          <button key={i} type="button" role="option" aria-selected={i === props.icon} aria-label={labelOf(i)} data-tip={labelOf(i)} className={i === props.icon ? "is-on" : undefined} onClick={() => props.onIcon(i)}>
            {props.renderIcon ? props.renderIcon(i, props.color) : <NamedIcon name={i} size={18} color={props.color} />}
          </button>
        ))}
        {!icons.length && <span className="icon-picker-empty">{t("ui.noIcon")}</span>}
      </div>
      {props.children}
    </div>
  );
}
