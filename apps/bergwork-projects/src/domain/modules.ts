// Programme (Module), die ein Unternehmen nutzt – Aufgaben (Planner/To Do), Chat (Teams), Notes (OneNote),
// Stempeluhr, Auswertung – und Reiter, die eine Person für sich ausblendet. Ein nicht genutztes Modul hat keinen
// Reiter, keine Verknüpfung neuer Projekte, keine Suche, keine Werkzeuge in API/MCP. Ohne Entscheidung des
// Unternehmens gilt, was Konto und Lizenz hergeben (`graph.available`), sonst „an“.

import type { ID, ModuleId, ProjectLinkOptions, State, TabId } from "./types";
import { ensurePersonalSetup } from "./personal-setup";

export const MODULES: ModuleId[] = ["tasks", "chat", "notes", "time", "insights"];

/** Reiter eines Moduls */
const MODULE_OF: Partial<Record<TabId, ModuleId>> = { tasks: "tasks", chat: "chat", notes: "notes", insights: "insights" };

/** Reiter, die immer bleiben (Projekt = Ordner, Grundprinzip) */
const FIXED_TABS: TabId[] = ["files"];

export const tabModule = (tab: TabId): ModuleId | undefined => MODULE_OF[tab];

/** Nutzt das Unternehmen das Modul? Eigene Entscheidung vor Vorschlag aus der Lizenz, sonst an. */
export function moduleOn(s: Pick<State, "setup" | "graph">, m: ModuleId): boolean {
  return s.setup?.modules?.[m] ?? s.graph?.available?.[m] ?? true;
}

/** Vorschlag aus Konto/Lizenz (undefined = unbekannt, z. B. Beispielmodus) */
export const moduleAvailable = (s: Pick<State, "graph">, m: ModuleId): boolean | undefined => s.graph?.available?.[m];

/** Modul an/aus; null = wieder dem Vorschlag folgen */
export function setModule(s: State, m: ModuleId, on: boolean | null) {
  if (!s.setup) return;
  const next = { ...(s.setup.modules ?? {}) };
  if (on === null) delete next[m];
  else next[m] = on;
  s.setup.modules = Object.keys(next).length ? next : undefined;
}

/** Reiter für das Unternehmen vorhanden (Modul genutzt) */
export function tabEnabled(s: Pick<State, "setup" | "graph">, tab: TabId): boolean {
  const m = tabModule(tab);
  return !m || moduleOn(s, m);
}

export function hiddenTabs(s: Pick<State, "personalSetup" | "me">, userId: ID = s.me): TabId[] {
  return (s.personalSetup?.[userId]?.hiddenTabs ?? []).filter((t) => !FIXED_TABS.includes(t));
}

export const canHideTab = (tab: TabId) => !FIXED_TABS.includes(tab);

/** Reiter sichtbar: Modul genutzt und von der Person nicht ausgeblendet */
export function tabVisible(s: Pick<State, "setup" | "graph" | "personalSetup" | "me">, tab: TabId): boolean {
  return tabEnabled(s, tab) && !hiddenTabs(s).includes(tab);
}

/** Reiter für sich aus- oder wieder einblenden (gespeichert in `einstellungen.json`) */
export function setTabHidden(s: State, tab: TabId, hidden: boolean, userId: ID = s.me) {
  if (!canHideTab(tab)) return;
  const own = ensurePersonalSetup(s, userId);
  const next = new Set(own.hiddenTabs ?? []);
  if (hidden) next.add(tab);
  else next.delete(tab);
  own.hiddenTabs = next.size ? [...next] : undefined;
}

/** Verknüpfungen neuer Projekte ohne nicht genutzte Programme (kein Kanal ohne Teams, kein Notizbuch ohne OneNote) */
export function withModules(s: Pick<State, "setup" | "graph">, links: ProjectLinkOptions): ProjectLinkOptions {
  return { ...links, channel: links.channel && moduleOn(s, "chat"), notes: moduleOn(s, "notes") ? links.notes : "none" };
}

/** Was Konto und Lizenz hergeben (aus `graph/capabilities.ts`): Vorschlag für die Module */
export function modulesFromCaps(caps: { tasks: string | null; teams: boolean; chats: boolean; onenote: boolean }): Partial<Record<ModuleId, boolean>> {
  return { tasks: caps.tasks !== null, chat: caps.teams || caps.chats, notes: caps.onenote };
}
