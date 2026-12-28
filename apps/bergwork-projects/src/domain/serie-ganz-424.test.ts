// #424 Fund 2: „Ganze Serie“ im Termindetail, geöffnet an einem späteren Vorkommen. Zeit, Ganztägig und mehrtägig wirken
// auf die ganze Serie; der Serienbeginn bleibt, vergangene Vorkommen, Ausnahmen und gelöste Einzeltermine bleiben.
import { afterAll, describe, expect, it } from "vitest";
import type { CalendarEvent, State } from "./types";
import { seed } from "./seed";
import { updateEventScoped } from "./calendar";
import { detachOccurrence } from "./calendar-series";
import { expandEvent, occurrenceId } from "./recurrence";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const tzBefore = env.TZ;
env.TZ = "Europe/Berlin";
afterAll(() => void (tzBefore === undefined ? delete env.TZ : (env.TZ = tzBefore)));

/** Ortszeit (Monat 1–12) */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const S = "ev-serie-424";

function start(mehr: Partial<CalendarEvent> = {}): State {
  const s = seed();
  s.events.push({ id: S, ownerId: s.me, title: "Jour fixe", start: at(2026, 11, 2, 9).toISOString(), end: at(2026, 11, 2, 10).toISOString(), attendeeIds: [], recurrence: { freq: "weekly", interval: 1, exceptions: ["2026-11-16"] }, ...mehr });
  return s;
}
const serie = (s: State) => s.events.find((e) => e.id === S)!;
const vorkommen = (s: State) => expandEvent(serie(s), at(2026, 10, 1), at(2027, 2, 1));
const occ = occurrenceId(S, "2026-12-28");

describe("ganze Serie ab einem späteren Vorkommen", () => {
  it("Uhrzeit: alle Vorkommen auf die neue Zeit, Beginn der Serie und vergangene bleiben", () => {
    const s = start();
    detachOccurrence(s, occurrenceId(S, "2026-11-23"), { title: "Jour fixe, verlegt" });
    updateEventScoped(s, occ, { start: at(2026, 12, 28, 11, 30).toISOString(), end: at(2026, 12, 28, 13).toISOString() }, "series");
    expect(serie(s).start).toBe(at(2026, 11, 2, 11, 30).toISOString());
    expect(serie(s).end).toBe(at(2026, 11, 2, 13).toISOString());
    const v = vorkommen(s);
    expect(v[0]!.start).toBe(at(2026, 11, 2, 11, 30).toISOString());
    expect(v.map((e) => e.start.slice(0, 10))).not.toContain("2026-11-16");
    expect(serie(s).recurrence?.exceptions).toEqual(expect.arrayContaining(["2026-11-16", "2026-11-23"]));
    expect(s.events.some((e) => e.seriesId === S && e.title === "Jour fixe, verlegt")).toBe(true);
  });

  it("Ganztägig einschalten: ganztägige Serie ab demselben Beginn", () => {
    const s = start();
    updateEventScoped(s, occ, { allDay: true, start: at(2026, 12, 28).toISOString(), end: at(2026, 12, 29).toISOString() }, "series");
    expect(serie(s).allDay).toBe(true);
    expect(serie(s).start).toBe(at(2026, 11, 2).toISOString());
    expect(serie(s).end).toBe(at(2026, 11, 3).toISOString());
    expect(vorkommen(s).length).toBeGreaterThan(8);
  });

  it("ganztägige Serie auf zwei Tage verlängert: Beginn bleibt, jedes Vorkommen zwei Tage", () => {
    const s = start({ allDay: true, start: at(2026, 11, 2).toISOString(), end: at(2026, 11, 3).toISOString() });
    updateEventScoped(s, occ, { start: at(2026, 12, 28).toISOString(), end: at(2026, 12, 30).toISOString() }, "series");
    expect(serie(s).start).toBe(at(2026, 11, 2).toISOString());
    expect(serie(s).end).toBe(at(2026, 11, 4).toISOString());
    expect(vorkommen(s)[0]!.start).toBe(at(2026, 11, 2).toISOString());
  });

  it("andere Felder (Titel) für die ganze Serie bleiben wie bisher", () => {
    const s = start();
    updateEventScoped(s, occ, { title: "Jour fixe neu" }, "series");
    expect(serie(s).title).toBe("Jour fixe neu");
    expect(serie(s).start).toBe(at(2026, 11, 2, 9).toISOString());
  });
});
