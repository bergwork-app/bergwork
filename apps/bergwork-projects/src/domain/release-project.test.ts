// „Nicht mehr als Projekt führen“ und Projekte außerhalb der Hauptablage (domain/release-project.ts)
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import { adoptCandidatesAsInRealUse } from "./folder-projects";
import { applyLocalTree } from "./storage-pick";
import { instantiate } from "./templates";
import { addTask } from "./tasks";
import { COMPANY_ROOT, childrenOf } from "./files";
import { personalSetupOf } from "./onboarding";
import { detachProjects, folderKeys, hasContent, isReleased, markReleased, outsideMain, placeKey, projectContent, reattachProjects, unmarkReleased } from "./release-project";
import type { State, StorageLocation } from "./types";

const net = (path: string): StorageLocation => ({ kind: "network", site: "", library: "", url: "\\\\nas\\daten", path });
const dirs = (...names: string[]) => names.map((name) => ({ id: name, name, modifiedAt: "2026-11-23T08:00:00Z" }));

/** Hauptablage lokal/Netzlaufwerk wählen und einlesen (wie features/projects/localCandidates.ts) */
function choose(s: State, base: StorageLocation, ...names: string[]) {
  s.setup = { ...s.setup!, projectsStorage: base };
  applyLocalTree(s, base, dirs(...names), 0, new Date("2026-11-23T09:00:00Z"));
}

describe("Projekte außerhalb der Hauptablage", () => {
  it("Beispieldaten (auch wie im echten Betrieb übernommen) und Agentur-Daten: kein Hinweis", () => {
    expect(outsideMain(seed())).toEqual([]);
    expect(outsideMain(adoptCandidatesAsInRealUse(seed()))).toEqual([]);
    expect(outsideMain(seedAgentur())).toEqual([]);
  });

  it("nachgestellt: erst falscher Ordner, eines bekommt eine Aufgabe, dann der richtige – das alte bleibt und wird gezeigt", () => {
    const s = seed();
    s.projects = [];
    s.fileRoots = s.fileRoots.filter((r) => r.kind !== "project");
    choose(s, net("Alt"), "Kunde Alt", "Leer Alt");
    const alt = s.projects.find((p) => p.name === "Kunde Alt")!;
    addTask(s, { projectId: alt.id, title: "Aufmaß" });
    choose(s, net("Projekte"), "Kunde Neu");
    // unberührtes verschwindet von selbst (bisher schon), das mit Aufgabe bleibt
    expect(s.projects.map((p) => p.name).sort()).toEqual(["Kunde Alt", "Kunde Neu"]);
    expect(outsideMain(s).map((p) => p.name)).toEqual(["Kunde Alt"]);
    expect(hasContent(projectContent(s, alt.id))).toBe(true);
  });

  it("„Als Projekt“ für einen Ordner außerhalb, dann Hauptablage gewechselt: wird gezeigt; persönliche Überordner nie", () => {
    const s = seed();
    const geraete = childrenOf(s, COMPANY_ROOT, null).find((f) => f.kind === "folder" && f.name === "Geräte")!; // i18n-ignore
    const id = instantiate(s, { templateId: null, name: "Geräte", number: "", ownerId: s.me, fromNodeId: geraete.id }); // i18n-ignore
    // Hauptablage = der Ort, an dem der Ordner liegt: kein Hinweis; dann gewechselt: Hinweis
    const loc = s.fileRoots.find((r) => r.id === `root:${id}`)!.storage!;
    s.setup = { ...s.setup!, projectsStorage: { ...loc, path: loc.path.split("/").slice(0, -1).join("/") } };
    expect(outsideMain(s).map((p) => p.id)).not.toContain(id);
    s.setup = { ...s.setup!, projectsStorage: { ...loc, path: "Woanders" } };
    expect(outsideMain(s).map((p) => p.id)).toContain(id);
    s.projects.find((p) => p.id === id)!.baseId = "pf-1";
    expect(outsideMain(s).map((p) => p.id)).not.toContain(id);
  });
});

describe("Nicht mehr als Projekt führen", () => {
  it("lösen nimmt Projekt, Wurzel, Dateibaum, Spalten und Aufgaben aus der App; Rückgängig setzt alles wieder ein", () => {
    const s = seed();
    const p = s.projects.find((x) => s.tasks.some((t) => t.projectId === x.id))!;
    const count = { files: s.files.length, tasks: s.tasks.length, buckets: s.buckets.length, roots: s.fileRoots.length };
    const gone = detachProjects(s, [p.id]);
    expect(s.projects.some((x) => x.id === p.id)).toBe(false);
    expect(s.tasks.some((t) => t.projectId === p.id)).toBe(false);
    expect(s.fileRoots.some((r) => r.projectId === p.id)).toBe(false);
    reattachProjects(s, gone);
    expect({ files: s.files.length, tasks: s.tasks.length, buckets: s.buckets.length, roots: s.fileRoots.length }).toEqual(count);
    expect(s.projects.some((x) => x.id === p.id)).toBe(true);
    // zweimal einsetzen verdoppelt nichts
    reattachProjects(s, gone);
    expect(s.tasks.length).toBe(count.tasks);
  });

  it("Merker: Einlesen nimmt den Ordner nicht wieder auf; kommt er von einem anderen eigenen Gerät, wird auch hier gelöst", () => {
    const s = seed();
    s.projects = [];
    s.fileRoots = s.fileRoots.filter((r) => r.kind !== "project");
    choose(s, net("Projekte"), "Kunde A", "Kunde B");
    const a = s.projects.find((p) => p.name === "Kunde A")!;
    addTask(s, { projectId: a.id, title: "x" });
    // zweites Gerät: Merker aus dem Konto, Projekt hier noch da
    markReleased(s, folderKeys(s, a));
    expect(isReleased(s, [placeKey(net("Projekte/Kunde A"))])).toBe(true);
    choose(s, net("Projekte"), "Kunde A", "Kunde B");
    expect(s.projects.map((p) => p.name)).toEqual(["Kunde B"]);
    choose(s, net("Projekte"), "Kunde A", "Kunde B");
    expect(s.projects.map((p) => p.name)).toEqual(["Kunde B"]);
    // Ordner bewusst wieder „Als Projekt“ bzw. Merker entfernt: nimmt der Abgleich ihn wieder auf
    unmarkReleased(s, folderKeys(s, a).concat(placeKey(net("Projekte/Kunde A"))));
    expect(personalSetupOf(s).releasedFolders).toBeUndefined();
    choose(s, net("Projekte"), "Kunde A", "Kunde B");
    expect(s.projects.map((p) => p.name).sort()).toEqual(["Kunde A", "Kunde B"]);
  });

  it("„Als Projekt“ für einen gelösten Ordner hebt den Merker auf", () => {
    const s = seed();
    const geraete = childrenOf(s, COMPANY_ROOT, null).find((f) => f.kind === "folder" && f.name === "Geräte")!; // i18n-ignore
    const id = instantiate(s, { templateId: null, name: "Geräte", number: "", ownerId: s.me, fromNodeId: geraete.id }); // i18n-ignore
    const keys = folderKeys(s, s.projects.find((p) => p.id === id)!);
    markReleased(s, keys);
    detachProjects(s, [id]);
    expect(isReleased(s, keys)).toBe(true);
    // derselbe Ordner wieder als Projekt (z. B. auf einem Stand, in dem er noch Ordner ist)
    const other = seed();
    const node = childrenOf(other, COMPANY_ROOT, null).find((f) => f.kind === "folder" && f.name === "Geräte")!; // i18n-ignore
    other.personalSetup = s.personalSetup;
    other.me = s.me;
    instantiate(other, { templateId: null, name: "Geräte", number: "", ownerId: other.me, fromNodeId: node.id }); // i18n-ignore
    expect(isReleased(other, keys)).toBe(false);
  });

  it("Inhalt in Microsoft 365 wird gezählt (Aufgaben, Mails, Termine, Kanal)", () => {
    const s = seed();
    const p = s.projects.find((x) => s.tasks.some((t) => t.projectId === x.id && !t.deleted))!;
    const c = projectContent(s, p.id);
    expect(c.tasks).toBe(s.tasks.filter((t) => t.projectId === p.id && !t.deleted).length);
    expect(hasContent(c)).toBe(true);
    expect(hasContent({ tasks: 0, mails: 0, events: 0, messages: 0 })).toBe(false);
  });
});
