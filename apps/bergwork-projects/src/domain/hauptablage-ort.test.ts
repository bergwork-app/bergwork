// Hauptablage umbenannt bzw. verschoben (#333): Pfad aus `parentReference`, Ablagen und Sync-Bereiche umhängen, Übernahme
// im Abgleich auch ohne Fundort der Einrichtung (ältere Lage: Einrichtung an der Bibliothekswurzel bzw. in der Team-Ablage).
import { describe, expect, it } from "vitest";
import { libraryUrlChanged, libraryUrlOf, mainPathChanged, rebaseStorages } from "./hauptablage-ort";
import { pathInfo, type GraphSnapshot } from "../graph/pull";
import { applySnapshot, emptyState } from "../graph/map";
import { onAppLog } from "../platform/applog";
import type { State, StorageLocation } from "./types";

const URL = "https://firma.sharepoint.com/sites/Projekte/Freigegebene Dokumente";
const main: StorageLocation = { kind: "sharepoint", site: "Projekte", library: "Dokumente", url: URL, path: "Extern/Projekte", driveId: "drv", itemId: "main", crumbs: ["Projekte", "Dokumente", "Extern", "Projekte"] };

describe("Pfad der Hauptablage aus Microsoft 365", () => {
  it("parentReference.path und Name; Bibliothekswurzel leer; ohne Pfad (Delta) nichts", () => {
    expect(pathInfo({ name: "Projekte", parentReference: { id: "p", path: "/drives/drv/root:/Extern" } })).toEqual({ path: "Extern/Projekte" });
    expect(pathInfo({ name: "Projekte 2027", parentReference: { id: "p", path: "/drive/root:/Laufend/%C3%84lter" } })).toEqual({ path: "Laufend/Älter/Projekte 2027" });
    expect(pathInfo({ name: "Projekte", parentReference: { id: "r", path: "/drives/drv/root:" } })).toEqual({ path: "Projekte" });
    expect(pathInfo({ name: "root", parentReference: { driveId: "drv" } })).toEqual({ path: "" });
    expect(pathInfo({ name: "Projekte", parentReference: { id: "p", driveId: "drv" } })).toEqual({});
  });

  it("gleiche IDs, anderer Pfad = umbenannt bzw. verschoben; andere IDs nie", () => {
    expect(mainPathChanged(main, { driveId: "drv", itemId: "main", path: "Archiv/Projekte" })).toBe(true);
    expect(mainPathChanged(main, { driveId: "drv", itemId: "main", path: "extern/projekte" })).toBe(false);
    expect(mainPathChanged(main, { driveId: "drv", itemId: "anderer", path: "Archiv/Projekte" })).toBe(false);
  });

  it("Bibliotheks-Adresse aus der Adresse des Ordners", () => {
    expect(libraryUrlOf(`${URL}/Extern/Projekte`, "Extern/Projekte")).toBe(URL);
    expect(libraryUrlOf("https://firma.sharepoint.com/sites/Projekte/Freigegebene%20Dokumente/Extern/Projekte", "Extern/Projekte")).toBe(URL);
    expect(libraryUrlOf(`${URL}/Anders`, "Extern/Projekte")).toBeNull();
    expect(libraryUrlChanged(main, { path: "Extern/Projekte", webUrl: `${URL}/Extern/Projekte` })).toBe(false);
    expect(libraryUrlChanged(main, { path: "Extern/Projekte", webUrl: "https://firma.sharepoint.com/sites/Buero/Freigegebene Dokumente/Extern/Projekte" })).toBe(true);
  });
});

describe("Orte unter der Hauptablage umhängen", () => {
  const state = (): State => {
    const s = emptyState();
    s.setup = { ...s.setup!, projectsStorage: main } as State["setup"];
    s.fileRoots.push(
      { id: "root:a", kind: "project", projectId: "a", label: "A", storage: { ...main, path: "Extern/Projekte/26-001 A", itemId: undefined, crumbs: [...main.crumbs!, "26-001 A"] } },
      { id: "root:b", kind: "project", projectId: "b", label: "B", storage: { ...main, path: "Extern/Projekte/Gruppe/26-002 B", itemId: undefined } },
      { id: "company", kind: "company", label: "U", storage: { ...main, path: "Extern" }, storageFallback: { ...main } },
      { id: "root:c", kind: "project", projectId: "c", label: "C", storage: { ...main, url: "https://firma.sharepoint.com/sites/Anders/Dokumente", path: "Extern/Projekte/26-003 C" } },
    );
    s.devices = [{ id: "pc", userId: s.me, name: "PC", platform: "windows", syncs: [{ url: URL, localPath: "C:\\P", scope: "Extern/Projekte" }, { url: URL, localPath: "C:\\D" }, { url: URL, localPath: "C:\\X", scope: "Extern" }], lastSeen: "" }];
    return s;
  };

  it("Ablagen darunter (auch Rückgriff, Brotkrumen) und Sync-Bereiche darunter; Orte daneben und andere Bibliotheken nicht", () => {
    const s = state();
    const n = rebaseStorages(s, main, { ...main, path: "Archiv/Projekte" });
    expect(n).toBe(3);
    const at = (id: string) => s.fileRoots.find((r) => r.id === id)!;
    expect(at("root:a").storage).toMatchObject({ path: "Archiv/Projekte/26-001 A", crumbs: ["Projekte", "Dokumente", "Archiv", "Projekte", "26-001 A"] });
    expect(at("root:a").location).toContain("26-001 A");
    expect(at("root:b").storage!.path).toBe("Archiv/Projekte/Gruppe/26-002 B");
    expect(at("company").storage!.path).toBe("Extern");
    expect(at("company").storageFallback!.path).toBe("Archiv/Projekte");
    expect(at("root:c").storage!.path).toBe("Extern/Projekte/26-003 C");
    expect(s.devices![0]!.syncs.map((x) => x.scope)).toEqual(["Archiv/Projekte", undefined, "Extern"]);
  });

  it("Abgleich ohne Fundort der Einrichtung: `mainAt` mit neuem Pfad hängt um, einmal ins Protokoll; Adresse der Site geändert nur ins Protokoll", () => {
    const s = state();
    const log: string[] = [];
    const off = onAppLog((level, text) => void log.push(`${level} ${text}`));
    const snap = (path: string, webUrl = `${URL}/${path}`): GraphSnapshot =>
      ({
        at: "2026-12-17T12:12:08Z",
        me: { id: "aad-flo", displayName: "F", mail: "f@firma.example" },
        organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example" }] },
        mailboxes: [],
        calendars: [],
        contacts: [],
        docs: {},
        projectsDrive: { driveId: "drv", folderId: "main", folders: [], metas: {}, mainAt: { path, webUrl } },
      }) as unknown as GraphSnapshot;
    applySnapshot(s, snap("Extern/Projekte"));
    expect(s.setup!.projectsStorage.path).toBe("Extern/Projekte");
    applySnapshot(s, snap("Archiv/Projekte"));
    expect(s.setup!.projectsStorage).toMatchObject({ path: "Archiv/Projekte", itemId: "main", crumbs: ["Projekte", "Dokumente", "Archiv", "Projekte"] });
    expect(s.fileRoots.find((r) => r.id === "root:a")!.storage!.path).toBe("Archiv/Projekte/26-001 A");
    applySnapshot(s, snap("Archiv/Projekte"));
    expect(log.filter((l) => l.includes("[ablage] Hauptablage umbenannt bzw. verschoben – Pfade neu zugeordnet (3 Ablagen)"))).toHaveLength(1);
    const other = "https://firma.sharepoint.com/sites/Buero/Freigegebene Dokumente/Archiv/Projekte";
    applySnapshot(s, snap("Archiv/Projekte", other));
    applySnapshot(s, snap("Archiv/Projekte", other));
    expect(s.setup!.projectsStorage.url).toBe(URL);
    expect(log.filter((l) => l.includes("Bibliotheks-Adresse der Hauptablage geändert"))).toHaveLength(1);
    expect(log.some((l) => l.includes("Buero") || l.includes("Archiv"))).toBe(false);
    off();
  });
});
