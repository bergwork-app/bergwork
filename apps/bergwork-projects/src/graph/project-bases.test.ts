// Mehrere Projekt-Überordner (Rückmeldung 20.11.2026): Firmen-Hauptablage + persönliche je Person, eine Logik. Domäne
// (Liste, Überschneidungen, Lösen), Abgleich (keiner räumt im anderen auf, Gruppen je Überordner, Freigaben) und
// gegen den Graph-Mock: persönlicher Ordner im eigenen OneDrive, Aufgaben dort in To Do statt im Team-Plan.

import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState, personId } from "./map";
import type { GraphSnapshot } from "./pull";
import { localId } from "./util";
import type { State, StorageLocation } from "../domain/types";
import { addProjectFolder, baseIdOf, COMPANY_BASE, detachBaseProjects, moveProjectFolder, projectBases, projectFolderProblem, projectsOfBase, removeProjectFolder, sharedWithOf, updateProjectFolder } from "../domain/project-bases";
import { applyLocalTree } from "../domain/storage-pick";
import { addTask } from "../domain/tasks";
import { groupPath, leafGroups, moveProjectToGroup } from "../domain/project-depth";
import { harness } from "./testing";
import { drivePath } from "./mock/store";

const company: StorageLocation = { kind: "sharepoint", site: "Firma", library: "Dokumente", path: "Projekte", url: "https://firma.sharepoint.com/sites/Firma/Freigegebene Dokumente" };
const mine: StorageLocation = { kind: "onedrive", site: "Florian", library: "Dokumente", path: "Meine Projekte", url: "https://firma-my.sharepoint.com/personal/florian/Documents" };

const withSetup = (): State => {
  const s = emptyState();
  s.me = personId("aad-me");
  s.company.name = "Firma";
  s.setup = { ...(s.setup ?? ({} as NonNullable<State["setup"]>)), projectsStorage: company } as NonNullable<State["setup"]>;
  return s;
};

describe("Liste der Überordner", () => {
  it("Firma zuerst, dann meine; keine Überschneidung; Name/Tiefe/Reihenfolge änderbar; Entfernen nur die Einstellung", () => {
    const s = withSetup();
    expect(projectBases(s).map((b) => [b.id, b.scope])).toEqual([[COMPANY_BASE, "company"]]);
    expect(projectFolderProblem(s, { ...company, path: "Projekte/2025" })).not.toBeNull();
    expect(projectFolderProblem(s, { ...company, path: "" })).not.toBeNull();
    const a = addProjectFolder(s, { storage: mine, depth: 1 });
    expect("id" in a).toBe(true);
    expect("problem" in addProjectFolder(s, { storage: mine })).toBe(true);
    const b = addProjectFolder(s, { name: "NAS", storage: { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\privat" } }) as { id: string };
    // Firmen-Überordner heißt wie sein Ordner (hier „Projekte“), nicht wie die Firma (Abnahme 0.1.15)
    expect(projectBases(s).map((x) => x.name)).toEqual(["Projekte", "Meine Projekte", "NAS"]);
    expect(projectBases(s)[1]!.depth).toBe(1);
    expect(updateProjectFolder(s, b.id, { name: "" })).not.toBeNull();
    expect(updateProjectFolder(s, b.id, { name: "Privat", depth: 0 })).toBeNull();
    moveProjectFolder(s, b.id, -1);
    expect(projectBases(s).map((x) => x.name)).toEqual(["Projekte", "Privat", "Meine Projekte"]);
    removeProjectFolder(s, b.id);
    expect(projectBases(s).map((x) => x.name)).toEqual(["Projekte", "Meine Projekte"]);
  });
});

type Item = { id: string; name: string; parent?: string };
const drive = (driveId: string, folderId: string, folders: Item[], groups: Item[] = []) => ({
  driveId,
  folderId,
  groups: groups.map((g) => ({ id: g.id, name: g.name, folder: {}, parentReference: { id: g.parent ?? folderId } })),
  folders: folders.map((f) => ({ id: f.id, name: f.name, folder: {}, parentReference: { id: f.parent ?? folderId } })),
  metas: {},
});
const snap = (companyFolders: Item[], personal?: { baseId: string; folders: Item[]; groups?: Item[]; sharedWith?: string[] }): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-me", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    projectsDrive: drive("drv-firma", "root-firma", companyFolders),
    ...(personal ? { personalDrives: [{ ...drive("drv-mine", "root-mine", personal.folders, personal.groups), baseId: personal.baseId, ...(personal.sharedWith ? { sharedWith: personal.sharedWith } : {}) }] } : {}),
  }) as unknown as GraphSnapshot;

describe("Abgleich je Überordner", () => {
  it("persönliche Projekte tragen ihren Überordner, Gruppen je Überordner; keiner räumt im anderen auf; Freigaben sichtbar", () => {
    const s = withSetup();
    const { id } = addProjectFolder(s, { storage: mine, depth: 1 }) as { id: string };
    applySnapshot(s, snap([{ id: "c1", name: "Firmenprojekt" }], { baseId: id, groups: [{ id: "g1", name: "Privat 2026" }], folders: [{ id: "m1", name: "Gartenhaus", parent: "g1" }], sharedWith: ["Jonas"] }));
    const own = s.projects.find((p) => p.id === localId("pf", "m1"))!;
    expect([baseIdOf(own), groupPath(s, own.groupId)]).toEqual([id, ["Privat 2026"]]);
    expect(baseIdOf(s.projects.find((p) => p.id === localId("pf", "c1"))!)).toBe(COMPANY_BASE);
    expect(projectsOfBase(s, id).map((p) => p.name)).toEqual(["Gartenhaus"]);
    expect(leafGroups(s, id).map((g) => g.name)).toEqual(["Privat 2026"]);
    expect(sharedWithOf(s, id)).toEqual(["Jonas"]);
    // nur die Firma gelesen (z. B. persönlicher Ordner gerade nicht erreichbar): persönliche bleiben
    applySnapshot(s, snap([{ id: "c1", name: "Firmenprojekt" }]));
    expect(s.projects.some((p) => p.id === own.id)).toBe(true);
    expect(s.projectGroups!.some((g) => g.baseId === id)).toBe(true);
    // Firmenordner weg: nur das Firmenprojekt verschwindet
    applySnapshot(s, snap([], { baseId: id, groups: [{ id: "g1", name: "Privat 2026" }], folders: [{ id: "m1", name: "Gartenhaus", parent: "g1" }] }));
    expect(s.projects.map((p) => p.name)).toEqual(["Gartenhaus"]);
    // nicht zwischen Firma und persönlich verschieben
    applySnapshot(s, snap([{ id: "c1", name: "Firmenprojekt" }], { baseId: id, groups: [{ id: "g1", name: "Privat 2026" }], folders: [{ id: "m1", name: "Gartenhaus", parent: "g1" }] }));
    expect(moveProjectToGroup(s, localId("pf", "c1"), leafGroups(s, id)[0]!.id)).not.toBeNull();
  });

  it("Lösen: nur lokal, nur die Projekte dieses Überordners", () => {
    const s = withSetup();
    const { id } = addProjectFolder(s, { storage: mine }) as { id: string };
    applySnapshot(s, snap([{ id: "c1", name: "Firmenprojekt" }], { baseId: id, folders: [{ id: "m1", name: "Gartenhaus" }] }));
    addTask(s, { projectId: localId("pf", "m1"), title: "Holz bestellen" });
    removeProjectFolder(s, id);
    expect(detachBaseProjects(s, id)).toBe(1);
    expect(s.projects.map((p) => p.name)).toEqual(["Firmenprojekt"]);
    expect(s.tasks.some((t) => t.title === "Holz bestellen")).toBe(false);
  });

  it("lokal: Firmen-Hauptablage und persönlicher NAS-Ordner räumen nicht gegenseitig auf", () => {
    const s = withSetup();
    const nasCompany: StorageLocation = { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\firma" };
    s.setup!.projectsStorage = nasCompany;
    const { id } = addProjectFolder(s, { storage: { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\privat" } }) as { id: string };
    applyLocalTree(s, nasCompany, [{ id: "A", name: "A" }], 0);
    applyLocalTree(s, { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\privat" }, [{ id: "B", name: "B" }], 0, new Date(), id);
    applyLocalTree(s, nasCompany, [{ id: "A", name: "A" }], 0);
    expect(s.projects.map((p) => [p.name, baseIdOf(p)])).toEqual([["A", COMPANY_BASE], ["B", id]]);
  });
});

describe("Persönlicher Überordner in Microsoft 365", () => {
  it("Ordner im eigenen OneDrive → Projekte nur bei mir; erste Aufgabe → eigene To-Do-Liste, kein Team-Plan", async () => {
    const h = await harness();
    await h.pull();
    const me = h.store.getState().me;
    const own = [...h.mock.tenant.drives.values()].find((d) => d.owner && h.store.getState().people.find((p) => p.id === me)?.email && d.webUrl.includes("-my."))!;
    expect(own).toBeTruthy();
    drivePath(own, own.rootId, "Meine Projekte/Gartenhaus", true);
    await h.change((d) => {
      const r = addProjectFolder(d, { storage: { kind: "onedrive", site: "", library: "Dokumente", path: "Meine Projekte", url: own.webUrl } });
      expect("id" in r).toBe(true);
    });
    await h.sync.flush();
    await h.pull();
    const s = h.store.getState();
    const p = s.projects.find((x) => x.name === "Gartenhaus")!;
    expect(p.baseId).toBeTruthy();
    h.mock.clearRequests();
    await h.change((d) => void addTask(d, { projectId: p.id, title: "Holz bestellen" }));
    for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
    const writes = h.mock.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path.split("?")[0]}`);
    expect(writes).toContain("POST /me/todo/lists");
    expect(writes.some((w) => w.startsWith("POST /planner/"))).toBe(false);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    // Kollegin mit derselben Firma sieht das persönliche Projekt nicht
    const colleague = h.store.getState().people.find((x) => x.id !== me && x.email.endsWith(h.store.getState().people.find((y) => y.id === me)!.email.split("@")[1]!))!;
    const other = await harness({ mock: h.mock, user: colleague.email });
    await other.pull();
    expect(other.store.getState().me).not.toBe(me);
    expect(other.store.getState().projects.some((x) => x.name === "Gartenhaus")).toBe(false);
  });
});
