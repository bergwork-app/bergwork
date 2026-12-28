import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { addEvent } from "./calendar";
import { eventConflicts } from "./conflicts";
import type { State } from "./types";

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);
const iso = (d: number, h: number, m = 0) => at(d, h, m).toISOString();

/** Beispielbüro ohne Termine; Feiertage fest Baden-Württemberg */
function world(): State {
  const s = seed();
  s.events = [];
  s.setup!.holidays = { region: "BW" };
  return s;
}

describe("Konflikt-Hinweis", () => {
  it("nennt überschneidende Termine im selben Kalender, nach Beginn", () => {
    const s = world();
    addEvent(s, { title: "Baubesprechung", start: iso(10, 10), end: iso(10, 11), attendeeIds: [] });
    addEvent(s, { title: "Abstimmung", start: iso(10, 9), end: iso(10, 10, 30), attendeeIds: [] });
    addEvent(s, { title: "Danach", start: iso(10, 11), end: iso(10, 12), attendeeIds: [] });
    const c = eventConflicts(s, s.me, at(10, 10), at(10, 11));
    expect(c.overlaps).toEqual(["Abstimmung", "Baubesprechung"]);
    expect(c.outside).toBeNull();
  });

  it("prüft den Kalender der Person, nicht den eigenen", () => {
    const s = world();
    const other = s.people.find((p) => p.id !== s.me)!.id;
    addEvent(s, { title: "Außentermin", start: iso(10, 10), end: iso(10, 11), attendeeIds: [] }, other);
    expect(eventConflicts(s, s.me, at(10, 10), at(10, 11)).overlaps).toEqual([]);
    expect(eventConflicts(s, other, at(10, 10), at(10, 11)).overlaps).toEqual(["Außentermin"]);
  });

  it("der verschobene Termin selbst, „Frei“, abgesagte und ganztägige zählen nicht", () => {
    const s = world();
    const id = addEvent(s, { title: "Ich", start: iso(10, 10), end: iso(10, 11), attendeeIds: [] });
    addEvent(s, { title: "Frei", start: iso(10, 10), end: iso(10, 11), attendeeIds: [], showAs: "free" });
    addEvent(s, { title: "Abgesagt", start: iso(10, 10), end: iso(10, 11), attendeeIds: [], response: "declined" });
    addEvent(s, { title: "Abgabe", start: iso(10, 0), end: iso(10, 23, 59), allDay: true, attendeeIds: [] });
    const ev = s.events.find((e) => e.id === id)!;
    expect(eventConflicts(s, s.me, at(10, 10, 30), at(10, 11, 30), { ignore: ev }).overlaps).toEqual([]);
  });

  it("außerhalb der Arbeitszeit: Sonntag, Feiertag, nach Feierabend", () => {
    const s = world();
    expect(eventConflicts(s, s.me, at(15, 19), at(15, 20)).outside).toBe("day"); // Sonntag
    expect(eventConflicts(s, s.me, new Date(2026, 11, 25, 10), new Date(2026, 11, 25, 11)).outside).toBe("holiday"); // 1. Weihnachtstag, Freitag
    expect(eventConflicts(s, s.me, at(10, 16), at(10, 17)).outside).toBe("time"); // Outlook: 8–16:30
    expect(eventConflicts(s, s.me, at(10, 7), at(10, 8, 30)).outside).toBe("time");
    expect(eventConflicts(s, s.me, at(10, 8), at(10, 16, 30)).outside).toBeNull();
  });

  it("ohne bekannte Arbeitszeit zählt nur der Wochentag; ganztägig prüft nichts", () => {
    const s = world();
    s.mailboxes = s.mailboxes.map((m) => ({ ...m, workingHours: undefined }));
    expect(eventConflicts(s, s.me, at(10, 19), at(10, 20)).outside).toBeNull();
    expect(eventConflicts(s, s.me, at(14, 10), at(14, 11)).outside).toBe("day"); // Samstag
    expect(eventConflicts(s, s.me, at(14, 0), at(14, 23, 59), { allDay: true })).toEqual({ overlaps: [], outside: null });
  });
});
