// Termine über Mitternacht und über mehrere Tage (Rückmeldung 24.11.: Termine über zwei Tage lassen sich nicht gut
// eintragen): Eingabe wie Outlook, ganztägig mit exklusivem Ende, Lage im Raster am Tag der Zeitumstellung, Zählung an
// jedem Tag, an dem der Termin läuft. Ortszeit Europe/Berlin (Sommerzeit 29.03.2026, Winterzeit 25.10.2026).

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, State } from "./types";
import { seed } from "./seed";
import { addEvent, moveEvent, toggleAllDay, updateEvent } from "./calendar";
import { allDayRange, daysBetween, fmtEventRange, lastDayOf, rangeFromFields, touchedDays } from "./dates";
import { pasteEvents } from "./clipboard";
import { eventConflicts } from "./conflicts";
import { myEventsState, openEventsOf, personalGroup } from "./selectors";
import { produce as storeProduce } from "../store/patches";
import { clipToDay, overlapMs } from "../features/calendar/model";
import { daySegment, segmentTime } from "../features/calendar/segment";
import { packBars } from "../features/calendar/layout";

// vor allem anderen (auch vor dem Einsammeln der Fälle): Ortszeit mit Sommerzeit, auch auf Rechnern in UTC
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const tzBefore = env.TZ;
env.TZ = "Europe/Berlin";
afterAll(() => void (tzBefore === undefined ? delete env.TZ : (env.TZ = tzBefore)));

/** Ortszeit (Monat 1–12) */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const iso = (d: Date) => d.toISOString();
const fields = (start: Date, end: Date) => ({ day: key(start), eday: key(end), from: clock(start), to: clock(end) });
const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const clock = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

describe("Eingabe wie Outlook: Beginn und Ende je mit Tag und Uhrzeit", () => {
  const old = { start: at(2026, 11, 24, 9), end: at(2026, 11, 24, 10) };

  it("über Mitternacht: Endzeit vor der Beginnzeit am selben Tag gilt als nächster Tag", () => {
    const f = { ...fields(at(2026, 11, 24, 22), at(2026, 11, 24, 23)), to: "02:00" };
    const r = rangeFromFields({ start: at(2026, 11, 24, 22), end: at(2026, 11, 24, 23) }, f, "to", true);
    expect(r).toEqual({ start: at(2026, 11, 24, 22), end: at(2026, 11, 25, 2), corrected: false });
  });

  it("zwei Tage mit Uhrzeit: Endtag wählen; Beginn verschieben nimmt das Ende mit gleicher Dauer mit", () => {
    const two = rangeFromFields(old, { ...fields(old.start, old.end), eday: "2026-11-25", to: "17:00" }, "eday", true);
    expect(two).toMatchObject({ start: at(2026, 11, 24, 9), end: at(2026, 11, 25, 17), corrected: false });
    const moved = rangeFromFields(two, { ...fields(two.start, two.end), day: "2026-11-26" }, "day", true);
    expect(moved).toMatchObject({ start: at(2026, 11, 26, 9), end: at(2026, 11, 27, 17) });
  });

  it("Endtag vor dem Beginn wird nicht abgelehnt, sondern behält die Dauer (mit Hinweis)", () => {
    const r = rangeFromFields(old, { ...fields(old.start, old.end), eday: "2026-11-23" }, "eday", true);
    expect(r).toMatchObject({ start: old.start, end: old.end, corrected: true });
  });

  it("Zeiteintrag ohne Endtag: Bis vor Von bleibt am Tag (nur Nachtschicht zählt weiter)", () => {
    const r = rangeFromFields(old, { ...fields(old.start, old.end), to: "08:00" }, "to", false);
    expect(r.corrected).toBe(true);
    const night = { start: at(2026, 11, 24, 22), end: at(2026, 11, 25, 2) };
    expect(rangeFromFields(night, { ...fields(night.start, night.end), to: "03:00" }, "to", false).end).toEqual(at(2026, 11, 25, 3));
  });
});

describe("ganztägig: ganze Tage, Ende exklusiv", () => {
  it("3 Tage: 0:00 des ersten bis 0:00 nach dem letzten Tag; das alte Ende 23:59 wird genauso gelesen", () => {
    expect(allDayRange(at(2026, 11, 25, 14), at(2026, 11, 27, 23, 59))).toEqual({ start: at(2026, 11, 25), end: at(2026, 11, 28) });
    expect(allDayRange(at(2026, 11, 25), at(2026, 11, 28))).toEqual({ start: at(2026, 11, 25), end: at(2026, 11, 28) });
    expect(lastDayOf(at(2026, 11, 25), at(2026, 11, 28))).toEqual(at(2026, 11, 27));
    expect(touchedDays(at(2026, 11, 25), at(2026, 11, 28)).map(key)).toEqual(["2026-11-25", "2026-11-26", "2026-11-27"]);
  });

  it("anlegen, ändern und verschieben über die Zeitumstellung bleiben ganze Tage", () => {
    const s = seed();
    const id = addEvent(s, { title: "Herbstferien", start: iso(at(2026, 10, 23, 9)), end: iso(at(2026, 10, 26, 18)), allDay: true });
    const ev = () => s.events.find((e) => e.id === id)!;
    expect([ev().start, ev().end]).toEqual([iso(at(2026, 10, 23)), iso(at(2026, 10, 27))]);
    // 23.–26.10. enthält den 25.10. mit 25 Stunden: vier Tage, nicht 97 Stunden
    expect(daysBetween(new Date(ev().start), new Date(ev().end))).toBe(4);
    expect(moveEvent(s, id, at(2026, 10, 30), at(2026, 11, 3)).ok).toBe(true);
    expect([ev().start, ev().end]).toEqual([iso(at(2026, 10, 30)), iso(at(2026, 11, 3))]);
    updateEvent(s, id, { start: iso(at(2026, 10, 30)), end: iso(at(2026, 11, 1, 23, 59)) });
    expect(ev().end).toBe(iso(at(2026, 11, 2)));
  });

  it("Einfügen über die Zeitumstellung behält die Zahl der Tage", () => {
    const s = seed();
    const id = addEvent(s, { title: "Messe", start: iso(at(2026, 10, 20)), end: iso(at(2026, 10, 23)), allDay: true });
    const [copy] = pasteEvents(s, [id], at(2026, 10, 24, 9), "copy");
    const c = s.events.find((e) => e.id === copy)!;
    expect([c.start, c.end]).toEqual([iso(at(2026, 10, 24)), iso(at(2026, 10, 27))]);
  });

  it("Ganztägig an und aus: die Tage bleiben", () => {
    const s = seed();
    const on = toggleAllDay(s, at(2026, 11, 24, 22), at(2026, 11, 26, 2), true);
    expect(on).toEqual({ start: at(2026, 11, 24), end: at(2026, 11, 27) });
    const off = toggleAllDay(s, on.start, on.end, false);
    expect(off.start.getDate()).toBe(24);
    expect(off.end.getDate()).toBe(26);
    expect(toggleAllDay(s, at(2026, 11, 24), at(2026, 11, 25), false)).toEqual({ start: at(2026, 11, 24, 9), end: at(2026, 11, 24, 10) });
  });

  it("Anzeige: Zeitraum mit beiden Tagen", () => {
    const range = fmtEventRange(at(2026, 11, 25), at(2026, 11, 28), true);
    expect(range).toMatch(/25/);
    expect(range).toMatch(/27/);
    expect(range).not.toMatch(/28/);
    expect(fmtEventRange(at(2026, 11, 24, 22), at(2026, 11, 25, 2))).toMatch(/24.*22:00.*25.*02:00/s);
  });
});

describe("Lage im Kalender", () => {
  const block = (start: Date, end: Date) => ({ start: start.getTime(), end: end.getTime() });

  it("über Mitternacht: ein Stück je Tag, mit „ab“ und „bis“", () => {
    const b = block(at(2026, 11, 24, 22), at(2026, 11, 25, 2));
    expect(clipToDay(b, at(2026, 11, 24))).toEqual({ top: 22 * 60, bottom: 24 * 60 });
    expect(clipToDay(b, at(2026, 11, 25))).toEqual({ top: 0, bottom: 2 * 60 });
    expect(daySegment(b, at(2026, 11, 24))).toEqual({ index: 1, count: 2, fromBefore: false, intoNext: true });
    expect(daySegment(b, at(2026, 11, 25))).toEqual({ index: 2, count: 2, fromBefore: true, intoNext: false });
    expect(segmentTime(b, at(2026, 11, 24))).toBe("ab 22:00");
    expect(segmentTime(b, at(2026, 11, 25))).toBe("bis 02:00");
    // endet genau um Mitternacht: nur ein Tag
    expect(daySegment(block(at(2026, 11, 24, 22), at(2026, 11, 25)), at(2026, 11, 24)).count).toBe(1);
  });

  it("Sommerzeit: am Tag der Umstellung steht ein Termin an seiner Uhrzeit, Summen zählen echte Stunden", () => {
    const spring = block(at(2026, 3, 29, 9), at(2026, 3, 29, 10));
    expect(clipToDay(spring, at(2026, 3, 29))).toEqual({ top: 9 * 60, bottom: 10 * 60 });
    const autumn = block(at(2026, 10, 25, 9), at(2026, 10, 25, 10));
    expect(clipToDay(autumn, at(2026, 10, 25))).toEqual({ top: 9 * 60, bottom: 10 * 60 });
    // Nacht der Umstellung (Frühjahr): 0–6 Uhr sind 5 Stunden
    expect(overlapMs(block(at(2026, 3, 29, 0), at(2026, 3, 29, 6)), at(2026, 3, 29))).toBe(5 * 3_600_000);
  });

  it("Balken: mehrtägige Termine auf freie Zeilen verteilt", () => {
    const rows = packBars([{ id: "a", first: 0, last: 2 }, { id: "b", first: 1, last: 1 }, { id: "c", first: 3, last: 4 }]);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.row]))).toEqual({ a: 0, b: 1, c: 0 });
  });

  it("Arbeitszeit-Hinweis: Klausur Mo 9 bis Di 16 Uhr liegt drin, 22–2 Uhr nicht", () => {
    const s = seed();
    const c = (a: Date, b: Date) => eventConflicts(s, s.me, a, b).outside;
    expect(c(at(2026, 11, 23, 9), at(2026, 11, 24, 16))).toBeNull();
    expect(c(at(2026, 11, 24, 22), at(2026, 11, 25, 2))).toBe("time");
  });
});

describe("Zählung: ein Termin zählt an jedem Tag, an dem er läuft", () => {
  const P = "p-mehrtag";
  let s: State;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at(2026, 11, 20, 12));
    s = seed();
  });
  afterEach(() => vi.useRealTimers());

  const withEvent = (e: Partial<CalendarEvent>): State =>
    storeProduce(s, (d) => {
      d.projects.push({ ...structuredClone(d.projects[0]!), id: P, name: "Mehrtägig", archived: false });
      d.events.push({ id: "mt", ownerId: d.me, title: "Klausur", start: "", end: "", attendeeIds: [], response: "accepted", projectId: P, ...e } as CalendarEvent);
    }).next;

  it("3 Tage ganztägig: Mi, Do, Fr in der Zahl und Projekt aktiv, vorher geplant, Sa vorbei", () => {
    const st = withEvent({ start: iso(at(2026, 11, 25)), end: iso(at(2026, 11, 28)), allDay: true });
    const counted = (d: Date) => openEventsOf(st, P, "personal", d).length;
    expect(counted(at(2026, 11, 24, 18))).toBe(0);
    expect(myEventsState(st, P, at(2026, 11, 24, 18))).toBe("planned");
    for (const d of [at(2026, 11, 25, 8), at(2026, 11, 26, 12), at(2026, 11, 27, 23, 30)]) {
      expect(counted(d)).toBe(1);
      expect(openEventsOf(st, P, "company", d)).toHaveLength(1);
      expect(personalGroup(st, P, d)).toBe("active");
    }
    expect(counted(at(2026, 11, 28, 0, 1))).toBe(0);
    expect(myEventsState(st, P, at(2026, 11, 28, 0, 1))).toBe("past");
  });

  it("über Mitternacht: zählt auch am zweiten Tag bis zum Ende", () => {
    const st = withEvent({ start: iso(at(2026, 11, 24, 22)), end: iso(at(2026, 11, 25, 2)) });
    expect(openEventsOf(st, P, "personal", at(2026, 11, 25, 1)).length).toBe(1);
    expect(openEventsOf(st, P, "personal", at(2026, 11, 25, 3)).length).toBe(0);
  });
});
