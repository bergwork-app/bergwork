// Persönliche Einrichtung anlegen und ändern – die eine Stelle (Rückmeldung 23.11.2026: unten fehlt die Leiste mit der
// Arbeitszeit). Bis 0.1.19 schrieb jede Stelle, die eine fehlende Einrichtung anlegte (über
// `updatePersonalSetup` oder ein eigenes Objekt), die Stempeluhr aus; manche dazu ohne eigenen Kalender bzw. Postfächer.
// interne Notiz stempeluhr-standard
// Rechte, Stempeluhr, OneDrive: domain/onboarding.ts.

import type { ID, PersonalSetup, State } from "./types";

/**
 * Standardwerte einer (noch) fehlenden persönlichen Einrichtung – so, wie die App ohne Einrichtung arbeitet: eigenes
 * Postfach und Firmenpostfächer einbezogen (`includedMailboxIds`), eigener Kalender, Stempeluhr an (kein Feld, es gilt der
 * Standard). Nur hier; wer eine Einrichtung anlegt, nimmt `ensurePersonalSetup`.
 */
function defaultPersonalSetup(s: State, userId: ID): PersonalSetup {
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === userId)?.id;
  const shared = s.mailboxes.filter((m) => m.kind === "shared").map((m) => m.id);
  return { oneDriveConfirmed: false, mailboxIds: [...(own ? [own] : []), ...shared], calendarIds: [userId] };
}

export function personalSetupOf(s: State, userId: ID = s.me): PersonalSetup {
  const entry = s.personalSetup?.[userId];
  if (!entry) return defaultPersonalSetup(s, userId);
  // einstellungen.json (format 2) bringt nur die Schlüssel mit, die geschrieben wurden (graph/docs.ts applyPersonalDoc):
  // fehlen die Listen, gelten die Standardwerte – sonst stürzte Meine Einstellungen › Postfächer und Kalender ab und
  // Einblenden band keinen Kollegenkalender ein (24.11.2026)
  if (Array.isArray(entry.calendarIds) && Array.isArray(entry.mailboxIds)) return entry;
  const base = defaultPersonalSetup(s, userId);
  return { ...entry, calendarIds: Array.isArray(entry.calendarIds) ? entry.calendarIds : base.calendarIds, mailboxIds: Array.isArray(entry.mailboxIds) ? entry.mailboxIds : base.mailboxIds };
}

/**
 * Die eine Stelle, die eine persönliche Einrichtung anlegt (Downloads, Einzusortieren, Mail nur für mich, Überordner,
 * Reiter, Automationen …): mit den Werten, die ohne Einrichtung galten – nie still eine Wahl, die die Person nicht
 * getroffen hat (bis 0.1.19 war die Stempeluhr danach aus).
 */
export function ensurePersonalSetup(s: State, userId: ID = s.me): PersonalSetup {
  s.personalSetup ??= {};
  return (s.personalSetup[userId] ??= defaultPersonalSetup(s, userId));
}

export function updatePersonalSetup(s: State, patch: Partial<PersonalSetup>, userId: ID = s.me) {
  s.personalSetup ??= {};
  s.personalSetup[userId] = { ...personalSetupOf(s, userId), ...patch };
}
