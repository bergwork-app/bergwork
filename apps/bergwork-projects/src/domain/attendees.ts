// Teilnehmer eines Termins: Kollegen (`attendeeIds`), Adressen (`external`, auch Outlook-Kontakte mit Mailadresse)
// und Teilnehmer ohne Mailadresse (`extraAttendees`, z. B. Kontakt „Auto“). Wer eine Adresse hat, bekommt eine echte
// Einladung von Outlook (Zu-/Absage kommt als `responses` zurück); Teilnehmer ohne Adresse stehen nur sichtbar am
// Termin – in Bergwork über eine erweiterte Eigenschaft, für alle anderen (Outlook, Kopien der Eingeladenen) als
// letzte Zeile der Beschreibung.

import type { Address, AttendeeResponse, CalendarEvent, Contact, ExtraAttendee, ID, Person, State } from "./types";

const low = (x: string) => x.trim().toLowerCase();
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export type AttendeeKind = "person" | "address" | "extra";

export interface AttendeeEntry {
  /** eindeutig im Termin: Person-ID, Mailadresse (klein) bzw. `extra:<name>` */
  key: string;
  kind: AttendeeKind;
  name: string;
  email?: string;
  person?: Person;
  contact?: Contact;
  response?: AttendeeResponse;
  optional: boolean;
}

type AttendeeFields = Pick<CalendarEvent, "attendeeIds" | "external" | "extraAttendees" | "optional" | "responses">;
export type AttendeePatch = Partial<Pick<CalendarEvent, "attendeeIds" | "external" | "extraAttendees" | "optional">>;

const contactByEmail = (s: State, email: string) => s.contacts.find((c) => c.emails.some((e) => low(e) === low(email)));

/** Alle Teilnehmer in Anzeige-Reihenfolge (Kollegen, Adressen, ohne Einladung) */
export function attendeeEntries(s: State, ev: AttendeeFields & { ownerId?: ID }): AttendeeEntry[] {
  const optional = new Set((ev.optional ?? []).map(low));
  const out: AttendeeEntry[] = [];
  for (const id of ev.attendeeIds) {
    // wessen Kalender es ist, steht unter „Kalender“ (ältere Beispieltermine führen ihn auch als Teilnehmer)
    if (id === ev.ownerId) continue;
    const p = s.people.find((x) => x.id === id);
    if (!p) continue;
    const email = p.email ? low(p.email) : "";
    out.push({ key: id, kind: "person", name: p.name, email: p.email || undefined, person: p, response: email ? ev.responses?.[email] : undefined, optional: !!email && optional.has(email) });
  }
  for (const a of ev.external ?? []) {
    const email = low(a.email);
    const contact = contactByEmail(s, a.email);
    out.push({ key: email, kind: "address", name: a.name || contact?.name || a.email, email: a.email, contact, response: ev.responses?.[email], optional: optional.has(email) });
  }
  for (const x of ev.extraAttendees ?? []) {
    const contact = x.contactId ? s.contacts.find((c) => c.id === x.contactId) : undefined;
    out.push({ key: `extra:${low(x.name)}`, kind: "extra", name: contact?.name ?? x.name, contact, optional: false });
  }
  return out;
}

/** „Name <adresse>“ oder nur Adresse → Adresse; sonst null */
export function parseAddress(raw: string): Address | null {
  const text = raw.trim();
  const m = text.match(/^(.*?)\s*<([^>]+)>$/);
  const email = (m ? m[2]! : text).trim();
  if (!EMAIL.test(email)) return null;
  const name = m?.[1]?.trim().replace(/^"|"$/g, "") || email.split("@")[0]!;
  return { name, email };
}

/** Kolleg:in hinzufügen */
export function addPerson(ev: AttendeeFields, personId: ID): AttendeePatch {
  return ev.attendeeIds.includes(personId) ? {} : { attendeeIds: [...ev.attendeeIds, personId] };
}

/** Mailadresse hinzufügen; gehört sie einer Kollegin/einem Kollegen, als Person (gleiche Adresse, nicht geraten) */
export function addAddress(s: State, ev: AttendeeFields, a: Address): AttendeePatch {
  const person = s.people.find((p) => p.email && low(p.email) === low(a.email));
  if (person) return addPerson(ev, person.id);
  if ((ev.external ?? []).some((x) => low(x.email) === low(a.email))) return {};
  return { external: [...(ev.external ?? []), { name: a.name, email: a.email.trim() }] };
}

/** Kontakt hinzufügen: mit Mailadresse eingeladen (erste Adresse), ohne Adresse nur sichtbar am Termin */
export function addContact(s: State, ev: AttendeeFields, c: Contact): AttendeePatch {
  const email = c.emails[0];
  if (email) return addAddress(s, ev, { name: c.name, email });
  if ((ev.extraAttendees ?? []).some((x) => x.contactId === c.id || low(x.name) === low(c.name))) return {};
  return { extraAttendees: [...(ev.extraAttendees ?? []), { contactId: c.id, name: c.name }] };
}

/** Teilnehmer entfernen (Schlüssel aus `attendeeEntries`) */
export function removeAttendee(s: State, ev: AttendeeFields, key: string): AttendeePatch {
  if (key.startsWith("extra:")) {
    const rest = (ev.extraAttendees ?? []).filter((x) => `extra:${low(x.name)}` !== key);
    return { extraAttendees: rest.length ? rest : undefined };
  }
  const person = ev.attendeeIds.includes(key) ? s.people.find((p) => p.id === key) : undefined;
  const email = person ? (person.email ? low(person.email) : "") : low(key);
  const optional = (ev.optional ?? []).filter((x) => low(x) !== email);
  const patch: AttendeePatch = {};
  if (person) patch.attendeeIds = ev.attendeeIds.filter((x) => x !== key);
  else {
    const rest = (ev.external ?? []).filter((x) => low(x.email) !== email);
    patch.external = rest.length ? rest : undefined;
  }
  if (optional.length !== (ev.optional ?? []).length) patch.optional = optional.length ? optional : undefined;
  return patch;
}

/** Erforderlich ↔ optional (nur Teilnehmer mit Mailadresse) */
export function setOptional(ev: AttendeeFields, email: string, on: boolean): AttendeePatch {
  const rest = (ev.optional ?? []).filter((x) => low(x) !== low(email));
  const next = on ? [...rest, low(email)] : rest;
  return { optional: next.length ? next : undefined };
}

// ---------------------------------------------------------------- Auswahl

export type AttendeeCandidate =
  | { kind: "person"; person: Person }
  | { kind: "contact"; contact: Contact }
  | { kind: "address"; address: Address }
  | { kind: "newContact"; name: string };

/**
 * Vorschläge zur Suche: Kollegen, Kontakte (eigene und Unternehmen, auch ohne Mailadresse), eine eingetippte
 * Adresse und – wenn kein Kontakt so heißt – „als Kontakt anlegen“ (z. B. „Auto“).
 */
export function attendeeCandidates(s: State, ev: AttendeeFields & { ownerId: ID }, query: string, limit = 12): AttendeeCandidate[] {
  const q = low(query);
  const taken = new Set(attendeeEntries(s, ev).map((e) => e.key));
  const takenEmails = new Set(attendeeEntries(s, ev).map((e) => (e.email ? low(e.email) : "")).filter(Boolean));
  const hit = (...xs: (string | undefined)[]) => !q || xs.some((x) => x && low(x).includes(q));
  const people = s.people.filter((p) => p.id !== ev.ownerId && !taken.has(p.id) && hit(p.name, p.email, p.title));
  const contacts = s.contacts.filter(
    (c) =>
      c.status === "confirmed" &&
      (!c.ownerId || c.ownerId === s.me) &&
      !(c.emails[0] && (takenEmails.has(low(c.emails[0])) || s.people.some((p) => p.email && low(p.email) === low(c.emails[0]!)))) &&
      !taken.has(`extra:${low(c.name)}`) &&
      hit(c.name, c.organization, ...c.emails),
  );
  const out: AttendeeCandidate[] = [
    ...people.map((person) => ({ kind: "person" as const, person })),
    ...contacts.sort((a, b) => a.name.localeCompare(b.name, "de")).map((contact) => ({ kind: "contact" as const, contact })),
  ].slice(0, limit);
  const address = parseAddress(query);
  if (address && !takenEmails.has(low(address.email)) && !out.some((x) => (x.kind === "person" ? low(x.person.email) : x.kind === "contact" ? low(x.contact.emails[0] ?? "") : "") === low(address.email)))
    out.push({ kind: "address", address });
  else if (!address && q && !s.contacts.some((c) => low(c.name) === q) && !s.people.some((p) => low(p.name) === q)) out.push({ kind: "newContact", name: query.trim() });
  return out;
}

// ---------------------------------------------------------------- Beschreibungszeile für Teilnehmer ohne Adresse

// i18n-ignore-start – Markierung wird in beiden Sprachen gelesen, geschrieben in der Sprache der Oberfläche
const FOOTER = { de: "Mit dabei (ohne Einladung)", en: "Also attending (not invited)" } as const;
// i18n-ignore-end
const FOOTER_RX = new RegExp(`(?:^|\\n)\\s*(?:${Object.values(FOOTER).map((x) => x.replace(/[()]/g, "\\$&")).join("|")}):[ \\t]*([^\\n]*)\\s*$`);

/** Beschreibung samt Zeile für Teilnehmer ohne Einladung (für Outlook und die Kopien der Eingeladenen) */
export function descriptionWithExtras(description: string | undefined, extras: ExtraAttendee[] | undefined, lang: "de" | "en"): string {
  const text = (description ?? "").replace(/\s+$/, "");
  if (!extras?.length) return text;
  const line = `${FOOTER[lang]}: ${extras.map((x) => x.name).join(", ")}`;
  return text ? `${text}\n\n${line}` : line;
}

/** Zeile wieder abtrennen: Beschreibung ohne sie und die Namen darin */
export function splitExtras(text: string | undefined): { description?: string; names: string[] } {
  if (!text) return { description: text, names: [] };
  const m = FOOTER_RX.exec(text);
  if (!m) return { description: text, names: [] };
  const description = text.slice(0, m.index).replace(/\s+$/, "");
  return { description: description || undefined, names: m[1]!.split(",").map((x) => x.trim()).filter(Boolean) };
}
