// @vitest-environment happy-dom
// #392: Projektübersicht mit engem Abo und gemerkten Zeilen. Abgleich, Dateien und die Buchhaltung von Dateiabgleich und
// Automationen wecken sie nicht; Mail und Chat zeichnen nur die Zeile, in der sich etwas ändert; die Uhr läuft weiter.
import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PHONE_MEDIA } from "@bergwork/schliff/breakpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "../../domain/types";
import { seed } from "../../domain/seed";
import { emptySeed } from "../../domain/seed-edge";
import { trackedTime, trackedTimeByProject } from "../../domain/time";
import { setPinned } from "../../domain/pins";
import { adoptLeaderState, getState } from "../../store/store";
import { pruefeAbos } from "../../testing/gelesen";
import { geparstBeimStart } from "../../testing/start";
import { LAUFEND, zeichnungen } from "../../testing/zeichnungen";
import ProjectsView from "./ProjectsView";

/** Projekte, deren Zeile gezeichnet wurde: jede Zeile zeichnet ihr Projektsymbol */
const gezeichnet = vi.hoisted(() => [] as string[]);
vi.mock("../../ui/primitives", async (original) => {
  const echt = await original<typeof import("../../ui/primitives")>();
  return { ...echt, ProjectIcon: (props: Parameters<typeof echt.ProjectIcon>[0]) => (gezeichnet.push(props.project.id), echt.ProjectIcon(props)) };
});

const P = "p-sonnenhain";
const ansicht = () => h(ProjectsView, { scope: "company", projectId: null, item: null });
/** Beispielstand, in dem jede Einstellung gesetzt ist, die die Ansicht liest (sonst bliebe sie ungeprüft) */
const stand = (): State => {
  const s = seed("standard", "de");
  Object.assign(s.setup!, { behavior: { ...s.setup!.behavior }, deadlineVariable: "abgabe", mailboxAccess: {}, kindLabels: { waiting: "Wartet extern" } });
  return s;
};
/** echter Betrieb mit allem, was über der Tabelle stehen kann: verschwundenes und gelöschtes Projekt, Ordner ohne Projekt */
const mitHinweisen = (): State => {
  const s = stand();
  s.graph = { pending: 0, lastSync: "2026-12-24T08:00:00.000Z", account: { name: "Alex", email: "alex@kerbler-vermessung.example", tenantId: "t" } as never, docs: { setup: { id: "x" } } as never, deletions: { entries: [] } as never };
  const weg = s.projects[1]!;
  weg.archived = true;
  weg.vanishedAt = "2026-12-23T08:00:00.000Z";
  weg.manualDone = undefined;
  s.projects[2]!.manualDone = { on: true, at: "2026-01-01T08:00:00.000Z", by: s.me } as never;
  return s;
};
const setze = (s: State) => act(() => (adoptLeaderState(s), adoptLeaderState(s)));
/** Handy-Darstellung: happy-dom wertet die Liste in `PHONE_MEDIA` nicht aus */
const handy = () => void vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === PHONE_MEDIA, addEventListener: () => undefined, removeEventListener: () => undefined }));
const zeile = (c: ParentNode, id = P) => c.querySelector(`[data-project-row="${id}"]`)!;

const zeilenmenue = (id = P) => fireEvent.contextMenu(zeile(document, id));
const terminmenue = () => fireEvent.contextMenu(screen.getAllByRole("columnheader").find((x) => /^Termin|^Abgabe/.test(x.textContent!))!);
const zweiGewaehlt = () => [...document.querySelectorAll("[data-project-row]")].slice(0, 2).forEach((x) => fireEvent.click(x, { ctrlKey: true }));
const eintraege = () => [...document.querySelectorAll('[role^="menuitem"]')].map((x) => x.textContent!);

/** die gewählte Darstellung bleibt gemerkt: für die nächste Prüfung zurück zur Tabelle */
const zurTabelle = () => act(() => void fireEvent.click(screen.getAllByRole("radio")[0]!));

beforeEach(() => setze(stand()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("jeder gelesene Bereich weckt sie, Menüs lesen nichts Überholtes: Tabelle, Suche, Sortierung, Status, Auswahl, Karten, leer, Hinweise, Handy", async () => {
  const b = await pruefeAbos(ansicht, stand, [
    { name: "Tabelle", klick: () => void zeilenmenue() },
    { name: "Suche", tue: () => void fireEvent.change(screen.getByRole("textbox"), { target: { value: "Neubau" } }) },
    { name: "nach Zeit", tue: () => void fireEvent.click(screen.getByRole("button", { name: /^Zeit/ })), klick: () => void fireEvent.click(zeile(document).querySelectorAll(".pv-actions button")[1]!) },
    { name: "Auswahl", tue: zweiGewaehlt, klick: () => void fireEvent.contextMenu(document.querySelector("tr.is-selected")!) },
    { name: "Status", tue: () => void fireEvent.click(screen.getByRole("button", { name: /^Status/ })), klick: () => void terminmenue() },
    { name: "Hinweise", stand: mitHinweisen },
    { name: "leer", stand: emptySeed },
    { name: "Handy", element: () => (handy(), ansicht()), tue: () => expect(document.querySelector(".pv-mrow")).toBeTruthy(), klick: () => void fireEvent.contextMenu(document.querySelector(".pv-mrow")!) },
    { name: "Karten", element: () => (vi.unstubAllGlobals(), ansicht()), tue: () => void fireEvent.click(screen.getAllByRole("radio")[1]!), klick: () => void fireEvent.contextMenu(document.querySelector(".pv-board [data-clip-id], .pv-board button")!) },
  ]);
  render(ansicht());
  zurTabelle();
  expect(b.luecken).toEqual([]);
  expect(b.veraltet).toEqual([]);
  expect(b.gelesen).toEqual(expect.arrayContaining(["projects", "people", "tasks", "mails", "chat", "channels", "events", "activities", "setup.deadlineVariable", "graph.deletions", "folderCandidates"]));
  expect(b.gelesen.join()).toMatch(/personalSetup\./);
}, 120_000);

it("Menüs zeigen den heutigen Stand, auch wenn davor nur etwas kam, das die Ansicht nicht weckt", async () => {
  const z = await zeichnungen(ansicht());
  // weckt die Ansicht nicht („Neuzeichnen je Änderung“); ein offenes Menü selbst zeichnet mit jeder Änderung
  const still = async () => {
    await z.extern(LAUFEND.datei);
    await z.extern((d) => void (d.filesMissing = [...(d.filesMissing ?? []), "x"] as never));
  };
  await z.extern((d) => setPinned(d, P, false));
  await still();
  zeilenmenue();
  expect(eintraege()).toContain("Anheften");
  await z.extern((d) => setPinned(d, P, true));
  await still();
  zeilenmenue();
  expect(eintraege()).toContain("Lösen");
  await z.extern((d) => void (d.setup!.deadlineVariable = undefined));
  await still();
  terminmenue();
  expect(document.querySelector('[role^="menuitem"][aria-checked="true"]')!.textContent).toContain("Erste Datums-Eigenschaft");
  act(() => zweiGewaehlt());
  await still();
  fireEvent.contextMenu(document.querySelector("tr.is-selected")!);
  expect(eintraege()).toEqual(["Archivieren", "Nicht mehr als Projekt führen"]);
});

describe("Neuzeichnen je Änderung", () => {
  it("Abgleich, Dateien, Buchhaltung von Dateiabgleich und Automationen: gar nicht", async () => {
    setze({ ...stand(), graph: { pending: 0 } });
    const z = await zeichnungen(ansicht());
    expect.soft(await z.extern(LAUFEND.abgleich), "abgleich").toBe(0);
    expect.soft(await z.extern(LAUFEND.datei), "datei").toBe(0);
    expect.soft(await z.extern((d) => void (d.filesMissing = [...(d.filesMissing ?? []), "x"] as never)), "filesMissing").toBe(0);
    expect.soft(await z.selbst((d) => void (d.automationCursors = { x: { since: "2026-12-24" } } as never)), "automationCursors").toBe(0);
  });

  it("Mail und Chat ohne Bezug: keine Zeile neu; Chat im Projektkanal: genau eine", async () => {
    const z = await zeichnungen(ansicht());
    const neu = async (fn: (d: State) => void) => {
      gezeichnet.length = 0;
      await z.extern(fn);
      return [...gezeichnet];
    };
    expect(z.container.querySelectorAll("[data-project-row]").length).toBeGreaterThan(3);
    expect.soft(await neu(LAUFEND.mail)).toEqual([]);
    expect.soft(await neu((d) => void d.chat.push({ ...JSON.parse(JSON.stringify(d.chat[0]!)), id: "n-fremd", channelId: d.channels.find((c) => c.kind !== "channel")!.id, at: new Date().toISOString() }))).toEqual([]);
    const kanal = getState().channels.find((c) => c.projectId === P)!.id;
    await z.extern((d) => void (d.projects.find((p) => p.id === P)!.lastActivity = "2026-01-01T08:00:00.000Z"));
    expect.soft(await neu((d) => void d.chat.push({ ...JSON.parse(JSON.stringify(d.chat[0]!)), id: "n-392", channelId: kanal, at: new Date(Date.now() + 1).toISOString() }))).toEqual([P]);
  });

  it("was sie zeigt, steht sofort da: Name, Fortschritt, Offen, Termin, Zeit, Leitung, laufende Tätigkeit", async () => {
    const z = await zeichnungen(ansicht());
    const zelle = (n: number) => zeile(z.container).children[n]!.textContent!;
    await z.extern((d) => void (d.projects.find((p) => p.id === P)!.name = "Umbenannt 392"));
    expect(zelle(0)).toContain("Umbenannt 392");
    const [fortschritt, offen, zeit] = [zelle(3), Number(zelle(4).split(" ")[0]), zelle(8)];
    await z.selbst((d) => {
      const t = d.tasks.find((x) => x.projectId === P && !x.completedAt && !x.deleted)!;
      t.completedAt = new Date().toISOString();
      t.bucketId = d.buckets.find((b) => b.projectId === P && b.kind === "done")?.id ?? t.bucketId;
    });
    expect(zelle(3)).not.toBe(fortschritt);
    expect(Number(zelle(4).split(" ")[0])).toBe(offen - 1);
    await z.extern((d) => void d.activities.push({ id: "a-392", userId: d.me, projectId: P, start: "2026-01-02T08:00:00.000Z", end: "2026-01-02T20:00:00.000Z" } as State["activities"][number]));
    expect(zelle(8)).not.toBe(zeit);
    await z.extern((d) => void (d.people.find((p) => p.id === d.projects.find((x) => x.id === P)!.ownerId)!.name = "Vorname Neu"));
    expect(zelle(5)).toContain("Vorname");
    const laeuft = () => !!zeile(z.container).querySelector(".is-running");
    const vorher = laeuft();
    fireEvent.click(zeile(z.container).querySelector(".pv-actions button")!);
    await z.extern(() => undefined);
    expect(laeuft()).toBe(!vorher);
  });
});

it("Zeiten in einem Durchgang gleich `trackedTime` je Projekt, auch laufend und nach einer Änderung", () => {
  const now = new Date();
  for (const fn of [() => undefined, (s: State) => void s.activities.push({ id: "l", userId: "u-jana", projectId: P, start: new Date(now.getTime() - 3_600_000).toISOString() } as State["activities"][number]), (s: State) => void (s.activities[0]!.sharedFile = "x" as never)]) {
    const s = structuredClone(getState());
    fn(s);
    const time = trackedTimeByProject(s, now);
    for (const p of s.projects) expect(time(p.id)).toBe(trackedTime(s, { projectId: p.id }, now));
    expect(s.projects.some((p) => time(p.id) > 0)).toBe(true);
  }
});

it("beim Start parst sie die Mails nicht (Offen-Zahl aus dem Auszug)", () => {
  expect(geparstBeimStart(ansicht, stand())).toEqual(["activities", "events", "chat"]);
});

it("die Uhr läuft ohne Änderung am Zustand weiter: laufende Zeit, „gestern“ und überfällig nach Mitternacht", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const start = new Date("2026-12-22T22:55:00.000Z"); // 23:55 in Deutschland; „überfällig“ rechnet in Weltzeit
  vi.setSystemTime(start);
  const s = stand();
  const p = s.projects.find((x) => x.id === P)!;
  p.lastActivity = new Date(start.getTime() - 5 * 60_000).toISOString();
  const kanaele = new Set(s.channels.filter((c) => c.projectId === P || c.id === p.teamsChannelId).map((c) => c.id));
  s.chat = s.chat.filter((m) => !kanaele.has(m.channelId));
  for (const v of p.variables) if (v.type === "date") v.value = "2026-12-22";
  s.activities = s.activities.filter((a) => a.end);
  s.activities.push({ id: "a-392", userId: s.me, projectId: P, start: start.toISOString() } as State["activities"][number]);
  delete s.setup!.deadlineVariable;
  setze(s);
  const r = render(ansicht());
  const zelle = (n: number) => zeile(r.container).children[n]!;
  const [zuletzt, zeit] = [zelle(9).textContent, zelle(8).textContent];
  expect(zelle(7).className).not.toContain("pv-late");
  await act(async () => void (await vi.advanceTimersByTimeAsync(4 * 60_000)));
  expect(zelle(8).textContent).not.toBe(zeit);
  await act(async () => void (await vi.advanceTimersByTimeAsync(65 * 60_000)));
  expect(zelle(7).className).toContain("pv-late");
  expect(zelle(9).textContent).not.toBe(zuletzt);
  expect(zelle(9).textContent).toBe("Gestern");
});

it("Wächter: kein `useAppState()` und keine Ausnahmeliste in dieser Datei", () => {
  expect(fs.readFileSync(path.join(__dirname, "ProjectsView.tsx"), "utf8")).not.toMatch(/useAppState|useStateOhne/);
});
