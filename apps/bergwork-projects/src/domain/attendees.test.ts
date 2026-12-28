import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { CalendarEvent, State } from "./types";
import { addAddress, addContact, addPerson, attendeeCandidates, attendeeEntries, descriptionWithExtras, parseAddress, removeAttendee, setOptional, splitExtras } from "./attendees";
import { createContact } from "./contacts";
import { updateEventScoped } from "./calendar";
import { expandEvent } from "./calendar-series";

const ev = (s: State, patch: Partial<CalendarEvent> = {}): CalendarEvent => ({ id: "ev-x", ownerId: s.me, title: "Termin", start: new Date(2026, 10, 23, 9).toISOString(), end: new Date(2026, 10, 23, 10).toISOString(), attendeeIds: [], ...patch });

describe("Teilnehmer (Rückmeldung 20.11.: Kontakte, freie Adresse, „Auto“ ohne Adresse)", () => {
  it("Kontakt ohne Mailadresse wird sichtbarer Teilnehmer ohne Einladung", () => {
    const s = seed();
    const id = createContact(s, { name: "Auto" });
    const e = ev(s);
    Object.assign(e, addContact(s, e, s.contacts.find((c) => c.id === id)!));
    expect(e.extraAttendees).toEqual([{ contactId: id, name: "Auto" }]);
    expect(e.external).toBeUndefined();
    expect(attendeeEntries(s, e)).toMatchObject([{ kind: "extra", name: "Auto", optional: false }]);
    // doppelt hinzufügen ändert nichts
    expect(addContact(s, e, s.contacts.find((c) => c.id === id)!)).toEqual({});
  });

  it("Kontakt mit Adresse wird eingeladen; Adresse einer Kollegin wird die Kollegin (gleiche Adresse)", () => {
    const s = seed();
    const c = s.contacts.find((x) => x.emails[0] && !s.people.some((p) => p.email.toLowerCase() === x.emails[0]!.toLowerCase()))!;
    const e = ev(s);
    Object.assign(e, addContact(s, e, c));
    expect(e.external).toEqual([{ name: c.name, email: c.emails[0] }]);
    const colleague = s.people.find((p) => p.id !== s.me)!;
    Object.assign(e, addAddress(s, e, { name: "x", email: colleague.email.toUpperCase() }));
    expect(e.attendeeIds).toEqual([colleague.id]);
    expect(e.external).toHaveLength(1);
  });

  it("entfernen und optional schalten", () => {
    const s = seed();
    const colleague = s.people.find((p) => p.id !== s.me)!;
    const e = ev(s, { external: [{ name: "Meier", email: "Meier@Example.org" }] });
    Object.assign(e, addPerson(e, colleague.id));
    Object.assign(e, setOptional(e, "Meier@Example.org", true));
    expect(e.optional).toEqual(["meier@example.org"]);
    expect(attendeeEntries(s, e).find((x) => x.kind === "address")?.optional).toBe(true);
    Object.assign(e, removeAttendee(s, e, "meier@example.org"));
    expect(e.external).toBeUndefined();
    expect(e.optional).toBeUndefined();
    Object.assign(e, removeAttendee(s, e, colleague.id));
    expect(e.attendeeIds).toEqual([]);
  });

  it("Antworten aus Outlook stehen am Teilnehmer", () => {
    const s = seed();
    const colleague = s.people.find((p) => p.id !== s.me)!;
    const e = ev(s, { attendeeIds: [colleague.id], external: [{ name: "Meier", email: "meier@example.org" }], responses: { [colleague.email.toLowerCase()]: "declined", "meier@example.org": "accepted" } });
    expect(attendeeEntries(s, e).map((x) => x.response)).toEqual(["declined", "accepted"]);
  });

  it("Auswahl: Kollegen, Kontakte, eingetippte Adresse, neuer Kontakt", () => {
    const s = seed();
    const e = ev(s);
    const all = attendeeCandidates(s, e, "", 100);
    expect(all.some((x) => x.kind === "person")).toBe(true);
    expect(all.some((x) => x.kind === "contact")).toBe(true);
    expect(all.some((x) => x.kind === "person" && x.person.id === s.me)).toBe(false);
    expect(attendeeCandidates(s, e, "neu@example.org").at(-1)).toEqual({ kind: "address", address: { name: "neu", email: "neu@example.org" } });
    expect(attendeeCandidates(s, e, "Auto").at(-1)).toEqual({ kind: "newContact", name: "Auto" });
    createContact(s, { name: "Auto" });
    expect(attendeeCandidates(s, e, "auto").map((x) => x.kind)).not.toContain("newContact");
    expect(attendeeCandidates(s, e, "auto").some((x) => x.kind === "contact" && x.contact.name === "Auto")).toBe(true);
  });

  it("Adressen lesen", () => {
    expect(parseAddress("Max Muster <max@example.org>")).toEqual({ name: "Max Muster", email: "max@example.org" });
    expect(parseAddress("max@example.org")).toEqual({ name: "max", email: "max@example.org" });
    expect(parseAddress("Auto")).toBeNull();
  });

  it("Beschreibungszeile für Outlook: schreiben und wieder abtrennen (beide Sprachen)", () => {
    const text = descriptionWithExtras("Tor 2", [{ name: "Auto" }, { name: "Beamer" }], "de");
    expect(text).toBe("Tor 2\n\nMit dabei (ohne Einladung): Auto, Beamer");
    expect(splitExtras(text)).toEqual({ description: "Tor 2", names: ["Auto", "Beamer"] });
    expect(splitExtras(descriptionWithExtras(undefined, [{ name: "Car" }], "en"))).toEqual({ description: undefined, names: ["Car"] });
    expect(descriptionWithExtras("Tor 2", undefined, "de")).toBe("Tor 2");
    // fremder Text mit ähnlichem Wortlaut mitten drin bleibt
    expect(splitExtras("Mit dabei (ohne Einladung): Auto\nweiter")).toEqual({ description: "Mit dabei (ohne Einladung): Auto\nweiter", names: [] });
  });
});

describe("Serie: nur dieses oder ganze Serie (Audit Kalender #3)", () => {
  it("„nur dieses“ löst das Vorkommen, „ganze Serie“ ändert den Serienkopf", () => {
    const s = seed();
    s.events.push(ev(s, { id: "ser", title: "Jour fixe", recurrence: { freq: "weekly", interval: 1 } }));
    const [first, second] = expandEvent(s.events.at(-1)!, new Date(2026, 10, 23), new Date(2026, 11, 8));
    const single = updateEventScoped(s, first!.id, { title: "Jour fixe (Baustelle)", location: "Baustelle" }, "occurrence");
    expect(single).not.toBe(first!.id);
    const detached = s.events.find((x) => x.id === single)!;
    expect(detached).toMatchObject({ title: "Jour fixe (Baustelle)", location: "Baustelle", seriesId: "ser" });
    expect(detached.recurrence).toBeUndefined();
    const master = s.events.find((x) => x.id === "ser")!;
    expect(master.title).toBe("Jour fixe");
    expect(master.recurrence?.exceptions).toContain(first!.id.split("@")[1]);
    expect(updateEventScoped(s, second!.id, { title: "Neuer Name" }, "series")).toBe(second!.id);
    expect(master.title).toBe("Neuer Name");
    expect(detached.title).toBe("Jour fixe (Baustelle)");
  });
});
