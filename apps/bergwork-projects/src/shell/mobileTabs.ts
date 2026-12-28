// Mobile Tab-Leiste nach iOS-/Android-Muster: höchstens fünf Plätze – vier angeheftete Bereiche und „Mehr“ mit
// den übrigen. Welche vier, legt der Nutzer im „Mehr“-Blatt fest (je Reitersatz; folgt dem Konto, gilt für alle Handys).

import { useSyncExternalStore } from "react";
import type { TabId } from "../domain/types";
import { accountPrefs } from "../domain/account-prefs";

export type TabSet = "project" | "personal" | "company";

/** Plätze für Bereiche neben „Mehr“ */
export const MOBILE_TAB_SLOTS = 4;

// Chat ist fester Reiter (Handy-Etappe 2, Rückmeldung 21.11.); persönlich weicht Dateien, im Projekt der Kalender unter „Mehr“
const DEFAULTS: Record<TabSet, TabId[]> = {
  project: ["files", "mail", "tasks", "chat"],
  personal: ["mail", "tasks", "chat", "calendar"],
  company: ["projects", "files", "mail", "tasks"],
};

const saved = (set: TabSet) => accountPrefs().get(`tabs.${set}`) as TabId[] | undefined;

/** Angeheftete Bereiche in der Reihenfolge der Reiterleiste. Passen alle (≤ 5), gibt es kein „Mehr“. */
export function pinnedTabs(set: TabSet, all: TabId[], pins: TabId[] | undefined = saved(set)): TabId[] {
  if (all.length <= MOBILE_TAB_SLOTS + 1) return all;
  const chosen = (pins ?? DEFAULTS[set]).filter((t) => all.includes(t));
  const filled = chosen.length ? chosen : all.slice(0, MOBILE_TAB_SLOTS);
  return all.filter((t) => filled.includes(t)).slice(0, MOBILE_TAB_SLOTS);
}

export function useMobileTabs(set: TabSet, all: TabId[]): { pinned: TabId[]; more: TabId[] } {
  const pins = useSyncExternalStore(accountPrefs().subscribe, () => saved(set));
  const pinned = pinnedTabs(set, all, pins);
  return { pinned, more: all.filter((t) => !pinned.includes(t)) };
}

/** Anheften oder lösen; mindestens einer bleibt, höchstens vier. */
export function togglePinned(set: TabSet, all: TabId[], tab: TabId): void {
  const now = pinnedTabs(set, all);
  const next = now.includes(tab) ? now.filter((t) => t !== tab) : now.length < MOBILE_TAB_SLOTS ? [...now, tab] : now;
  if (!next.length || next === now) return;
  accountPrefs().set(`tabs.${set}`, next);
}
