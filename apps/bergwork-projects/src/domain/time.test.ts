import { describe, expect, it } from "vitest";
import { seed } from "./seed";

describe("Ausstempeln vergessen (Audit Kalender #9)", () => {
  it("fragt erst am Folgetag nach, Vorschlag = Arbeitsende am Tag des Beginns", async () => {
    const { forgottenClockOut, clockIn, clockOut, startActivity } = await import("./time");
    const s = seed();
    s.work = [];
    s.activities = [];
    const mon = new Date(2026, 10, 23, 7, 42);
    clockIn(s, mon);
    expect(forgottenClockOut(s, new Date(2026, 10, 23, 22, 0))).toBeNull();
    const tue = new Date(2026, 10, 24, 7, 10);
    const f = forgottenClockOut(s, tue, "16:30")!;
    expect(f.suggestion).toEqual(new Date(2026, 10, 23, 16, 30));
    // Tätigkeit läuft noch über das Arbeitsende hinaus → nicht abschneiden
    startActivity(s, s.projects[0]!.id, undefined, new Date(2026, 10, 23, 18, 0));
    expect(forgottenClockOut(s, tue, "16:30")!.suggestion).toEqual(new Date(2026, 10, 23, 18, 1));
    clockOut(s, forgottenClockOut(s, tue, "16:30")!.suggestion);
    expect(s.work.at(-1)!.end).toBe(new Date(2026, 10, 23, 18, 1).toISOString());
    expect(s.activities.at(-1)!.end).toBe(new Date(2026, 10, 23, 18, 1).toISOString());
    expect(forgottenClockOut(s, tue)).toBeNull();
  });
  it("Beginn nach dem Arbeitsende: Beginn + 8 h, höchstens bis Mitternacht", async () => {
    const { forgottenClockOut, clockIn } = await import("./time");
    const s = seed();
    s.work = [];
    s.activities = [];
    clockIn(s, new Date(2026, 10, 23, 19, 0));
    expect(forgottenClockOut(s, new Date(2026, 10, 25, 9), "17:00")!.suggestion).toEqual(new Date(2026, 10, 23, 23, 59));
  });
});

describe("Überschneidung ist nur Warnung (#208)", () => {
  const at = (h: number, m = 0) => new Date(2020, 0, 7, h, m);
  it("Nachtragen und Verschieben über eine andere Tätigkeit gelingen, Ergebnis meldet die Überschneidung", async () => {
    const { addActivity, moveActivity, activityOverlaps, doubleCounted, trackedTime } = await import("./time");
    const s = seed();
    s.work = [];
    s.activities = [];
    // nur Tätigkeiten: vergangene Projekttermine der Beispieldaten zählen sonst mit (#289)
    s.events = [];
    expect(addActivity(s, "p-sonnenhain", undefined, at(8), at(10))).toEqual({ ok: true });
    const r = addActivity(s, "p-uferbogen", undefined, at(9), at(11));
    expect(r).toEqual({ ok: true, overlap: true });
    expect(s.activities).toHaveLength(2);
    const [a, b] = s.activities;
    // verschoben, dass nichts mehr überschneidet → ohne Warnung
    expect(moveActivity(s, b!.id, at(10), at(11))).toEqual({ ok: true });
    expect(moveActivity(s, b!.id, at(9, 30), at(10, 30))).toEqual({ ok: true, overlap: true });
    // Summen zählen jede Tätigkeit voll, die doppelt gezählte Zeit steht daneben
    expect(trackedTime(s, { projectId: "p-sonnenhain" }) + trackedTime(s, { projectId: "p-uferbogen" })).toBe(3 * 3600_000);
    expect(doubleCounted(s.activities)).toBe(30 * 60_000);
    const ov = activityOverlaps(s.activities);
    expect(ov.get(a!.id)).toBe(30 * 60_000);
    expect(ov.get(b!.id)).toBe(30 * 60_000);
    // andere Person: keine Überschneidung
    s.activities[1]!.userId = "u-andere";
    expect(activityOverlaps(s.activities).size).toBe(0);
    expect(doubleCounted(s.activities)).toBe(0);
  });

  it("drei gleichzeitige Blöcke: belegte Zeit einmal, Rest doppelt", async () => {
    const { doubleCounted, activityOverlaps } = await import("./time");
    const base = { userId: "u", workIntervalId: "", projectId: "p" };
    const list = [
      { ...base, id: "a", start: at(8).toISOString(), end: at(12).toISOString() },
      { ...base, id: "b", start: at(9).toISOString(), end: at(10).toISOString() },
      { ...base, id: "c", start: at(9, 30).toISOString(), end: at(11).toISOString() },
    ];
    // 4 + 1 + 1,5 = 6,5 h erfasst, 4 h belegt
    expect(doubleCounted(list)).toBe(2.5 * 3600_000);
    // a wird von b∪c zwischen 9 und 11 gedeckt
    expect(activityOverlaps(list).get("a")).toBe(2 * 3600_000);
  });

  it("Arbeitszeit über andere Arbeitszeit: erlaubt, gemeinsame Zeit zählt einmal", async () => {
    const { addActivity, moveWork, workTotal } = await import("./time");
    const { workDays } = await import("./insights");
    const s = seed();
    s.work = [];
    s.activities = [];
    addActivity(s, "p-sonnenhain", undefined, at(8), at(10));
    addActivity(s, "p-sonnenhain", undefined, at(13), at(15));
    const second = s.work.find((w) => w.start === at(13).toISOString())!;
    // Tätigkeit 13–15 bleibt drin, Beginn 9 Uhr überschneidet 8–10; herausfallen dürfen Tätigkeiten weiterhin nicht
    expect(moveWork(s, second.id, at(14), at(15)).ok).toBe(false);
    expect(moveWork(s, second.id, at(9), at(15))).toEqual({ ok: true, overlap: true });
    expect(workTotal(s, at(0), at(24), at(23))).toBe(7 * 3600_000);
    expect(workDays(s, s.me, at(0), at(24), at(23))[0]!.work).toBe(7 * 3600_000);
  });
});
