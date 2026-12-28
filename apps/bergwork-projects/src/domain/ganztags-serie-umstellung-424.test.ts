// #424 Fund 1: ganztägige Serie über die Zeitumstellung. Jedes Vorkommen bleibt ein ganzer Tag (0:00 bis 0:00 des
// Folgetags), auch am 23- bzw. 25-Stunden-Tag und wenn die Serie an so einem Tag beginnt. Ortszeit Europe/Berlin.
import { afterAll, describe, expect, it } from "vitest";
import type { CalendarEvent } from "./types";
import { expandEvent } from "./recurrence";
import { lastDayOf } from "./dates";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const tzBefore = env.TZ;
env.TZ = "Europe/Berlin";
afterAll(() => void (tzBefore === undefined ? delete env.TZ : (env.TZ = tzBefore)));

const at = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h);
const serie = (y: number, m: number, d: number, tage = 1): CalendarEvent => ({ id: "ev-gt", ownerId: "me", title: "Urlaub", allDay: true, start: at(y, m, d).toISOString(), end: at(y, m, d + tage).toISOString(), attendeeIds: [], recurrence: { freq: "weekly", interval: 1 } });
const eintaegig = (list: CalendarEvent[]) => list.filter((e) => lastDayOf(e.start, e.end).getTime() !== new Date(e.start).getTime()).map((e) => e.start);

describe("ganztägige Serie über die Zeitumstellung", () => {
  it("Beginn 01.03.2026, Vorkommen am 29.03. (23 Stunden) bleibt ein Tag", () => {
    const v = expandEvent(serie(2026, 3, 1), at(2026, 3, 1), at(2026, 5, 1));
    const umstellung = v.find((e) => e.start === at(2026, 3, 29).toISOString())!;
    expect(umstellung.end).toBe(at(2026, 3, 30).toISOString());
    expect(eintaegig(v)).toEqual([]);
  });
  it("Beginn am 25.10.2026 (25 Stunden): jedes spätere Vorkommen ein Tag", () => {
    const v = expandEvent(serie(2026, 10, 25), at(2026, 10, 25), at(2027, 1, 31));
    expect(v.length).toBeGreaterThan(10);
    expect(eintaegig(v)).toEqual([]);
    expect(v[1]!.end).toBe(at(2026, 11, 2).toISOString());
  });
  it("zweitägige ganztägige Serie über die Umstellung: zwei ganze Tage", () => {
    const v = expandEvent(serie(2026, 3, 21, 2), at(2026, 3, 1), at(2026, 4, 15));
    const ueber = v.find((e) => e.start === at(2026, 3, 28).toISOString())!;
    expect(ueber.end).toBe(at(2026, 3, 30).toISOString());
  });
});
