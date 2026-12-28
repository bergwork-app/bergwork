// @vitest-environment happy-dom
// #392: Auswertung mit engem Abo. Abgleich, Dateien, Mail, Chat und die Buchhaltung von Dateiabgleich und Automationen
// wecken sie nicht; jede Änderung, aus der sie rechnet, steht sofort da (testing/gelesen.ts); die Uhr läuft weiter.
import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { State } from "../../domain/types";
import { seed } from "../../domain/seed";
import { emptySeed } from "../../domain/seed-edge";
import { adoptLeaderState } from "../../store/store";
import { pruefeAbos, type Schritt } from "../../testing/gelesen";
import { LAUFEND, zeichnungen } from "../../testing/zeichnungen";
import InsightsView from "./InsightsView";

const P = "p-sonnenhain";
const firma = () => h(InsightsView, { scope: "company", projectId: null, item: null });
const ich = () => h(InsightsView, { scope: "personal", projectId: null, item: null });
const projekt = () => h(InsightsView, { scope: "company", projectId: P, item: null });
/** kurzer Beispielstand (jeder gelesene Bereich zeichnet einmal alles neu), Zeiten fest vor `heute` */
const heute = new Date("2026-12-16T12:00:00");
const um = (tag: number, zeit: string) => new Date(`2026-12-${tag}T${zeit}:00`).toISOString();
const stand = (): State => {
  const s = seed("standard", "de");
  const aufgabe = s.tasks.find((t) => t.projectId === P && !t.deleted)!;
  s.activities = [
    { id: "a-jana", userId: "u-jana", workIntervalId: "w-jana", projectId: P, start: um(14, "08:00"), end: um(14, "12:00") },
    { id: "a-ich", userId: s.me, workIntervalId: "w-ich", projectId: P, taskId: aufgabe.id, start: um(15, "08:00"), end: um(15, "10:00") },
    { id: "a-offen", userId: s.me, workIntervalId: "w-ich", projectId: "", title: "Telefonat", start: um(15, "10:00"), end: um(15, "11:00") },
  ] as State["activities"];
  s.work = [
    { id: "w-jana", userId: "u-jana", start: um(14, "08:00"), end: um(14, "12:00") },
    { id: "w-ich", userId: s.me, start: um(15, "08:00"), end: um(15, "12:00") },
  ] as State["work"];
  s.events = [{ id: "e-1", ownerId: s.me, projectId: P, title: "Besprechung", start: um(15, "14:00"), end: um(15, "17:00"), allDay: false } as unknown as State["events"][number]];
  s.timeNotices = [{ id: "n-1", kind: "deleted", text: "Segment gelöscht", at: um(15, "18:00") }] as State["timeNotices"];
  s.people.find((p) => p.id === s.me)!.msRoles = ["team-owner"];
  return s;
};
const setze = (s: State) => act(() => (adoptLeaderState(s), adoptLeaderState(s)));
const knopf = (name: string) => screen.getAllByRole("button", { name })[0]!;
const klicke = (name: string) => (): void => void fireEvent.click(knopf(name));
const segmentliste = () => void fireEvent.click(document.querySelector(".ins-projects tbody tr")!);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(heute);
  setze(stand());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each<[string, Schritt[]]>([
  ["Unternehmen", [{ name: "Unternehmen", element: firma, klick: klicke("Filter") }, { name: "leer", element: firma, stand: emptySeed }]],
  ["Segmentliste", [{ name: "Segmentliste", element: firma, tue: segmentliste, klick: () => void fireEvent.contextMenu(document.querySelector(".ins-seg-row")!) }]],
  ["Ich", [{ name: "Ich", element: ich, klick: klicke("Zuordnen") }]],
  ["Projekt", [{ name: "Projekt", element: projekt, klick: klicke("Filter") }]],
])("jeder gelesene Bereich weckt sie, Menüs lesen nichts Überholtes: %s", async (_, schritte) => {
  const b = await pruefeAbos(firma, stand, schritte);
  expect(b.luecken).toEqual([]);
  expect(b.veraltet).toEqual([]);
  expect(b.gelesen).toEqual(expect.arrayContaining(["activities", "events", "people", "projects", "templates", "setup.billing"]));
}, 60_000);

it.each([["Unternehmen", firma], ["Ich", ich], ["Projekt", projekt]])("Neuzeichnen je Änderung (%s): Abgleich, Datei, Mail, Chat und Buchhaltung gar nicht", async (_, ansicht) => {
  const z = await zeichnungen(ansicht());
  for (const [was, fn] of Object.entries(LAUFEND)) expect.soft(await z.extern(fn), was).toBe(0);
  expect.soft(await z.extern((d) => void (d.filesMissing = [...(d.filesMissing ?? []), "x"] as never)), "filesMissing").toBe(0);
  expect.soft(await z.selbst((d) => void (d.automationCursors = { x: { since: "2026-12-16" } } as never)), "automationCursors").toBe(0);
  // Gegenprobe: neue Zeit steht sofort da
  const vorher = z.text();
  expect(await z.extern((d) => void d.activities.push({ id: "a-neu", userId: d.me, workIntervalId: "", projectId: P, start: um(16, "07:00"), end: um(16, "11:00") } as State["activities"][number]))).toBeGreaterThan(0);
  expect(z.text()).not.toBe(vorher);
});

it("die Uhr läuft ohne Änderung am Zustand weiter: laufende Zeit wächst, um Mitternacht kommt der neue Arbeitstag dazu", () => {
  vi.setSystemTime(new Date("2026-12-16T23:58:00"));
  const s = stand();
  s.activities.push({ id: "a-lauf", userId: s.me, workIntervalId: "w-lauf", projectId: P, start: um(16, "20:00") } as State["activities"][number]);
  s.work.push({ id: "w-lauf", userId: s.me, start: um(16, "20:00") } as State["work"][number]);
  setze(s);
  const r = render(ich());
  const werte = () => [...r.container.querySelectorAll(".ins-stat")].map((x) => x.textContent!);
  const start = werte();
  act(() => void vi.advanceTimersByTime(60_000));
  const spaeter = werte();
  expect(spaeter[0]).not.toBe(start[0]);
  act(() => void vi.advanceTimersByTime(3 * 60_000));
  expect(werte()[1]).not.toBe(spaeter[1]);
});

it("Wächter: kein `useAppState()` in dieser Datei", () => {
  expect(fs.readFileSync(path.join(__dirname, "InsightsView.tsx"), "utf8")).not.toMatch(/useAppState|useStateOhne/);
});
