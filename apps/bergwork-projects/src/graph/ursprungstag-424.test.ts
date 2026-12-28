// #424 Fund 4: Ursprungstag einer Serienausnahme. `originalStart` ist der Beginn des Vorkommens in der Serie; ob er eine
// Mitternacht ist, sagt der Stamm, nicht die Ausnahme. Beide Richtungen, Winter- und Sommerzeit, Ortszeit Europe/Berlin.
// Graph liefert Zeiten in UTC (Prefer outlook.timezone="UTC").
import { afterAll, describe, expect, it } from "vitest";
import { originalDay } from "./convert";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const tzBefore = env.TZ;
env.TZ = "Europe/Berlin";
afterAll(() => void (tzBefore === undefined ? delete env.TZ : (env.TZ = tzBefore)));

describe("Ursprungstag nach dem Stamm", () => {
  it.each([
    ["Winter: Nachmittagsserie 14:00 MEZ, Ausnahme ganztägig am 24.11.", "2026-11-24T13:00:00Z", "2026-11-23T23:00:00.0000000", true, false, "2026-11-24"],
    ["Sommer: Nachmittagsserie 14:00 MESZ, Ausnahme ganztägig am 16.06.", "2026-06-16T12:00:00Z", "2026-06-15T22:00:00.0000000", true, false, "2026-06-16"],
    ["Winter: ganztägige Serie, Ausnahme mit Uhrzeit am 24.11.", "2026-11-23T23:00:00Z", "2026-11-24T09:00:00.0000000", false, true, "2026-11-24"],
    ["Sommer: ganztägige Serie, Ausnahme mit Uhrzeit am 16.06.", "2026-06-15T22:00:00Z", "2026-06-16T07:00:00.0000000", false, true, "2026-06-16"],
    ["Winter: Nachmittagsserie, Ausnahme mit Uhrzeit auf den Folgetag verschoben", "2026-11-24T13:00:00Z", "2026-11-25T08:00:00.0000000", false, false, "2026-11-24"],
    ["Sommer: ganztägige Serie, Ausnahme ganztägig zwei Tage später", "2026-06-15T22:00:00Z", "2026-06-17T22:00:00.0000000", true, true, "2026-06-16"],
  ] as const)("%s", (_n, originalStart, start, ausnahmeGanztags, stammGanztags, tag) => {
    expect(originalDay({ start: { dateTime: start }, originalStart, isAllDay: ausnahmeGanztags }, stammGanztags)).toBe(tag);
  });
});
