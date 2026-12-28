// @vitest-environment happy-dom
// #392: Gemerkte Berechnungen der Auswertung kannten nicht alles, woraus sie rechnen. Bis zur nächsten Minute (Uhr) stand
// nach einer Änderung Altes da. Je Fall: nach der Änderung dasselbe Bild wie frisch geöffnet.
import { createElement as h } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { State } from "../../domain/types";
import { seed } from "../../domain/seed";
import { adoptLeaderState, applyExternal } from "../../store/store";
import InsightsView from "./InsightsView";

const P = "p-sonnenhain";
const T = "tpl-verm";
const um = (tag: number, zeit: string) => new Date(`2026-12-${tag}T${zeit}:00`).toISOString();
const stand = (): State => {
  const s = seed("standard", "de");
  const aufgabe = s.tasks.find((t) => t.projectId === P && !t.deleted)!;
  s.activities = [
    { id: "a-jana", userId: "u-jana", workIntervalId: "w-jana", projectId: P, start: um(14, "08:00"), end: um(14, "12:00") },
    { id: "a-ich", userId: s.me, workIntervalId: "w-ich", projectId: P, taskId: aufgabe.id, start: um(15, "08:00"), end: um(15, "10:00") },
  ] as State["activities"];
  s.work = [
    { id: "w-jana", userId: "u-jana", start: um(14, "08:00"), end: um(14, "12:00") },
    { id: "w-ich", userId: s.me, start: um(15, "08:00"), end: um(15, "12:00") },
  ] as State["work"];
  s.events = [{ id: "e-1", ownerId: s.me, projectId: P, title: "Besprechung", start: um(15, "14:00"), end: um(15, "17:00"), allDay: false } as unknown as State["events"][number]];
  s.people.find((p) => p.id === s.me)!.msRoles = ["team-owner"];
  s.setup!.billing!.defaultBillable = true;
  delete s.setup!.holidays;
  delete s.company.address;
  delete s.projects.find((p) => p.id === P)!.budget;
  delete s.templates.find((t) => t.id === T)!.budget;
  s.personalSetup = {};
  s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!.workingHours = { days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" } as never;
  return s;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-30T12:00:00"));
  const s = stand();
  act(() => (adoptLeaderState(s), adoptLeaderState(s)));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const waehle = (menue: string, ...eintraege: string[]) => {
  fireEvent.click(screen.getByRole("button", { name: menue }));
  for (const x of eintraege) fireEvent.click([...document.querySelectorAll('[role^="menuitem"]')].reverse().find((e) => e.textContent!.startsWith(x))!);
};
const abschnitt = (kopf: RegExp) => () => [...document.querySelectorAll(".ins-section")].find((x) => kopf.test(x.querySelector("h3")!.textContent!))!.innerHTML;
const verteilung = abschnitt(/^Nach /);
const auslastung = abschnitt(/^Auslastung/);
const zahlen = () => document.querySelector(".ins-stats")!.innerHTML;
const firma = { scope: "company", projectId: null, item: null } as const;
const ich = { scope: "personal", projectId: null, item: null } as const;
const projekt = { scope: "company", projectId: P, item: null } as const;
const nichtAbrechenbar = (d: State) => void (d.templates.find((t) => t.id === T)!.budget = { billable: false });
const zeitenBis13 = (d: State) => void (d.mailboxes.find((m) => m.kind === "personal" && m.ownerId === d.me)!.workingHours = { days: [1, 2, 3, 4, 5], start: "08:00", end: "13:00" } as never);

it.each<[string, typeof firma | typeof ich | typeof projekt, () => void, () => string, (d: State) => void]>([
  ["Segmente: Vorlage (Filter „Abrechenbar“)", firma, () => waehle("Filter", "Abrechenbar", "Abrechenbar"), zahlen, nichtAbrechenbar],
  ["Gruppen: Person umbenannt", firma, () => waehle("Gruppieren", "Person"), verteilung, (d) => void (d.people.find((p) => p.id === "u-jana")!.name = "Jana Neuname")],
  ["Gruppen: Vorlage nicht abrechenbar", firma, () => waehle("Gruppieren", "Abrechenbar"), verteilung, nichtAbrechenbar],
  ["Gruppen: Status umbenannt", projekt, () => waehle("Gruppieren", "Bucket"), verteilung, (d) => d.buckets.filter((b) => b.projectId === P).forEach((b) => void (b.name = `${b.name} neu`))],
  ["Arbeitstage: Tätigkeit statt Termin", ich, () => undefined, zahlen, (d) => void d.activities.push({ id: "a-neu", userId: d.me, workIntervalId: "", projectId: P, start: um(15, "14:00"), end: um(15, "17:00") } as State["activities"][number])],
  ["Arbeitstage: Arbeitszeiten aus Outlook", ich, () => undefined, zahlen, zeitenBis13],
  ["Auslastung: Einrichtung (nichts abrechenbar)", firma, () => undefined, auslastung, (d) => void (d.setup!.billing!.defaultBillable = false)],
  ["Auslastung: Person umbenannt", firma, () => undefined, auslastung, (d) => void (d.people.find((p) => p.id === "u-jana")!.name = "Jana Neuname")],
  ["Auslastung: Projekt nicht abrechenbar", firma, () => undefined, auslastung, (d) => void (d.projects.find((p) => p.id === P)!.budget = { billable: false })],
  ["Auslastung: Vorlage nicht abrechenbar", firma, () => undefined, auslastung, nichtAbrechenbar],
  ["Auslastung: Feiertage aus der Firmenadresse", firma, () => undefined, auslastung, (d) => void (d.company.address = { state: "BY", country: "DE" } as never)],
  ["Auslastung: Arbeitszeiten aus Outlook", firma, () => undefined, auslastung, zeitenBis13],
])("%s", async (_, props, bediene, bild, aendere) => {
  const oeffne = () => {
    cleanup();
    render(h(InsightsView, props));
    bediene();
    return bild();
  };
  const vorher = oeffne();
  await act(async () => {
    applyExternal(aendere);
    await new Promise((r) => setTimeout(r, 60));
  });
  const danach = bild();
  const frisch = oeffne();
  expect(frisch).not.toBe(vorher);
  expect(danach).toBe(frisch);
});
