import { describe, expect, it } from "vitest";
import { applyLocalCandidates, libraryParts, localPathOfStorage, normalizeStorageLink, shareId, storageFromDriveItem, storageFromLocalPath, type SyncedRoot } from "./storage-pick";
import { emptyState } from "../graph/map";
import { childStorage } from "./workspace";

// Rückmeldung 0.1.9 (20.11.2026, Journal seq 173): im Explorer gewählter Ordner in einem vom OneDrive-Client
// synchronisierten SharePoint-Ordner wurde als Netzlaufwerk gespeichert → jeder Abgleich HTTP 400 „segment 'Users'“
const SITE_ROOT = "C:\\Users\\Nutzer\\Ingenieurbüro Muster Inh. Jonas Muster (B.Eng.)\\Ingenieurbüro Muster - Dokumente";
const roots: SyncedRoot[] = [
  { kind: "onedrive", label: "OneDrive - Ingenieurbüro Muster", path: "C:\\Users\\Nutzer\\OneDrive - Ingenieurbüro Muster" },
  { kind: "sharepoint", label: "Ingenieurbüro Muster - Dokumente", path: SITE_ROOT, url: "https://contoso.sharepoint.com/sites/IngenieurbroMuster/Freigegebene%20Dokumente/" },
];
const own = { kind: "onedrive" as const, site: "Florian", library: "Dokumente", path: "", url: "https://contoso-my.sharepoint.com/personal/florian/Documents" };

describe("Hauptablage aus dem Explorer", () => {
  it("Ordner im SharePoint-Sync-Ordner → Bibliothek + Unterpfad (Umlaute, Klammern, Punkt)", () => {
    const loc = storageFromLocalPath(`${SITE_ROOT}\\Extern\\Projekte`, roots, own);
    expect(loc).toEqual({ kind: "sharepoint", site: "IngenieurbroMuster", library: "Freigegebene Dokumente", path: "Extern/Projekte", url: "https://contoso.sharepoint.com/sites/IngenieurbroMuster/Freigegebene%20Dokumente" });
  });
  it("Groß-/Kleinschreibung und Schrägstriche egal; die Bibliothek selbst ohne Unterpfad", () => {
    expect(storageFromLocalPath(SITE_ROOT.toLowerCase().replace(/\\/g, "/") + "/", roots, own).path).toBe("");
  });
  it("eigener OneDrive-Ordner → OneDrive mit Unterpfad", () => {
    expect(storageFromLocalPath("C:\\Users\\Nutzer\\OneDrive - Ingenieurbüro Muster\\Projekte 2026", roots, own)).toEqual({ ...own, path: "Projekte 2026" });
  });
  it("sonst lokal/Netzlaufwerk – und das wird lokal gelesen, nicht über Microsoft 365", () => {
    const loc = storageFromLocalPath("\\\\nas\\daten\\Projekte", roots, own);
    expect(loc.kind).toBe("network");
    expect(storageFromLocalPath("C:\\Users\\Nutzer\\Ingenieurbüro Muster Inh. Jonas Muster (B.Eng.)\\Andere", roots, own).kind).toBe("network");
    const local = storageFromLocalPath("D:\\Projekte", [], own);
    expect(localPathOfStorage(local)).toBe("D:\\Projekte");
    const s = emptyState();
    // seit 0.1.11: jeder Ordner wird gleich Projekt (Bezeichnung = Ordnername), nicht mehr Vorschlag
    applyLocalCandidates(s, local, [{ name: "26-001 Brücke", mtimeMs: 0 }, { name: "26-002 Halle", mtimeMs: 0 }]);
    expect(s.projects.map((p) => p.name)).toEqual(["26-001 Brücke", "26-002 Halle"]);
    expect(localPathOfStorage(s.fileRoots.find((r) => r.projectId === s.projects[0]!.id)!.storage!)).toBe("D:\\Projekte\\26-001 Brücke");
  });
});

describe("Link einfügen", () => {
  it("Freigabe-ID wie Microsoft (u! + base64url ohne =)", () => {
    expect(shareId("https://onedrive.live.com/redir?resid=1231244193912!12&authKey=1201919!12921!1")).toBe("u!aHR0cHM6Ly9vbmVkcml2ZS5saXZlLmNvbS9yZWRpcj9yZXNpZD0xMjMxMjQ0MTkzOTEyITEyJmF1dGhLZXk9MTIwMTkxOSExMjkyMSEx");
  });
  it("Browser-Adresse der SharePoint-Ansicht → Ordneradresse; Teams-Link abgelehnt", () => {
    expect(normalizeStorageLink("https://contoso.sharepoint.com/sites/X/Freigegebene%20Dokumente/Forms/AllItems.aspx?id=%2Fsites%2FX%2FFreigegebene%20Dokumente%2FExtern")).toBe("https://contoso.sharepoint.com/sites/X/Freigegebene%20Dokumente/Extern");
    expect(normalizeStorageLink("https://teams.microsoft.com/l/channel/abc")).toBeNull();
  });
  it("Ordner aus /shares → Bibliothek + Unterpfad", () => {
    const loc = storageFromDriveItem({ name: "Projekte", parentReference: { driveId: "d1", path: "/drives/d1/root:/Extern" } }, { id: "d1", webUrl: "https://contoso.sharepoint.com/sites/X/Freigegebene Dokumente", name: "Dokumente" }, "mine");
    expect(loc).toMatchObject({ kind: "sharepoint", site: "X", library: "Dokumente", path: "Extern/Projekte" });
    expect(libraryParts(loc.url).library).toBe("Freigegebene Dokumente");
  });
});

describe("Lokale Hauptablage: in der App angelegtes Projekt", () => {
  it("bekommt beim nächsten Einlesen kein zweites Projekt für denselben Ordner (Windows-Kurzcheck 0.1.15)", () => {
    const own = { kind: "onedrive" as const, site: "", library: "", path: "", url: "" };
    const local = storageFromLocalPath("D:\\Projekte", [], own);
    const s = emptyState();
    applyLocalCandidates(s, local, [{ name: "26-001 Brücke", mtimeMs: 0 }]);
    // wie „Neues Projekt“ in der App: eigene ID, Ordner unter der Hauptablage, schon mit Microsoft-365-Bezug
    const tpl = s.projects[0]!;
    const root = s.fileRoots.find((r) => r.id === `root:${tpl.id}`)!;
    const neu = { ...structuredClone(tpl), id: "p-neu", name: "26-003 Neu", graph: { id: "plan-1" } };
    delete neu.folderOnly; // bewusst angelegt, kein schlafendes Ordner-Projekt
    s.projects.push(neu);
    s.fileRoots.push({ ...structuredClone(root), id: "root:p-neu", projectId: "p-neu", storage: childStorage(local, "26-003 Neu") });
    applyLocalCandidates(s, local, [{ name: "26-001 Brücke", mtimeMs: 0 }, { name: "26-003 Neu", mtimeMs: 0 }]);
    expect(s.projects.filter((p) => p.name === "26-003 Neu").map((p) => p.id)).toEqual(["p-neu"]);
    expect(s.projects.filter((p) => p.name === "26-001 Brücke")).toHaveLength(1);
  });
});
