import { afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "../../domain/seed";
import { addDays, startOfWeek } from "../../domain/dates";
import { eventById } from "../../domain/calendar-series";
import { pasteEvents } from "../../domain/clipboard";
import { collectBlocks, defaultLayers, fitDays } from "./model";

describe("collectBlocks", () => {
  it("fasst identische Termine mehrerer Personen zu einem Block zusammen", () => {
    const s = seed();
    const from = startOfWeek(new Date());
    const blocks = collectBlocks(s, "company", null, defaultLayers(s, "company"), from, addDays(from, 7), new Date());
    const team = blocks.filter((b) => b.kind === "event" && eventById(s, b.id)?.title === "Teambesprechung");
    expect(team).toHaveLength(1);
    expect(team[0]!.userIds).toHaveLength(s.people.length);
    expect(team[0]!.ids).toHaveLength(s.people.length);
    // eigene Kopie ist die Hauptkopie
    expect(team[0]!.userId).toBe(s.me);
  });

  it("zeigt persönlich nur die eigene Kopie, solange keine Kollegen eingeblendet sind", () => {
    const s = seed();
    const from = startOfWeek(new Date());
    const blocks = collectBlocks(s, "personal", null, defaultLayers(s, "personal"), from, addDays(from, 7), new Date());
    const team = blocks.find((b) => eventById(s, b.id)?.title === "Teambesprechung");
    expect(team?.userIds).toEqual([s.me]);
  });

  afterEach(() => vi.useRealTimers());

  // Montag kurz nach Mitternacht (Wiki calendar-paste-series-occurrence): der erste Termin der Woche ist das
  // Vorkommen der Serie „Teambesprechung“; Strg V am selben Platz meldete „Termin eingefügt“ und zeigte nichts
  it.each([
    ["Montag 00:30", new Date(2026, 10, 23, 0, 30)],
    ["Mittwoch 10:00", new Date(2026, 10, 25, 10, 0)],
  ])("zeigt eine eingefügte Kopie auf demselben Platz als eigenen Block (gleiche Person = zwei Termine) – %s", (_name, now) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const s = seed();
    const from = startOfWeek(new Date());
    const before = collectBlocks(s, "personal", null, defaultLayers(s, "personal"), from, addDays(from, 7), new Date());
    const team = before.find((b) => eventById(s, b.id)?.title === "Teambesprechung")!;
    const at = new Date(team.start);
    // Strg C auf dem Vorkommen der Serie, Strg V ohne Zeiger über dem Kalender: gleicher Tag, gleiche Uhrzeit
    const [copy] = pasteEvents(s, [team.id], at, "copy", { ownerId: s.me });
    const after = collectBlocks(s, "personal", null, defaultLayers(s, "personal"), from, addDays(from, 7), new Date());
    expect(after.filter((b) => b.kind === "event")).toHaveLength(before.filter((b) => b.kind === "event").length + 1);
    expect(after.some((b) => b.id === copy)).toBe(true);
  });
});

describe("fitDays", () => {
  const mon = new Date(2026, 10, 9);
  const week = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  it("blendet zuerst leere Wochenendtage aus", () => {
    expect(fitDays(week, 6, addDays(mon, 2), () => false)).toMatchObject({ windowed: false });
    expect(fitDays(week, 6, addDays(mon, 2), () => false).days).toHaveLength(5);
    expect(fitDays(week, 6, addDays(mon, 2), (d) => d.getDay() === 6).days).toHaveLength(6);
    expect(fitDays(week, 7, mon, () => false).days).toHaveLength(7);
  });
  it("zeigt sonst ein Fenster um den Fokustag", () => {
    const r = fitDays(week, 3, addDays(mon, 2), () => false);
    expect(r.windowed).toBe(true);
    expect(r.days.map((d) => d.getDate())).toEqual([10, 11, 12]);
    expect(fitDays(week, 3, mon, () => false).days.map((d) => d.getDate())).toEqual([9, 10, 11]);
    expect(fitDays(week, 3, addDays(mon, 4), () => false).days.map((d) => d.getDate())).toEqual([11, 12, 13]);
  });
});
