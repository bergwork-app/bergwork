// Springen in langen Listen (Projects 0.1.18, Rückmeldung 22.11.2026: ein Knopf für ganz nach oben und ganz nach unten).
// Ein Baustein für alle Listen statt je Liste eine eigene Lösung:
//   - Knopf „Nach oben“: runder Knopf unten rechts in der Liste (am Handy mittig, rechts liegt der Plus-Knopf), erst nach
//     mehr als zwei Bildschirmhöhen, verschwindet beim Zurückkommen (lange Webseiten). Kein Knopf nach unten – dafür
//     gibt es Ende.
//   - Pos1/Ende springen in der Liste mit Fokus oder der zuletzt angeklickten (Explorer, Finder, Outlook). Behandelt die
//     Liste die Tasten selbst (Cursor auf den ersten/letzten Eintrag), bleibt es bei ihr: über Reacts `onKeyDown`
//     (`defaultPrevented`) von selbst, über einen eigenen Fenster-Listener mit `keys: false` (der liefe erst danach).
//   - `scrollToTop()` für das Tippen auf die Kopfleiste am Handy (iOS: Statusleiste).
//   - `JumpButton` ist auch die Pille des Chats („Zu den neuesten“, mit Zahl neuer Nachrichten; Slack, Teams).
// Weich gescrollt, außer bei „Bewegung reduzieren“. Beschriftungen kommen aus der App (die Schliff kennt keine Sprachen).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./scroll-jump.css";

// ---------------------------------------------------------------- Liste der Scrollflächen (Tasten, Kopfleiste)

interface Entry {
  el: HTMLElement;
  /** Pos1 und Kopfleiste springen nach oben */
  top: boolean;
  /** Ende springt nach unten */
  end: boolean;
  /** Pos1/Ende behandelt die Liste selbst */
  keys: boolean;
}

const entries = new Set<Entry>();
/** zuletzt angeklickte oder fokussierte Liste (Pos1/Ende, wenn der Fokus danach auf dem Dokument liegt) */
let last: Entry | null = null;
let installed = false;
/** laufender Sprung je Fläche */
const jumps = new WeakMap<HTMLElement, number>();

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const visible = (el: HTMLElement) => el.isConnected && el.clientHeight > 0 && el.getClientRects().length > 0 && !el.closest("[inert], [aria-hidden='true']");

/** innerste angemeldete Liste, in der `node` liegt */
function entryOf(node: EventTarget | null): Entry | null {
  if (!(node instanceof Node)) return null;
  let best: Entry | null = null;
  for (const e of entries) if (e.el.contains(node) && (!best || best.el.contains(e.el))) best = e;
  return best;
}

/** Tasten, die das Ziel selbst braucht (Text, Regler, Menüs, Reiter) */
const OWN_KEYS = "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='slider'], [role='spinbutton'], [role='textbox'], [role='combobox'], [role='menu'], [role='menubar'], [role='tablist'], [role='separator']";

function onKey(e: KeyboardEvent) {
  if ((e.key !== "Home" && e.key !== "End") || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest(OWN_KEYS)) return;
  let entry = entryOf(target);
  if (!entry && (!target || target === document.body || target === document.documentElement)) entry = last && visible(last.el) && entries.has(last) ? last : null;
  if (!entry) return;
  // offener Dialog darüber: dessen Sache
  const modal = document.querySelector("[aria-modal='true']");
  if (modal && !modal.contains(entry.el)) return;
  const down = e.key === "End";
  if (!entry.keys || (down ? !entry.end : !entry.top)) return;
  e.preventDefault();
  jump(entry.el, down);
}

function onPoint(e: Event) {
  last = entryOf(e.target);
}

function install() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  // Dokument, nicht Fenster oder Liste: Reacts eigene Tastenbehandlung (am Wurzelelement) läuft vorher
  document.addEventListener("keydown", onKey);
  document.addEventListener("pointerdown", onPoint, true);
  document.addEventListener("focusin", onPoint, true);
}

/** Springt ganz nach oben bzw. unten (gefensterte Listen: unten wird nachgemessen, bis das Ende steht) */
export function jump(el: HTMLElement, down: boolean) {
  const behavior: ScrollBehavior = reduced() ? "auto" : "smooth";
  // jeder Sprung bekommt eine Nummer: ein späterer (Pos1 gleich nach Ende) beendet das Nachmessen des früheren
  const id = (jumps.get(el) ?? 0) + 1;
  jumps.set(el, id);
  el.scrollTo({ top: down ? el.scrollHeight : 0, behavior });
  if (!down) return;
  let tries = 0;
  let prev = -1;
  const settle = () => {
    if (!el.isConnected || jumps.get(el) !== id || tries++ > 8) return;
    // selbst zurückgescrollt (Rad, Finger): nicht dagegen arbeiten
    if (el.scrollTop < prev - 4) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (gap > 2) el.scrollTop = el.scrollHeight;
    prev = el.scrollTop;
    if (gap > 2 || tries < 2) setTimeout(settle, 120);
  };
  // Ende des weichen Scrollens abwarten (scrollend gibt es nicht überall)
  setTimeout(settle, behavior === "smooth" ? 600 : 0);
}

/**
 * Tippen auf die Kopfleiste am Handy: die größte sichtbare, gescrollte Liste nach oben. `within`: nur Listen darin.
 * Gibt zurück, ob gescrollt wurde.
 */
export function scrollToTop(within?: Element | null): boolean {
  let best: HTMLElement | null = null;
  let area = 0;
  for (const e of entries) {
    if (!e.top || e.el.scrollTop <= 0 || !visible(e.el) || (within && !within.contains(e.el))) continue;
    const a = e.el.clientWidth * e.el.clientHeight;
    if (a > area) (best = e.el), (area = a);
  }
  if (best) jump(best, false);
  return !!best;
}

// ---------------------------------------------------------------- Knopf

const Arrow = ({ down }: { down?: boolean }) => (
  // Lucide „arrow-up“/„arrow-down“ inline (Startpfad: kein Symbol-Import)
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {down ? <path d="M12 5v14M19 12l-7 7-7-7" /> : <path d="m5 12 7-7 7 7M12 19V5" />}
  </svg>
);

/**
 * Schwebender Sprungknopf, klebt unten an der sichtbaren Fläche seiner Liste – als letztes Kind der scrollenden Fläche
 * einsetzen. Ohne `text` rund mit Pfeil (unten rechts, mit `center` mittig), mit `text` eine Pille (Mitte).
 */
export function JumpButton(props: {
  down?: boolean;
  /** Bildschirmleser und Tooltip */
  label: string;
  /** Tastenkürzel im Tooltip („Pos1“) */
  shortcut?: string;
  /** Pille mit Text (Chat: „Zu den neuesten“, „3 neue Nachrichten“) */
  text?: ReactNode;
  /** hervorgehoben (neue Nachrichten) */
  strong?: boolean;
  /** blendet aus */
  leaving?: boolean;
  /** mittig statt rechts (Handy: unten rechts liegt der Plus-Knopf) */
  center?: boolean;
  onClick: () => void;
  className?: string;
}) {
  const pill = props.text != null;
  return (
    <div className={`bw-jump-wrap${pill || props.center ? " is-center" : ""}`}>
      <button
        type="button"
        className={`bw-jump${pill ? " is-pill" : ""}${props.strong ? " is-strong" : ""}${props.leaving ? " is-leaving" : ""}${props.className ? ` ${props.className}` : ""}`}
        aria-label={pill ? undefined : props.label}
        data-tip={pill ? undefined : props.shortcut ? `${props.label}  ${props.shortcut}` : props.label}
        tabIndex={props.leaving ? -1 : undefined}
        onClick={props.onClick}
      >
        <Arrow down={props.down} />
        {pill && <span>{props.text}</span>}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- Hook

export interface ScrollJumpOptions {
  /** Knopf „Nach oben“ (Bildschirmleser, Tooltip); ohne: kein Knopf, nur Tasten */
  label?: string;
  /** Kürzel im Tooltip, z. B. „Pos1“ */
  shortcut?: string;
  /** Knopf erst ab so vielen Bildschirmhöhen (Standard 2) */
  screens?: number;
  /** Pos1 und Kopfleiste (Standard an; Chat: aus, oben lädt er ältere Nachrichten) */
  top?: boolean;
  /** Ende (Standard an) */
  end?: boolean;
  /** Pos1/Ende (Standard an); aus, wenn die Liste sie selbst behandelt (Cursor wie im Explorer) */
  keys?: boolean;
  /** Knopf mittig statt unten rechts */
  center?: boolean;
}

const FADE_MS = 160;

/**
 * `const jumpTop = useScrollJump({ label: t("common.toTop"), shortcut: kbd("Home") });`
 * `<div className="list" ref={mergeRefs(…, jumpTop.ref)}>…{jumpTop.button}</div>`
 */
export function useScrollJump<T extends HTMLElement = HTMLElement>(opts: ScrollJumpOptions = {}) {
  const o = useRef(opts);
  o.current = opts;
  const [phase, setPhase] = useState<"off" | "on" | "out">("off");
  const state = useRef({ phase: "off" as "off" | "on" | "out", jumping: false });
  const node = useRef<T | null>(null);
  /** zuletzt übergebene Fläche (StrictMode hängt Effekte probeweise aus und wieder ein, Refs nicht) */
  const seen = useRef<T | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const go = useCallback((next: "off" | "on" | "out") => {
    if (state.current.phase === next) return;
    state.current.phase = next;
    clearTimeout(timer.current);
    setPhase(next);
    if (next === "out") timer.current = setTimeout(() => go("off"), FADE_MS);
  }, []);

  const ref = useCallback(
    (el: T | null) => {
      // Zusammengesetzte Refs kommen bei jedem Zeichnen erst mit null, dann mit derselben Fläche: beides übergehen.
      // Abgemeldet wird bei einer neuen Fläche (Tabelle ↔ Handy-Liste) oder beim Aushängen (useEffect unten).
      if (el) seen.current = el;
      if (!el || el === node.current) return;
      cleanup.current?.();
      cleanup.current = null;
      node.current = el;
      go("off");
      install();
      const entry: Entry = { el, top: o.current.top !== false, end: o.current.end !== false, keys: o.current.keys !== false };
      entries.add(entry);
      const update = () => {
        if (!o.current.label) return;
        const far = el.clientHeight > 0 && el.scrollTop > (o.current.screens ?? 2) * el.clientHeight;
        if (!far) state.current.jumping = false;
        const show = far && !state.current.jumping;
        if (show) go("on");
        else if (state.current.phase === "on") go("out");
      };
      const raf = requestAnimationFrame(update);
      el.addEventListener("scroll", update, { passive: true });
      const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
      ro?.observe(el);
      cleanup.current = () => {
        cancelAnimationFrame(raf);
        el.removeEventListener("scroll", update);
        ro?.disconnect();
        entries.delete(entry);
        if (last === entry) last = null;
      };
    },
    [go],
  );

  useEffect(() => {
    if (!node.current && seen.current?.isConnected) ref(seen.current);
    return () => {
      cleanup.current?.();
      cleanup.current = null;
      node.current = null;
      clearTimeout(timer.current);
    };
  }, [ref]);

  const onClick = useCallback(() => {
    const el = node.current;
    if (!el) return;
    state.current.jumping = true;
    go("out");
    jump(el, false);
    // Tastatur: Fokus bleibt in der Liste, statt mit dem Knopf zu verschwinden
    if (el.tabIndex >= 0) el.focus({ preventScroll: true });
  }, [go]);

  const button =
    phase !== "off" && opts.label ? <JumpButton label={opts.label} shortcut={opts.shortcut} center={opts.center} leaving={phase === "out"} onClick={onClick} /> : null;
  return { ref, button };
}
