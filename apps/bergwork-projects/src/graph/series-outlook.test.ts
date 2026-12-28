import { describe, expect, it } from "vitest";
import { recurrenceFromGraph, recurrenceToGraph } from "./convert";
import { expandEvent } from "../domain/calendar-series";
import { diffToOps } from "./ops";
import { seed } from "../domain/seed";
import type { CalendarEvent } from "../domain/types";

// Audit Kalender P1 #2: Outlook-Serien Mo + Mi bzw. „jeden 1. Montag“ – Vorkommen fehlten, „Bis“ ändern schrieb ein
// vereinfachtes Muster zurück und Outlook verlor die Mittwoche
const range = { type: "noEnd" as const, startDate: "2026-11-02" };
const ev = (start: string, recurrence: CalendarEvent["recurrence"]): CalendarEvent => ({ id: "m", ownerId: "u", title: "Jour fixe", start, end: new Date(new Date(start).getTime() + 3_600_000).toISOString(), attendeeIds: [], recurrence });
const days = (e: CalendarEvent) => expandEvent(e, new Date(2026, 10, 1), new Date(2026, 11, 1)).map((x) => new Date(x.start).getDate());

describe("Outlook-Serien", () => {
  it("wöchentlich Mo + Mi: beide Tage, Rückweg unverändert", () => {
    const start = new Date(2026, 10, 2, 9).toISOString(); // Montag
    const r = recurrenceFromGraph({ pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday", "wednesday"] }, range }, start)!;
    expect(r.days).toEqual([1, 3]);
    expect(days(ev(start, r))).toEqual([2, 4, 9, 11, 16, 18, 23, 25, 30]);
    expect(recurrenceToGraph(r, start).pattern.daysOfWeek).toEqual(["monday", "wednesday"]);
  });
  it("jeden 1. Montag im Monat", () => {
    const start = new Date(2026, 10, 2, 9).toISOString();
    const r = recurrenceFromGraph({ pattern: { type: "relativeMonthly", interval: 1, daysOfWeek: ["monday"], index: "first" }, range }, start)!;
    expect(r.nth).toEqual({ index: 1, weekday: 1 });
    expect(expandEvent(ev(start, r), new Date(2026, 10, 1), new Date(2027, 1, 1)).map((x) => x.start.slice(0, 10))).toHaveLength(3);
    expect(recurrenceToGraph(r, start).pattern).toMatchObject({ type: "relativeMonthly", index: "first", daysOfWeek: ["monday"] });
  });
  it("unbekanntes Muster wird nie zurückgeschrieben", () => {
    const start = new Date(2026, 10, 2, 9).toISOString();
    const r = recurrenceFromGraph({ pattern: { type: "relativeMonthly", interval: 1, daysOfWeek: ["monday", "tuesday"], index: "first" }, range }, start)!;
    expect(r.foreign).toBe(true);
    const prev = seed();
    prev.events.push({ ...ev(start, r), graph: { id: "g1" } });
    const next = structuredClone(prev);
    next.events.at(-1)!.recurrence = { ...r, until: "2026-12-31" };
    expect(diffToOps(prev, next).filter((o) => "kind" in o && o.kind.startsWith("event"))).toEqual([]);
  });
});
