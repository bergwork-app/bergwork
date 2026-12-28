// Ort → Kontext (Rückmeldung 20.11.2026: Einfügen in die Adresszeile soll auch links das Projekt mitnehmen). Eine Funktion
// für App-Pfad, lokalen Sync-Pfad, Netzlaufwerk, SharePoint-Adresse und Freigabelink; längster Präfix gewinnt; Fehlendes
// wird gemeldet; außerhalb jedes Projekts ehrlich „kein Projekt“.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { locate, navTargetOf, webSegments } from "./locate";
import { childrenOf } from "./files";
import { localPathOf, storageUrl } from "./workspace";
import { applyLocalTree } from "./storage-pick";
import { COMPANY_BASE, projectBases } from "./project-bases";
import { emptyState } from "../graph/map";
import { locateAny } from "../graph/locate-link";
import type { GraphTransport } from "../graph/types";
import type { State, StorageLocation } from "./types";

const P = "p-sonnenhain";
const R = `root:${P}`;
const folder = (s: State, name: string, parentId: string | null = null) => childrenOf(s, R, parentId).find((f) => f.kind === "folder" && f.name === name)!;

describe("Ort → Kontext (Beispieldaten)", () => {
  const s = seed();
  const name = s.projects.find((p) => p.id === P)!.name;
  const planung = folder(s, "04_Planung");
  const lageplan = folder(s, "Lageplan", planung.id);

  it("App-Pfad: Bezeichnung, mit „Projekte\\“ davor, über den Überordner, relativ zur aktuellen Ablage", () => {
    expect(locate(s, `${name}\\04_Planung`)).toMatchObject({ kind: "project", projectId: P, rootId: R, folderId: planung.id, missing: [] });
    expect(locate(s, `Projekte\\${name}\\04_Planung\\Lageplan`)).toMatchObject({ kind: "project", folderId: lageplan.id });
    // Präfix = Name des Überordners (seit 0.1.15 sein Ordnername, nicht der Firmenname)
    expect(locate(s, `${projectBases(s)[0]!.name}\\${name}`)).toMatchObject({ kind: "project", projectId: P, baseId: COMPANY_BASE, folderId: null });
    expect(locate(s, "04_Planung", { currentRootId: R })).toMatchObject({ kind: "project", projectId: P, folderId: planung.id });
  });

  it("SharePoint-Adresse (auch Bibliotheksansicht mit ?id=) und Sync-Pfad dieses Geräts; Datei am Ende wird ausgewählt", () => {
    const root = s.fileRoots.find((r) => r.id === R)!;
    const url = `${storageUrl(root.storage!)}/04_Planung/Lageplan`;
    expect(locate(s, url)).toMatchObject({ kind: "project", projectId: P, folderId: lageplan.id, via: "web" });
    const u = new URL(storageUrl(root.storage!));
    const view = `${u.origin}${u.pathname.split("/").slice(0, 4).join("/")}/Forms/AllItems.aspx?id=${encodeURIComponent(decodeURIComponent(u.pathname) + "/04_Planung")}`;
    expect(webSegments(view)).toEqual(webSegments(`${storageUrl(root.storage!)}/04_Planung`));
    const local = localPathOf(s, R, "dev-alex-pc")!.path;
    const file = childrenOf(s, R, lageplan.id).find((f) => f.kind === "file")!;
    const hit = locate(s, `${local}\\04_Planung\\Lageplan\\${file.name}`, { deviceId: "dev-alex-pc" });
    expect(hit).toMatchObject({ kind: "project", projectId: P, folderId: lageplan.id, fileId: file.id, via: "local" });
    expect(navTargetOf(hit!)).toMatchObject({ nav: { projectId: P, tab: "files", item: file.id }, sidebar: { projectId: P, baseId: COMPANY_BASE } });
  });

  it("Fehlendes am Ende: nächster vorhandener Ordner + Meldung; nicht in einem Projekt: ehrlich", () => {
    expect(locate(s, `${name}\\04_Planung\\Gibt es nicht\\Tiefer`)).toMatchObject({ kind: "project", folderId: planung.id, missing: ["Gibt es nicht", "Tiefer"] });
    const base = locate(s, storageUrl(s.setup!.projectsStorage));
    expect(base).toMatchObject({ kind: "container", baseId: COMPANY_BASE });
    expect(navTargetOf(base!)).toEqual({ nav: null, sidebar: { projectId: null, baseId: COMPANY_BASE, groupIds: [] }, files: null });
    expect(locate(s, "D:\\Fremd\\Ordner")).toMatchObject({ kind: "outside", via: "local" });
    expect(locate(s, "https://andere.example/x/y")).toMatchObject({ kind: "outside", via: "web" });
    expect(locate(s, "https://firma.sharepoint.com/:f:/s/Projekte/EabcDEF")).toEqual({ kind: "shareLink", url: "https://firma.sharepoint.com/:f:/s/Projekte/EabcDEF" });
    expect(locate(s, "  ")).toBeNull();
  });
});

describe("Ort → Kontext mit Gruppen und mehreren Überordnern", () => {
  it("NAS-Hauptablage mit Jahresgruppen: Projekt samt Gruppenkette; Gruppe selbst = kein Projekt", () => {
    const s = emptyState();
    const base: StorageLocation = { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\daten\\Projekte" };
    s.setup = { ...(s.setup as NonNullable<State["setup"]>), projectsStorage: base };
    applyLocalTree(s, base, [{ id: "2025", name: "2025", children: [{ id: "x", name: "25-014 Neubau" }] }], 1);
    const hit = locate(s, "\\\\nas\\daten\\Projekte\\2025\\25-014 Neubau\\Pläne");
    expect(hit).toMatchObject({ kind: "project", missing: ["Pläne"], groupIds: [s.projectGroups![0]!.id] });
    expect(locate(s, "\\\\NAS\\Daten\\Projekte\\2025")).toMatchObject({ kind: "container", groupIds: [s.projectGroups![0]!.id] });
  });

  it("Freigabelink: über Graph-ID zum Projektordner bzw. zur Datei", async () => {
    const s = seed();
    const root = s.fileRoots.find((r) => r.id === R)!;
    root.graph = { id: "ITEM-ROOT" };
    const node = folder(s, "04_Planung");
    node.graph = { id: "ITEM-PLANUNG" };
    const fake = (id: string): GraphTransport => ({ request: async () => ({ status: 200, body: { id, name: "x" }, headers: {} }) }) as unknown as GraphTransport;
    expect(await locateAny(fake("ITEM-PLANUNG"), s, "https://firma.sharepoint.com/:f:/s/P/E1")).toMatchObject({ kind: "project", projectId: P, folderId: node.id });
    expect(await locateAny(fake("ITEM-ROOT"), s, "https://firma.sharepoint.com/:f:/s/P/E2")).toMatchObject({ kind: "project", projectId: P, folderId: null });
    expect(await locateAny(null, s, "https://firma.sharepoint.com/:f:/s/P/E3")).toMatchObject({ kind: "outside" });
  });
});
