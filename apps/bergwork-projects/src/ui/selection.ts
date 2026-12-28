// Mehrfachauswahl in Listen wie Explorer/Outlook – ein Baustein für alle Listen (Dateien, Mails, Aufgaben, Projekte,
// Kontakte, Anhänge). Klick = einzeln, Strg-Klick = umschalten, Umschalt-Klick = Bereich vom Anker,
// Strg+Umschalt-Klick = Bereich hinzufügen; Strg A, Umschalt+Pfeile, Strg+Leertaste, Esc. macOS: ⌘ statt Strg.

import { useCallback, useRef, useState } from "react";
import { isMac } from "../i18n/keys";

export type Key = string;

export interface Selection {
  /** Ausgewählt, in der Reihenfolge des Anklickens */
  ids: Key[];
  /** Ausgangspunkt für Umschalt-Bereiche */
  anchor: Key | null;
  /** Fokuszeile (Pfeiltasten, Strg+Leertaste) */
  cursor: Key | null;
}

export const NONE: Selection = { ids: [], anchor: null, cursor: null };

export interface Mods {
  /** Strg (Windows/Linux) bzw. ⌘ (macOS): umschalten bzw. Bereich hinzufügen */
  toggle: boolean;
  /** Umschalt: Bereich vom Anker */
  range: boolean;
}

/** Strg auf Windows/Linux, ⌘ auf dem Mac (Strg-Klick ist dort Rechtsklick) */
export function modsOf(e: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }, mac = isMac): Mods {
  return { toggle: !!(mac ? e.metaKey : e.ctrlKey || e.metaKey), range: !!e.shiftKey };
}

export const hasMods = (m: Mods) => m.toggle || m.range;

const span = (order: readonly Key[], a: Key, b: Key): Key[] | null => {
  const i = order.indexOf(a);
  const j = order.indexOf(b);
  if (i < 0 || j < 0) return null;
  return order.slice(Math.min(i, j), Math.max(i, j) + 1);
};

const union = (a: readonly Key[], b: readonly Key[]) => {
  const seen = new Set(a);
  return [...a, ...b.filter((x) => !seen.has(x))];
};

export const only = (id: Key | null): Selection => (id === null ? NONE : { ids: [id], anchor: id, cursor: id });

/**
 * Mausklick auf `id`. `anchor`: Anker, den die Liste selbst kennt (sehr große Ordner: die Zeile kann seit dem Klick
 * eine neue ID haben, #413) – geht dem gemerkten vor.
 */
export function clickSelect(sel: Selection, id: Key, order: readonly Key[], mods: Mods, anchor?: Key): Selection {
  if (mods.range) {
    // ohne Anker (oder Anker nicht mehr in der Liste) gilt die Fokuszeile bzw. die erste Auswahl
    const from = [anchor, sel.anchor, sel.cursor, sel.ids[0]].find((x): x is Key => !!x && order.includes(x));
    const s = from ? span(order, from, id) : null;
    if (s) return { ids: mods.toggle ? union(sel.ids, s) : s, anchor: from!, cursor: id };
  }
  if (mods.toggle) {
    const ids = sel.ids.includes(id) ? sel.ids.filter((x) => x !== id) : [...sel.ids, id];
    return { ids, anchor: id, cursor: id };
  }
  return only(id);
}

/**
 * Pfeiltasten, Pos1/Ende: Fokus um `delta` verschieben (±Infinity = Anfang/Ende). Umschalt erweitert vom Anker,
 * Strg bewegt nur den Fokus (danach Strg+Leertaste), sonst wird die Zeile allein ausgewählt.
 */
export function moveSelect(sel: Selection, order: readonly Key[], delta: number, mods: Mods): Selection {
  if (!order.length) return sel;
  const i = sel.cursor ? order.indexOf(sel.cursor) : -1;
  const at = i < 0 ? (delta > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, i + (Number.isFinite(delta) ? delta : delta > 0 ? order.length : -order.length)));
  const next = order[at]!;
  if (mods.range) {
    const from = sel.anchor && order.includes(sel.anchor) ? sel.anchor : (sel.cursor ?? next);
    const s = span(order, from, next) ?? [next];
    return { ids: mods.toggle ? union(sel.ids, s) : s, anchor: from, cursor: next };
  }
  if (mods.toggle) return { ...sel, cursor: next };
  return only(next);
}

/** Strg+Leertaste: Fokuszeile umschalten */
export function toggleCursor(sel: Selection): Selection {
  if (!sel.cursor) return sel;
  const ids = sel.ids.includes(sel.cursor) ? sel.ids.filter((x) => x !== sel.cursor) : [...sel.ids, sel.cursor];
  return { ...sel, ids, anchor: sel.cursor };
}

export const selectAll = (sel: Selection, order: readonly Key[]): Selection => ({ ids: [...order], anchor: sel.anchor ?? order[0] ?? null, cursor: sel.cursor ?? order[0] ?? null });

/** Einträge, die nicht mehr in der Liste stehen, fallen heraus (Anker/Fokus bleiben, wenn noch da) */
export function prune(sel: Selection, order: readonly Key[]): Selection {
  const set = new Set(order);
  const ids = sel.ids.filter((x) => set.has(x));
  const anchor = sel.anchor && set.has(sel.anchor) ? sel.anchor : null;
  const cursor = sel.cursor && set.has(sel.cursor) ? sel.cursor : null;
  return ids.length === sel.ids.length && anchor === sel.anchor && cursor === sel.cursor ? sel : { ids, anchor, cursor };
}

/**
 * Auswahl-Tasten einer Liste. Liefert die neue Auswahl oder null (Taste gehört nicht der Auswahl).
 * `cols`: Spalten je Zeile (Kacheln) – ←/→ bewegen dann um eins, ↑/↓ um eine Zeile; in Listen sind ←/→ frei.
 */
export function keySelect(sel: Selection, order: readonly Key[], e: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean }, opts: { cols?: number; space?: boolean } = {}): Selection | null {
  if (e.altKey) return null;
  const m = modsOf(e);
  const cols = opts.cols ?? 0;
  if (m.toggle && !m.range && e.key.toLowerCase() === "a") return selectAll(sel, order);
  if (e.key === "Escape" && !m.toggle && !m.range) return sel.ids.length ? { ...sel, ids: [] } : null;
  if (e.key === " " && m.toggle) return toggleCursor(sel);
  if (e.key === " " && opts.space && !m.range) return toggleCursor(sel);
  const delta =
    e.key === "ArrowDown" ? cols || 1
    : e.key === "ArrowUp" ? -(cols || 1)
    : e.key === "ArrowRight" && cols ? 1
    : e.key === "ArrowLeft" && cols ? -1
    : e.key === "Home" ? -Infinity
    : e.key === "End" ? Infinity
    : 0;
  if (!delta) return null;
  return moveSelect(sel, order, delta, m);
}

/**
 * Auswahl-Zustand einer Liste. `order()` liefert die sichtbare Reihenfolge (für Bereiche). Ein Zustand, aus dem
 * Hervorhebung, Kontextmenü („wirkt auf alle“) und Ziehen („nimmt alle mit“) lesen.
 */
export function useSelection(initial: Selection = NONE) {
  const [sel, setSelState] = useState<Selection>(initial);
  const ref = useRef(sel);
  ref.current = sel;
  const set = useCallback((next: Selection | ((s: Selection) => Selection)) => {
    setSelState((cur) => {
      const n = typeof next === "function" ? next(cur) : next;
      ref.current = n;
      return n;
    });
  }, []);
  return { sel, ref, set };
}

/**
 * Ziehen bzw. Rechtsklick auf `id`: gehört die Zeile zur Auswahl, gilt die ganze Auswahl (in Listenreihenfolge),
 * sonst wird sie allein ausgewählt.
 */
export function actOn(sel: Selection, id: Key, order?: readonly Key[]): { ids: Key[]; next: Selection | null } {
  if (sel.ids.includes(id)) {
    const set = new Set(sel.ids);
    const ids = order ? order.filter((x) => set.has(x)) : sel.ids;
    return { ids: ids.length ? ids : sel.ids, next: null };
  }
  return { ids: [id], next: only(id) };
}

/**
 * Tippen springt zum Namen (Explorer, Outlook-Kontakte): Buchstaben innerhalb einer knappen Sekunde ergeben ein Wort,
 * gesucht wird ab dem Wortanfang. Liefert eine Funktion Taste → passender Eintrag (oder null).
 */
export function typeAhead<T>(nameOf: (item: T) => string | string[], wait = 900) {
  let text = "";
  let at = 0;
  return (e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }, items: readonly T[]): T | null => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || !/\S/.test(e.key)) return null;
    const now = Date.now();
    text = now - at > wait ? e.key.toLowerCase() : text + e.key.toLowerCase();
    at = now;
    return items.find((x) => ([] as string[]).concat(nameOf(x)).some((n) => n.toLowerCase().startsWith(text))) ?? null;
  };
}
