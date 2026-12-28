// Navigation über den URL-Hash: #/personal/mail, #/company/projects, #/project/<id>/tasks?item=<id>
// Browser-Zurück funktioniert dadurch wie erwartet.

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import type { ID, Scope, TabId } from "../domain/types";
import { t } from "../i18n";
import { isOwnWindow, showInMain, windowItem, windowProject, windowScope } from "../platform/fenster";
import type { OpenTabOptions } from "./tabs";
import { accountPrefs } from "../domain/account-prefs";
import { MAIN_VIEW, accountBackend, deviceTextBackend, readView, setViewValue, subscribeView, viewValue, writeView } from "../ui/ansicht";
import { afterBack, backPending, goBack, keepLayer } from "@bergwork/schliff/touch/backStack";
import { isPhoneLayout } from "@bergwork/schliff/breakpoints";
import { deviceText, deviceValue, setDeviceValue, uiKey } from "../ui/remember";

export interface Nav {
  scope: Scope;
  projectId: ID | null;
  tab: TabId;
  /** Ausgewähltes Objekt (Mail, Datei, Aufgabe, Termin …) – optional */
  item: ID | null;
}

export const PROJECT_TABS: TabId[] = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"];
export const PERSONAL_TABS: TabId[] = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"];
export const COMPANY_TABS: TabId[] = ["projects", "files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "people", "templates", "insights"];

export const TAB_LABEL: Record<TabId, string> = {
  get projects() { return t("common.projects"); },
  get files() { return t("common.files"); },
  mail: "Mail",
  get tasks() { return t("common.tasks"); },
  chat: "Chat",
  get calendar() { return t("common.calendar"); },
  get contacts() { return t("common.contacts"); },
  get notes() { return t("common.notes"); },
  get people() { return t("common.employees"); },
  get templates() { return t("common.templates"); },
  get insights() { return t("common.analytics"); },
};

// Welche Reiter es gibt, hängt an den Modulen des Unternehmens und den ausgeblendeten Reitern der Person
// (`domain/modules.ts`). Die App meldet das über `setTabFilter`; ohne Filter (Tests) gibt es alle.
let tabFilter: (tab: TabId) => boolean = () => true;

/** Alle Reiter eines Bereichs, ohne Modul-/Personenfilter */
export function allTabsFor(nav: Pick<Nav, "scope" | "projectId">): TabId[] {
  if (nav.projectId) return PROJECT_TABS;
  return nav.scope === "company" ? COMPANY_TABS : PERSONAL_TABS;
}

/** Sichtbare Reiter eines Bereichs (nie leer) */
export function tabsFor(nav: Pick<Nav, "scope" | "projectId">): TabId[] {
  const all = allTabsFor(nav);
  const shown = all.filter((t) => tabFilter(t));
  return shown.length ? shown : all;
}

/** Filter setzen (liest den aktuellen Zustand bei jedem Aufruf) */
export function setTabFilter(filter: (tab: TabId) => boolean): void {
  tabFilter = filter;
  revalidateTab();
}

/** Liegt der offene Reiter nach einer Änderung (Modul aus, Reiter ausgeblendet) außerhalb, zum Standardreiter wechseln */
export function revalidateTab(): void {
  if (typeof location === "undefined") return;
  if (!tabsFor(current).includes(current.tab)) navigate({ tab: parse(format({ ...current, item: null })).tab }, { replace: true });
  // Adresse nannte einen Reiter, den es nicht (mehr) gibt: Adresse an den gezeigten Reiter anpassen
  else if (parse(location.hash).tab === current.tab && location.hash !== format(current)) {
    history.replaceState(null, "", format(current));
    verarbeitet = location.hash;
  }
}

function parse(hash: string): Nav {
  const [path, query = ""] = hash.replace(/^#\/?/, "").split("?");
  const parts = (path ?? "").split("/").filter(Boolean);
  const item = new URLSearchParams(query).get("item");
  const scopeHint = new URLSearchParams(query).get("from") === "company" ? "company" : "personal";
  if (parts[0] === "project" && parts[1]) {
    const tab = (parts[2] as TabId) ?? "files";
    const tabs = tabsFor({ scope: scopeHint, projectId: parts[1] });
    return { scope: scopeHint, projectId: parts[1], tab: tabs.includes(tab) ? tab : tabs.includes("files") ? "files" : tabs[0]!, item };
  }
  const scope: Scope = parts[0] === "company" ? "company" : "personal";
  const tabs = tabsFor({ scope, projectId: null });
  const tab = parts[1] as TabId;
  const fallback: TabId = scope === "company" ? "projects" : "mail";
  return { scope, projectId: null, tab: tabs.includes(tab) ? tab : tabs.includes(fallback) ? fallback : tabs[0]!, item };
}

function format(nav: Nav): string {
  const query = new URLSearchParams();
  if (nav.item) query.set("item", nav.item);
  if (nav.projectId && nav.scope === "company") query.set("from", "company");
  const q = query.toString();
  const path = nav.projectId ? `project/${nav.projectId}/${nav.tab}` : `${nav.scope}/${nav.tab}`;
  return `#/${path}${q ? `?${q}` : ""}`;
}

// Projektfenster (platform/fenster.ts): zeigt nur sein Projekt, Bereichsfenster nur seinen Bereich („Ich“ bzw.
// Unternehmen) ohne Projekte. Andere Orte (anderes Projekt, anderer Bereich) öffnet das Hauptfenster – wie ein Link
// aus einer Outlook-Mail im eigenen Fenster.
// Objektfenster (Aufgabe, Termin, #298) haben keine Orte: jede Navigation geht ins Hauptfenster.
const outside = (nav: Pick<Nav, "projectId" | "scope">) =>
  windowItem !== null ||
  (windowProject !== null ? nav.projectId !== windowProject : windowScope !== null && (nav.projectId !== null || nav.scope !== windowScope));
function showOutside(nav: Nav) {
  showInMain(format(nav));
}

let current: Nav = (() => {
  const nav = parse(typeof location !== "undefined" ? location.hash : "");
  if (windowItem !== null || !outside(nav)) return nav;
  return parse(windowProject !== null ? `#/project/${windowProject}/files` : `#/${windowScope}/`);
})();
const listeners = new Set<() => void>();

/**
 * Adresse, die die Navigation zuletzt verarbeitet hat (Start, `hashchange`, eigenes Schreiben; #411/#412). Weicht die
 * Adresse davon ab, ist ein Sprung noch nicht verarbeitet (Link, `location.hash = …`: `hashchange` kommt erst danach) –
 * dann verwirft `navigate` eine reine Auswahl, sie gehört zur eben noch gezeigten Ansicht. Kommt binnen
 * `UEBERNEHMEN_MS` kein `hashchange` (Adresse ohne Ereignis geändert, z. B. `replaceState` von außen), übernimmt die
 * Navigation die Adresse – eine Abweichung sperrt Klicks nie dauerhaft.
 */
let verarbeitet = typeof location !== "undefined" ? location.hash : "";
const UEBERNEHMEN_MS = 100;
let uebernehmen: ReturnType<typeof setTimeout> | null = null;
const navLog = (level: "info" | "warn", text: string) => void import("../platform/applog").then((l) => l.appLog(level, "nav", text));
function adresseUebernehmen() {
  uebernehmen = null;
  if (location.hash === verarbeitet) return;
  // i18n-ignore (Protokoll, ohne Namen und IDs)
  navLog("warn", "Adresse ohne Sprung-Ereignis geändert – übernommen");
  verarbeitet = location.hash;
  const next = parse(location.hash);
  if (outside(next)) return;
  current = next;
  rememberPlace(current);
  for (const l of listeners) l();
}

// ---------------------------------------------------------------- Wo war ich? (je Projekt und Reiter)
// Rückmeldung 20.11.: je Projekt und darin je Reiter merken, wo man zuletzt war, z. B. Ordner oder Mail. Gemerkt wird je Ort (Projekt bzw. Bereich + Reiter) die Auswahl (`item`: Mail,
// Datei bzw. Ordner, Aufgabe, Termin, Chat …) und je Projekt/Bereich der zuletzt offene Reiter – an Projekt+Reiter
// gebunden, nicht an ein Fenster (passt so auch zu einem späteren Projekt-Fenster). Persönlich, lokal je Gerät.

const PLACES_KEY = "bergwork-projects:nav-places";
const MAX_PLACES = 400;
interface Places {
  /** `<ort>|<reiter>` → zuletzt ausgewählt */
  item: Record<string, ID>;
  /** `<ort>` → zuletzt offener Reiter */
  tab: Record<string, TabId>;
}
const ctxKey = (nav: Pick<Nav, "scope" | "projectId">) => (nav.projectId ? `p:${nav.projectId}` : nav.scope);
const placeKey = (nav: Pick<Nav, "scope" | "projectId" | "tab">) => `${ctxKey(nav)}|${nav.tab}`;
let places: Places | null = null;
let placesTimer: ReturnType<typeof setTimeout> | undefined;

function placesOf(): Places {
  if (!places) {
    const v = deviceValue<Places | null>(PLACES_KEY, null);
    places = v && typeof v === "object" ? { item: { ...(v.item ?? {}) }, tab: { ...(v.tab ?? {}) } } : { item: {}, tab: {} };
  }
  return places;
}

function put<T>(map: Record<string, T>, key: string, value: T | null) {
  delete map[key];
  if (value !== null) map[key] = value;
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PLACES))) delete map[k];
}

/**
 * Aktuellen Ort merken (nach jeder Navigation). Gilt zuerst für die eigene Fläche (Fenster bzw. Tab, ui/ansicht.ts):
 * ein anderes Fenster lenkt „wo war ich“ hier nicht um; die gemeinsame Liste ist der Startwert für neue Fenster und den
 * nächsten Start (Rückmeldung 24.11.2026).
 */
function rememberPlace(nav: Nav, surface: string = MAIN_VIEW) {
  setViewValue(surface, `ort:${placeKey(nav)}`, nav.item, true);
  setViewValue(surface, `reiter:${ctxKey(nav)}`, nav.tab, true);
  const p = placesOf();
  put(p.item, placeKey(nav), nav.item);
  put(p.tab, ctxKey(nav), nav.tab);
  clearTimeout(placesTimer);
  placesTimer = setTimeout(() => setDeviceValue(PLACES_KEY, p), 300);
}

/** Zuletzt ausgewähltes Objekt an diesem Ort (für Tests und Ansichten) */
export const rememberedItem = (nav: Pick<Nav, "scope" | "projectId" | "tab">, surface: string = MAIN_VIEW): ID | null =>
  viewValue<ID | null>(surface, `ort:${placeKey(nav)}`, () => placesOf().item[placeKey(nav)] ?? null);
/** Zuletzt offener Reiter in diesem Projekt/Bereich */
export const rememberedTab = (nav: Pick<Nav, "scope" | "projectId">, surface: string = MAIN_VIEW): TabId | null =>
  viewValue<TabId | null>(surface, `reiter:${ctxKey(nav)}`, () => placesOf().tab[ctxKey(nav)] ?? null);
/** Schlüssel des Orts (Projekt bzw. Bereich + Reiter) – für Ansichtszustand außerhalb der Adresse (Mail-Ordner …) */
export const placeKeyOf = placeKey;

if (typeof window !== "undefined") {
  // Haupt- und Projektfenster merken in dieselbe Liste: Änderung des anderen Fensters neu lesen statt überschreiben (gilt
  // hier nur als Startwert für Orte, die dieses Fenster noch nicht hatte)
  window.addEventListener("storage", (e) => {
    if (e.key === PLACES_KEY) places = null;
  });
  rememberPlace(current);
  window.addEventListener("hashchange", () => {
    const next = parse(location.hash);
    if (outside(next)) {
      // Link auf einen Ort außerhalb (z. B. Projekt in einer Mail): im Hauptfenster zeigen, hier bleiben
      history.replaceState(null, "", format(current));
      verarbeitet = location.hash;
      return showOutside(next);
    }
    verarbeitet = location.hash;
    current = next;
    rememberPlace(current);
    for (const l of listeners) l();
  });
}

/** Kontextwechsel beobachten (Abgleich: Projekt geöffnet → frisch lesen) */
export function onNavContext(listener: (ctx: Pick<Nav, "scope" | "projectId">) => void): () => void {
  let last = getContext();
  const l = () => {
    const next = getContext();
    if (next !== last) (last = next), listener(next);
  };
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Ort der Seite mit Fokus (Hauptansicht oder Tab rechts) */
export function getNav(): Nav {
  return activePane ? activePane.get() : current;
}

/** Ort der Hauptansicht (links), auch wenn ein Tab den Fokus hat */
export function getMainNav(): Nav {
  return current;
}

// ---------------------------------------------------------------- Seiten: Hauptansicht links, Tab rechts
// „In neuem Tab öffnen“ (interne Notiz fenster-tabs-konzept): rechts neben der Hauptansicht steht ein Ort mit
// eigener Navigation, auf demselben Store (kein Abbild wie bei eigenen Fenstern). Die Ansichten bekommen Ort und
// Auswahl als Props; was sie über `navigate`/`selectItem`/`openItem` ändern, geht an die Seite mit Fokus (zuletzt
// angeklickt, F6) – bzw. ausdrücklich an ihre eigene Seite (`usePaneNav`, für Effekte). Die Hauptansicht hält die
// Adresse (Hash, Browser-Zurück); ein Tab hält seinen Ort selbst (store/tabs.ts, nachgeladen).

export interface Pane {
  /** Kennung des Tabs */
  id: string;
  get(): Nav;
  /** wie `getPlace`/`getContext`: gleiches Objekt, solange sich nur die Auswahl bzw. der Reiter ändert */
  place(): Omit<Nav, "item">;
  context(): Pick<Nav, "scope" | "projectId">;
  subscribe(listener: () => void): () => void;
  /** Navigieren in diesem Tab; ein anderer Ort geht an die Hauptansicht */
  go(next: Partial<Nav>, options: { replace?: boolean }): void;
}

const PaneContext = createContext<Pane | null>(null);
/** Seite für die Ansichten darunter (Tab rechts); ohne: Hauptansicht */
export const PaneProvider = PaneContext.Provider;
/** Seite, in der die Komponente steht (`null`: Hauptansicht) */
export const usePane = (): Pane | null => useContext(PaneContext);

let activePane: Pane | null = null;
const paneListeners = new Set<() => void>();

/** Seite mit Fokus setzen (`null`: Hauptansicht) – Klick, F6, Öffnen eines Tabs */
export function setActivePane(pane: Pane | null): void {
  if (activePane === pane) return;
  activePane = pane;
  for (const l of paneListeners) l();
}
export const getActivePane = (): Pane | null => activePane;
/** Seite mit Fokus (zeichnet nur beim Wechsel neu) */
export function useActivePane(): Pane | null {
  return useSyncExternalStore(
    (l) => {
      paneListeners.add(l);
      return () => void paneListeners.delete(l);
    },
    getActivePane,
    getActivePane,
  );
}

/** Hat die Seite dieser Komponente den Fokus? Für Tastenkürzel der Ansichten (nur die Seite mit Fokus reagiert) */
export function usePaneGate(): () => boolean {
  const pane = useContext(PaneContext);
  return useCallback(() => activePane === pane, [pane]);
}

/** `navigate`/`selectItem`/`openItem` für die eigene Seite – aus Effekten, die nicht auf einen Klick folgen */
export function usePaneNav() {
  const pane = useContext(PaneContext);
  return useMemo(
    () => ({
      navigate: (next: Partial<Nav>, options: { replace?: boolean } = {}) => navigate(next, { ...options, pane }),
      selectItem: (item: ID | null) => navigate({ item }, { replace: true, pane }),
      openItem: (item: ID) => (pane ? item !== pane.get().item && navigate({ item }, { replace: true, pane }) : openItemMain(item)),
    }),
    [pane],
  );
}

// Bezugsbreite (Konzept 2.7c): Klappt die Tab-Leiste auf, nimmt sie der gezeigten Seite 184 px. Die Seite soll dabei nur
// enger werden, nicht umbauen (Spalten, Lesebereich, Reiterbeschriftung bleiben). Ansichten, die ihre Anordnung aus
// einer gemessenen Breite wählen, zählen diesen Zuschlag dazu (`usePaneSlack`).
const SlackContext = createContext(0);
/** Zuschlag auf gemessene Breiten der Seite darunter (px) */
export const PaneSlackProvider = SlackContext.Provider;
export const usePaneSlack = (): number => useContext(SlackContext);
let mainSlack = 0;
const mainSlackListeners = new Set<() => void>();
/** Zuschlag der Hauptansicht (aufgeklappte Leiste bei eingeklappter Tab-Seite bzw. im schmalen Fenster) */
export function setMainSlack(px: number): void {
  if (mainSlack === px) return;
  mainSlack = px;
  for (const l of mainSlackListeners) l();
}
export function useMainSlack(): number {
  return useSyncExternalStore(
    (l) => {
      mainSlackListeners.add(l);
      return () => void mainSlackListeners.delete(l);
    },
    () => mainSlack,
    () => mainSlack,
  );
}

/** Adresse eines Orts (`#/project/<id>/<reiter>?item=…`) – Link kopieren, eigenes Fenster */
export const navHash = (nav: Nav): string => format(nav);
/** Ort aus einer Adresse */
export const parseNav = (hash: string): Nav => parse(hash);
/** Schlüssel von Projekt bzw. Bereich */
export const contextKeyOf = (nav: Pick<Nav, "scope" | "projectId">): string => ctxKey(nav);
/** Ort merken wie bei jeder Navigation der Hauptansicht (Tabs: zuletzt offener Reiter und Auswahl je Ort) */
export const notePlace = (nav: Nav, surface?: string): void => rememberPlace(nav, surface);

// Tabs: nur ein Merker im Startpfad, damit die App die Tab-Fläche nachlädt, wenn es Tabs gibt (store/tabs.ts)
export const TABS_KEY = "bergwork-projects:fenster-tabs";
let tabsWanted = (() => {
  try {
    return typeof localStorage !== "undefined" && /"tabs":\[\{/.test(localStorage.getItem(TABS_KEY) ?? "");
  } catch {
    return false;
  }
})();
const tabsListeners = new Set<() => void>();
/** Tab-Fläche gebraucht (es gibt Tabs bzw. ein Projekt wird gezogen) */
export function setTabsWanted(on: boolean): void {
  if (tabsWanted === on) return;
  tabsWanted = on;
  for (const l of tabsListeners) l();
}
export function useTabsWanted(): boolean {
  return useSyncExternalStore(
    (l) => {
      tabsListeners.add(l);
      return () => void tabsListeners.delete(l);
    },
    () => tabsWanted,
    () => tabsWanted,
  );
}

/** Ort ohne Auswahl (Bereich, Projekt, Reiter): gleiches Objekt, solange sich nur die Auswahl ändert */
let place: Omit<Nav, "item"> = { scope: current.scope, projectId: current.projectId, tab: current.tab };
function getPlace(): Omit<Nav, "item"> {
  if (place.scope !== current.scope || place.projectId !== current.projectId || place.tab !== current.tab) place = { scope: current.scope, projectId: current.projectId, tab: current.tab };
  return place;
}

const subscribeMain = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/**
 * Jeder Ortswechsel der Hauptansicht (auch Auswahl eines Eintrags): `navigate` schreibt die Adresse per History-API,
 * das löst kein `hashchange` aus
 */
export const onMainNav = subscribeMain;

/** Wie `useNav`, aber ohne Neuzeichnen bei jeder Auswahl (Hülle: Projektleiste, Reiter, Titelleiste) */
export function useNavPlace(): Omit<Nav, "item"> {
  const pane = useContext(PaneContext);
  return useSyncExternalStore(pane ? pane.subscribe : subscribeMain, pane ? pane.place : getPlace, pane ? pane.place : getPlace);
}

/** Kontext ohne Reiter und Auswahl (Bereich, Projekt): gleiches Objekt, solange nur Reiter oder Auswahl wechseln */
let context: Pick<Nav, "scope" | "projectId"> = { scope: current.scope, projectId: current.projectId };
function getContext(): Pick<Nav, "scope" | "projectId"> {
  if (context.scope !== current.scope || context.projectId !== current.projectId) context = { scope: current.scope, projectId: current.projectId };
  return context;
}

/**
 * Wie `useNavPlace`, aber ohne Neuzeichnen beim Reiterwechsel – für die Projektleiste: Sie zeigt nur, welcher Bereich
 * bzw. welches Projekt gewählt ist, und rechnet beim Zeichnen die Gruppen aller Projekte (Reiterwechsel, interne Notiz
 * projects/reiterwechsel-0119.md)
 */
export function useNavContext(): Pick<Nav, "scope" | "projectId"> {
  const pane = useContext(PaneContext);
  return useSyncExternalStore(pane ? pane.subscribe : subscribeMain, pane ? pane.context : getContext, pane ? pane.context : getContext);
}

/** Ort der Seite, in der die Komponente steht (Hauptansicht bzw. Tab rechts) */
export function useNav(): Nav {
  const pane = useContext(PaneContext);
  return useSyncExternalStore(pane ? pane.subscribe : subscribeMain, pane ? pane.get : getMainNav, pane ? pane.get : getMainNav);
}

/** Kennzeichen eines Verlaufseintrags, den `openItem` für ein Detail angelegt hat (siehe unten) */
const DETAIL_STATE = { bergworkDetail: true } as const;
/** Kennzeichen des Eintrags, den der erste Reiterwechsel am Handy angelegt hat */
const TAB_STATE = { bwTab: true } as const;
const isDetailEntry = (): boolean => typeof history !== "undefined" && (history.state as { bergworkDetail?: boolean } | null)?.bergworkDetail === true;

/**
 * Navigiert. Wechselt der Kontext und der Reiter existiert dort nicht, fällt er auf den ersten zurück.
 * `replace` ersetzt den Verlaufseintrag (z. B. reine Auswahländerung).
 */
export function navigate(next: Partial<Nav>, options: { replace?: boolean; push?: typeof DETAIL_STATE; pane?: Pane | null } = {}): void {
  // Tab rechts: der Tab navigiert selbst (anderer Ort → zurück hierher mit `pane: null`)
  const pane = options.pane !== undefined ? options.pane : activePane;
  if (pane) return pane.go(next, { replace: options.replace || !!options.push });
  // Objektfenster: Auswahl/Schließen des Objekts betrifft nur dieses Fenster, kein Ort im Hauptfenster
  if (windowItem !== null && Object.keys(next).every((k) => k === "item")) return;
  // Nur eine Auswahl (eine Ansicht wählt z. B. nach dem Laden ihre erste Zeile), aber die Adresse ist eben auf einen
  // anderen Ort gesprungen und `hashchange` steht noch aus (Link, Sprung kurz nach dem Start, #411): die Auswahl gehört zur
  // eben noch gezeigten Ansicht und überschriebe den neuen Ort – nicht schreiben. Eigene zurückgestellte Schreibvorgänge
  // (Zurück läuft, `afterBack`) ausgenommen.
  if (typeof location !== "undefined" && location.hash !== verarbeitet && !backPending() && Object.keys(next).every((k) => k === "item")) {
    const shown = parse(location.hash);
    if (!outside(shown) && (ctxKey(shown) !== ctxKey(current) || shown.tab !== current.tab)) {
      // i18n-ignore (Protokoll, ohne Namen und IDs)
      navLog("info", "Auswahl verworfen: Adresse eben auf einen anderen Ort gesprungen, noch nicht übernommen");
      uebernehmen ??= setTimeout(adresseUebernehmen, UEBERNEHMEN_MS);
      return;
    }
  }
  const merged: Nav = { ...current, ...next };
  if (next.scope !== undefined && next.projectId === undefined) merged.projectId = null;
  const otherPlace = ctxKey(merged) !== ctxKey(current);
  if (next.tab === undefined && (next.projectId !== undefined || next.scope !== undefined)) {
    // anderes Projekt/anderer Bereich: der Reiter, auf dem man dort zuletzt war – sonst den aktuellen behalten
    const last = otherPlace ? rememberedTab(merged) : null;
    if (last && tabsFor(merged).includes(last)) merged.tab = last;
    else if (!tabsFor(merged).includes(merged.tab)) merged.tab = tabsFor(merged)[0]!;
  }
  if (!tabsFor(merged).includes(merged.tab)) merged.tab = tabsFor(merged)[0]!;
  if (outside(merged)) {
    if (next.item === undefined) merged.item = rememberedItem(merged);
    return showOutside(merged);
  }
  if (next.item === undefined && (next.tab !== undefined || next.projectId !== undefined || next.scope !== undefined)) {
    // anderer Ort: dort weiter, wo man war; derselbe Ort noch einmal angeklickt: zur Übersicht (wie bisher)
    merged.item = otherPlace || merged.tab !== current.tab ? rememberedItem(merged) : null;
  }
  const hash = format(merged);
  const samePlace = ctxKey(merged) === ctxKey(current) && merged.tab === current.tab;
  // Handy (Material „Back“): Zurück führt nicht durch alle besuchten Reiter, sondern zum Einstiegsreiter und dann
  // hinaus. Der erste Reiterwechsel legt einen Eintrag an (gekennzeichnet), jeder weitere ersetzt ihn.
  const tabSwitch = !options.replace && !options.push && narrow() && ctxKey(merged) === ctxKey(current) && merged.tab !== current.tab && !isDetailEntry();
  const tabEntry = tabSwitch && (history.state as { bwTab?: boolean } | null)?.bwTab === true;
  const replace = options.replace || tabEntry;
  // besuchte Projekte für Strg K und die Projektwahl („Zuletzt“, store/recent.ts)
  // „Zuletzt“ (store/recent.ts) nachgeladen – nicht im Startpfad
  if (merged.projectId && merged.projectId !== current.projectId) {
    const id = merged.projectId;
    void import("./recent").then((m) => m.noteProjectUse(id));
  }
  current = merged;
  rememberPlace(merged);
  const detail = replace && samePlace && isDetailEntry();
  // Detail schließen (Zurück in der Ansicht, gelöscht …), das `openItem` geöffnet hat: dessen Eintrag zurückgehen –
  // davor liegt dieselbe Liste. Sonst bliebe sie doppelt im Verlauf, und die Zurück-Taste schiene nichts zu tun.
  if (detail && merged.item === null) goBack();
  // nächstes Objekt im offenen Detail (z. B. nach dem Archivieren): Eintrag ersetzen, Kennzeichen behalten
  else if (replace) afterBack(() => (history.replaceState(keepLayer(options.push ?? (detail ? DETAIL_STATE : tabEntry ? TAB_STATE : null)), "", hash), (verarbeitet = location.hash)));
  else afterBack(() => (location.hash !== hash && history.pushState(options.push ?? (tabSwitch ? TAB_STATE : null), "", hash), (verarbeitet = location.hash)));
  for (const l of listeners) l();
}

/** Handy-Layout (eine Spalte): Detail ersetzt die Liste und bekommt einen eigenen Verlaufseintrag */
const narrow = isPhoneLayout;

/** Auswahl in der aktuellen Ansicht merken (ersetzt den Verlaufseintrag nicht bei jedem Klick). */
export function selectItem(item: ID | null): void {
  navigate({ item }, { replace: true });
}

// ---------------------------------------------------------------- Detail als Verlaufseintrag (Handy)
// Am Handy ersetzt das Detail die Liste. Damit die Zurück-Taste bzw. -Geste (Android, Browser) zur Liste führt statt
// in den vorigen Reiter, legt das Öffnen aus der Liste einen eigenen Verlaufseintrag an; „Zurück“ in der Ansicht geht
// dann denselben Weg (`selectItem(null)` geht den Eintrag zurück, siehe `navigate`). Am Desktop bleibt es bei
// `selectItem` (Auswahl ersetzt den Eintrag).

/**
 * Objekt öffnen. Handy: aus der Liste mit eigenem Verlaufseintrag, im offenen Detail (nächstes Objekt) ersetzend.
 * Desktop (Liste und Detail nebeneinander): wie `selectItem`. Alle Reiter nutzen das für Liste → Detail.
 */
export function openItem(item: ID): void {
  if (activePane) return void (activePane.get().item !== item && navigate({ item }, { replace: true }));
  openItemMain(item);
}
function openItemMain(item: ID): void {
  if (current.item === item) return;
  if (current.item === null && narrow()) navigate({ item }, { push: DETAIL_STATE });
  else navigate({ item }, { replace: true });
}

// ---------------------------------------------------------------- Projektlisten-Filter
// Der Umschalter in der Seitenleiste filtert nur die Projektliste („Meine“ = persönlich, „Alle“ = Unternehmen).
// Er öffnet keinen Bereich – Bereiche (eigener Name, Firmenname) sind eigene Einträge, die `navigate({ scope })`
// aufrufen. Ein aus der Liste geöffnetes Projekt bekommt den Filter als Blickwinkel (`scope`, URL `?from=company`).

// Ein Filter, also je Gerät (Wahrheitsquellen #6, Rückmeldung 24.11.2026: am Handy oft „Meine“, am PC „Alle“). Der
// frühere Kontowert (≤ 0.1.20, `bergwork:list-filter` in ansichten.json) gilt, bis dieses Gerät selbst wählt; er bleibt
// unangetastet.
const FILTER_KEY = "bergwork:list-filter";
const DEVICE_FILTER_KEY = uiKey("list-filter");
/** Ohne Wahl: Blickwinkel des beim Start offenen Projekts, sonst „Meine“ */
const filterFallback: Scope = current.projectId ? current.scope : "personal";
const isScope = (v: unknown): v is Scope => v === "personal" || v === "company";

/**
 * Gewählter Filter dieses Fensters (ui/ansicht.ts: ein anderes Fenster schaltet ihn nicht um); Startwert und gemerkt
 * je Gerät, sonst der frühere Kontowert, sonst die Vorgabe
 */
export function getListFilter(): Scope {
  const own = readView<unknown>(MAIN_VIEW, DEVICE_FILTER_KEY, deviceTextBackend);
  if (isScope(own)) return own;
  const saved = accountPrefs().get(FILTER_KEY);
  return isScope(saved) ? saved : filterFallback;
}

export function useListFilter(): Scope {
  return useSyncExternalStore(subscribeView, getListFilter, getListFilter);
}

/** Filtert die Projektliste. Ist ein Projekt offen, wechselt nur dessen Blickwinkel mit (gleiche Seite). */
export function setListFilter(scope: Scope): void {
  // gleiche Wahl wird trotzdem fürs Gerät gemerkt (auch wenn ein anderes Fenster dort zuletzt etwas anderes gemerkt hat)
  if (scope === getListFilter() && deviceText(DEVICE_FILTER_KEY) === scope) return;
  const changed = scope !== getListFilter();
  writeView(MAIN_VIEW, DEVICE_FILTER_KEY, scope, deviceTextBackend);
  if (!changed) return;
  if (current.projectId && current.scope !== scope) navigate({ scope, projectId: current.projectId, tab: current.tab, item: current.item }, { replace: true });
}

/**
 * Ort eines Projektfensters (platform/fenster.ts): Reiter und Auswahl wie angegeben, sonst wie zuletzt in diesem
 * Projekt – wie beim Wechsel in der Seitenleiste
 */
export function projectWindowHash(projectId: ID, tab?: TabId, item?: ID | null): string {
  const t = tab ?? rememberedTab({ scope: "personal", projectId }) ?? "files";
  const i = item !== undefined ? item : rememberedItem({ scope: "personal", projectId, tab: t });
  return format({ scope: "personal", projectId, tab: t, item: i });
}

/** Ort eines Bereichsfensters („Ich“, Unternehmen): Reiter und Auswahl wie angegeben, sonst wie zuletzt im Bereich */
export function scopeWindowHash(scope: Scope, tab?: TabId, item?: ID | null): string {
  const remembered = rememberedTab({ scope, projectId: null });
  const t = tab ?? (remembered && tabsFor({ scope, projectId: null }).includes(remembered) ? remembered : parse(`#/${scope}/`).tab);
  const i = item !== undefined ? item : rememberedItem({ scope, projectId: null, tab: t });
  return format({ scope, projectId: null, tab: t, item: i });
}

// Wessen Projekte das zweite Element zeigt (Rückmeldung 24.11.2026: die Personenwahl bestimmt, wodurch „Alle“ ersetzt
// wird): null = alle, sonst eine Person. Nur im Speicher – nach einem Neustart steht es wieder auf
// „Alle“, nie auf einer fremden Person; ob „Meine“ oder das zweite Element gilt, bleibt je Gerät gemerkt (oben).
let listPerson: ID | null = null;
const personListeners = new Set<() => void>();
const getListPerson = () => listPerson;
/** Gewählte Person des zweiten Elements (null = alle) */
export const currentListPerson = getListPerson;

export function useListPerson(): ID | null {
  return useSyncExternalStore(
    (l) => (personListeners.add(l), () => void personListeners.delete(l)),
    getListPerson,
    getListPerson,
  );
}

/** Zweites Element auf eine Person (bzw. null = alle) stellen und einschalten */
export function showListOf(personId: ID | null): void {
  if (listPerson !== personId) {
    listPerson = personId;
    for (const l of personListeners) l();
  }
  setListFilter("company");
}

/** Projekt aus der Liste öffnen (mit dem Blickwinkel des Listenfilters) */
export function openProject(projectId: ID, next: Partial<Omit<Nav, "projectId" | "scope">> = {}): void {
  navigate({ ...next, projectId, scope: getListFilter() });
}

// ---------------------------------------------------------------- „In neuem Tab öffnen“ (lädt store/tabs.ts erst beim ersten Tab)

/** Auswahl „Dieser PC“ im Reiter Dateien (Tab aus dem Rechtsklick auf „Dieser PC“, Adresse) */
export const THIS_PC_ITEM = "dieser-pc";

/** Tabs gibt es am Desktop und in der Web-Vorschau am großen Bildschirm, nicht am Handy und nicht in eigenen Fenstern */
export function canOpenTabs(): boolean {
  return !isOwnWindow && !isPhoneLayout();
}

type TabsApi = Pick<typeof import("./tabs"), "openTab">;
/**
 * store/tabs.ts meldet sich beim Laden hier an: danach öffnet „In neuem Tab öffnen“ im selben Takt wie der Klick.
 * Über `import()` kam der Tab auch bei schon geladenem Modul erst einen Task später – wer gleich danach in die Leiste
 * griff (Ziehen, zweiter Rechtsklick), fand ihn noch nicht (fenster-tabs.spec „umordnen“, Oracle 26.11.)
 */
let tabsApi: TabsApi | null = null;
export function registerTabs(api: TabsApi): void {
  tabsApi = api;
}
const withTabs = <T>(fn: (m: TabsApi) => T): Promise<T> => (tabsApi ? Promise.resolve(fn(tabsApi)) : import("./tabs").then(fn));

/**
 * Tab-Modul im Leerlauf vorladen (nach der ersten Ansicht): sonst lädt der erste „In neuem Tab öffnen“ erst
 * store/tabs.ts nach, und der Tab steht einen Ladevorgang nach dem Klick da (Oracle 26.11.: Leiste noch leer, als der
 * Test nach dem zweiten Öffnen las). Danach öffnet jeder Tab im selben Takt (`registerTabs`).
 */
export function warmTabs(): void {
  if (!tabsApi && canOpenTabs()) void import("./tabs").catch(() => undefined);
}

/** Ort (Projekt, „Ich“, Unternehmen) bzw. Ordner darin als Tab rechts öffnen */
export function openInTab(where: { scope: Scope; projectId: ID | null }, opts: OpenTabOptions = {}): Promise<string | null> {
  if (!canOpenTabs()) return Promise.resolve(null);
  return withTabs((m) => m.openTab(where, opts));
}

// „Zurück ins Hauptfenster“ eines eigenen Fensters: der Ort wird wieder Tab (am Ende, aktiv, gleicher Reiter;
// store/fenster-leiter.ts schickt die Adresse, store/tabs.ts legt ihn an)
if (typeof window !== "undefined" && !isOwnWindow) {
  // Ereignisname wie in store/fenster-leiter.ts (dort ohne Import von nav: sonst ein Start-Chunk mehr)
  window.addEventListener("bw-fenster-als-tab", (e) => {
    const { scope, projectId, tab, item } = parse((e as CustomEvent<string>).detail);
    void withTabs((m) => m.openTab({ scope, projectId }, { tab, item }));
  });
}

/** Projekt als Tab (Projektzeile, Projekttabelle): Blickwinkel wie beim Öffnen aus der Liste */
export function openProjectInTab(projectId: ID, opts: OpenTabOptions & { scope?: Scope } = {}): Promise<string | null> {
  return openInTab({ scope: opts.scope ?? "personal", projectId }, opts);
}

/** Gezeigten Ort in neuem Tab: mit dem nächsten Reiter (links Dateien, rechts Mail; Konzept 1.5) */
export function nextTabOf(tabs: TabId[], tab: TabId): TabId {
  const i = tabs.indexOf(tab);
  return tabs.length > 1 ? tabs[(i + 1) % tabs.length]! : tab;
}
