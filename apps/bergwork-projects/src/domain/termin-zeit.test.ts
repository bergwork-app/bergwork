// #289: Projekttermine zählen als Zeit (ohne Doppelzählung mit der Uhr), laufende Uhr zählt live mit, Dauern in einer
// Schreibweise. Rückmeldung 30.11.2026: Termin 11:00–12:15 im Projekt → 1:15 h; Uhr 11:30–11:45 im selben Projekt → weiter 1:15 h.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { CalendarEvent, State } from "./types";
import { countsAsTime, meetingTime } from "./termin-zeit";
import { groupSegments, projectFigures, rangeFor, segments, totals, workDays, workSummary } from "./insights";
import { timeSummary } from "./calendar";
import { startActivity, trackedTime, workTotal } from "./time";
import { fmtDuration, fmtSignedDuration } from "./dates";
import { axisLabel, niceAxis } from "../features/insights/charts";

const MIN = 60_000;
const at = (h: number, m = 0, day = 30) => new Date(2026, 10, day, h, m);
const NOW = at(15, 0);
const ME = "u-alex";
const P = "p-sonnenhain";

function world(): State {
  const s = seed();
  s.me = ME;
  s.work = [];
  s.activities = [];
  s.events = [];
  if (s.setup) {
    delete s.setup.billing;
    delete s.setup.insights;
  }
  return s;
}

function meeting(s: State, patch: Partial<CalendarEvent> = {}): CalendarEvent {
  const e: CalendarEvent = { id: `e${s.events.length + 1}`, ownerId: ME, title: "Abstimmung", start: at(11).toISOString(), end: at(12, 15).toISOString(), attendeeIds: [ME], projectId: P, ...patch };
  s.events.push(e);
  return e;
}

function clock(s: State, from: Date, to?: Date, projectId = P) {
  const w = { id: `w${s.work.length + 1}`, userId: ME, start: from.toISOString(), end: to?.toISOString() };
  s.work.push(w);
  s.activities.push({ id: `a${s.activities.length + 1}`, userId: ME, workIntervalId: w.id, projectId, start: from.toISOString(), end: to?.toISOString() });
}

const week = rangeFor("week", NOW);
const projectTime = (s: State, now = NOW) => totals(s, segments(s, { ...week, projectIds: [P] }, { reach: "own", viewer: ME, now })).ms;

describe("Projekttermine als Zeit", () => {
  it("Termin 11:00–12:15 im Projekt → 1:15 h in Auswertung, Kalender-Summe und Statusleiste", () => {
    const s = world();
    meeting(s);
    expect(projectTime(s)).toBe(75 * MIN);
    expect(fmtDuration(projectTime(s))).toBe("1:15 h");
    expect(projectFigures(s, P, segments(s, { ...week, projectIds: [P] }, { reach: "own", viewer: ME, now: NOW })).ms).toBe(75 * MIN);
    const sum = timeSummary(s, week.from, week.to, [ME], NOW);
    expect(sum.assigned).toBe(75 * MIN);
    expect(sum.byProject).toEqual([{ projectId: P, ms: 75 * MIN }]);
    // nicht eingestempelt: zählt trotzdem als Arbeitszeit
    expect(sum.work).toBe(75 * MIN);
    expect(workTotal(s, at(0), at(24), NOW)).toBe(75 * MIN);
    expect(trackedTime(s, { projectId: P }, NOW)).toBe(75 * MIN);
  });

  it("Uhr 11:30–11:45 im selben Projekt → weiter 1:15 h (Überlappung einmal)", () => {
    const s = world();
    meeting(s);
    clock(s, at(11, 30), at(11, 45));
    expect(projectTime(s)).toBe(75 * MIN);
    const segs = segments(s, { ...week, projectIds: [P] }, { reach: "own", viewer: ME, now: NOW });
    expect(segs.filter((x) => x.a.source === "event").map((x) => x.ms)).toEqual([30 * MIN, 30 * MIN]);
    expect(timeSummary(s, week.from, week.to, [ME], NOW).assigned).toBe(75 * MIN);
    expect(timeSummary(s, week.from, week.to, [ME], NOW).work).toBe(75 * MIN);
    expect(workTotal(s, at(0), at(24), NOW)).toBe(75 * MIN);
  });

  it("Uhr in einem anderen Projekt während des Termins: die Uhr gilt, der Termin nur außerhalb", () => {
    const s = world();
    meeting(s);
    clock(s, at(11), at(12), "p-uferbogen");
    const all = segments(s, week, { reach: "own", viewer: ME, now: NOW });
    expect(totals(s, all).ms).toBe(75 * MIN);
    expect(Object.fromEntries(groupSegments(s, all, "project").map((g) => [g.key, g.ms]))).toEqual({ "p-uferbogen": 60 * MIN, [P]: 15 * MIN });
  });

  it("Überschneidende Termine zählen die gemeinsame Zeit einmal", () => {
    const s = world();
    meeting(s);
    meeting(s, { start: at(12).toISOString(), end: at(13).toISOString(), projectId: "p-uferbogen" });
    const ms = meetingTime(s, week.from, week.to, NOW, [ME]).reduce((n, a) => n + new Date(a.end!).getTime() - new Date(a.start).getTime(), 0);
    expect(ms).toBe(120 * MIN);
  });

  it("zählt nicht: abgelehnt, „Frei“, abwesend, ganztägig, privat, Entwurf, nur aus Projektdaten, ohne Projekt, Zukunft", () => {
    const s = world();
    const skip: Partial<CalendarEvent>[] = [
      { response: "declined" },
      { showAs: "free" },
      { showAs: "oof" },
      { allDay: true, start: at(0).toISOString(), end: at(0, 0, 31).toISOString() },
      { private: true },
      { draft: true },
      { linked: true },
      { projectId: undefined },
      { start: at(16).toISOString(), end: at(17).toISOString() },
    ];
    expect(skip.slice(0, -1).map((p) => countsAsTime({ ...meeting(world()), ...p }))).toEqual(skip.slice(0, -1).map(() => false));
    for (const p of skip) meeting(s, p);
    expect(projectTime(s)).toBe(0);
    // Termin eines Kollegen: nur mit Freigabe, nie in „Nur ich“
    meeting(s, { ownerId: "u-jana" });
    expect(projectTime(s)).toBe(0);
  });

  it("laufender Termin zählt bis jetzt, mit Vorbehalt zugesagt zählt", () => {
    const s = world();
    meeting(s, { response: "tentative" });
    expect(projectTime(s, at(11, 20))).toBe(20 * MIN);
  });

  it("Serientermin: jedes vergangene Vorkommen zählt", () => {
    const s = world();
    meeting(s, { start: at(9, 0, 23).toISOString(), end: at(9, 30, 23).toISOString(), recurrence: { freq: "daily", interval: 1 } as CalendarEvent["recurrence"] });
    const range = { from: at(0, 0, 23), to: at(0, 0, 31) };
    const ms = totals(s, segments(s, { ...range, projectIds: [P] }, { reach: "own", viewer: ME, now: NOW })).ms;
    expect(ms).toBe(8 * 30 * MIN);
  });

  it("Arbeitstage: Termin vor dem Einstempeln zählt zur Arbeitszeit, Beginn = Terminbeginn", () => {
    const s = world();
    meeting(s);
    clock(s, at(14), at(15));
    const day = workDays(s, ME, at(0), at(0, 0, 31), NOW).at(-1)!;
    expect(day.work).toBe(135 * MIN);
    expect(day.first?.getHours()).toBe(11);
    expect(day.last?.getHours()).toBe(15);
    expect(workSummary([day]).work).toBe(135 * MIN);
  });

  it("Gruppierung: Termin als eigene Zeile mit Kennzeichen, Herkunft Uhr/Termin", () => {
    const s = world();
    meeting(s);
    clock(s, at(13), at(13, 30));
    const segs = segments(s, { ...week, projectIds: [P] }, { reach: "own", viewer: ME, now: NOW });
    const byTask = groupSegments(s, segs, "task");
    expect(byTask.find((g) => g.event)).toMatchObject({ label: "Abstimmung", ms: 75 * MIN });
    expect(groupSegments(s, segs, "origin").map((g) => [g.key, g.ms])).toEqual([["event", 75 * MIN], ["timer", 30 * MIN]]);
  });
});

describe("Laufende Uhr zählt live", () => {
  it("gestartete Uhr: Auswertung zeigt die laufenden Minuten, auch je Aufgabe und im Verlauf", () => {
    const s = world();
    startActivity(s, P, undefined, at(14, 26), ME);
    const later = at(14, 28);
    const segs = segments(s, { ...week, projectIds: [P] }, { reach: "own", viewer: ME, now: later });
    expect(totals(s, segs).ms).toBe(2 * MIN);
    expect(fmtDuration(totals(s, segs).ms)).toBe("2 min");
    expect(groupSegments(s, segs, "task")[0]!.ms).toBe(2 * MIN);
    // einige Minuten später: gleicher Zustand, neue Uhrzeit → mehr
    const after = segments(s, { ...week, projectIds: [P] }, { reach: "own", viewer: ME, now: at(14, 45) });
    expect(totals(s, after).ms).toBe(19 * MIN);
  });

  it("laufende Uhr mitten im Termin: Termin bis zum Start, danach die Uhr", () => {
    const s = world();
    meeting(s);
    startActivity(s, P, undefined, at(11, 30), ME);
    expect(projectTime(s, at(11, 40))).toBe(40 * MIN);
  });
});

describe("Dauern in einer Schreibweise", () => {
  it("Minuten unter einer Stunde, danach h:mm, volle Stunden ohne :00, nie 0 bei erfasster Zeit", () => {
    expect(fmtDuration(0)).toBe("0 min");
    expect(fmtDuration(20_000)).toBe("< 1 min");
    expect(fmtDuration(2 * MIN)).toBe("2 min");
    expect(fmtDuration(45 * MIN)).toBe("45 min");
    expect(fmtDuration(90 * MIN)).toBe("1:30 h");
    expect(fmtDuration(40 * 60 * MIN)).toBe("40 h");
    expect(fmtSignedDuration(-45 * MIN)).toBe("−45 min");
    expect(fmtSignedDuration(10_000)).toBe("0 min");
  });

  it("Achse passt zur Größenordnung: Minuten statt 0–0,5 h", () => {
    expect(niceAxis(2 * MIN)).toEqual({ max: 2 * MIN, step: MIN });
    expect(niceAxis(12 * MIN)).toEqual({ max: 15 * MIN, step: 5 * MIN });
    expect(niceAxis(75 * MIN)).toEqual({ max: 90 * MIN, step: 30 * MIN });
    expect(niceAxis(7.5 * 60 * MIN)).toEqual({ max: 8 * 60 * MIN, step: 2 * 60 * MIN });
    expect([0, 15 * MIN, 2 * 60 * MIN].map(axisLabel)).toEqual(["0", "15 min", "2 h"]);
  });
});
