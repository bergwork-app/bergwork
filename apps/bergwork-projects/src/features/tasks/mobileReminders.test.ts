import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { CalendarEvent, State, Task } from "../../domain/types";
import { MAX_PLANNED, plannedNotices, tappedTarget } from "./mobileReminders";
import { notifyId } from "../../platform/notify";

// Handy-Etappe 4: Die Android-App plant Erinnerungen vorab beim System, weil die Seite im Hintergrund nicht läuft
describe("Erinnerungen am Handy vorab planen", () => {
  const base = seed();
  const now = Date.parse("2026-11-20T09:00:00Z");
  const openBucket = base.buckets.find((b) => b.kind === "open")!;

  function state(notify: { events?: boolean; due?: boolean }, tasks: Partial<Task>[] = [], events: Partial<CalendarEvent>[] = []): State {
    const s = structuredClone(base);
    s.signedIn = true;
    s.personalSetup = { ...s.personalSetup, [s.me]: { ...s.personalSetup?.[s.me], notify } } as State["personalSetup"];
    const tmpl = s.tasks.find((t) => t.projectId === openBucket.projectId)!;
    s.tasks = tasks.map((p, i) => ({ ...tmpl, id: `t-${i}`, bucketId: openBucket.id, assigneeIds: [s.me], completedAt: undefined, deleted: undefined, reminder: undefined, due: undefined, graph: { id: `planner-${i}` }, ...p }) as Task);
    const ev = s.events[0]!;
    s.events = events.map((p, i) => ({ ...ev, id: `e-${i}`, ownerId: s.me, attendeeIds: [], recurrence: undefined, response: undefined, allDay: false, location: undefined, reminderMin: 15, ...p }) as CalendarEvent);
    return s;
  }

  it("Aufgaben-Erinnerung immer, mit derselben Kennung wie die Meldung in der App", () => {
    const s = state({}, [{ title: "Rechnung prüfen", reminder: "2026-11-21T07:00:00.000Z" }]);
    const out = plannedNotices(s, now);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: notifyId("bergwork-reminder-t-0"), at: Date.parse("2026-11-21T07:00:00Z"), body: "Rechnung prüfen" });
  });

  it("Termine nur mit „Erinnerung an Termine“, abgesagte und vergangene nicht", () => {
    const events = [
      { title: "Baubesprechung", start: "2026-11-20T13:00:00.000Z", end: "2026-11-20T14:00:00.000Z", location: "Büro" },
      { title: "Abgesagt", start: "2026-11-20T15:00:00.000Z", end: "2026-11-20T16:00:00.000Z", response: "declined" as const },
      { title: "Vorbei", start: "2026-11-20T09:05:00.000Z", end: "2026-11-20T10:00:00.000Z" },
      { title: "Ohne Erinnerung", start: "2026-11-20T17:00:00.000Z", end: "2026-11-20T18:00:00.000Z", reminderMin: undefined },
    ];
    expect(plannedNotices(state({}, [], events), now)).toEqual([]);
    const out = plannedNotices(state({ events: true }, [], events), now);
    expect(out.map((n) => n.body)).toEqual(["Baubesprechung · Büro"]);
    expect(out[0]!.at).toBe(Date.parse("2026-11-20T12:45:00Z"));
  });

  it("Serientermin: jedes Vorkommen im Horizont einzeln", () => {
    const s = state({ events: true }, [], [{ title: "Jour fixe", start: "2026-11-16T08:00:00.000Z", end: "2026-11-16T08:30:00.000Z", recurrence: { freq: "weekly", interval: 1 } as CalendarEvent["recurrence"] }]);
    const out = plannedNotices(s, now);
    expect(out).toHaveLength(2);
    expect(new Set(out.map((n) => n.id)).size).toBe(2);
  });

  it("fällige Aufgaben: eine Sammelmeldung je Tag um 8 Uhr, nur eingeschaltet", () => {
    const tasks = [{ title: "A", due: "2026-11-23" }, { title: "B", due: "2026-11-23" }, { title: "C", due: "2026-11-24" }, { title: "Erledigt", due: "2026-11-23", completedAt: "2026-11-19T10:00:00Z" }];
    expect(plannedNotices(state({}, tasks), now)).toEqual([]);
    const out = plannedNotices(state({ due: true }, tasks), now);
    expect(out).toHaveLength(2);
    expect(out[0]!.at).toBe(new Date(2026, 10, 23, 8).getTime());
    expect(out[0]!.body).toBe("A, B");
  });

  it("jede Meldung kennt ihr Ziel in der App (Antippen springt dorthin)", () => {
    const s = state({ events: true, due: true }, [{ title: "Rechnung prüfen", reminder: "2026-11-21T07:00:00.000Z", due: "2026-11-23" }], [{ title: "Baubesprechung", start: "2026-11-20T13:00:00.000Z", end: "2026-11-20T14:00:00.000Z", projectId: undefined }]);
    const out = plannedNotices(s, now);
    const pid = s.tasks[0]!.projectId;
    expect(out.map((n) => n.href)).toEqual(["#/personal/calendar?item=e-0", `#/project/${pid}/tasks?item=t-0`, "#/personal/tasks"]);
  });

  it("Ziel einer angetippten Erinnerung lässt sich aus dem Zustand nachrechnen (auch wenn sie schon vorbei ist)", () => {
    const s = state({}, [{ title: "Rechnung prüfen", reminder: "2026-11-21T07:00:00.000Z" }]);
    const later = Date.parse("2026-11-21T07:05:00Z");
    expect(tappedTarget(notifyId("bergwork-reminder-t-0"), s, later)).toBe(`#/project/${s.tasks[0]!.projectId}/tasks?item=t-0`);
    expect(tappedTarget(12345, s, later)).toBeNull();
  });

  it("abgemeldet: nichts; höchstens MAX_PLANNED, nach Zeit sortiert", () => {
    const many = Array.from({ length: MAX_PLANNED + 10 }, (_, i) => ({ title: `T${i}`, reminder: new Date(now + (i + 1) * 3600_000).toISOString() }));
    const s = state({}, many);
    const out = plannedNotices(s, now);
    expect(out).toHaveLength(MAX_PLANNED);
    expect(out.map((n) => n.at)).toEqual([...out.map((n) => n.at)].sort((a, b) => a - b));
    expect(plannedNotices({ ...s, signedIn: false }, now)).toEqual([]);
  });
});
