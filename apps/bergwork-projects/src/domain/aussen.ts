// Außenwirkung: Was Exchange anderen Leuten schickt, wenn Bergwork einen Termin anlegt, ändert oder löscht.
// Rückmeldung 24.11.2026 (0.1.22): Termin aus Mail nahm CC als Teilnehmer, ging schon während der Erstellung nach
// Outlook (Einladungen), das Entfernen der Leute schickte ihnen Absagen. Regel seitdem, wie Outlook:
// - neuer Termin bleibt ein lokaler Entwurf (`draft`), bis der Nutzer „Speichern“ bzw. „Einladung senden“ drückt;
// - Änderungen, die Exchange als Aktualisierung/Absage an Teilnehmer verschickt, gehen erst nach einer Rückfrage raus
//   (graph/sync.ts hält sie zurück, Freigabe über `aussenFreigeben`); der Ausführer (graph/exec.ts) prüft es noch einmal.
// Graph v1.0 kennt für Besprechungen des Organisators kein „ohne Mail ändern/löschen“ (interne Notiz aussenwirkung-termine):
// „Nicht senden“ heißt deshalb bei neuen Terminen „bleibt Entwurf“, bei gesendeten „Änderung zurücknehmen“.

import type { Address, CalendarEvent, ID, State, Task } from "./types";
import { hasAppLink, outsideRecipients } from "./app-links-aussen";

/**
 * invite/update/cancel: Exchange an Teilnehmer; assign: Planner an neu Zuständige; response: Antwort als Gast an den
 * Organisator
 */
export type AussenArt = "invite" | "update" | "cancel" | "assign" | "response";
export interface AussenEmpfaenger extends Address {
  art: AussenArt;
  /** Person in Bergwork (Planner-Zuweisung: wer wieder herausgenommen wird, wenn nicht gesendet wird) */
  ref?: ID;
}
/** Die Rückfrage zeigt bei einem veränderten Verteiler auch alle bisherigen Empfänger, die noch Post erhalten. */
export interface AussenFrage {
  an: AussenEmpfaenger[];
  neu: boolean;
  termin?: Partial<CalendarEvent>;
  weitere?: AussenEmpfaenger[];
}

/** Was ein Auftrag an andere verschickt; `ok` = vom Nutzer ausdrücklich freigegeben */
export interface AussenWirkung {
  an: AussenEmpfaenger[];
  ok?: boolean;
  /**
   * Zurückgehaltener Auftrag (#356b): Empfänger desselben Auftrags, die der Nutzer schon ausdrücklich gewählt hat. Die
   * Rückfrage nennt bei Terminen alle Empfänger. „Senden“ gilt für die gesamte angezeigte Fassung.
   */
  frei?: AussenEmpfaenger[];
}

const low = (x: string) => x.trim().toLowerCase();

/**
 * Felder, deren Änderung Exchange beim Organisator als Besprechungsaktualisierung an die Teilnehmer schickt.
 * Bewusst großzügig (lieber einmal zu oft fragen): alles außer Erinnerung, „Anzeigen als“ und Bergwork-eigenen
 * Markierungen (Projekt, abgehakt, Herkunft – erweiterte Eigenschaften).
 */
export const EVENT_NOTIFY_FIELDS = new Set(["title", "start", "end", "allDay", "location", "room", "online", "attendeeIds", "external", "optional", "extraAttendees", "description", "recurrence"]);

/** Vor der Graph-ID gibt es noch keinen PATCH. Bei Anlage und Lösen muss die Freigabe
 * daher den vollständigen Inhalt für die Gäste binden, auch wenn sie erst später erfragt wird. */
export function gastStand(e: CalendarEvent): Partial<CalendarEvent> {
  return Object.fromEntries(Object.entries(e).filter(([k]) => EVENT_NOTIFY_FIELDS.has(k) || k === "resources"));
}

/** Wer von Exchange Post bekommt, wenn dieser Termin gesendet/geändert/gelöscht wird (Organisator-Sicht) */
export function eventRecipients(s: Pick<State, "people">, ev: Pick<CalendarEvent, "attendeeIds" | "external" | "ownerId" | "isOrganizer" | "readOnly" | "linked">): Address[] {
  // Gast: Änderungen an der eigenen Kopie gehen nicht an die anderen; schreibgeschützt/nur Projektdaten: nichts nach Outlook
  if (ev.isOrganizer === false || ev.readOnly || ev.linked) return [];
  const owner = s.people.find((p) => p.id === ev.ownerId);
  const ownerMail = owner?.email ? low(owner.email) : "";
  const out = new Map<string, Address>();
  for (const id of ev.attendeeIds ?? []) {
    if (id === ev.ownerId) continue;
    const p = s.people.find((x) => x.id === id);
    if (p?.email && low(p.email) !== ownerMail) out.set(low(p.email), { name: p.name, email: p.email });
  }
  for (const a of ev.external ?? []) if (a.email && low(a.email) !== ownerMail && !out.has(low(a.email))) out.set(low(a.email), { name: a.name || a.email, email: a.email });
  return [...out.values()];
}

/**
 * Außenwirkung einer Änderung `before` → `after` (beide fehlen nie gleichzeitig): neu = Einladung an alle,
 * gelöscht = Absage an alle, geändert = Absage an Entfernte, Einladung an Hinzugekommene, Aktualisierung an die übrigen
 * (wenn sich mehr als die Teilnehmerliste oder die eigene Rolle geändert hat). Verteilerlisten: Microsoft schickt dann allen eine
 * Aktualisierung – Bergwork erkennt Verteiler nicht, die Rückfrage nennt die Geänderten. `fields` = geänderte Felder (bei Änderung).
 */
/**
 * Geht bei einer reinen Teilnehmeränderung die Beschreibung mit (#283)? Nur wenn bisher niemand außerhalb des Unternehmens
 * eingeladen war, jetzt jemand dazukommt und die Beschreibung App-Links (`bergwork://`) enthält: dann bekommt Outlook die
 * Beschreibung ohne sie (graph/exec-termine.ts `eventBody`) – und damit eine Aktualisierung an alle Teilnehmer
 */
export function eventTextGoesAlong(s: Pick<State, "people" | "company" | "mailboxes">, before: CalendarEvent, after: CalendarEvent, fields: Iterable<string>): boolean {
  const f = new Set(fields);
  if (f.has("description") || f.has("extraAttendees") || (!f.has("attendeeIds") && !f.has("external"))) return false;
  if (!hasAppLink(after.description)) return false;
  const outside = (ev: CalendarEvent) => outsideRecipients(s, { to: eventRecipients(s, ev), cc: [] }).length > 0;
  return !outside(before) && outside(after);
}

export function eventAussen(s: Pick<State, "people" | "company" | "mailboxes">, before: CalendarEvent | undefined, after: CalendarEvent | undefined, fields?: Iterable<string>): AussenWirkung | null {
  const a = before ? eventRecipients(s, before) : [];
  const b = after ? eventRecipients(s, after) : [];
  let an: AussenEmpfaenger[];
  if (!before) an = b.map((x) => ({ ...x, art: "invite" as const }));
  else if (!after) an = a.map((x) => ({ ...x, art: "cancel" as const }));
  else {
    const changed = [...(fields ?? [])].filter((k) => EVENT_NOTIFY_FIELDS.has(k));
    if (!changed.length) return null;
    const had = new Set(a.map((x) => low(x.email)));
    const has = new Set(b.map((x) => low(x.email)));
    // mehr als die Liste: auch wenn die Beschreibung mitgeht (Externer kommt zu einem Termin mit App-Links, #283)
    const more = changed.some((k) => !["attendeeIds", "external", "optional"].includes(k)) || eventTextGoesAlong(s, before, after, changed);
    const vorherOptional = new Set((before.optional ?? []).map(low));
    const jetztOptional = new Set((after.optional ?? []).map(low));
    an = [
      ...a.filter((x) => !has.has(low(x.email))).map((x) => ({ ...x, art: "cancel" as const })),
      ...b.filter((x) => !had.has(low(x.email))).map((x) => ({ ...x, art: "invite" as const })),
      // Reine Teilnehmeränderung: Wer bleibt, bekommt nur beim Wechsel zwischen Pflicht und optional eine Aktualisierung.
      ...b.filter((x) => had.has(low(x.email)) && (more || vorherOptional.has(low(x.email)) !== jetztOptional.has(low(x.email)))).map((x) => ({ ...x, art: "update" as const })),
    ];
  }
  return an.length ? { an } : null;
}

/**
 * Planner-Zuweisung: Planner schickt neu Zuständigen eine Mail („Someone assigns a task to you“, nur der Zuständige
 * kann das abschalten). Wer schon zuständig war und man selbst bekommen nichts.
 */
export function taskAussen(s: Pick<State, "people" | "me">, before: Pick<Task, "assigneeIds"> | undefined, after: Pick<Task, "assigneeIds"> | undefined): AussenWirkung | null {
  if (!after) return null;
  const had = new Set(before?.assigneeIds ?? []);
  const an: AussenEmpfaenger[] = [];
  for (const id of after.assigneeIds ?? []) {
    if (id === s.me || had.has(id)) continue;
    const p = s.people.find((x) => x.id === id);
    an.push({ name: p?.name ?? id, email: p?.email || id, art: "assign", ref: id });
  }
  return an.length ? { an } : null;
}

/** Zu-/Absage als Gast: Antwort-Mail an den Organisator (Graph `sendResponse`) */
export function responseAussen(ev: Pick<CalendarEvent, "organizer" | "isOrganizer">): AussenWirkung | null {
  if (ev.isOrganizer === true) return null;
  const o = ev.organizer;
  return { an: [{ name: o?.name || o?.email || "", email: o?.email || "", art: "response" }] };
}

// ------------------------------------------------------------ Freigaben (ausdrückliche Nutzeraktion)

// Eigenes Modul ohne Abhängigkeiten (statisch aus der Oberfläche, #356): einmalig, an Eintrag, Art und Personen gebunden
export { aussenFreigeben, deckenFreigaben, deckt, hatOffeneFreigabe, nimmAussenFreigaben, vergissAussenFreigaben, type FreigabeBindung, type Freigaben } from "./aussen-freigabe";

/** Kurztext für Rückfragen: „Anna Berg, max@kunde.at und 2 weitere“ */
export function empfaengerText(an: Address[], max = 3): string {
  const names = an.map((x) => x.name || x.email);
  return names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} +${names.length - max}`;
}
