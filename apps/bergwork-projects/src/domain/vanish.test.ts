// Projektordner im Explorer gelöscht/verschoben (Rückmeldung 23.11.2026: Projekte löschen können; was gilt, wenn der
// Ordner im Explorer gelöscht wird) – lokal bzw. Netzlaufwerk eingelesen.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { applyLocalTree } from "./storage-pick";
import { instantiate } from "./templates";
import { addTask } from "./tasks";
import { looksUnreachable, vanishedProjects } from "./folder-projects";
import type { State, StorageLocation } from "./types";

const net = (path: string): StorageLocation => ({ kind: "network", site: "", library: "", url: "\\\\nas\\daten", path });
const BASE = net("Projekte");
const T0 = new Date("2026-11-23T09:00:00Z");
const later = (min: number) => new Date(T0.getTime() + min * 60_000);
const read = (s: State, now: Date, ...names: string[]) => applyLocalTree(s, BASE, names.map((name) => ({ id: name, name, modifiedAt: "2026-11-01T08:00:00Z" })), 0, now);

function setup() {
  const s = seed();
  s.projects = [];
  s.fileRoots = s.fileRoots.filter((r) => r.kind !== "project");
  s.setup = { ...s.setup!, projectsStorage: BASE };
  read(s, T0, "A", "B", "C", "D");
  // „Neues Projekt“ in der App (nicht folderOnly) – bis 0.1.20 blieb es still stehen, wenn sein Ordner fehlte
  const neu = instantiate(s, { templateId: null, name: "Neu", number: "", ownerId: s.me, storage: { ...BASE, path: "Projekte/Neu" }, now: T0 });
  read(s, T0, "A", "B", "C", "D", "Neu");
  return { s, neu, a: s.projects.find((p) => p.name === "A")!.id };
}

describe("Projektordner gelöscht", () => {
  it("in der App angelegtes Projekt: Ordner weg → archiviert, im Hinweis; Ordner zurück → wieder aktiv, kein zweites", () => {
    const { s, neu } = setup();
    read(s, later(30), "A", "B", "C", "D");
    const p = s.projects.find((x) => x.id === neu)!;
    expect(p.archived).toBe(true);
    expect(vanishedProjects(s).map((x) => x.id)).toEqual([neu]);
    read(s, later(40), "A", "B", "C", "D", "Neu");
    expect(s.projects.filter((x) => x.name === "Neu")).toHaveLength(1);
    expect(s.projects.find((x) => x.id === neu)!.archived).toBe(false);
    expect(vanishedProjects(s)).toEqual([]);
  });

  it("Ordner-Projekt mit Aufgabe: archiviert (Aufgabe bleibt), unberührtes verschwindet wie bisher", () => {
    const { s, a } = setup();
    addTask(s, { projectId: a, title: "Aufmaß" });
    read(s, later(30), "C", "D", "Neu");
    expect(s.projects.find((x) => x.id === a)!.archived).toBe(true);
    expect(s.tasks.some((t) => t.projectId === a)).toBe(true);
    expect(s.projects.some((x) => x.name === "B")).toBe(false);
  });

  it("gerade angelegt, Ordner noch unterwegs: nicht archiviert", () => {
    const { s, neu } = setup();
    read(s, later(2), "A", "B", "C", "D");
    expect(s.projects.find((x) => x.id === neu)!.archived).toBe(false);
  });

  it("auf einmal fehlen fast alle (Sync-Ordner leer, Laufwerk halb da): nichts archiviert", () => {
    const { s, a, neu } = setup();
    addTask(s, { projectId: a, title: "x" });
    read(s, later(30), "D");
    expect(s.projects.find((x) => x.id === a)!.archived).toBe(false);
    expect(s.projects.find((x) => x.id === neu)!.archived).toBe(false);
    expect(looksUnreachable(5, 2)).toBe(false);
    expect(looksUnreachable(5, 3)).toBe(true);
    expect(looksUnreachable(2, 2)).toBe(false);
  });

  it("„Als Projekt“ tiefer in der Ablage: fehlt nie in der Liste der Projektordner", () => {
    const { s } = setup();
    const deep = instantiate(s, { templateId: null, name: "Tief", number: "", ownerId: s.me, storage: { ...BASE, path: "Projekte/A/Unterordner" }, now: T0 });
    read(s, later(30), "A", "B", "C", "D", "Neu");
    expect(s.projects.find((x) => x.id === deep)!.archived).toBe(false);
  });
});
