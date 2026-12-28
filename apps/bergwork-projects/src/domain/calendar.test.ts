import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { addActivity, moveActivity, trackedTime } from "./time";
import { addEvent, deleteEvent, eventsBetween, layoutColumns, moveEvent, setActivityTarget, snap, timeSummary, updateEvent, workBreakdown, workGaps } from "./calendar";

const h = (d: Date, hh: number, mm = 0) => {
  const x = new Date(d);
  x.setHours(hh, mm, 0, 0);
  return x;
};

describe("Termine", () => {
  it("anlegen, verschieben, bearbeiten, löschen", () => {
    const s = seed();
    const day = new Date(2026, 10, 20);
    const id = addEvent(s, { title: "Ortstermin", start: h(day, 9).toISOString(), end: h(day, 10).toISOString(), projectId: "p-uferbogen" });
    const ev = s.events.find((e) => e.id === id)!;
    expect(ev.ownerId).toBe(s.me);
    expect(moveEvent(s, id, h(day, 11), h(day, 10)).ok).toBe(false);
    expect(moveEvent(s, id, h(day, 11), h(day, 12, 30)).ok).toBe(true);
    expect(new Date(ev.start).getHours()).toBe(11);
    updateEvent(s, id, { projectId: undefined, location: "Rathaus" });
    expect("projectId" in ev).toBe(false);
    expect(ev.location).toBe("Rathaus");
    deleteEvent(s, id);
    expect(s.events.some((e) => e.id === id)).toBe(false);
  });
});

describe("Zeitblöcke", () => {
  it("Projekt/Aufgabe umhängen ändert die Projektsummen", () => {
    const s = seed();
    const a = s.activities.find((x) => x.end && x.projectId === "p-waldterrassen" && x.userId === s.me)!;
    const before = trackedTime(s, { projectId: "p-uferbogen" });
    const task = s.tasks.find((t) => t.projectId === "p-sonnenhain")!;
    expect(setActivityTarget(s, a.id, "p-uferbogen", task.id).ok).toBe(false);
    expect(setActivityTarget(s, a.id, "p-uferbogen").ok).toBe(true);
    expect(trackedTime(s, { projectId: "p-uferbogen" })).toBeGreaterThan(before);
  });

  it("Summen: Tätigkeit ist Teil der Arbeitszeit, nie addiert", () => {
    const s = seed();
    const day = new Date(2020, 0, 7);
    expect(addActivity(s, "p-sonnenhain", undefined, h(day, 8), h(day, 10)).ok).toBe(true);
    const sum = timeSummary(s, h(day, 0), h(day, 24), [s.me], new Date(2020, 0, 8));
    expect(sum.work).toBe(2 * 3600_000);
    expect(sum.assigned).toBe(2 * 3600_000);
    expect(sum.unassigned).toBe(0);
    expect(sum.byProject[0]).toEqual({ projectId: "p-sonnenhain", ms: 2 * 3600_000 });
    // Arbeitszeit verlängern erzeugt unzugeordnete Zeit
    const act = s.activities.find((a) => a.start === h(day, 8).toISOString())!;
    expect(moveActivity(s, act.id, h(day, 8), h(day, 9)).ok).toBe(true);
    const w = workBreakdown(s, act.workIntervalId, new Date(2020, 0, 8))!;
    expect(w.unassigned).toBe(3600_000);
    expect(workGaps(s, act.workIntervalId, new Date(2020, 0, 8))).toEqual([{ start: h(day, 9), end: h(day, 10) }]);
  });
});

describe("Raster", () => {
  it("rundet auf Viertelstunden", () => {
    expect(snap(new Date(2026, 0, 1, 9, 8)).getMinutes()).toBe(15);
    expect(snap(new Date(2026, 0, 1, 9, 7)).getMinutes()).toBe(0);
  });

  it("legt Überschneidungen nebeneinander", () => {
    const placed = layoutColumns([
      { item: "a", start: 0, end: 10 },
      { item: "b", start: 5, end: 15 },
      { item: "c", start: 12, end: 20 },
      { item: "d", start: 30, end: 40 },
    ]);
    const by = Object.fromEntries(placed.map((p) => [p.item, p]));
    expect(by.a!.col).toBe(0);
    expect(by.b!.col).toBe(1);
    expect(by.c!.col).toBe(0);
    expect(by.a!.cols).toBe(2);
    expect(by.d!.cols).toBe(1);
  });
});

describe("Termine im Zeitraum über den Zeitindex", () => {
  it("liefert dieselben Termine in derselben Reihenfolge wie die Suche über alle", async () => {
    const { markStateCommitted } = await import("./indexes");
    const s = seed();
    // lange und ungültige Termine, Serien
    s.events.push({ id: "lang", ownerId: s.me, title: "Lang", start: "2026-01-01T08:00:00.000Z", end: "2026-12-31T08:00:00.000Z", attendeeIds: [] });
    s.events.push({ id: "kaputt", ownerId: s.me, title: "Kaputt", start: "nie", end: "nie", attendeeIds: [] });
    markStateCommitted(s);
    const plain = { ...s, events: [...s.events] };
    for (let d = -40; d < 80; d += 3)
      for (const days of [1, 7, 31]) {
        const from = new Date(2026, 10, 12 + d);
        const to = new Date(from.getTime() + days * 86_400_000);
        expect(eventsBetween(s, from, to).map((e) => e.id)).toEqual(eventsBetween(plain, from, to).map((e) => e.id));
      }
  });
});
