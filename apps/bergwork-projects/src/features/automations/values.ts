// Werte, die über das Projekt hinaus wirken (#354): welche Einstellungen einer Automation nur mit Freigabe gelten und was
// gerade darauf wartet. Ohne die Engine (leicht genug für die Ebenen in Projekt- und Vorlageneinstellungen).

import { approvedByMe, approvedBySelf, pendingValues, reachKeys, type AutomationDef, type AutomationEntry, type OverrideLevel } from "../../domain/automations";
import type { State } from "../../domain/types";
import { trustedBuiltin } from "./builtins";

/**
 * Mitgelieferter Code (unverändert): wir wissen, wohin er schreibt. Über das Projekt hinaus wirkt nur die Vorlage der
 * Konfigurationsdatei (wird aus der Unternehmensablage gelesen); alles andere wirkt im Projekt des Laufs.
 */
const BUILTIN_REACH: Record<string, string[]> = { "config-file": ["template"], "project-folders": [], "project-tasks": [], "mail-attachments": [], "weekly-list": [] };

/** Einstellungen, die nur mit Freigabe gelten (`reachKeys`; mitgelieferter Code: `BUILTIN_REACH`) */
export function reachKeysOf(def: Pick<AutomationDef, "builtin" | "code" | "manifest">): string[] {
  const known = def.builtin ? BUILTIN_REACH[def.builtin] : undefined;
  return known && trustedBuiltin(def) ? known.filter((k) => k in (def.manifest.settings ?? {})) : reachKeys(def.manifest);
}

/** Wartende Werte zur Anzeige (Liste, Ebenen, Schnittstelle) */
export const valuesWaiting = (s: State, e: AutomationEntry, at: OverrideLevel | null) => pendingValues(s, e, at, reachKeysOf(e.def));

/** Darf ich wartende Werte freigeben? (persönlich bzw. der Verweis nennt mich und meine Freigabe gilt) */
export const mayApproveValues = (s: State, e: AutomationEntry) => e.scope === "personal" || (approvedBySelf(s, e.def) && (approvedByMe(s, e.def) || trustedBuiltin(e.def)));
