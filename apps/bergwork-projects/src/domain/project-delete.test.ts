// „Projekt löschen…“ (#135): Teile und sichere Voreinstellung, Teamdatei `.bergwork/geloescht.json` (zusammenführen,
// unbekannte Felder behalten, neuere Bauart), Hinweis für Kollegen, eigenes zweites Gerät; lokal umbenannte
// Projektordner verfolgen (Ordner-ID aus Rust).
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { applyLocalTree } from "./storage-pick";
import { addTask } from "./tasks";
import { detachProjects } from "./release-project";
import { deleteParts, mayDeleteChannels, deletionEntry, deletionHints, deletionOf, dismissDeletions, dropOwnDeleted, effectiveChoice, mergeDeletion, parseDeletions, type DeletePartKey } from "./project-delete";
import { vanishedProjects } from "./folder-projects";
import type { Project, State, StorageLocation } from "./types";

const T0 = new Date("2026-11-23T09:00:00Z");
const later = (min: number) => new Date(T0.getTime() + min * 60_000);

/** Projekt mit Ordner in Microsoft 365, Plan, Outlook-Ordner und Kanal */
function m365Project(): { s: State; p: Project } {
  const s = seed();
  const p = s.projects.find((x) => x.id === "p-uferbogen")!;
  p.graph = { id: "doc-1", extra: { folderId: "fold-1", driveId: "drv-1", planId: "plan-1" } };
  const box = s.mailboxes.find((m) => m.ownerId === s.me) ?? s.mailboxes[0]!;
  s.mailFolders.push({ id: "mf-p", mailboxId: box.id, parentId: null, name: p.name, kind: "project", projectId: p.id, graph: { id: "AAMk-mf" } });
  s.channels.push({ id: "ch-p", kind: "channel", name: p.name, projectId: p.id, memberIds: [], graph: { id: "19:x", webUrl: "https://teams.example/ch" } } as State["channels"][number]);
  s.graph = { pending: 0, docs: { setup: { id: "setup", extra: { anchor: "drv-1/main" } } } };
  return { s, p };
}

const keys = (list: { key: DeletePartKey; on: boolean; can: boolean }[], f: (x: { on: boolean; can: boolean }) => boolean) => list.filter(f).map((x) => x.key);

describe("Teile und Voreinstellung", () => {
  it("Microsoft 365: Ordner in den Papierkorb und Outlook-Ordner vorangekreuzt, Plan nie, Kanal nur genannt", () => {
    const { s, p } = m365Project();
    const parts = deleteParts(s, p, { bin: true });
    expect(keys(parts, (x) => x.on)).toEqual(["folder", "data", "outlook"]);
    expect(keys(parts, (x) => x.can)).toEqual(["folder", "plan", "outlook"]);
    expect(parts.find((x) => x.key === "plan")).toMatchObject({ restorable: false, needs: "folder" });
    expect(parts.find((x) => x.key === "channel")).toMatchObject({ can: false, link: "https://teams.example/ch" });
  });

  it("Beispieldaten ohne Microsoft 365: Ordner wählbar (simuliert), sonst nichts in Microsoft 365", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === "p-uferbogen")!;
    expect(s.graph).toBeUndefined();
    const parts = deleteParts(s, p, { bin: true });
    expect(parts.find((x) => x.key === "folder")).toMatchObject({ can: true, on: true });
    expect(parts.some((x) => x.key === "plan")).toBe(false);
  });

  it("Teams-Kanal: ohne Berechtigung nur genannt (Berechtigung anfragen); mit Berechtigung wählbar, nie vorangekreuzt, Rückfrage, nur mit Ordner", () => {
    const { s, p } = m365Project();
    expect(deleteParts(s, p, { bin: true }).find((x) => x.key === "channel")).toMatchObject({ can: false, on: false, noRight: true });
    expect(mayDeleteChannels(["Channel.ReadBasic.All", "channel.delete.all"])).toBe(true);
    expect(mayDeleteChannels(["Channel.Create"])).toBe(false);
    expect(mayDeleteChannels(undefined)).toBe(false);
    const parts = deleteParts(s, p, { bin: true }, { channelDelete: true });
    expect(parts.find((x) => x.key === "channel")).toMatchObject({ can: true, on: false, confirm: true, needs: "folder" });
    expect([...effectiveChoice(parts, new Set(["channel"] as DeletePartKey[]))]).toEqual([]);
    expect([...effectiveChoice(parts, new Set(["folder", "channel"] as DeletePartKey[]))].sort()).toEqual(["channel", "data", "folder"]);
    // Eintrag nennt den Kanal
    expect(deletionEntry(s, p, new Set(["folder", "data", "channel"] as DeletePartKey[]), "trash", T0).parts).toEqual(["channel", "data", "folder"]);
  });

  it("Aufgaben anderer werden genannt (nie still)", () => {
    const { s, p } = m365Project();
    addTask(s, { projectId: p.id, title: "Für Kollegen", assigneeIds: ["u-alex"] });
    const plan = deleteParts(s, p, { bin: true }).find((x) => x.key === "plan")!;
    expect(plan.count).toBeGreaterThan(0);
    expect(plan.others).toBeGreaterThan(0);
  });

  it("geteiltes Postfach: Outlook-Ordner nicht vorangekreuzt", () => {
    const { s, p } = m365Project();
    s.mailboxes.push({ id: "mb-shared", kind: "shared", name: "Büro", address: "buero@firma.example" });
    s.mailFolders.find((f) => f.id === "mf-p")!.mailboxId = "mb-shared";
    expect(deleteParts(s, p, { bin: true }).find((x) => x.key === "outlook")).toMatchObject({ on: false, can: true });
  });

  it("Netzlaufwerk ohne Papierkorb: Ordner nicht vorangekreuzt; ohne Ordner kein Plan, berg:work-Daten folgen dem Ordner", () => {
    const { s, p } = m365Project();
    delete p.graph;
    const root = s.fileRoots.find((r) => r.id === `root:${p.id}`)!;
    delete root.graph;
    root.storage = { kind: "network", site: "", library: "", url: "\\\\nas\\daten", path: "Projekte/Ufer" };
    const parts = deleteParts(s, p, { bin: false });
    expect(parts.find((x) => x.key === "folder")).toMatchObject({ can: true, on: false, restorable: false });
    const { s: s2, p: p2 } = m365Project();
    const all = deleteParts(s2, p2, { bin: true });
    expect([...effectiveChoice(all, new Set(["plan", "outlook"]))].sort()).toEqual(["outlook"]);
    expect([...effectiveChoice(all, new Set(["folder", "plan"]))].sort()).toEqual(["data", "folder", "plan"]);
    // ohne Berechtigung: Kanal und Notizbuch lassen sich nie wählen
    expect([...effectiveChoice(all, new Set(["folder", "channel", "notes"] as DeletePartKey[]))].sort()).toEqual(["data", "folder"]);
  });
});

describe("Teamdatei geloescht.json", () => {
  it("neue Datei hat format und minApp; unbekannte Felder und Einträge bleiben; je Projekt die neuere Löschung", () => {
    const { s, p } = m365Project();
    const entry = deletionEntry(s, p, new Set(["folder", "data"]), "trash", T0);
    const fresh = mergeDeletion(null, entry, T0);
    expect(fresh).toMatchObject({ format: 1, minApp: "0.1.22" });
    const foreign = { format: 1, minApp: "0.1.21", zukunft: { x: 1 }, projects: { "p-other": { ...entry, id: "p-other", at: later(-60).toISOString(), extra: "bleibt" }, [p.id]: { ...entry, at: later(10).toISOString(), neu: true } } };
    const merged = mergeDeletion(foreign, entry, later(1)) as { zukunft: unknown; projects: Record<string, Record<string, unknown>> };
    expect(merged.zukunft).toEqual({ x: 1 });
    expect(merged.projects["p-other"]!.extra).toBe("bleibt");
    // die Datei hat schon eine neuere Löschung desselben Projekts: bleibt
    expect(merged.projects[p.id]!.neu).toBe(true);
    // alte Einträge (> 120 Tage) fallen weg
    const old = mergeDeletion({ format: 1, projects: { alt: { ...entry, id: "alt", at: "2026-01-01T00:00:00Z" } } }, entry, T0) as { projects: Record<string, unknown> };
    expect(Object.keys(old.projects)).toEqual([p.id]);
  });

  it("neuere Bauart oder kaputte Datei gilt als unlesbar", () => {
    expect(parseDeletions({ format: 2, projects: {} })).toBeNull();
    expect(parseDeletions("kaputt")).toBeNull();
    expect(parseDeletions({ format: 1, projects: { a: { id: "a" } } })).toEqual({});
  });

  it("Eintrag nennt Teile (ohne Notizbuch), wer und Merkschlüssel des Ordners", () => {
    const { s, p } = m365Project();
    const e = deletionEntry(s, p, new Set(["folder", "data", "plan", "notes"] as DeletePartKey[]), "trash", T0);
    expect(e.parts).toEqual(["data", "folder", "plan"]);
    expect(e.by.id).toBe(s.me);
    expect(e.keys).toContain("id:drv-1/fold-1");
  });
});

describe("Kollegen sehen, wer gelöscht hat", () => {
  function colleagueDeleted() {
    const { s, p } = m365Project();
    const other = s.people.find((x) => x.id !== s.me)!;
    const e = { ...deletionEntry(s, p, new Set(["folder", "data"]), "trash", T0), by: { id: other.id, name: other.name } };
    s.graph!.deletions = { entries: { [p.id]: e } };
    return { s, p, other };
  }

  it("Ordner weg und Eintrag eines Kollegen: Hinweis mit Name statt „Ordner fehlt“; ausblenden nur hier", () => {
    const { s, p, other } = colleagueDeleted();
    // noch kein Ordner weg (Teamdatei schneller als der Ordner): kein Hinweis
    expect(deletionHints(s, later(5))).toEqual([]);
    p.archived = true;
    p.vanishedAt = later(5).toISOString();
    const hints = deletionHints(s, later(6));
    expect(hints.map((h) => [h.project.id, h.entry.by.name])).toEqual([[p.id, other.name]]);
    expect(deletionOf(s, p)).toBeTruthy();
    dismissDeletions(s, hints);
    expect(deletionHints(s, later(7))).toEqual([]);
    expect(vanishedProjects(s)).toEqual([]);
    // nach 30 Tagen nicht mehr
    s.deletionsSeen = [];
    expect(deletionHints(s, later(31 * 24 * 60))).toEqual([]);
  });

  it("Ordner aus dem Papierkorb zurück: kein Hinweis mehr", () => {
    const { s } = colleagueDeleted();
    expect(deletionHints(s, later(6))).toEqual([]);
  });

  it("eigenes zweites Gerät: verschwundenes Projekt wird gelöst statt archiviert; Kollegen-Löschung bleibt im Archiv", () => {
    const { s, p } = m365Project();
    s.graph!.deletions = { entries: { [p.id]: deletionEntry(s, p, new Set(["folder", "data"]), "trash", T0) } };
    p.archived = true;
    p.vanishedAt = later(5).toISOString();
    expect(dropOwnDeleted(s, detachProjects)).toBe(1);
    expect(s.projects.some((x) => x.id === p.id)).toBe(false);
    const c = colleagueDeleted();
    c.p.archived = true;
    c.p.vanishedAt = later(5).toISOString();
    expect(dropOwnDeleted(c.s, detachProjects)).toBe(0);
  });
});

describe("Lokal umbenannte Projektordner (Ordner-ID)", () => {
  const BASE: StorageLocation = { kind: "network", site: "", library: "", url: "\\\\nas\\daten", path: "Projekte" };
  const read = (s: State, now: Date, ...dirs: [string, string?][]) => applyLocalTree(s, BASE, dirs.map(([name, fileId]) => ({ id: name, name, modifiedAt: "2026-11-01T08:00:00Z", ...(fileId ? { fileId } : {}) })), 0, now);
  function setup() {
    const s = seed();
    s.projects = [];
    s.fileRoots = s.fileRoots.filter((r) => r.kind !== "project");
    s.setup = { ...s.setup!, projectsStorage: BASE };
    read(s, T0, ["A", "w1-a"], ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    const a = s.projects.find((p) => p.name === "A")!.id;
    addTask(s, { projectId: a, title: "Aufmaß" });
    return { s, a };
  }

  it("im Explorer umbenannt: gleiches Projekt (ID, Aufgabe), neuer Name und Ort, nicht archiviert, kein zweites", () => {
    const { s, a } = setup();
    read(s, later(30), ["A neu", "w1-a"], ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    const p = s.projects.find((x) => x.id === a)!;
    expect(p.name).toBe("A neu");
    expect(p.archived).toBe(false);
    expect(s.fileRoots.find((r) => r.id === `root:${a}`)!.storage!.path).toBe("Projekte/A neu");
    expect(s.projects.filter((x) => !x.archived)).toHaveLength(4);
    expect(s.tasks.find((t) => t.title === "Aufmaß")!.projectId).toBe(a);
    // nächstes Einlesen: bleibt so
    read(s, later(40), ["A neu", "w1-a"], ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    expect(s.projects.filter((x) => !x.archived)).toHaveLength(4);
    expect(vanishedProjects(s)).toEqual([]);
  });

  it("schon als fehlend archiviert und dann umbenannt gefunden: wieder aktiv", () => {
    const { s, a } = setup();
    read(s, later(30), ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    expect(s.projects.find((x) => x.id === a)!.archived).toBe(true);
    read(s, later(40), ["Umbenannt", "w1-a"], ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    const p = s.projects.find((x) => x.id === a)!;
    expect([p.archived, p.name, p.vanishedAt]).toEqual([false, "Umbenannt", undefined]);
  });

  it("neuer Ordner mit anderer ID bzw. ohne ID (ältere Fassung): neues Projekt, das alte wie bisher archiviert", () => {
    const { s, a } = setup();
    read(s, later(30), ["A neu", "w1-x"], ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    expect(s.projects.find((x) => x.id === a)!.archived).toBe(true);
    expect(s.projects.some((x) => x.name === "A neu" && x.id !== a)).toBe(true);
    const t = setup();
    read(t.s, later(30), ["A neu"], ["B"], ["C"], ["D"]);
    expect(t.s.projects.find((x) => x.id === t.a)!.archived).toBe(true);
  });

  it("alter Ordner noch da (Kopie mit gleicher ID gibt es nicht): kein Umzug", () => {
    const { s, a } = setup();
    read(s, later(30), ["A", "w1-a"], ["A Kopie", "w1-a"], ["B", "w1-b"], ["C", "w1-c"], ["D", "w1-d"]);
    expect(s.projects.find((x) => x.id === a)!.name).toBe("A");
    expect(s.projects.find((x) => x.name === "A Kopie")!.id).not.toBe(a);
  });
});
