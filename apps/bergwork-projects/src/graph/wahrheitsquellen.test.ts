import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import { diffToOps, isCancel } from "./ops";
import type { GraphSnapshot } from "./pull";
import { localId } from "./util";
import type { State } from "../domain/types";
import { addTask, flowBucketId } from "../domain/tasks";
import { clockOut, pauseActivity, pauseWork, startActivity, stopActivity } from "../domain/time";
import { projectChannel, projectLastActivity, sendChat } from "../domain/chat";
import { createFolder, COMPANY_ROOT } from "../domain/files";
import { setIntakeFolder } from "../domain/intake";
import { personalToDoc, projectToDoc, setupToDoc, teamToDoc } from "./docs";
import { seed } from "../domain/seed";
import { harness, type Harness } from "./testing";

// Wahrheitsquellen (interne Notiz wahrheitsquellen): eigene Zeiten gehören in zeiten.json und den eigenen
// Zeitkalender, nicht in die gemeinsamen Projektdaten. Bis 0.1.20 setzte das Stempeln „Letzte Aktivität“ am Projekt –
// das schrieb projekt.json (für alle sichtbar, mit „geändert von“) und weckte ein unberührtes Ordner-Projekt (legte
// `.bergwork/projekt.json` im Kundenordner an).

const snap = (folders: { id: string; name: string }[]): GraphSnapshot =>
  ({
    at: "2026-11-23T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    projectsDrive: { driveId: "drv", folderId: "root-a", folders: folders.map((f) => ({ ...f, folder: {}, webUrl: `https://x/${f.id}`, lastModifiedDateTime: "2026-11-19T10:00:00Z" })), metas: {} },
  }) as unknown as GraphSnapshot;

const projectOps = (prev: State, next: State) =>
  diffToOps(prev, next)
    .filter((o) => !isCancel(o) && o.kind.startsWith("project."))
    .map((o) => (isCancel(o) ? o.cancel : o.key));

describe("Stempeluhr schreibt nichts in gemeinsame Projektdaten", () => {
  it("unberührtes Ordner-Projekt bleibt ohne projekt.json, auch über Pause, Wechsel und Ausstempeln", () => {
    const s = emptyState();
    applySnapshot(s, snap([{ id: "fid-a", name: "Brücke Süd" }, { id: "fid-b", name: "Altbau" }]));
    const [a, b] = [localId("pf", "fid-a"), localId("pf", "fid-b")];
    const prev = structuredClone(s);
    startActivity(s, a, undefined, new Date(2026, 10, 23, 8));
    pauseActivity(s, new Date(2026, 10, 23, 9));
    startActivity(s, b, undefined, new Date(2026, 10, 23, 10));
    stopActivity(s, new Date(2026, 10, 23, 11));
    clockOut(s, new Date(2026, 10, 23, 12));
    expect(s.activities.map((x) => x.projectId)).toEqual([a, b]);
    expect(projectOps(prev, s)).toEqual([]);
    expect(s.projects.every((p) => p.folderOnly)).toBe(true);
  });

  it("Projekt mit projekt.json: Stempeln ändert die Datei nicht, eine Aufgabe weiterhin schon", () => {
    const s = emptyState();
    applySnapshot(s, snap([{ id: "fid-a", name: "Brücke Süd" }]));
    const p = localId("pf", "fid-a");
    addTask(s, { projectId: p, title: "Aufmaß" }, new Date(2026, 10, 23, 7));
    // projekt.json geschrieben (wie nach `project.doc`): ab hier ein normales Bergwork-Projekt
    const proj = s.projects.find((x) => x.id === p)!;
    proj.graph = { ...proj.graph!, id: "doc-a", etag: "e1" };
    delete proj.folderOnly;
    const before = proj.lastActivity;
    const prev = structuredClone(s);
    startActivity(s, p, s.tasks[0]!.id, new Date(2026, 10, 23, 8));
    expect(s.projects.find((x) => x.id === p)!.lastActivity).toBe(before);
    expect(projectOps(prev, s)).toEqual([]);
    const next = structuredClone(s);
    addTask(s, { projectId: p, title: "Statik" }, new Date(2026, 10, 23, 9));
    expect(projectOps(next, s)).toContain(`project.doc:${p}`);
  });
});

// „Letzte Aktivität“ ist eine Ableitung in projekt.json. Legen zwei Personen kurz nacheinander (ohne Abgleich dazwischen)
// je eine Aufgabe im selben Projekt an, ändern beide dasselbe Feld. Bis 0.1.20 meldete das Zusammenführen einen
// Widerspruch „Gleichzeitig geändert: lastActivity“ am Projekt; jetzt gilt der spätere Zeitpunkt (graph/exec.ts
// `project.doc`, `latest`; interne Notiz wahrheitsquellen-plan Schritt 1).
describe("Letzte Aktivität beim gleichzeitigen Arbeiten", () => {
  const people = seed().people;
  const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
  const MARTIN = people.find((p) => p.id === "u-alex")!.email;
  const flushAll = async (h: Harness) => {
    for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
  };

  it("zwei legen je eine Aufgabe im selben Projekt an → kein Widerspruch", async () => {
    const P = "p-uferbogen";
    const florian = await harness({ user: FLORIAN });
    const martin = await harness({ mock: florian.mock, user: MARTIN });
    await florian.pull();
    await martin.pull();
    await martin.change((d) => void addTask(d, { projectId: P, title: "Von Martin" }, new Date(Date.now() - 1000)));
    await flushAll(martin);
    await florian.change((d) => void addTask(d, { projectId: P, title: "Von Florian" }));
    await flushAll(florian);
    expect(florian.store.getState().projects.find((x) => x.id === P)!.graph?.conflict).toBeUndefined();
  });
});

// Wächter (Wahrheitsquellen-Plan Schritt 10): gemeinsame Dateien tragen keinen Gerätezufall und keine Ableitung, die
// sich beim bloßen Arbeiten ändert. Fehlerklassen aus interne Notiz wahrheitsquellen.
describe("Wächter: gemeinsame Dateien", () => {
  /** Alles, was das Team bzw. das Konto teilt (projekt.json, projekt-team.json, einrichtung.json, einstellungen.json) */
  const shared = (s: State) => JSON.stringify({ projects: s.projects.map((p) => [projectToDoc(s, p), teamToDoc(s, p)]), setup: setupToDoc(s), personal: personalToDoc(s) });

  it("Ablauf eines leeren Projekts: zwei Geräte legen dieselben Buckets an (gleiche IDs, gleiche Status in projekt.json)", () => {
    const devices = [emptyState(), emptyState()];
    for (const [i, s] of devices.entries()) {
      applySnapshot(s, snap([{ id: "fid-a", name: "Brücke Süd" }]));
      addTask(s, { projectId: localId("pf", "fid-a"), title: `Aufgabe von Gerät ${i + 1}` });
    }
    const [a, b] = devices.map((s) => s.buckets.map((x) => x.id));
    expect(a!.length).toBeGreaterThan(1);
    expect(b).toEqual(a);
    expect(a![0]).toBe(flowBucketId(localId("pf", "fid-a"), 0));
    const statuses = devices.map((s) => JSON.stringify(projectToDoc(s, s.projects[0]!).statuses));
    expect(statuses[1]).toBe(statuses[0]);
  });

  it("Ablauf neu angelegt, nachdem alle Buckets gelöscht wurden (in einem Abgleich): Bucket wird wieder angelegt", () => {
    const s = emptyState();
    applySnapshot(s, snap([{ id: "fid-a", name: "Brücke Süd" }]));
    const p = localId("pf", "fid-a");
    addTask(s, { projectId: p, title: "Aufmaß" });
    for (const [i, b] of s.buckets.entries()) b.graph = { id: `planner-${i}` };
    const prev = structuredClone(s);
    s.tasks = [];
    s.buckets = [];
    addTask(s, { projectId: p, title: "Statik" });
    const keys = diffToOps(prev, s).filter((o) => !isCancel(o) && o.kind === "bucket.create").map((o) => (isCancel(o) ? "" : o.ref));
    expect(keys.sort()).toEqual(s.buckets.map((b) => b.id).sort());
  });

  it("Arbeiten ändert keine gemeinsame Datei: Stempeln, Chatbeitrag im Projektkanal, Pause, Ausstempeln", () => {
    const s = seed();
    const p = s.projects.find((x) => projectChannel(s, x.id))!;
    const before = shared(s);
    const shownBefore = projectLastActivity(s, p);
    startActivity(s, p.id, undefined, new Date(2030, 0, 1, 8));
    sendChat(s, projectChannel(s, p.id)!.id, "Bin vor Ort", { now: new Date(2030, 0, 1, 9) });
    pauseWork(s, new Date(2030, 0, 1, 10));
    clockOut(s, new Date(2030, 0, 1, 11));
    expect(shared(s)).toBe(before);
    // angezeigt wird der Chatbeitrag trotzdem – beim Lesen gerechnet, nicht gespeichert
    expect(projectLastActivity(s, p)).toBe(new Date(2030, 0, 1, 9).toISOString());
    expect(projectLastActivity(s, p) > shownBefore).toBe(true);
  });

  it("keine Datei-Knoten-ID dieses Geräts in gemeinsamen Dateien (Ordner ohne Microsoft-365-ID)", () => {
    const s = seed();
    // die Beispieldaten markieren „Scan-Eingang“ als Einzusortieren – bekannte Lücke, eigener Fall unten (it.fails)
    delete s.setup!.intakeFolders;
    const deviceOnly = (x: State) => new Set(x.files.filter((f) => !f.graph).map((f) => f.id));
    const leaked = (x: State) => [...deviceOnly(x)].filter((id) => shared(x).includes(`"${id}"`));
    expect(leaked(s)).toEqual([]);
  });

  // Offen für 0.1.21 (Plan Schritt 3): „Einzusortieren“ speichert die Knoten-ID des Ordners. Schlägt an, sobald der
  // Verweis über den Pfad geht – dann in `it` umwandeln.
  it.fails("„Einzusortieren“ an einem lokalen Ordner landet ohne Geräte-ID in einrichtung.json", () => {
    const s = seed();
    const folder = createFolder(s, COMPANY_ROOT, null, "Scan-Eingang Wächter");
    setIntakeFolder(s, folder.id, true);
    expect(s.setup?.intakeFolders ?? []).toContain(folder.id);
    expect(JSON.stringify(setupToDoc(s))).not.toContain(folder.id);
  });
});
