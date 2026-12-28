import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { State } from "./types";
import { addRate, addServiceType, markBilled, setBudget, setSegmentService } from "./billing";
import { canViewOthers, groupSegments, projectFigures, rangeFor, reachOf, segments, series, setInsightsPolicy, totals, unassignedOf, utilization, workDays, workSummary } from "./insights";
import { updatePersonalSetup } from "./onboarding";

const NOW = new Date(2026, 10, 11, 18, 0);

/** Eigene Mini-Welt: Alex arbeitet Mo 8–12 + 12:30–17:00, Jana Di; feste Tage statt relativer Beispielzeiten */
function world(): State {
  const s = seed();
  s.work = [];
  s.activities = [];
  s.events = s.events.filter((e) => !e.allDay);
  if (s.setup) {
    delete s.setup.billing;
    delete s.setup.insights;
  }
  const d = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).toISOString();
  s.work.push({ id: "w1", userId: "u-alex", start: d(9, 8), end: d(9, 12), closedBy: "pause" });
  s.work.push({ id: "w2", userId: "u-alex", start: d(9, 12, 30), end: d(9, 17), closedBy: "out" });
  s.activities.push({ id: "a1", userId: "u-alex", workIntervalId: "w1", projectId: "p-sonnenhain", start: d(9, 8), end: d(9, 11) });
  s.activities.push({ id: "a2", userId: "u-alex", workIntervalId: "w2", projectId: "p-uferbogen", start: d(9, 12, 30), end: d(9, 14) });
  s.activities.push({ id: "a3", userId: "u-alex", workIntervalId: "w2", projectId: "", title: "Telefonat", start: d(9, 15), end: d(9, 15, 30), source: "outlook" });
  s.work.push({ id: "w3", userId: "u-jana", start: d(10, 7), end: d(10, 16), closedBy: "out" });
  s.activities.push({ id: "a4", userId: "u-jana", workIntervalId: "w3", projectId: "p-sonnenhain", start: d(10, 7), end: d(10, 15) });
  return s;
}
const week = rangeFor("week", NOW);

describe("Wer sieht was", () => {
  it("Standard: nur eigene Zeiten – auch für Chef und Projektleitung", () => {
    const s = world();
    expect(reachOf(s, "u-tobias")).toBe("own");
    expect(reachOf(s, "u-alex", "p-sonnenhain")).toBe("own");
    const segs = segments(s, week, { reach: reachOf(s, "u-tobias"), viewer: "u-tobias", now: NOW });
    expect(segs).toEqual([]);
  });

  it("Freigabe „Projektsummen“: Berechtigte sehen Summen anderer, aber keine Personen", () => {
    const s = world();
    setInsightsPolicy(s, { others: "projects", viewers: "owners" }, "u-tobias", NOW);
    expect(s.setup!.insights).toMatchObject({ allowedBy: "u-tobias", allowedAt: NOW.toISOString() });
    expect(reachOf(s, "u-tobias")).toBe("projects");
    expect(reachOf(s, "u-jana")).toBe("own");
    // Projektleitung (Projektbesitz) sieht im eigenen Projekt mehr
    const lead = s.projects.find((p) => p.ownerId === "u-jana");
    if (lead) expect(canViewOthers(s, "u-jana", lead.id)).toBe(true);
    const segs = segments(s, week, { reach: "projects", viewer: "u-tobias", now: NOW });
    const byPerson = groupSegments(s, segs, "person");
    expect(byPerson.map((g) => g.label)).toEqual(["Andere"]);
    expect(totals(s, segs).ms).toBe((3 + 1.5 + 0.5 + 8) * 3_600_000);
  });

  it("Freigabe „je Person“ für ausgewählte; ausschalten entfernt den Nachweis", () => {
    const s = world();
    setInsightsPolicy(s, { others: "people", viewers: "selected", viewerIds: ["u-mira"] }, "u-tobias", NOW);
    expect(reachOf(s, "u-mira")).toBe("people");
    const segs = segments(s, week, { reach: "people", viewer: "u-mira", now: NOW });
    expect(groupSegments(s, segs, "person").map((g) => g.label).sort()).toEqual(["Alex Weber", "Jana Hoffmann"]);
    setInsightsPolicy(s, { others: "off" });
    expect(s.setup!.insights!.allowedAt).toBeUndefined();
    expect(reachOf(s, "u-mira")).toBe("own");
  });
});

describe("Gruppieren, Verlauf, Filter", () => {
  it("nach Projekt inkl. nicht zugeordnet; Verlauf je Tag; Filter Leistung/Status", () => {
    const s = world();
    const svc = addServiceType(s, { name: "Planung", billable: true });
    setSegmentService(s, ["a1"], svc);
    addRate(s, { kind: "sell", amount: 90, validFrom: "2020-01-01" });
    const segs = segments(s, week, { reach: "own", viewer: "u-alex", now: NOW });
    const g = groupSegments(s, segs, "project");
    expect(g.map((x) => [x.label, x.ms / 3_600_000])).toEqual([
      ["Sonnenhain", 3],
      ["Uferbogen", 1.5],
      ["Nicht zugeordnet", 0.5],
    ].map(([l, h]) => [expect.stringContaining(l as string), h]));
    expect(g[0]!.amount).toBe(270);
    expect(g.find((x) => x.key === "")!.amount).toBe(0);
    const bins = series(s, segs, week.from, week.to, "day", "project");
    expect(bins).toHaveLength(7);
    expect(bins[0]!.ms).toBe(5 * 3_600_000);
    expect(segments(s, { ...week, serviceIds: [svc] }, { reach: "own", viewer: "u-alex", now: NOW }).map((x) => x.a.id)).toEqual(["a1"]);
    expect(segments(s, { ...week, unassigned: true }, { reach: "own", viewer: "u-alex", now: NOW }).map((x) => x.a.id)).toEqual(["a3"]);
    markBilled(s, ["a1"], "RE-1");
    expect(segments(s, { ...week, status: "open" }, { reach: "own", viewer: "u-alex", now: NOW }).map((x) => x.a.id)).toEqual(["a2", "a3"]);
    expect(unassignedOf(s, "u-alex").map((a) => a.id)).toEqual(["a3"]);
  });
});

describe("Arbeitszeit", () => {
  it("Soll/Ist, Saldo, Pausen; Sollzeit aus der persönlichen Einrichtung; Zukunft zählt nicht", () => {
    const s = world();
    updatePersonalSetup(s, { weekHours: 38, workDays: [1, 2, 3, 4, 5] }, "u-alex");
    const days = workDays(s, "u-alex", week.from, week.to, NOW);
    const mon = days.find((x) => x.day === "2026-11-09")!;
    expect(mon.work).toBe(8.5 * 3_600_000);
    expect(mon.pause).toBe(30 * 60_000);
    expect(mon.shortBreak).toBe(false);
    const sum = workSummary(days);
    // Mo–Mi bis heute: 3 × 7,6 h Soll; Do/Fr in der Zukunft
    expect(sum.target).toBeCloseTo(3 * 7.6 * 3_600_000, -3);
    expect(sum.work).toBe(8.5 * 3_600_000);
    expect(sum.balance).toBeCloseTo(8.5 * 3_600_000 - 3 * 7.6 * 3_600_000, -3);
    // Jana: 9 h ohne Pause → Hinweis
    const jana = workDays(s, "u-jana", week.from, week.to, NOW).find((x) => x.day === "2026-11-10")!;
    expect(jana.shortBreak).toBe(true);
  });

  it("Urlaub (ganztägig, abwesend) senkt das Soll; Auslastung je Person", () => {
    const s = world();
    s.events.push({ id: "ev-u", ownerId: "u-alex", title: "Urlaub", start: new Date(2026, 10, 10).toISOString(), end: new Date(2026, 10, 11).toISOString(), allDay: true, attendeeIds: [], showAs: "oof" });
    const days = workDays(s, "u-alex", week.from, week.to, NOW);
    expect(days.find((d) => d.day === "2026-11-10")!.absent).toBe("Urlaub");
    expect(workSummary(days).target).toBe(2 * 8 * 3_600_000);
    const u = utilization(s, week.from, week.to, NOW).find((x) => x.person.id === "u-alex")!;
    expect(u.work).toBe(8.5 * 3_600_000);
    expect(u.assigned).toBe(4.5 * 3_600_000);
  });
});

describe("Projekt", () => {
  it("Budgetverbrauch und offene Beträge", () => {
    const s = world();
    setBudget(s, "p-sonnenhain", { hours: 20, amount: 2000 });
    addRate(s, { kind: "sell", amount: 100, validFrom: "2020-01-01" });
    addRate(s, { kind: "cost", amount: 45, validFrom: "2020-01-01" });
    const segs = segments(s, week, { reach: "people", viewer: "u-tobias", now: NOW });
    const f = projectFigures(s, "p-sonnenhain", segs);
    expect(f.ms).toBe(11 * 3_600_000);
    expect(f.used).toBeCloseTo(11 / 20);
    expect(f.amount).toBe(1100);
    expect(f.cost).toBe(495);
    markBilled(s, ["a1"], "RE-7");
    expect(projectFigures(s, "p-sonnenhain", segs).openAmount).toBe(800);
  });
});
