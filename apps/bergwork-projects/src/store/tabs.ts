// Tabs rechts neben der Hauptansicht: „In neuem Tab öffnen“ (Rückmeldung 23.11.2026, interne Notiz/
// fenster-tabs-konzept.md, Variante A: Leiste ganz rechts). Ein Tab ist ein Ort (Projekt, „Ich“, Unternehmen) bzw. ein
// Ordner darin, mit eigener Navigation auf demselben Store – kein zweites Fenster, kein Abbild, kein Abgleich.
// Gemerkt je Gerät (localStorage, nicht im Konto-Abgleich): offene Tabs mit Reiter und Auswahl, Reihenfolge, aktiver
// Tab, Breite. Nachgeladen (App.tsx `TabsSlot`), nicht im Startpfad; dort liegt nur der Merker `TABS_KEY` (store/nav.ts).

import { useSyncExternalStore } from "react";
import type { ID, Scope, TabId } from "../domain/types";
import { MAIN_VIEW, closeViewSurface, openViewSurface } from "../ui/ansicht";
import { TABS_KEY, contextKeyOf, getActivePane, navHash, navigate, notePlace, registerTabs, rememberedItem, rememberedTab, setActivePane, setTabsWanted, tabsFor, type Nav, type Pane } from "./nav";
import { kurz, logInfo } from "../platform/applog";

/** `place`: ganzer Ort (höchstens einmal offen); `folder`: Ordner, Laufwerk oder „Dieser PC“ (immer ein neuer Tab) */
export type TabKind = "place" | "folder";

export interface Tab {
  id: string;
  kind: TabKind;
  nav: Nav;
}

export interface TabsState {
  tabs: Tab[];
  active: string | null;
  /** Anteil der Hauptansicht an der Breite beider Seiten (zugeklappte Leiste) */
  ratio: number;
  /** schmales Fenster (eine Seite zur Zeit): welche Seite gezeigt wird (gemerkt wie der aktive Tab) */
  shown: "main" | "tab";
}

const MAX_CLOSED = 10;

const clampRatio = (r: number) => (Number.isFinite(r) ? Math.min(0.8, Math.max(0.2, r)) : 0.5);

function load(): TabsState {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) ?? "null") as Partial<TabsState> | null;
    const tabs = Array.isArray(v?.tabs)
      ? v.tabs.filter((t): t is Tab => !!t && typeof t.id === "string" && (t.kind === "place" || t.kind === "folder") && !!t.nav && typeof t.nav.tab === "string").map((t) => ({ id: t.id, kind: t.kind, nav: { scope: t.nav.scope === "company" ? "company" : "personal", projectId: t.nav.projectId ?? null, tab: t.nav.tab, item: t.nav.item ?? null } as Nav }))
      : [];
    const active = tabs.some((t) => t.id === v?.active) ? v!.active! : (tabs[tabs.length - 1]?.id ?? null);
    return { tabs, active, ratio: clampRatio(Number(v?.ratio ?? 0.5)), shown: v?.shown === "main" ? "main" : "tab" };
  } catch {
    return { tabs: [], active: null, ratio: 0.5, shown: "tab" };
  }
}

let state: TabsState = typeof localStorage !== "undefined" ? load() : { tabs: [], active: null, ratio: 0.5, shown: "tab" };
// i18n-ignore (Protokoll, nicht für Nutzer)
if (state.tabs.length) logInfo("tabs", `${state.tabs.length} Tabs wieder geladen (aktiv ${kurz(state.active)})`);
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** geschlossene Tabs (Strg Umschalt T), nur diese Sitzung */
const closed: { tab: Tab; index: number }[] = [];
/** Verlauf je Tab (Maustasten Zurück/Vor), nur diese Sitzung */
const history = new Map<string, { back: Nav[]; fwd: Nav[] }>();

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const { tabs, active, ratio, shown } = state;
      localStorage.setItem(TABS_KEY, JSON.stringify({ tabs, active, ratio, shown }));
    } catch {
      /* nur diese Sitzung */
    }
  }, 200);
}

function set(patch: Partial<TabsState>) {
  state = { ...state, ...patch };
  save();
  setTabsWanted(state.tabs.length > 0);
  for (const l of listeners) l();
}

/** Sofort schreiben (Tests, Fenster schließt) */
export function flushTabs(): void {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  try {
    const { tabs, active, ratio, shown } = state;
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs, active, ratio, shown }));
  } catch {
    /* nur diese Sitzung */
  }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", flushTabs);

export const getTabs = (): TabsState => state;
export function subscribeTabs(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
export function useTabs(): TabsState {
  return useSyncExternalStore(subscribeTabs, getTabs, getTabs);
}

const tabById = (id: string | null) => (id ? state.tabs.find((t) => t.id === id) : undefined);
export const activeTab = (): Tab | undefined => tabById(state.active);

let seq = 0;
const newId = () => `tab-${Date.now().toString(36)}-${(seq += 1)}`;

// ---------------------------------------------------------------- Seite je Tab (store/nav.ts `Pane`)

const panes = new Map<string, Pane>();

function updateNav(id: string, nav: Nav, push: boolean) {
  const tab = tabById(id);
  if (!tab) return;
  if (push) {
    const h = history.get(id) ?? { back: [], fwd: [] };
    h.back = [...h.back.slice(-49), tab.nav];
    h.fwd = [];
    history.set(id, h);
  }
  set({ tabs: state.tabs.map((t) => (t.id === id ? { ...t, nav } : t)) });
  // Ansichtsfläche des Tabs (ui/ansicht.ts): zuletzt offener Reiter und Auswahl je Ort gelten für diesen Tab
  notePlace(nav, id);
}

/** Seite eines Tabs (gleiches Objekt für dieselbe ID: Abos und Fokus hängen daran) */
export function paneOf(id: string): Pane {
  let pane = panes.get(id);
  if (pane) return pane;
  const fallback: Nav = { scope: "personal", projectId: null, tab: "files", item: null };
  let place: Omit<Nav, "item"> | null = null;
  let context: Pick<Nav, "scope" | "projectId"> | null = null;
  const get = () => tabById(id)?.nav ?? fallback;
  pane = {
    id,
    get,
    place: () => {
      const n = get();
      if (!place || place.scope !== n.scope || place.projectId !== n.projectId || place.tab !== n.tab) place = { scope: n.scope, projectId: n.projectId, tab: n.tab };
      return place;
    },
    context: () => {
      const n = get();
      if (!context || context.scope !== n.scope || context.projectId !== n.projectId) context = { scope: n.scope, projectId: n.projectId };
      return context;
    },
    subscribe: subscribeTabs,
    go: (next, options) => {
      const tab = tabById(id);
      if (!tab) return navigate(next, { replace: options.replace, pane: null });
      const cur = tab.nav;
      const merged: Nav = { ...cur, ...next };
      if (next.scope !== undefined && next.projectId === undefined) merged.projectId = null;
      // Ein Tab bleibt bei seinem Ort: andere Orte (Suche, Verweise, Projektname in einer Mail) öffnet die Hauptansicht
      if (contextKeyOf(merged) !== contextKeyOf(cur)) {
        setActivePane(null);
        return navigate(next, { replace: options.replace, pane: null });
      }
      if (!tabsFor(merged).includes(merged.tab)) merged.tab = tabsFor(merged)[0]!;
      // anderer Reiter: dort weiter, wo man war; derselbe Reiter noch einmal: zur Übersicht (wie die Hauptansicht)
      if (next.item === undefined && next.tab !== undefined) merged.item = merged.tab !== cur.tab ? rememberedItem(merged, id) : null;
      if (merged.scope === cur.scope && merged.projectId === cur.projectId && merged.tab === cur.tab && merged.item === cur.item) return;
      updateNav(id, merged, !options.replace);
    },
  };
  panes.set(id, pane);
  return pane;
}

/** Maustaste Zurück/Vor in einem Tab */
export function tabBack(id: string, forward = false): boolean {
  const h = history.get(id);
  const tab = tabById(id);
  const to = forward ? h?.fwd.pop() : h?.back.pop();
  if (!h || !tab || !to) return false;
  (forward ? h.back : h.fwd).push(tab.nav);
  set({ tabs: state.tabs.map((t) => (t.id === id ? { ...t, nav: to } : t)) });
  return true;
}

// ---------------------------------------------------------------- Öffnen, schließen, ordnen

export interface OpenTabOptions {
  /** Reiter (Standard: zuletzt offener Reiter dieses Orts) */
  tab?: TabId;
  /** Auswahl (Standard: zuletzt ausgewählt) */
  item?: ID | null;
  /** Ordner-Tab (1.10): immer neu, Reiter Dateien, `item` = Ordner, Wurzel bzw. `THIS_PC_ITEM` */
  folder?: boolean;
  /** Fokus nach rechts (Menü, Knopf, Kürzel); Mittelklick lässt ihn, wo er war (3.8) */
  focus?: boolean;
  /** Stelle in der Leiste (Projekt auf die Leiste gezogen) */
  index?: number;
}

/** Ort als Tab öffnen; ist er schon als ganzer Ort offen, kommt dieser Tab nach vorn. Liefert die ID. */
export function openTab(where: { scope: Scope; projectId: ID | null }, opts: OpenTabOptions = {}): string {
  const base = { scope: where.scope, projectId: where.projectId };
  const tabs = tabsFor(base);
  if (!opts.folder) {
    const open = state.tabs.find((t) => t.kind === "place" && contextKeyOf(t.nav) === contextKeyOf(base));
    if (open) {
      if (opts.tab && opts.tab !== open.nav.tab) paneOf(open.id).go({ tab: opts.tab, ...(opts.item !== undefined ? { item: opts.item } : {}) }, { replace: false });
      activateTab(open.id, opts.focus !== false);
      return open.id;
    }
  }
  // neue Ansichtsfläche übernimmt die der öffnenden Seite (ui/ansicht.ts): Sortierung, Spalten, Ansicht, Merker …
  const from = getActivePane()?.id ?? MAIN_VIEW;
  const remembered = rememberedTab(base, from);
  const tab: TabId = opts.folder ? "files" : opts.tab && tabs.includes(opts.tab) ? opts.tab : remembered && tabs.includes(remembered) ? remembered : tabs.includes("files") ? "files" : tabs[0]!;
  const nav: Nav = { ...base, tab, item: opts.item !== undefined ? opts.item : rememberedItem({ ...base, tab }, from) };
  const entry: Tab = { id: newId(), kind: opts.folder ? "folder" : "place", nav };
  openViewSurface(entry.id, from);
  const list = [...state.tabs];
  const at = opts.index === undefined ? list.length : Math.max(0, Math.min(list.length, opts.index));
  list.splice(at, 0, entry);
  set({ tabs: list, active: opts.focus === false && state.active ? state.active : entry.id, shown: opts.focus === false && state.active ? state.shown : "tab" });
  if (opts.focus !== false) setActivePane(paneOf(entry.id));
  return entry.id;
}

/** Tab nach vorn holen (`focus`: Fokus nach rechts) */
export function activateTab(id: string, focus = true): void {
  if (!tabById(id)) return;
  if (state.active !== id || state.shown !== "tab") set({ active: id, shown: "tab" });
  if (focus) setActivePane(paneOf(id));
  else if (getActivePane() && getActivePane()!.id !== id) setActivePane(paneOf(id));
}

/** Schmales Fenster: Hauptansicht bzw. Tab zeigen */
export function showSide(side: "main" | "tab"): void {
  if (state.shown !== side) set({ shown: side });
  setActivePane(side === "main" || !state.active ? null : paneOf(state.active));
}

function remove(id: string): Tab | undefined {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return undefined;
  const tab = state.tabs[i]!;
  const tabs = state.tabs.filter((t) => t.id !== id);
  const active = state.active === id ? (tabs[i]?.id ?? tabs[i - 1]?.id ?? null) : state.active;
  const hadFocus = getActivePane()?.id === id;
  set({ tabs, active });
  panes.delete(id);
  history.delete(id);
  if (hadFocus) setActivePane(active ? paneOf(active) : null);
  if (!tabs.length) setActivePane(null);
  return tab;
}

/** Tab schließen; merkt ihn für Strg Umschalt T. Liefert den geschlossenen Tab. */
export function closeTab(id: string): Tab | undefined {
  const index = state.tabs.findIndex((t) => t.id === id);
  const tab = remove(id);
  if (tab) {
    closed.push({ tab, index });
    // aus dem Stapel gefallen (nicht mehr wieder zu öffnen): seine Ansichtsfläche vergessen
    if (closed.length > MAX_CLOSED) closeViewSurface(closed.shift()!.tab.id);
  }
  return tab;
}

/** Zuletzt geschlossenen (bzw. diesen) Tab wieder öffnen – an seiner Stelle, aktiv */
export function reopenClosedTab(id?: string): string | null {
  const at = id ? closed.findIndex((c) => c.tab.id === id) : closed.length - 1;
  if (at < 0) return null;
  const last = closed.splice(at, 1)[0]!;
  const list = [...state.tabs];
  // Ort inzwischen wieder als ganzer Ort offen: dorthin
  const dup = last.tab.kind === "place" ? list.find((t) => t.kind === "place" && contextKeyOf(t.nav) === contextKeyOf(last.tab.nav)) : undefined;
  if (dup) {
    activateTab(dup.id);
    return dup.id;
  }
  list.splice(Math.min(last.index, list.length), 0, last.tab);
  set({ tabs: list, active: last.tab.id, shown: "tab" });
  setActivePane(paneOf(last.tab.id));
  return last.tab.id;
}

export function closeOtherTabs(id: string): void {
  for (const t of state.tabs) if (t.id !== id) closeTab(t.id);
  activateTab(id);
}

/** Reihenfolge: Tab an die Stelle `index` (nach dem Entfernen gezählt) */
export function moveTab(id: string, index: number): void {
  const tab = tabById(id);
  if (!tab) return;
  const rest = state.tabs.filter((t) => t.id !== id);
  rest.splice(Math.max(0, Math.min(rest.length, index)), 0, tab);
  if (rest.every((t, i) => t === state.tabs[i])) return;
  set({ tabs: rest });
}

export function setTabsRatio(ratio: number): void {
  const r = clampRatio(ratio);
  if (Math.abs(r - state.ratio) > 0.0005) set({ ratio: r });
}

/** Nächster bzw. voriger Tab (Strg Tab), `n`-ter (Strg 1 … 8), letzter (Strg 9) */
export function cycleTab(step: 1 | -1): void {
  if (!state.tabs.length) return;
  const i = state.tabs.findIndex((t) => t.id === state.active);
  activateTab(state.tabs[(i + step + state.tabs.length) % state.tabs.length]!.id);
}
export function nthTab(n: number): void {
  const tab = n >= 9 ? state.tabs[state.tabs.length - 1] : state.tabs[n - 1];
  if (tab) activateTab(tab.id);
}

/**
 * Tab herausziehen bzw. „In eigenem Fenster öffnen“: wird ein eigenes Fenster (das von heute, mit gemerkter Größe;
 * platform/fenster.ts), `at` = Bildschirmstelle (physisch), an der losgelassen wurde. Der Tab verschwindet aus der
 * Leiste, sobald das Fenster da ist.
 */
export async function detachTab(id: string, at?: { x: number; y: number }): Promise<boolean> {
  const tab = tabById(id);
  // nachgeladen: der Tab-Zustand kommt ohne Store und Fenster-Aufrufe aus (Tests, Startpfad)
  const [{ getState }, { scopeTitle }, { canOpenWindows, openProjectWindow, openScopeWindow }] = await Promise.all([import("./store"), import("../domain/selectors"), import("../platform/fenster")]);
  if (!tab || !canOpenWindows()) return false;
  const s = getState();
  const project = tab.nav.projectId ? s.projects.find((p) => p.id === tab.nav.projectId) : undefined;
  const hash = navHash(tab.nav);
  const ok = tab.nav.projectId ? !!project && (await openProjectWindow(project.id, project.name, hash, at)) : await openScopeWindow(tab.nav.scope, scopeTitle(s, tab.nav.scope), hash, at);
  if (ok) {
    remove(id);
    // das eigene Fenster hat seine eigene Hauptansicht (ui/ansicht.ts)
    closeViewSurface(id);
  }
  return ok;
}

/** Adresse des Orts eines Tabs (Link kopieren, eigenes Fenster) */
export const tabHash = (tab: Tab): string => navHash(tab.nav);

/**
 * Tabs, deren Ort es nicht mehr gibt (Projekt gelöscht, Zugriff weg), schließen. Archivierte Projekte bleiben (sie
 * lassen sich öffnen). Liefert die geschlossenen Tabs (für den Hinweis).
 */
export function pruneTabs(projectIds: ReadonlySet<ID>): Tab[] {
  const gone = state.tabs.filter((t) => t.nav.projectId && !projectIds.has(t.nav.projectId));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (gone.length) logInfo("tabs", `${gone.length} Tabs geschlossen, Projekt nicht mehr da (${gone.map((t) => kurz(t.nav.projectId)).join(", ")}; ${projectIds.size} Projekte bekannt)`);
  for (const t of gone) {
    remove(t.id);
    closeViewSurface(t.id);
  }
  return gone;
}

// ab jetzt öffnet store/nav.ts `openInTab` ohne Umweg über import() (im selben Takt wie der Klick)
registerTabs({ openTab });

/** Tab für Tests zurücksetzen */
export function resetTabsForTest(next: Partial<TabsState> = {}): void {
  closed.length = 0;
  history.clear();
  panes.clear();
  state = { tabs: [], active: null, ratio: 0.5, shown: "tab", ...next };
  setActivePane(null);
  for (const l of listeners) l();
}
