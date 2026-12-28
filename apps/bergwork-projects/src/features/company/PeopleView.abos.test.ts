// @vitest-environment happy-dom
// #392: Mitarbeiter-Ansicht mit engem Abo. Sie zeichnet nicht bei jedem Abgleich, zeigt aber jede Änderung, die sie angeht
// (testing/gelesen.ts prüft jeden gelesenen Bereich), und läuft mit der Uhr weiter.
import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "../../domain/types";
import { seed } from "../../domain/seed";
import { emptySeed } from "../../domain/seed-edge";
import { adoptLeaderState } from "../../store/store";
import { pruefeAbos } from "../../testing/gelesen";
import { LAUFEND, zeichnungen } from "../../testing/zeichnungen";
import PeopleView from "./PeopleView";

const ansicht = (item: string | null = null) => h(PeopleView, { scope: "company", projectId: null, item });
const stand = () => seed("standard", "de");
/** Echter Betrieb: Mitarbeiterliste der Einrichtung, einer noch nicht beigetreten */
const mitKonto = (): State => {
  const s = stand();
  for (const p of s.people) p.graph = { id: `aad-${p.id}` };
  s.graph = {
    pending: 0,
    lastSync: "2026-12-24T08:00:00.000Z",
    roster: { source: "colleagues", at: "2026-12-01T08:00:00.000Z", members: s.people.slice(0, 4).map((p) => ({ aad: `aad-${p.id}`, email: p.email, name: p.name })) } as NonNullable<State["graph"]>["roster"],
    joined: { ids: ["aad-u-alex"], at: "2026-12-01T08:00:00.000Z" },
  };
  // Mitarbeiterliste der Einrichtung gilt nur ohne gemeinsames Team; „noch nicht beigetreten“ sieht nur die Verwaltung
  delete s.setup!.teamId;
  s.people.find((p) => p.id === s.me)!.msRoles = ["global-admin", "team-owner"];
  return s;
};
const setze = (s: State) => act(() => (adoptLeaderState(s), adoptLeaderState(s)));

beforeEach(() => setze(stand()));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("jeder gelesene Bereich weckt sie: Liste, Suche, Einzelheiten, Hinzufügen, leer, echter Betrieb", async () => {
  const b = await pruefeAbos(ansicht, stand, [
    { name: "Liste" },
    { name: "Suche", tue: () => void fireEvent.change(screen.getByRole("textbox"), { target: { value: "jana" } }) },
    { name: "Einzelheiten", element: () => ansicht("u-jana") },
    { name: "eigene Einzelheiten", element: () => ansicht("u-alex") },
    { name: "Hinzufügen", tue: () => void fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" })) },
    { name: "leer", stand: emptySeed },
    { name: "echter Betrieb", stand: mitKonto },
    { name: "echter Betrieb, Einzelheiten", stand: mitKonto, element: () => ansicht("u-jana") },
  ]);
  expect(b.luecken).toEqual([]);
  expect(b.veraltet).toEqual([]);
  expect(b.gelesen).toEqual(expect.arrayContaining(["people", "projects", "tasks", "buckets", "events", "work", "activities", "graph.roster", "graph.joined"]));
}, 120_000);

it("Mitarbeiterliste der Einrichtung und Beitritte kommen aus dem Abgleich: sofort zu sehen", async () => {
  setze(mitKonto());
  const z = await zeichnungen(ansicht());
  const zeilen = () => z.container.querySelectorAll(".pe-row").length;
  expect(zeilen()).toBe(4);
  const offen = () => z.container.querySelectorAll(".pe-name .app-tag").length;
  const vorher = offen();
  expect(await z.extern((d) => void d.graph!.joined!.ids.push("aad-u-jana"))).toBe(1);
  expect(offen()).toBe(vorher - 1);
  expect(await z.extern((d) => void d.graph!.roster!.members.pop())).toBe(1);
  expect(zeilen()).toBe(3);
  expect(await z.extern(LAUFEND.abgleich)).toBe(0);
});

describe("Neuzeichnen je Änderung", () => {
  it("Abgleich, Datei, Mail, Chat: gar nicht (vorher je einmal)", async () => {
    const z = await zeichnungen(ansicht());
    for (const [was, fn] of Object.entries(LAUFEND)) expect(await z.extern(fn), was).toBe(0);
  });

  it("was sie zeigt, steht sofort da: Name, Aufgabe, Einstempeln, Abwesenheit, neuer Kollege", async () => {
    const z = await zeichnungen(ansicht());
    const zeile = (name: string) => [...z.container.querySelectorAll(".pe-row")].find((x) => x.textContent!.includes(name))!;
    const offen = () => Number(zeile("Jana").querySelector(".pe-open")!.textContent);
    const vorher = offen();
    expect(await z.selbst((d) => void d.tasks.push({ ...JSON.parse(JSON.stringify(d.tasks.find((t) => !t.completedAt && !t.deleted)!)), id: "t-392", assigneeIds: ["u-jana"] }))).toBe(1);
    expect(offen()).toBe(vorher + 1);
    expect(await z.selbst((d) => void (d.tasks.find((t) => t.id === "t-392")!.completedAt = new Date().toISOString()))).toBe(1);
    expect(offen()).toBe(vorher);
    await z.extern((d) => void (d.people.find((p) => p.id === "u-jana")!.name = "Jana Neuname"));
    expect(z.text()).toContain("Jana Neuname");
    await z.extern((d) => {
      d.activities = d.activities.filter((a) => a.userId !== "u-mira" || a.end);
      d.work = d.work.filter((w) => w.userId !== "u-mira" || w.end);
      d.work.push({ id: "w-392", userId: "u-mira", start: new Date().toISOString() } as State["work"][number]);
    });
    expect(zeile("Mira").textContent).toContain("Eingestempelt");
    await z.extern((d) => void d.people.push({ ...JSON.parse(JSON.stringify(d.people[1]!)), id: "u-392", name: "Neue Kollegin", email: "neu@kerbler-vermessung.example" }));
    expect(z.text()).toContain("Neue Kollegin");
  });
});

it("die Uhr läuft ohne Änderung am Zustand weiter: Abwesenheit beginnt und endet um Mitternacht, Wochenzeit wächst", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const abend = new Date(2026, 11, 22, 23, 58);
  vi.setSystemTime(abend);
  const s = stand();
  s.events = s.events.filter((e) => e.ownerId !== "u-jana");
  s.activities = s.activities.filter((a) => a.userId !== "u-jana" && (a.userId !== "u-alex" || a.end));
  s.work = s.work.filter((w) => w.userId !== "u-jana");
  s.events.push({ ...JSON.parse(JSON.stringify(s.events[0]!)), id: "e-392", ownerId: "u-jana", title: "Urlaub 392", allDay: true, start: new Date(2026, 11, 23).toISOString(), end: new Date(2026, 11, 24).toISOString() });
  s.activities.push({ id: "a-392", userId: "u-alex", projectId: s.projects[0]!.id, start: abend.toISOString() } as State["activities"][number]);
  setze(s);
  const r = render(ansicht("u-alex"));
  const jana = () => [...r.container.querySelectorAll(".pe-row")].find((x) => x.textContent!.includes("Jana"))!.textContent!;
  const vor = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  expect(jana()).not.toContain("Urlaub 392");
  const zeit = r.container.querySelector(".pe-bars")?.textContent;
  await vor(4 * 60_000);
  expect(jana()).toContain("Urlaub 392");
  expect(r.container.querySelector(".pe-bars")?.textContent).not.toBe(zeit);
  vi.setSystemTime(new Date(2026, 11, 24, 0, 1));
  await vor(60_000);
  expect(jana()).not.toContain("Urlaub 392");
});

it("Wächter: kein `useAppState()` in dieser Datei", () => {
  expect(fs.readFileSync(path.join(__dirname, "PeopleView.tsx"), "utf8")).not.toMatch(/useAppState/);
});
