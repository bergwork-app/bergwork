// Gemeinsames Drag & Drop: „Objekte wandern zwischen Reitern“ (siehe docs/INTERAKTION.md, Abschnitt 5).
//
// - Quellen beschreiben, WAS gezogen wird (`DragPayload`: Dateien, Mails, Aufgaben, Termine, Kontakte, Notizseiten,
//   Chatnachrichten, Mailanhänge, Dateien aus dem Betriebssystem).
// - Ziele melden sich als Zone an (`useDropZone`) und sagen je Element unter dem Zeiger, was beim Ablegen passiert
//   (`DropAction`: Hinweis „Als Anhang hinzufügen“, Ausführen, optional „Federn“ = nach kurzem Verweilen öffnen).
// - Zwei Transportwege, dieselben Ziele: eigenes Zeiger-Ziehen (ruhige Vorschaukarte, übersteht Reiterwechsel, weil
//   die Fenster-Listener nicht an der Quelle hängen) und natives HTML-Ziehen (Mail- und Dateizeilen, Dateien aus dem
//   Explorer/Finder). Esc bricht beides ab; jede Drop-Aktion zeigt einen Rückgängig-Toast (`dropDone`).
// - Tastatur/Touch: dieselben Aktionen stehen im Kontextmenü („Senden an …“, `features/dnd/sendTo.tsx`).

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ID } from "../domain/types";
import { undoThis } from "../store/store";
import { toast } from "../store/ui";
import { getActivePane } from "../store/nav";
import "./dnd.css";
import { t as tr } from "../i18n";

export type DragObjKind = "file" | "mail" | "task" | "event" | "contact" | "note" | "chat" | "attachment" | "os" | "mailFolder" | "project" | "tab" | "address";

export interface DragItem {
  kind: DragObjKind;
  /** Datei-ID, Konversations-ID (Mail), Aufgaben-ID … ; Anhang: Anhang-ID */
  id: ID;
  title: string;
  /** Datei: Ordner */
  folder?: boolean;
  /** Anhang: Mail, zu der er gehört; Mail (Konversation): die gezogene Nachricht (die in der Zeile gezeigte neueste) */
  mailId?: ID;
  /** Chat: Kanal */
  channelId?: ID;
  /** Projekt: Ort eines eigenen Fensters, das wieder hineingezogen wird (Reiter, Auswahl; store/fenster-andocken.ts) */
  hash?: string;
}

export interface DragPayload {
  kind: DragObjKind;
  items: DragItem[];
  /** Nur beim Ablegen nativer Drags (Dateien aus dem Betriebssystem) */
  data?: DataTransfer | null;
  /** Strg/Alt gedrückt (Kopieren statt Verschieben) */
  copy?: boolean;
}

export interface DropAction {
  /** Stabil je Ziel (für Hervorhebung und Federn) */
  key: string;
  /** Hinweis am Ziel, z. B. „Als Anhang hinzufügen“ */
  label: string;
  /** Hervorgehobenes Element (Standard: Element der Zone) */
  el?: HTMLElement | null;
  run?: (p: DragPayload) => void;
  /** Nach 1 s Verweilen öffnen (Reiter, Projekte, Ordner); das Ziehen läuft weiter */
  spring?: () => void;
  effect?: "copy" | "move" | "link";
}

export interface DropZone {
  /** `target` = innerstes Element unter dem Zeiger, `pt` = Zeigerposition (z. B. Uhrzeit im Kalender) */
  resolve: (target: HTMLElement, p: DragPayload, pt: { x: number; y: number }) => DropAction | null;
  /** Nimmt auch gezogene Projekte an (angeheftete umordnen); sonst gehen Projekte nur aus dem Fenster heraus */
  projects?: boolean;
}

// 1 s statt 600 ms (Rückmeldung 13.11.): kurzes Zögern über einem Ziel holt einen nicht mehr weg
export const SPRING_MS = 1000;
/**
 * Federn erst nach *ruhigem* Verweilen (Rückmeldung 20.11.: erst wechseln, wenn man lange genug darüber gehalten hat): bewegt sich der Zeiger weiter als so viele Pixel, beginnt die Wartezeit neu – langsames
 * Überfahren auf dem Weg zu einem anderen Ziel öffnet nichts.
 */
export const CALM_PX = 8;
const THRESHOLD = 5;

// ---------------------------------------------------------------- Zustand (für Ansichten, die reagieren wollen)

let active: DragPayload | null = null;
/** Seite, in der das Ziehen begann (Hauptansicht `null`, sonst Tab; store/nav.ts) – andere Seite zählt wie anderes Fenster */
let fromPane: string | null = null;
const listeners = new Set<() => void>();
function setActive(p: DragPayload | null) {
  if (p && !active) fromPane = getActivePane()?.id ?? null;
  active = p;
  if (p) document.body.dataset.dragging = p.kind;
  else delete document.body.dataset.dragging;
  for (const l of listeners) l();
}
export const getDrag = () => active;
export function useDrag(): DragPayload | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getDrag,
    getDrag,
  );
}

// ---------------------------------------------------------------- Zonen

const zones = new Map<HTMLElement, { current: DropZone }>();

/** Ziel anmelden: `ref={useDropZone({ resolve })}` */
export function useDropZone<T extends HTMLElement = HTMLElement>(zone: DropZone) {
  const holder = useRef(zone);
  holder.current = zone;
  const node = useRef<T | null>(null);
  // (StrictMode meldet Effekte doppelt an: beim erneuten Anmelden die Zone wieder eintragen)
  useEffect(() => {
    if (node.current) zones.set(node.current, holder);
    return () => void (node.current && zones.delete(node.current));
  }, []);
  return useCallback((el: T | null) => {
    if (node.current && node.current !== el) zones.delete(node.current);
    node.current = el;
    if (el) zones.set(el, holder);
  }, []);
}

export function resolveAt(x: number, y: number, p: DragPayload): DropAction | null {
  const hit = document.elementFromPoint(x, y) as HTMLElement | null;
  for (let n = hit; n; n = n.parentElement) {
    const z = zones.get(n);
    if (!z || (p.kind === "project" && !z.current.projects)) continue;
    const a = z.current.resolve(hit!, p, { x, y });
    if (a) return { ...a, el: a.el ?? n };
  }
  return null;
}

// ---------------------------------------------------------------- Hervorhebung, Hinweis am Ziel, Federn

let over: DropAction | null = null;
let pill: HTMLDivElement | null = null;
let springTimer = 0;
let sprung: string | null = null;
let last = { x: 0, y: 0 };
/**
 * Stelle des Zeigers beim Aufspringen (#231, Rückmeldung 27.11.): bis er sich um HELD_PX bewegt, ist der aufgesprungene
 * Ordner das Ziel, nicht die Zeile, die danach zufällig unter dem ruhenden Zeiger liegt (die hat man nie gesehen)
 */
let sprungAt: { x: number; y: number } | null = null;
export const HELD_PX = 4;

function placePill(a: DropAction) {
  if (!a.el) return;
  if (!pill) {
    pill = document.createElement("div");
    pill.className = "app-drop-pill";
    pill.setAttribute("role", "status");
    document.body.append(pill);
  }
  pill.textContent = a.label;
  const r = a.el.getBoundingClientRect();
  // Niedrige Ziele (Reiter, Zeilen): unter das Ziel; große Flächen: rechts innen auf Zeigerhöhe (sichtbarer Teil)
  const low = r.height < 56;
  const top = Math.max(r.top, 0) + 6;
  const bottom = Math.min(r.bottom, window.innerHeight) - 30;
  pill.style.left = `${Math.round(low ? r.left + r.width / 2 : Math.min(r.right, window.innerWidth) - 10)}px`;
  pill.style.top = `${Math.round(low ? r.bottom + 6 : Math.max(top, Math.min(bottom, last.y - 36)))}px`;
  pill.dataset.at = low ? "below" : "inside";
}

function setOver(a: DropAction | null) {
  if (a && over && a.key === over.key && a.el === over.el) {
    over = a;
    if (a.run) placePill(a);
    return;
  }
  over?.el?.removeAttribute("data-drop-over");
  over?.el?.removeAttribute("data-drop-arming");
  clearTimeout(springTimer);
  arming = null;
  over = a;
  if (!a) {
    pill?.remove();
    pill = null;
    sprung = null;
    return;
  }
  if (a.el) a.el.setAttribute("data-drop-over", a.run ? "" : "spring");
  if (a.run) placePill(a);
  else {
    pill?.remove();
    pill = null;
  }
  armSpring();
}

/** Ort, an dem die laufende Wartezeit begann */
let dwell = { x: 0, y: 0 };
/** Ziel, dessen Wartezeit gerade läuft */
let arming: string | null = null;
/** Nach dem Federn: erst wieder federn, wenn der Zeiger sich von hier wegbewegt hat (kein Weiterfallen im Stillstand) */
let holdUntilMove: { x: number; y: number } | null = null;

const far = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) > CALM_PX;

/** Wartezeit fürs Federn (neu) beginnen; das Ziel zeigt sie als sich füllenden Rahmen (dnd.css `data-drop-arming`) */
function armSpring() {
  clearTimeout(springTimer);
  arming = null;
  const a = over;
  if (!a) return;
  a.el?.removeAttribute("data-drop-arming");
  if (!a.spring || sprung === a.key || holdUntilMove) return;
  const key = a.key;
  arming = key;
  dwell = { ...last };
  if (a.el) {
    // Animation neu starten
    void a.el.offsetWidth;
    a.el.setAttribute("data-drop-arming", "");
  }
  springTimer = setTimeout(() => {
    if (over?.key !== key) return;
    arming = null;
    sprung = key;
    holdUntilMove = { ...last };
    sprungAt = { ...last };
    const el = over.el;
    el?.removeAttribute("data-drop-arming");
    el?.setAttribute("data-drop-sprung", "");
    setTimeout(() => el?.removeAttribute("data-drop-sprung"), 400);
    over.spring?.();
    // Die Ansicht wechselt: Ziel unter dem (ruhenden) Zeiger neu bestimmen
    setTimeout(() => active && refresh(), 60);
  }, SPRING_MS) as unknown as number;
}

/** Zeigerposition beim Ziehen: unruhig → Wartezeit neu; nach dem Federn erst nach einer Bewegung wieder scharf */
function track(at: { x: number; y: number }) {
  last = at;
  if (sprungAt && Math.hypot(at.x - sprungAt.x, at.y - sprungAt.y) >= HELD_PX) sprungAt = null;
  if (holdUntilMove) {
    if (!far(at, holdUntilMove)) return;
    holdUntilMove = null;
    armSpring();
  } else if (arming && over?.key === arming && far(at, dwell)) armSpring();
}

function refresh() {
  if (!active) return;
  setOver(resolveAt(last.x, last.y, active));
}

function clearOver() {
  setOver(null);
  sprung = null;
  holdUntilMove = null;
  dragHint(null);
}

// ---------------------------------------------------------------- Hinweis am Zeiger (Ansichten mit eigenem Ablegen)
// Wie der Explorer („Nach … kopieren“): Ansichten, die natives Ziehen selbst behandeln (Dateien-Reiter), sagen am
// Zeiger, was beim Loslassen passiert. Gilt nur für das dragover-Ereignis, in dem er gesetzt wurde; ohne neuen
// Aufruf verschwindet er beim nächsten (anderes Ziel) und beim Ablegen.

let hintEl: HTMLDivElement | null = null;
let hintEvent: Event | null = null;

/** Hinweis setzen (`null` entfernt ihn); im `onDragOver` der Ansicht aufrufen */
export function dragHint(text: string | null, e?: { nativeEvent: Event } | Event) {
  if (!text) {
    hintEl?.remove();
    hintEl = null;
    hintEvent = null;
    return;
  }
  const ev = e ? ("nativeEvent" in e ? e.nativeEvent : e) : null;
  hintEvent = ev;
  if (!hintEl) {
    hintEl = document.createElement("div");
    hintEl.className = "app-drop-pill";
    hintEl.dataset.at = "cursor";
    hintEl.setAttribute("role", "status");
    document.body.append(hintEl);
  }
  if (hintEl.textContent !== text) hintEl.textContent = text;
  const pt = ev as Partial<MouseEvent> | null;
  if (pt && typeof pt.clientX === "number" && typeof pt.clientY === "number") {
    hintEl.style.left = `${Math.round(Math.min(pt.clientX + 16, window.innerWidth - hintEl.offsetWidth - 4))}px`;
    hintEl.style.top = `${Math.round(Math.min(pt.clientY + 20, window.innerHeight - 30))}px`;
  }
}

/**
 * Federn für Ziele, die natives Ziehen selbst behandeln (Ordnerzeilen im Dateien-Reiter): im `onDragOver` aufrufen,
 * nach kurzem Verweilen öffnet `open` den Ordner – wie im Explorer, das Ziehen läuft weiter.
 */
let viewSpring: Event | null = null;
/**
 * Ist gerade etwas aufgesprungen und der Zeiger seitdem ruhig (< HELD_PX)? Dann gilt der aufgesprungene Ordner als Ziel,
 * nicht das Element unter dem Zeiger (features/files/FileList.tsx).
 */
export function springHeld(e: { clientX: number; clientY: number } | { nativeEvent: { clientX: number; clientY: number } }): boolean {
  if (!sprungAt) return false;
  const p = "nativeEvent" in e ? e.nativeEvent : e;
  if (Math.hypot(p.clientX - sprungAt.x, p.clientY - sprungAt.y) >= HELD_PX) {
    sprungAt = null;
    return false;
  }
  return true;
}

export function springNative(e: { nativeEvent: Event } | Event, key: string, el: HTMLElement, open: () => void) {
  viewSpring = "nativeEvent" in e ? e.nativeEvent : e;
  const pt = viewSpring as Partial<MouseEvent>;
  if (typeof pt.clientX === "number" && typeof pt.clientY === "number") track({ x: pt.clientX, y: pt.clientY });
  if (over?.key !== key) setOver({ key, label: "", el, spring: open });
}

/** Bestätigung nach dem Ablegen mit Rückgängig (gilt für jede Drop-Aktion) */
export function dropDone(text: string) {
  toast(text, { label: tr("common.undo"), run: undoThis() });
}

// ---------------------------------------------------------------- Zeiger-Ziehen (eigene Vorschau)

let card: HTMLDivElement | null = null;
let raf = 0;
let stop: (() => void) | null = null;

const ICONS: Record<string, string> = {
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  task: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  event: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  contact: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  note: '<path d="M4 4h12l4 4v12H4z"/><path d="M8 12h8M8 16h5"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  attachment: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  tab: '<rect width="18" height="16" x="3" y="4" rx="2"/><path d="M3 9h18"/>',
};

const iconKey = (p: DragPayload) => ((p.kind === "file" && p.items.every((i) => i.folder)) || p.kind === "project" ? "folder" : p.kind === "os" ? "file" : p.kind);

/** Vorschaukarte (auch als natives Drag-Bild: `nativeImage`) */
function makeCard(p: DragPayload): HTMLDivElement {
  const el = document.createElement("div");
  const n = p.items.length;
  el.className = `app-drag-card${n > 1 ? " is-stack" : ""}`;
  el.innerHTML = `<span class="app-drag-card-icon"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[iconKey(p)] ?? ICONS.file}</svg></span>`;
  const title = document.createElement("span");
  title.className = "app-drag-card-title";
  title.textContent = p.items[0]?.title || tr("common.untitled");
  el.append(title);
  if (n > 1) {
    const c = document.createElement("span");
    c.className = "app-drag-card-count";
    c.textContent = String(n);
    el.append(c);
  }
  return el;
}

function moveCard() {
  raf = 0;
  if (card) card.style.transform = `translate(${last.x + 14}px, ${last.y + 10}px)`;
}

/** Vor dem Ablegen: Seite des Ziels bekommt den Fokus (Tabs, shell/tabs/TabArea.tsx), damit Auswahl und Reiter dort wechseln */
let dropFocus: ((el: HTMLElement | null) => void) | null = null;
export function setDropFocus(fn: ((el: HTMLElement | null) => void) | null): void {
  dropFocus = fn;
}

/** Außerhalb des Fensters losgelassen (Bildschirmposition in physischen Pixeln) */
export type OutsideDrop = (screen: { x: number; y: number }) => void;

const outsideWindow = (e: PointerEvent) => e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;

function activate(p: DragPayload, at: { x: number; y: number }, onEnd?: (dropped: boolean) => void, onOutside?: OutsideDrop) {
  last = at;
  setActive(p);
  document.body.classList.add("app-dnd-active");
  card = makeCard(p);
  card.classList.add("is-live");
  document.body.append(card);
  moveCard();
  refresh();

  const screen = (e: PointerEvent) => {
    const scale = window.devicePixelRatio || 1;
    return { x: e.screenX * scale, y: e.screenY * scale };
  };
  // Zeiger über einem anderen Fenster dieser App (Desktop): dort hervorheben und ablegen (features/dnd/fenster-ziehen.ts)
  const across = p.kind !== "project" && crossWindow?.pointer ? crossWindow.pointer : null;
  const move = (e: PointerEvent) => {
    track({ x: e.clientX, y: e.clientY });
    if (!raf) raf = requestAnimationFrame(moveCard);
    const out = outsideWindow(e);
    across?.hover(out ? { kind: p.kind, items: p.items, copy: e.ctrlKey || e.altKey } : null, screen(e));
    // Projekt: nur Zonen mit `projects` (angeheftete umordnen); außerhalb des Fensters in ein anderes bzw. eigenes Fenster
    setOver(out ? null : resolveAt(last.x, last.y, { ...p, copy: e.ctrlKey || e.altKey }));
  };
  const finish = (drop: boolean, e?: PointerEvent | KeyboardEvent) => {
    const a = drop ? over : null;
    cleanup();
    const payload = { ...p, copy: !!e && (e.ctrlKey || e.altKey) };
    const out = drop && e instanceof PointerEvent && outsideWindow(e);
    // anderes Fenster: erst dessen Hervorhebung beenden, dann dort ablegen
    across?.hover(null, { x: 0, y: 0 });
    if (a?.run) {
      dropFocus?.(a.el ?? null);
      a.run(payload);
    } else if (out && across) across.drop({ kind: p.kind, items: p.items, copy: payload.copy }, screen(e as PointerEvent));
    else if (out && onOutside) onOutside(screen(e as PointerEvent));
    onEnd?.(!!a?.run);
  };
  const up = (e: PointerEvent) => finish(true, e);
  const cancel = () => finish(false);
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  };
  const noSelect = (e: Event) => e.preventDefault();
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
  window.addEventListener("blur", cancel);
  document.addEventListener("selectstart", noSelect);
  const cleanup = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", cancel);
    document.removeEventListener("selectstart", noSelect);
    // Klick direkt nach dem Loslassen gehört zum Ziehen
    swallowNextClick();
    cancelAnimationFrame(raf);
    raf = 0;
    card?.remove();
    card = null;
    document.body.classList.remove("app-dnd-active");
    clearOver();
    setActive(null);
    stop = null;
  };
  stop = cleanup;
}

/**
 * Nach dem Loslassen eines Ziehens (bzw. eines Tippens, das eine neue Ansicht öffnet): den Klick, den der Browser danach
 * schickt, verschlucken – Verschobenes öffnet sich nicht (Rückmeldung 24.11.: ein verschobener Termin darf sich beim
 * Loslassen nicht öffnen). Nur dieser eine Klick, längstens `ms`; ein neuer
 * Druck beendet es, ein echter Klick danach öffnet wie immer. Für jedes Ziehen der App (Kalender, Board, Listen).
 */
export function swallowNextClick(ms = 400) {
  const stop = (ev: Event) => {
    ev.stopPropagation();
    ev.preventDefault();
    off();
  };
  const off = () => {
    clearTimeout(timer);
    document.removeEventListener("click", stop, true);
    window.removeEventListener("pointerdown", off, true);
  };
  document.addEventListener("click", stop, true);
  window.addEventListener("pointerdown", off, true);
  const timer = setTimeout(off, ms);
}

const INTERACTIVE = "input, textarea, select, button, a[href], [contenteditable='true'], [contenteditable=''], [data-nodrag]";

/**
 * Quelle: im `onPointerDown` aufrufen. Das Ziehen beginnt erst nach ein paar Pixeln (Klick bleibt Klick).
 * Touch zieht nicht (dort gibt es das Kontextmenü „Senden an …“ bzw. das eigene Ziehen der Ansicht).
 */
export function startDrag(
  e: { button: number; pointerType: string; clientX: number; clientY: number; target: EventTarget; currentTarget: EventTarget; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
  payload: () => DragPayload | null,
  opts: { onStart?: () => void; onEnd?: (dropped: boolean) => void; allowInteractive?: boolean; onOutside?: OutsideDrop } = {},
) {
  if (e.button !== 0 || e.pointerType === "touch" || active || stop) return;
  const t = e.target as HTMLElement;
  const inner = t.closest?.(INTERACTIVE);
  if (!opts.allowInteractive && inner && inner !== e.currentTarget && (e.currentTarget as HTMLElement).contains(inner)) return;
  const start = { x: e.clientX, y: e.clientY };
  const move = (ev: PointerEvent) => {
    if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < THRESHOLD) return;
    done();
    const p = payload();
    if (!p || !p.items.length) return;
    opts.onStart?.();
    activate(p, { x: ev.clientX, y: ev.clientY }, opts.onEnd, opts.onOutside);
  };
  const done = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", done);
    window.removeEventListener("pointercancel", done);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", done);
  window.addEventListener("pointercancel", done);
}

/**
 * Übernahme eines laufenden Ziehens einer Ansicht (Board, Kalender), sobald der Zeiger ihren Bereich verlässt:
 * die Ansicht beendet ihr eigenes Ziehen, das gemeinsame Ziehen läuft mit gedrückter Taste weiter.
 */
export function adoptDrag(p: DragPayload, at: { x: number; y: number }, onEnd?: (dropped: boolean) => void) {
  if (active || stop) return;
  activate(p, at, onEnd);
}

/** Laufendes Zeiger-Ziehen abbrechen (z. B. Tests, Ansichtswechsel von außen) */
export function cancelDrag() {
  stop?.();
}

// ---------------------------------------------------------------- Natives Ziehen (Mail-/Dateizeilen, Betriebssystem)

let native: DragPayload | null = null;
let watchdog = 0;

/** Native Quelle meldet sich in `dragstart` an (Daten sind in dragover sonst nicht lesbar) und setzt das Drag-Bild */
export function beginNative(e: DragEvent | React.DragEvent, p: DragPayload) {
  native = p;
  setActive(p);
  const dt = e.dataTransfer;
  // Zwischen Haupt- und Projektfenstern: Kennzeichen am Ziehen, Inhalt per Ereignis an die anderen Fenster
  // (features/dnd/fenster-ziehen.ts) – im dragover gibt der Browser die Daten nicht heraus
  if (dt && crossWindow) {
    try {
      dt.setData(FOREIGN_TYPE, p.kind);
    } catch {
      /* nicht unterstützt: nur in diesem Fenster */
    }
    crossWindow.started({ kind: p.kind, items: p.items });
  }
  if (dt && typeof dt.setDragImage === "function") {
    const el = makeCard(p);
    el.classList.add("is-snapshot");
    document.body.append(el);
    dt.setDragImage(el, 14, 16);
    setTimeout(() => el.remove(), 0);
  }
}

/** Nur das Drag-Bild setzen (kleine Karte am Zeiger), ohne die App-Ziele zu beteiligen – z. B. Tab aus der Tab-Leiste */
export function dragImageOnly(e: DragEvent | React.DragEvent, p: DragPayload) {
  const dt = e.dataTransfer;
  if (!dt || typeof dt.setDragImage !== "function") return;
  const el = makeCard(p);
  el.classList.add("is-snapshot");
  document.body.append(el);
  dt.setDragImage(el, 14, 16);
  setTimeout(() => el.remove(), 0);
}

/** Nach asynchronem Vorbereiten vor OS-Ziehen: abgebrochenes Webview-dragend darf das interne Payload nicht verlieren. */
export function resumeNative(p: DragPayload) {
  native = p;
  setActive(p);
  crossWindow?.started({kind:p.kind,items:p.items});
}

export function endNative() {
  if (native && crossWindow) crossWindow.ended();
  native = null;
  clearOver();
  if (active && !stop) setActive(null);
}

const isOs = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes("Files");

function nativePayload(dt: DataTransfer | null): DragPayload | null {
  if (native) return native;
  // Windows-App: Dateien ziehen über das Betriebssystem (features/files/dragOut.ts), dort kommt nur „Files“ an
  if (foreign && dt && (Array.from(dt.types ?? []).includes(FOREIGN_TYPE) || isOs(dt))) return foreign;
  if (isOs(dt)) return { kind: "os", items: [{ kind: "os", id: "os", title: tr("common.files") }] };
  return null;
}

// ---------------------------------------------------------------- Ziehen zwischen Fenstern (Desktop)

/** Kennzeichen eines Ziehens aus einem anderen Fenster dieser App */
export const FOREIGN_TYPE = "application/x-bergwork-drag";
/** Ziehen, das in einem anderen Fenster begann (Inhalt kam per Ereignis) */
let foreign: DragPayload | null = null;
/** Weg über Fenstergrenzen: natives Ziehen meldet Beginn/Ende, Zeiger-Ziehen Position (Bildschirm, physisch) und Ablegen */
export interface CrossWindow {
  started(p: DragPayload): void;
  ended(): void;
  pointer?: {
    /** Zeiger außerhalb dieses Fensters (`null`: wieder drinnen bzw. vorbei) */
    hover(p: DragPayload | null, screen: { x: number; y: number }): void;
    drop(p: DragPayload, screen: { x: number; y: number }): void;
  };
}
let crossWindow: CrossWindow | null = null;

/** Desktop mit mehreren Fenstern: Weg für Ziehen über Fenstergrenzen anmelden (features/dnd/fenster-ziehen.ts) */
export function setCrossWindow(api: CrossWindow | null): void {
  crossWindow = api;
}

/** Dateien, die gerade aus einem anderen Fenster dieser App gezogen werden (Knoten-IDs), sonst null */
export function foreignFileIds(): string[] | null {
  return foreign?.kind === "file" ? foreign.items.map((i) => i.id) : null;
}

/**
 * Zeiger-Ziehen aus einem anderen Fenster steht über diesem (Fensterkoordinaten): Ziel hervorheben wie beim eigenen
 * Ziehen; `null` = weg
 */
export function foreignPointer(p: DragPayload | null, at?: { x: number; y: number }): void {
  if (!p || !at) {
    if (active && !stop && !native) {
      clearOver();
      setActive(null);
    }
    return;
  }
  if (stop || native) return;
  const same = active && active.kind === p.kind && active.items.length === p.items.length && active.items.every((i, k) => i.id === p.items[k]!.id);
  if (!same) setActive(p);
  else active = p;
  track(at);
  setOver(resolveAt(at.x, at.y, p));
}

/** Ziel unter dem Zeiger (Schlüssel der Ablage-Aktion), z. B. `tabs-rail` */
export const overKey = (): string | null => over?.key ?? null;

/** Zeiger-Ziehen aus einem anderen Fenster hier losgelassen: wie eigenes Ablegen. Liefert, ob ein Ziel es nahm. */
export function foreignPointerDrop(p: DragPayload, at: { x: number; y: number }): boolean {
  const a = resolveAt(at.x, at.y, p);
  clearOver();
  if (!stop && !native) setActive(null);
  if (!a?.run) return false;
  a.run(p);
  return true;
}

/** Gezogene Dateien (Datei-IDs der Ablage) – auch aus einem anderen Fenster; leer, wenn keine Dateien gezogen werden */
export function draggedFileIds(): ID[] {
  const p = native ?? foreign ?? active;
  return p?.kind === "file" ? p.items.map((i) => i.id) : [];
}

/** Kommt das laufende Ziehen (Dateien dieser App) von der anderen Seite – Hauptansicht ↔ Tab rechts? */
export const dragFromOtherPane = (paneId: string | null): boolean => !!(native ?? active) && !foreign && fromPane !== paneId;

/** Läuft gerade ein Ziehen, das in einem anderen Fenster dieser App begann (Inhalt kam per Ereignis)? */
export const dragFromOtherWindow = (): boolean => !native && !!foreign;

/** Kommt das native Ziehen aus einem anderen Fenster dieser App? */
export const isForeignDrag = (dt: DataTransfer | null): boolean => !!foreign && !!dt && Array.from(dt.types ?? []).includes(FOREIGN_TYPE);

/** Anderes Fenster hat ein Ziehen begonnen bzw. beendet */
export function setForeignDrag(p: DragPayload | null): void {
  foreign = p;
  if (!p && active && !native && !stop && active.kind !== "os") {
    clearOver();
    setActive(null);
  }
}

function allowedEffect(dt: DataTransfer, want: "copy" | "move" | "link"): "copy" | "move" | "link" | "none" {
  const allowed = dt.effectAllowed;
  if (!allowed || allowed === "all" || allowed === "uninitialized") return want;
  if (allowed.toLowerCase().includes(want)) return want;
  return allowed === "copyMove" || allowed === "copyLink" || allowed === "copy" ? "copy" : allowed === "linkMove" || allowed === "move" ? "move" : allowed === "link" ? "link" : "none";
}

if (typeof window !== "undefined") {
  window.addEventListener("dragenter", (e) => {
    if (!active && isOs(e.dataTransfer)) setActive(nativePayload(e.dataTransfer));
  });
  window.addEventListener("dragover", (e) => {
    const p = nativePayload(e.dataTransfer);
    // Tab aus der Tab-Leiste: nur die Leiste nimmt ihn (shell/tabs/TabArea.tsx), sonst nichts hervorheben oder federn
    if (!p || p.kind === "tab") return;
    if (!active) setActive(p);
    track({ x: e.clientX, y: e.clientY });
    clearTimeout(watchdog);
    // Ohne weitere dragover-Ereignisse (Esc, Fenster verlassen) räumt der Wächter auf – erst nach der Federzeit,
    // sonst federt ein Reiter nie, wenn der Browser beim Stillhalten keine dragover-Ereignisse schickt
    watchdog = window.setTimeout(() => {
      if (!native && active?.kind === "os") setActive(null);
      clearOver();
    }, SPRING_MS + 300);
    // Hinweis am Zeiger gilt nur für das Ereignis, in dem die Ansicht ihn gesetzt hat
    if (hintEl && hintEvent !== e) dragHint(null);
    if (e.defaultPrevented) {
      // Eine Ansicht behandelt das Ziel selbst (z. B. Ordnerzeilen im Dateien-Reiter); federt es, bleibt das stehen
      if (over && viewSpring !== e) setOver(null);
      return;
    }
    const a = resolveAt(e.clientX, e.clientY, { ...p, copy: e.ctrlKey || e.altKey });
    setOver(a);
    if (a?.run) {
      e.preventDefault();
      e.dataTransfer!.dropEffect = allowedEffect(e.dataTransfer!, a.effect ?? (p.kind === "os" || e.ctrlKey || e.altKey ? "copy" : "move"));
    } else if (p.kind === "os") {
      // Daneben fallen gelassene Dateien nicht vom Browser öffnen lassen (auch in der Desktop-App wichtig)
      e.preventDefault();
      e.dataTransfer!.dropEffect = "none";
    }
  });
  window.addEventListener("drop", (e) => {
    const p = nativePayload(e.dataTransfer);
    clearTimeout(watchdog);
    if (p && p.kind !== "tab" && !e.defaultPrevented) {
      const a = resolveAt(e.clientX, e.clientY, p);
      e.preventDefault();
      if (a?.run) a.run({ ...p, data: e.dataTransfer, copy: e.ctrlKey || e.altKey });
    }
    endNative();
    foreign = null;
    setActive(null);
  });
  window.addEventListener("dragend", () => {
    sprungAt = null;
    clearTimeout(watchdog);
    endNative();
  });
  // Loslassen beendet jedes Federn SOFORT – vor den Ablege-Handlern der Ansichten (Capture-Phase). Ordnerzeilen im
  // Dateien-Reiter stoppen das drop-Ereignis selbst, und die verschobene Quellzeile verschwindet aus der Liste, sodass
  // auch kein dragend mehr ankommt: die schon laufende Federzeit wechselte dann ~1 s nach dem Loslassen doch in den
  // Zielordner (Rückmeldung 20.11.: beim Ablegen einer Datei auf einem Ordner nicht in den Ordner wechseln). Hineinwechseln nur durch Verweilen VOR dem Loslassen.
  window.addEventListener(
    "drop",
    () => {
      clearTimeout(watchdog);
      clearOver();
      // ohne dragend (Quelle entfernt): nach allen Ablege-Handlern aufräumen
      setTimeout(() => native && endNative(), 0);
      // nach den Ablege-Handlern (die lesen `springHeld`)
      setTimeout(() => (sprungAt = null), 0);
    },
    true,
  );
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null && !native) {
      clearOver();
      if (active?.kind === "os") setActive(null);
    }
  });
}

// ---------------------------------------------------------------- Gezogene Quelle (#236)

const NO_IDS: readonly never[] = [];

/**
 * Gezogene Einträge einer Liste (Quelle gedimmt, `.is-drag-source`), die sicher wieder enden. Bis 0.1.42 endete der
 * Zustand nur am `dragend` der Zeile: Verschwindet die Zeile durch das Verschieben aus der Liste, kommt dragend nie bei
 * React an; unter Windows zieht das Betriebssystem (SHDoDragDrop, features/files/dragOut.ts), und das um ein Bild
 * verzögerte Setzen kam nach dem Ende – die Einträge blieben hellgrau (Rückmeldung 27.11.2026: nach dem Loslassen beim
 * Verschieben bleibt die hellgraue Markierung stehen). Jetzt endet er bei
 * drop und dragend irgendwo im Fenster, Escape, Fokusverlust und der ersten Zeigerbewegung ohne gedrückte Taste; ein
 * verspätetes Setzen nach dem Ende verfällt.
 */
export function useDragSource<T>(): { ids: readonly T[]; start: (ids: T[]) => void; end: () => void } {
  const [ids, setIds] = useState<readonly T[]>(NO_IDS);
  const run = useRef(0);
  const live = useRef(false);
  const end = useCallback(() => {
    live.current = false;
    run.current += 1;
    setIds((cur) => (cur.length ? NO_IDS : cur));
  }, []);
  const start = useCallback((next: T[]) => {
    const id = (run.current += 1);
    live.current = true;
    // erst nach dem Schnappschuss des Zieh-Bilds dimmen – und nur, wenn dieses Ziehen dann noch läuft
    requestAnimationFrame(() => {
      if (run.current === id && live.current) setIds(next);
    });
  }, []);
  const dimmed = ids.length > 0;
  useEffect(() => {
    if (!dimmed) return;
    // nach den Ablege-Handlern (die verschobene Zeile verschwindet, dragend kommt dann nicht mehr)
    const later = () => setTimeout(end, 0);
    const key = (e: KeyboardEvent) => e.key === "Escape" && end();
    // ohne gedrückte Taste: das Ziehen ist vorbei (während des Ziehens schickt der Browser keine Zeigerbewegungen)
    const move = (e: PointerEvent) => e.buttons === 0 && end();
    window.addEventListener("drop", later, true);
    window.addEventListener("dragend", later, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", end);
    window.addEventListener("pointermove", move, true);
    return () => {
      window.removeEventListener("drop", later, true);
      window.removeEventListener("dragend", later, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", end);
      window.removeEventListener("pointermove", move, true);
    };
  }, [dimmed, end]);
  return { ids, start, end };
}

// ---------------------------------------------------------------- Hilfen für Zonen

/** Ein Element im Ziel mit `data-*`-Attribut finden (innerhalb der Zone) */
export function closestIn(target: HTMLElement, selector: string): HTMLElement | null {
  return target.closest<HTMLElement>(selector);
}

export const kindsOf = (p: DragPayload) => p.kind;
export const ids = (p: DragPayload) => p.items.map((i) => i.id);
export const count = (p: DragPayload, one: string, many: string) => (p.items.length > 1 ? `${p.items.length} ${many}` : one);

/** Nur für Tests: Federn ohne Fenster durchspielen */
export const springTest = { track, clear: clearOver };
