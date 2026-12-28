import { describe, expect, it } from "vitest";
import type { StorageLocation } from "../domain/types";
import { readingStorage, setupHomeOf, storageAtHome } from "./setup-home";

const main: StorageLocation = { kind: "sharepoint", site: "Firma", library: "Dokumente", path: "Extern/Projekte", url: "https://firma.sharepoint.com/sites/Firma/Freigegebene%20Dokumente", driveId: "d1", itemId: "i1", crumbs: ["Firma", "Dokumente", "Extern", "Projekte"] };
const file = (path: string, web = `https://firma.sharepoint.com/sites/Firma/Freigegebene%20Dokumente/${path}/.bergwork/einrichtung.json`) => ({ webUrl: web, parentReference: { driveId: "d1", path: `/drives/d1/root:/${path}/.bergwork` } });

describe("Hauptablage aus dem Fundort der Einrichtung (Wahrheitsquellen #8)", () => {
  it("Fundort: IDs aus dem Anker, Pfad aus dem Ordner über .bergwork; ältere Lagen nicht", () => {
    expect(setupHomeOf("d1/i1", file("Extern/Projekte"))).toEqual({ driveId: "d1", itemId: "i1", path: "Extern/Projekte", libraryUrl: "https://firma.sharepoint.com/sites/Firma/Freigegebene Dokumente" });
    expect(setupHomeOf("d1/i1", file("Archiv%202026/Projekte"))?.path).toBe("Archiv 2026/Projekte");
    expect(setupHomeOf("d1/i1", { parentReference: { path: "/drives/d1/root:/.bergwork" } })).toEqual({ driveId: "d1", itemId: "i1", path: "" });
    expect(setupHomeOf("d1/i1", { parentReference: { path: "/drive/root:/Extern/Projekte/.bergwork" } })?.path).toBe("Extern/Projekte");
    expect(setupHomeOf("approot", file("x"))).toBeNull();
    expect(setupHomeOf("team:t1", file("x"))).toBeNull();
    expect(setupHomeOf("d1/i1", { parentReference: { path: "/drive/root:/Apps/bergwork" } })).toBeNull();
  });

  it("im Explorer verschoben: gleiche ID, neuer Pfad und Brotkrumen; gleicher Ort ändert nichts", () => {
    const home = setupHomeOf("d1/i1", file("Archiv/Projekte"))!;
    expect(storageAtHome(main, home)).toEqual({ ...main, path: "Archiv/Projekte", crumbs: ["Firma", "Dokumente", "Archiv", "Projekte"] });
    expect(storageAtHome(main, setupHomeOf("d1/i1", file("Extern/Projekte"))!)).toBeNull();
    // Netzlaufwerk liest das Gerät selbst
    expect(storageAtHome({ ...main, kind: "network" }, home)).toBeNull();
  });

  it("frühe Hauptablage ohne IDs bekommt sie (gleicher Pfad); ein anderer Ordner wird nie still übernommen", () => {
    const { driveId: _d, itemId: _i, ...noIds } = main;
    void _d;
    void _i;
    expect(storageAtHome(noIds, setupHomeOf("d1/i1", file("Extern/Projekte"))!)).toMatchObject({ driveId: "d1", itemId: "i1", url: main.url });
    expect(storageAtHome(noIds, setupHomeOf("d1/i7", file("Anderswo"))!)).toBeNull();
    const other = setupHomeOf("d2/i9", { webUrl: "https://firma.sharepoint.com/sites/Neu/Dokumente/Projekte/.bergwork/einrichtung.json", parentReference: { path: "/drives/d2/root:/Projekte/.bergwork" } })!;
    expect(other.libraryUrl).toBe("https://firma.sharepoint.com/sites/Neu/Dokumente");
    expect(storageAtHome(main, other)).toBeNull();
  });

  it("Einlesen der Projekte: nie mitten im Ablagewechsel (gemerkter Ort mit anderen IDs bleibt)", () => {
    const old = setupHomeOf("d1/i0", file("Alt/Projekte"))!;
    expect(readingStorage(main, old)).toBe(main);
    const moved = setupHomeOf("d1/i1", file("Archiv/Projekte"))!;
    expect(readingStorage(main, moved)?.path).toBe("Archiv/Projekte");
    expect(readingStorage(main, null)).toBe(main);
  });
});
