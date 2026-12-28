// Verweise auf Personen, die ein anderes Gerät geschrieben hat (Wahrheitsquellen-Plan Schritt 5, Karte #14, #23, #46).
// Eine Person hat auf allen Geräten dieselbe ID `personId(Entra-ID)` (graph/person-ids.ts). Ältere Stände und Geräte,
// die einen Kollegen zuerst nur aus Mails kannten, schrieben die Adress-ID `mailPersonId(adresse)`. Projektdateien löst
// der Abgleich beim Lesen auf (graph/map.ts); hier dasselbe für Verweise, die nicht im Zustand stehen: Freigaben in
// geteilten Automationen (`approved.by`) und Personen in Konto-Einstellungen (Kalenderebenen `cal:layers:*`).
// Nichts davon wird gespeichert: aufgelöst wird beim Lesen, geschrieben wird beim nächsten eigenen Speichern.

import { stableId } from "./folder-projects";
import type { ID, Person, State } from "./types";

/** ID einer Person, die ein Gerät nur über ihre Adresse kennt (Chats, Termine, Mails ohne Entra-ID) */
export const mailPersonId = (email: string): ID => stableId("u", `mail:${email.trim().toLowerCase()}`);

/** Verweis auf eine Person: ID (gemeinsam oder Adress-ID), dazu, wo bekannt, Entra-ID und Adresse */
export interface PersonRef {
  id?: ID;
  aad?: string;
  email?: string;
}

interface Index {
  byId: Map<ID, Person>;
  byAad: Map<string, Person>;
  byMail: Map<string, Person>;
  byAlias: Map<ID, Person>;
}

/** einmal je Fassung der Personenliste (immer neu bei Änderung, Immer) */
const indexes = new WeakMap<Person[], Index>();

function indexOf(people: Person[]): Index {
  let ix = indexes.get(people);
  if (ix) return ix;
  ix = { byId: new Map(), byAad: new Map(), byMail: new Map(), byAlias: new Map() };
  for (const p of people) {
    ix.byId.set(p.id, p);
    if (p.graph?.id) ix.byAad.set(p.graph.id, p);
    if (p.email) {
      const mail = p.email.trim().toLowerCase();
      if (!ix.byMail.has(mail)) ix.byMail.set(mail, p);
      const alias = mailPersonId(mail);
      if (alias !== p.id && !ix.byAlias.has(alias)) ix.byAlias.set(alias, p);
    }
  }
  indexes.set(people, ix);
  return ix;
}

/**
 * Person zu einem Verweis: zuerst die Entra-ID (übersteht Umbenennen und andere IDs), dann die ID, dann die Adress-ID
 * einer Person mit bekannter Adresse, zuletzt die Adresse
 */
export function findPerson(s: Pick<State, "people">, ref: ID | PersonRef | undefined | null): Person | undefined {
  if (!ref) return undefined;
  const r: PersonRef = typeof ref === "string" ? { id: ref } : ref;
  const ix = indexOf(s.people);
  return (r.aad ? ix.byAad.get(r.aad) : undefined) ?? (r.id ? (ix.byId.get(r.id) ?? ix.byAlias.get(r.id)) : undefined) ?? (r.email ? ix.byMail.get(r.email.trim().toLowerCase()) : undefined);
}

/** Gemeinsame ID zu einer gespeicherten ID (unbekannt: unverändert – vielleicht kennt sie ein anderes Gerät) */
export const resolvePersonId = (s: Pick<State, "people">, id: ID): ID => findPerson(s, id)?.id ?? id;

/** Liste von Personen-IDs aufgelöst, ohne Doppelte; dieselbe Liste, wenn sich nichts ändert */
export function resolvePersonIds(s: Pick<State, "people">, ids: readonly ID[]): ID[] {
  const out = [...new Set(ids.map((id) => resolvePersonId(s, id)))];
  return out.length === ids.length && out.every((id, i) => id === ids[i]) ? (ids as ID[]) : out;
}

/** Meint der Verweis mich (auch unter Adress-ID oder nur über die Entra-ID)? */
export function isMe(s: Pick<State, "people" | "me">, ref: ID | PersonRef | undefined | null): boolean {
  if (!ref) return false;
  if ((typeof ref === "string" ? ref : ref.id) === s.me) return true;
  return findPerson(s, ref)?.id === s.me;
}
