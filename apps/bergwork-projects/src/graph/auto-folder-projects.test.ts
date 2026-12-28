import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import { diffToOps, isCancel } from "./ops";
import type { GraphSnapshot } from "./pull";
import { localId } from "./util";
import type { State, StorageLocation } from "../domain/types";
import { applyLocalCandidates, localPathOfStorage } from "../domain/storage-pick";
import { addTask } from "../domain/tasks";
import { personalGroup } from "../domain/selectors";
import { starte, tempoIt } from "../testing/tempo";

// Rückmeldung 20.11.2026: jeden Ordner automatisch übernehmen – jeder Unterordner der Hauptablage ist ein Projekt,
// Bezeichnung = Ordnername 1:1, keine Nummer; in Microsoft 365 wird erst geschrieben, wenn im Projekt etwas passiert.

const NAMES = ["26-001 Brücke Süd", "Müller (Altbau) – Umbau", "Ärztehaus [2. BA] & Co.", "Projekt  mit  Doppelleer"];

const snap = (folders: { id: string; name: string }[], folderId = "root-a", driveId = "drv"): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    projectsDrive: { driveId, folderId, folders: folders.map((f) => ({ ...f, folder: {}, webUrl: `https://x/${f.id}`, lastModifiedDateTime: "2026-11-19T10:00:00Z" })), metas: {} },
  }) as unknown as GraphSnapshot;

const projectOps = (prev: State, next: State) =>
  diffToOps(prev, next).filter((o) => !isCancel(o) && o.kind.startsWith("project.")).map((o) => (isCancel(o) ? o.cancel : o.key));

const clone = (s: State): State => structuredClone(s);

describe("Microsoft-365-Hauptablage: jeder Ordner wird Projekt", () => {
  const folders = NAMES.map((name, i) => ({ id: `fid-${i}`, name }));

  it("Bezeichnung = Ordnername 1:1, keine Nummer, stabile ID aus der Ordner-ID", () => {
    const s = emptyState();
    applySnapshot(s, snap(folders));
    expect(s.projects.map((p) => p.name)).toEqual(NAMES);
    expect(s.projects.every((p) => p.number === "" && p.folderOnly && !p.archived)).toBe(true);
    expect(s.projects.map((p) => p.id)).toEqual(folders.map((f) => localId("pf", f.id)));
    expect(s.folderCandidates).toEqual([]);
    // Ablage-Wurzel zeigt auf den echten Ordner (Name unverändert, auch mit doppelten Leerzeichen)
    const root = s.fileRoots.find((r) => r.projectId === s.projects[3]!.id)!;
    expect(root.storage!.path.split("/").at(-1)).toBe("Projekt  mit  Doppelleer");
    expect(root.graph?.id).toBe("fid-3");
    // zweites Gerät / zweiter Abgleich: dieselben Projekte, keine Doppelten
    const other = emptyState();
    applySnapshot(other, snap(folders));
    applySnapshot(other, snap(folders));
    expect(other.projects.map((p) => p.id)).toEqual(s.projects.map((p) => p.id));
  });

  it("nichts nach Microsoft 365 schreiben, solange im Projekt nichts passiert (auch nicht nach Neustart)", () => {
    const before = emptyState();
    const s = clone(before);
    applySnapshot(s, snap(folders));
    expect(projectOps(before, s)).toEqual([]);
    expect(projectOps(emptyState(), s)).toEqual([]);
  });

  it("erste Aufgabe weckt das Projekt: Plan und projekt.json, kein neuer Ordner", () => {
    const s = emptyState();
    applySnapshot(s, snap(folders));
    const prev = clone(s);
    const p = s.projects[1]!;
    addTask(s, { projectId: p.id, title: "Aufmaß" });
    expect(projectOps(prev, s).sort()).toEqual([`project.doc:${p.id}`, `project.plan:${p.id}`]);
    // nur dieses eine Projekt
    expect(projectOps(prev, s).some((k) => !k.endsWith(p.id))).toBe(false);
  });

  it("Ordner im Explorer umbenannt → Bezeichnung folgt; Ordner weg → unberührtes Projekt weg, mit Aufgabe aktiv mit „gelöscht“ (#357)", () => {
    const s = emptyState();
    applySnapshot(s, snap(folders));
    addTask(s, { projectId: localId("pf", "fid-2"), title: "Aufmaß" });
    applySnapshot(s, snap([{ id: "fid-0", name: "26-001 Brücke Nord" }, ...folders.slice(3)]));
    expect(s.projects.find((p) => p.id === localId("pf", "fid-0"))!.name).toBe("26-001 Brücke Nord");
    // unberührt: verschwindet mit dem Ordner (auch die Ablage-Wurzel) …
    expect(s.projects.some((p) => p.id === localId("pf", "fid-1"))).toBe(false);
    expect(s.fileRoots.some((r) => r.projectId === localId("pf", "fid-1"))).toBe(false);
    // … mit eigener Aufgabe: nie gelöscht, nicht still archiviert (#357) – aktiv, Ordner als gelöscht gemerkt
    const mitAufgabe = s.projects.find((p) => p.id === localId("pf", "fid-2"))!;
    expect(mitAufgabe.archived).toBe(false);
    expect(mitAufgabe.vanishedAt).toBeTruthy();
    // Ordner aus dem Papierkorb zurück: dasselbe Projekt ist wieder da
    applySnapshot(s, snap(folders));
    expect(s.projects.find((p) => p.id === localId("pf", "fid-1"))?.archived).toBe(false);
    expect(s.projects.find((p) => p.id === localId("pf", "fid-2"))?.vanishedAt).toBeUndefined();
    // neuer Ordner kommt beim nächsten Abgleich dazu
    applySnapshot(s, snap([...folders, { id: "fid-new", name: "Neu angelegt" }]));
    expect(s.projects.some((p) => p.name === "Neu angelegt")).toBe(true);
  });

  it("„Kein Projekt“-Ordner bleiben draußen", () => {
    const s = emptyState();
    s.folderCandidates = [{ id: "fc-x", name: NAMES[0]!, storage: { kind: "sharepoint", site: "", library: "", path: NAMES[0]!, url: "" }, modifiedAt: "", modifiedBy: "", folders: [], files: [], ignored: true }];
    applySnapshot(s, snap(folders));
    expect(s.projects.map((p) => p.name)).toEqual(NAMES.slice(1));
    expect(s.folderCandidates?.map((c) => c.name)).toEqual([NAMES[0]]);
  });

  it("Hauptablage gewechselt: unberührte Projekte der alten Ablage verschwinden, bearbeitete bleiben", () => {
    const s = emptyState();
    applySnapshot(s, snap(folders, "root-a"));
    addTask(s, { projectId: s.projects[0]!.id, title: "Aufmaß" });
    applySnapshot(s, snap([{ id: "b1", name: "Andere Ablage" }], "root-b"));
    expect(s.projects.map((p) => p.name).sort()).toEqual(["26-001 Brücke Süd", "Andere Ablage"].sort());
    expect(s.projects.find((p) => p.name === NAMES[0])!.archived).toBeFalsy();
  });

  it("unter „Meine“ nicht in der aktiven Gruppe (keine eigene Arbeit)", () => {
    const s = emptyState();
    applySnapshot(s, snap(folders));
    expect(s.projects.map((p) => personalGroup(s, p.id))).toEqual(NAMES.map(() => "none"));
  });

  tempoIt("300 Ordner: schnell, ohne Schreibvorgänge", (t) => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `id-${i}`, name: `${String(i).padStart(3, "0")} Projekt Ä(${i})` }));
    const before = emptyState();
    const s = clone(before);
    const ende = starte();
    applySnapshot(s, snap(many));
    applySnapshot(s, snap(many));
    t.unter("applySnapshot 2×", ende(), 2000);
    expect(s.projects).toHaveLength(300);
    expect(projectOps(before, s)).toEqual([]);
  });
});

describe("Lokale/Netzlaufwerk-Hauptablage: jeder Ordner wird Projekt", () => {
  const base: StorageLocation = { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\daten\\Projekte" };
  const dirs = (names: string[]) => names.map((name) => ({ name, mtimeMs: Date.parse("2026-11-19T10:00:00Z") }));

  it("Bezeichnung 1:1, „.“-Ordner ausgenommen, stabil, keine Doppelten, nichts nach Microsoft 365", () => {
    const before = emptyState();
    const s = clone(before);
    expect(applyLocalCandidates(s, base, dirs([...NAMES, ".git"]))).toBe(NAMES.length);
    expect(s.projects.map((p) => p.name)).toEqual(NAMES);
    expect(s.projects.every((p) => p.number === "" && p.folderOnly)).toBe(true);
    const root = s.fileRoots.find((r) => r.projectId === s.projects[1]!.id)!;
    expect(localPathOfStorage(root.storage!)).toBe("\\\\nas\\daten\\Projekte\\Müller (Altbau) – Umbau");
    expect(applyLocalCandidates(s, base, dirs(NAMES))).toBe(0);
    expect(s.projects).toHaveLength(NAMES.length);
    const again = emptyState();
    applyLocalCandidates(again, base, dirs(NAMES));
    expect(again.projects.map((p) => p.id)).toEqual(s.projects.map((p) => p.id));
    expect(diffToOps(before, s).filter((o) => !isCancel(o))).toEqual([]);
  });

  it("Ordner weg → unberührtes Projekt weg, mit Aufgabe archiviert; neuer Ordner → Projekt", () => {
    const s = emptyState();
    applyLocalCandidates(s, base, dirs(NAMES));
    addTask(s, { projectId: s.projects.find((p) => p.name === NAMES[1])!.id, title: "Aufmaß" });
    applyLocalCandidates(s, base, dirs([...NAMES.slice(2), "Neu"]));
    expect(s.projects.some((p) => p.name === NAMES[0])).toBe(false);
    expect(s.projects.find((p) => p.name === NAMES[1])!.archived).toBe(true);
    expect(s.projects.find((p) => p.name === "Neu")!.archived).toBe(false);
  });

  it("Aufgabe im lokalen Projekt: Plan, aber keine projekt.json und kein neuer Ordner", () => {
    const s = emptyState();
    applyLocalCandidates(s, base, dirs(NAMES));
    const prev = clone(s);
    addTask(s, { projectId: s.projects[0]!.id, title: "Aufmaß" });
    expect(projectOps(prev, s)).toEqual([`project.plan:${s.projects[0]!.id}`]);
  });

  tempoIt("300 Ordner schnell", (t) => {
    const s = emptyState();
    const names = Array.from({ length: 300 }, (_, i) => `${i} Ordner (ä)`);
    const ende = starte();
    applyLocalCandidates(s, base, dirs(names));
    applyLocalCandidates(s, base, dirs(names));
    t.unter("applyLocalCandidates 2×", ende(), 1000);
    expect(s.projects).toHaveLength(300);
  });
});

describe("Projektleiste: nur Projekte, die mich betreffen (Domäne für die Oberfläche)", () => {
  it("Ordner-Projekte ohne Bezug stehen nicht drin; Aufgabe, Team, Termin oder angeheftet/zuletzt offen holen sie herein", async () => {
    const { concernsMe, myProjects } = await import("../domain/folder-projects");
    const s = emptyState();
    applySnapshot(s, snap(NAMES.map((name, i) => ({ id: `fid-${i}`, name }))));
    const [a, b, c, d] = s.projects.map((p) => p.id) as [string, string, string, string];
    expect(myProjects(s)).toEqual([]);
    addTask(s, { projectId: a, title: "Aufmaß", assigneeIds: [s.me] });
    s.projects.find((p) => p.id === b)!.memberIds.push(s.me);
    s.events.push({ id: "ev-1", ownerId: s.me, title: "Ortstermin", start: "2026-11-25T08:00:00Z", end: "2026-11-25T09:00:00Z", attendeeIds: [], projectId: c } as unknown as State["events"][number]);
    const now = new Date("2026-11-20T12:00:00Z");
    expect(myProjects(s, new Set(), now).map((p) => p.id).sort()).toEqual([a, b, c].sort());
    expect(concernsMe(s, s.projects.find((p) => p.id === d)!, new Set(), now)).toBe(false);
    expect(concernsMe(s, s.projects.find((p) => p.id === d)!, new Set([d]), now)).toBe(true);
    // vergangener Termin zählt nicht, archiviert nie
    expect(concernsMe(s, s.projects.find((p) => p.id === c)!, new Set(), new Date("2026-12-01T00:00:00Z"))).toBe(false);
    s.projects.find((p) => p.id === b)!.archived = true;
    expect(concernsMe(s, s.projects.find((p) => p.id === b)!, new Set([b]), now)).toBe(false);
  });
});
