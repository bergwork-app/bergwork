// #424 Fund 3: Outlook-Serie „Ende nach N Terminen“ über mehr als 800 Tage. Bergwork rechnet die Anzahl in ein Enddatum um
// und darf dabei keine Vorkommen abschneiden (sonst schriebe eine spätere Änderung das kürzere Ende nach Outlook zurück).
import { describe, expect, it } from "vitest";
import { recurrenceFromGraph } from "./convert";
import { expandEvent } from "../domain/recurrence";
import type { CalendarEvent } from "../domain/types";

describe("Serie mit fester Anzahl über 800 Tage", () => {
  it("jährlich, 5 Vorkommen: Ende im fünften Jahr", () => {
    const r = recurrenceFromGraph({ pattern: { type: "absoluteYearly", interval: 1, month: 3, dayOfMonth: 2 }, range: { type: "numbered", startDate: "2026-03-02", numberOfOccurrences: 5 } }, "2026-03-02T09:00:00.000Z");
    expect(r?.until).toBe("2030-03-02");
  });
  it("monatlich, 36 Vorkommen: Ende nach drei Jahren", () => {
    const r = recurrenceFromGraph({ pattern: { type: "absoluteMonthly", interval: 1, dayOfMonth: 15 }, range: { type: "numbered", startDate: "2026-01-15", numberOfOccurrences: 36 } }, "2026-01-15T09:00:00.000Z");
    expect(r?.until).toBe("2028-12-15");
  });
  it("jährlich, 12 Vorkommen: auch über das alte 5-Jahres-Fenster hinaus", () => {
    const r = recurrenceFromGraph({ pattern: { type: "absoluteYearly", interval: 1, month: 3, dayOfMonth: 2 }, range: { type: "numbered", startDate: "2026-03-02", numberOfOccurrences: 12 } }, "2026-03-02T09:00:00.000Z");
    expect(r?.until).toBe("2037-03-02");
  });
  it("Serie ohne Ende, weit in der Zukunft geöffnet: Vorkommen da", () => {
    const e: CalendarEvent = { id: "ev-s", ownerId: "me", title: "Jour fixe", start: "2026-01-05T08:00:00.000Z", end: "2026-01-05T09:00:00.000Z", attendeeIds: [], recurrence: { freq: "weekly", interval: 1 } };
    const from = new Date("2040-06-01T00:00:00.000Z");
    const occ = expandEvent(e, from, new Date("2040-06-30T00:00:00.000Z"));
    expect(occ.length).toBeGreaterThanOrEqual(4);
  });
});
