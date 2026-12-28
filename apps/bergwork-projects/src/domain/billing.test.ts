import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { ActivityInterval, State } from "./types";
import {
  addBudgetPosition,
  addRate,
  addServiceType,
  budgetOf,
  budgetTotals,
  exportRows,
  isBillable,
  markBilled,
  markOpen,
  rateFor,
  removeServiceType,
  setBudget,
  setSegmentBillable,
  setSegmentService,
  toCsv,
  toJson,
} from "./billing";

const fresh = (): State => {
  const s = seed();
  if (s.setup) delete s.setup.billing;
  for (const a of s.activities) {
    delete a.serviceTypeId;
    delete a.billing;
    delete a.billable;
  }
  for (const p of s.projects) delete p.budget;
  for (const t of s.templates) delete t.budget;
  return s;
};
const seg = (s: State, patch: Partial<ActivityInterval> = {}): ActivityInterval => ({ ...s.activities.find((a) => a.end && a.userId === "u-alex")!, ...patch });

describe("Stundensätze", () => {
  it("spezifischster gültiger Satz gewinnt, bei Gleichstand der jüngere", () => {
    const s = fresh();
    const svc = addServiceType(s, { name: "Außendienst", billable: true });
    addRate(s, { kind: "sell", amount: 80, validFrom: "2020-01-01" });
    addRate(s, { kind: "sell", amount: 85, validFrom: "2024-01-01" });
    addRate(s, { kind: "sell", amount: 95, validFrom: "2020-01-01", role: "Projektleitung" });
    addRate(s, { kind: "sell", amount: 110, validFrom: "2020-01-01", serviceTypeId: svc });
    addRate(s, { kind: "sell", amount: 120, validFrom: "2020-01-01", personId: "u-alex" });
    addRate(s, { kind: "sell", amount: 70, validFrom: "2020-01-01", projectId: "p-sonnenhain" });
    addRate(s, { kind: "cost", amount: 48, validFrom: "2020-01-01" });
    addRate(s, { kind: "sell", amount: 999, validFrom: "2999-01-01" });
    expect(rateFor(s, seg(s, { userId: "u-jana", projectId: "p-uferbogen" }))?.amount).toBe(85);
    expect(rateFor(s, seg(s, { userId: "u-alex", projectId: "p-uferbogen" }))?.amount).toBe(120);
    expect(rateFor(s, seg(s, { userId: "u-jana", projectId: "p-uferbogen", serviceTypeId: svc }))?.amount).toBe(110);
    expect(rateFor(s, seg(s, { userId: "u-alex", projectId: "p-sonnenhain" }))?.amount).toBe(70);
    expect(rateFor(s, seg(s), "cost")?.amount).toBe(48);
  });

  it("ohne Einrichtung kein Satz und keine Beträge im Export", () => {
    const s = fresh();
    const rows = exportRows(s, s.activities.filter((a) => a.userId === "u-alex"));
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((r) => r.rate === null && r.amount === null)).toBe(true);
    expect(rows.some((r) => r.id === "act-today-2")).toBe(false);
  });
});

describe("Budget, abrechenbar, Abrechnungsstatus", () => {
  it("Budget: Vorlage als Vorgabe, beim Ändern übernommen; Positionen summieren", () => {
    const s = fresh();
    const p = s.projects.find((x) => x.templateId)!;
    s.templates.find((t) => t.id === p.templateId)!.budget = { hours: 40, positions: [{ id: "x", name: "Aufmaß", hours: 40 }] };
    expect(budgetOf(s, p.id).from).toBe("template");
    setBudget(s, p.id, { amount: 4200 });
    expect(budgetOf(s, p.id)).toMatchObject({ from: "project", budget: { hours: 40, amount: 4200 } });
    const other = s.projects.find((x) => x.id !== p.id)!;
    delete other.templateId;
    addBudgetPosition(s, other.id, { name: "Planung", hours: 12, amount: 1200 });
    addBudgetPosition(s, other.id, { name: "Außendienst", hours: 8, amount: 900 });
    expect(budgetTotals(budgetOf(s, other.id).budget)).toEqual({ hours: 20, amount: 2100 });
  });

  it("abrechenbar: Segment > internes Projekt > Leistung > Standard; nicht zugeordnet nie", () => {
    const s = fresh();
    const a = s.activities.find((x) => x.end && x.userId === "u-alex")!;
    expect(isBillable(s, a)).toBe(true);
    const intern = addServiceType(s, { name: "Intern", billable: false });
    setSegmentService(s, [a.id], intern);
    expect(isBillable(s, a)).toBe(false);
    setSegmentBillable(s, [a.id], true);
    expect(isBillable(s, a)).toBe(true);
    setSegmentBillable(s, [a.id], undefined);
    setSegmentService(s, [a.id], undefined);
    setBudget(s, a.projectId, { billable: false });
    expect(isBillable(s, a)).toBe(false);
    expect(isBillable(s, { ...a, projectId: "" })).toBe(false);
  });

  it("abgerechnet mit Rechnungsnummer, nur beendete; wieder offen", () => {
    const s = fresh();
    const done = s.activities.filter((a) => a.end && a.userId === "u-alex").slice(0, 2).map((a) => a.id);
    expect(markBilled(s, [...done, "act-today-2"], "RE-2026-118", "u-mira", new Date("2026-11-11T10:00:00Z"))).toBe(2);
    const a = s.activities.find((x) => x.id === done[0])!;
    expect(a.billing).toEqual({ status: "billed", invoice: "RE-2026-118", at: "2026-11-11T10:00:00.000Z", by: "u-mira" });
    expect(s.activities.find((x) => x.id === "act-today-2")!.billing).toBeUndefined();
    markOpen(s, [a.id]);
    expect(a.billing).toBeUndefined();
  });

  it("Leistung löschen: unbenutzt weg, benutzt nur archiviert", () => {
    const s = fresh();
    const a = addServiceType(s, { name: "A", billable: true });
    const b = addServiceType(s, { name: "B", billable: true });
    setSegmentService(s, [s.activities[0]!.id], b);
    expect(removeServiceType(s, a)).toBe("removed");
    expect(removeServiceType(s, b)).toBe("archived");
    expect(s.setup!.billing!.serviceTypes.map((x) => [x.name, !!x.archived])).toEqual([["B", true]]);
  });
});

describe("Export", () => {
  it("CSV deutsch (Semikolon, Dezimalkomma, BOM, Anführungszeichen) und JSON mit englischen Schlüsseln, Format/Version", () => {
    const s = fresh();
    const svc = addServiceType(s, { name: "Planung; Büro", code: "PL", billable: true });
    addRate(s, { kind: "sell", amount: 92.5, validFrom: "2020-01-01" });
    const a = s.activities.find((x) => x.end && x.userId === "u-alex")!;
    setSegmentService(s, [a.id], svc);
    const rows = exportRows(s, [a]);
    const hours = (new Date(a.end!).getTime() - new Date(a.start).getTime()) / 3_600_000;
    expect(rows[0]).toMatchObject({ service: "Planung; Büro", serviceCode: "PL", rate: 92.5, billable: true, status: "open", source: "timeclock" });
    expect(rows[0]!.amount).toBeCloseTo(Math.round(92.5 * Math.round(hours * 100) / 100 * 100) / 100, 2);
    const csv = toCsv(rows);
    expect(csv.startsWith("﻿Datum;Beginn;Ende;Stunden")).toBe(true);
    expect(csv).toContain('"Planung; Büro"');
    expect(csv).toContain("92,5");
    const json = JSON.parse(toJson(s, rows, { from: "2026-11-01" }));
    expect(json).toMatchObject({ format: "bergwork.time", version: 2, currency: "EUR", from: "2026-11-01" });
    expect(Object.keys(json.rows[0])).toContain("projectNumber");
    expect(json.rows[0].id).toBe(a.id);
  });
});
