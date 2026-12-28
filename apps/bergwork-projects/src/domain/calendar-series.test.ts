import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { addEvent, deleteEvent, deleteSeries, eventsBetween, moveEvent, respondEvent, updateEvent } from "./calendar";
import { busyOf, describeRecurrence, eventById, expandEvent, findFreeSlot, occurrenceId, roomConflicts, seriesMaster, setRecurrence } from "./calendar-series";
import type { CalendarEvent, State } from "./types";

const mon = new Date(2026, 10, 9, 0, 0); // Montag, 9. Nov. 2026
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString();

function weekly(s: State): CalendarEvent {
  const id = addEvent(s, { title: "Jour fixe", start: at(9, 9), end: at(9, 10), attendeeIds: ["u-alex", "u-lukas"], recurrence: { freq: "weekly", interval: 1 } }, "u-alex");
  return s.events.find((e) => e.id === id)!;
}

describe("Serientermine", () => {
  it("erzeugt Vorkommen je Woche, Werktag, Monat", () => {
    const s = seed();
    const e = weekly(s);
    const occ = expandEvent(e, mon, new Date(2026, 11, 7));
    expect(occ.map((o) => new Date(o.start).getDate())).toEqual([9, 16, 23, 30]);
    expect(occ[1]!.id).toBe(occurrenceId(e.id, "2026-11-16"));
    expect(expandEvent({ ...e, recurrence: { freq: "weekdays", interval: 1 } }, mon, new Date(2026, 10, 16)).length).toBe(5);
    expect(expandEvent({ ...e, recurrence: { freq: "monthly", interval: 1 } }, mon, new Date(2027, 1, 1)).map((o) => o.start.slice(5, 7))).toEqual(["11", "12", "01"]);
    expect(expandEvent({ ...e, recurrence: { freq: "weekly", interval: 2, until: "2026-11-30" } }, mon, new Date(2027, 0, 1)).length).toBe(2);
  });

  it("findet Vorkommen per ID und im Zeitraum", () => {
    const s = seed();
    const e = weekly(s);
    const id = occurrenceId(e.id, "2026-11-23");
    expect(eventById(s, id)?.start).toBe(at(23, 9));
    expect(eventById(s, occurrenceId(e.id, "2026-11-24"))).toBeUndefined();
    expect(eventsBetween(s, new Date(2026, 10, 23), new Date(2026, 10, 24)).some((x) => x.id === id)).toBe(true);
  });

  it("löscht ein Vorkommen oder die ganze Serie", () => {
    const s = seed();
    const e = weekly(s);
    deleteEvent(s, occurrenceId(e.id, "2026-11-16"));
    expect(expandEvent(e, mon, new Date(2026, 10, 30)).map((o) => new Date(o.start).getDate())).toEqual([9, 23]);
    deleteSeries(s, occurrenceId(e.id, "2026-11-23"));
    expect(s.events.some((x) => x.id === e.id)).toBe(false);
  });

  it("verschiebt ein einzelnes Vorkommen als Einzeltermin, Änderungen am Rest gelten für die Serie", () => {
    const s = seed();
    const e = weekly(s);
    const r = moveEvent(s, occurrenceId(e.id, "2026-11-16"), new Date(2026, 10, 16, 11), new Date(2026, 10, 16, 12));
    expect(r.ok && r.id).toBeTruthy();
    const single = s.events.find((x) => x.id === (r as { id: string }).id)!;
    expect(single.recurrence).toBeUndefined();
    expect(single.seriesId).toBe(e.id);
    expect(e.recurrence?.exceptions).toEqual(["2026-11-16"]);
    updateEvent(s, occurrenceId(e.id, "2026-11-23"), { title: "Jour fixe neu" });
    expect(e.title).toBe("Jour fixe neu");
    respondEvent(s, occurrenceId(e.id, "2026-11-23"), "tentative");
    expect(e.response).toBe("tentative");
    deleteSeries(s, e.id);
    expect(s.events.some((x) => x.id === single.id)).toBe(false);
  });

  it("setzt und beschreibt die Wiederholung", () => {
    const s = seed();
    const id = addEvent(s, { title: "Einzel", start: at(11, 14), end: at(11, 15) });
    setRecurrence(s, id, { freq: "weekly", interval: 2, until: "2026-12-31" });
    expect(seriesMaster(s, id)?.id).toBe(id);
    expect(describeRecurrence(s.events.find((e) => e.id === id)!.recurrence!, at(11, 14))).toBe("Alle 2 Wochen am Mittwoch bis 31.12.2026");
    setRecurrence(s, id, undefined);
    expect(s.events.find((e) => e.id === id)!.recurrence).toBeUndefined();
  });
});

describe("Verfügbarkeit und Räume", () => {
  const blank = () => {
    const s = seed();
    s.events = [];
    return s;
  };
  it("kennt belegte Zeiten und schlägt die nächste freie Zeit vor", () => {
    const s = blank();
    addEvent(s, { title: "A", start: at(10, 8), end: at(10, 10) }, "u-alex");
    addEvent(s, { title: "B", start: at(10, 10), end: at(10, 11) }, "u-lukas");
    addEvent(s, { title: "frei", start: at(10, 11), end: at(10, 12), showAs: "free" }, "u-lukas");
    addEvent(s, { title: "abgesagt", start: at(10, 11), end: at(10, 12), response: "declined" }, "u-alex");
    expect(busyOf(s, "u-lukas", new Date(2026, 10, 10), new Date(2026, 10, 11)).map((b) => b.showAs)).toEqual(["busy"]);
    const slot = findFreeSlot(s, ["u-alex", "u-lukas"], 3600_000, new Date(2026, 10, 10, 7));
    expect(slot?.start.toISOString()).toBe(at(10, 11));
    // Wochenende wird übersprungen
    const fri = findFreeSlot(s, ["u-alex"], 3600_000, new Date(2026, 10, 13, 16, 30));
    expect(fri?.start.toISOString()).toBe(at(16, 8));
  });

  it("erkennt Raumkonflikte, auch durch Serien", () => {
    const s = blank();
    addEvent(s, { title: "Jour fixe", start: at(2, 9), end: at(2, 10), room: "Besprechungsraum", recurrence: { freq: "weekly", interval: 1 } }, "u-alex");
    expect(roomConflicts(s, "Besprechungsraum", new Date(2026, 10, 16, 9, 30), new Date(2026, 10, 16, 10, 30))).toHaveLength(1);
    expect(roomConflicts(s, "Besprechungsraum", new Date(2026, 10, 17, 9, 30), new Date(2026, 10, 17, 10, 30))).toHaveLength(0);
    expect(roomConflicts(s, "Kleiner Besprechungsraum", new Date(2026, 10, 16, 9), new Date(2026, 10, 16, 10))).toHaveLength(0);
  });
});
