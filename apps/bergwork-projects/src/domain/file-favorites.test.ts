// Datei-Favoriten übers Konto (Wahrheitsquellen-Plan Schritt 12, Karte #50): ein Favorit am PC ist am Laptop da, obwohl
// jedes Gerät eigene Knoten-IDs hat; Ordner nur dieses Geräts behalten den Favoriten am Knoten.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { createFile, createFolder, projectRootId } from "./files";
import { adoptDeviceFavorites, favoriteKey, favoritesOf, isFavorite, missingFavorites, setFavorite } from "./file-favorites";
import type { State } from "./types";

const P = "p-uferbogen";
const R = projectRootId(P);

/** Ein Gerät mit eigenem Ordner „Pläne/A.pdf“ im Projekt (eigene, zufällige Knoten-IDs) */
function device(): { s: State; file: ID } {
  const s = seed();
  s.files = s.files.filter((f) => f.rootId !== R);
  const folder = createFolder(s, R, null, "Pläne");
  const file = createFile(s, { rootId: R, parentId: folder.id, name: "A.pdf", content: { type: "text", text: "" } });
  return { s, file: file.id };
}
type ID = string;

describe("Datei-Favoriten übers Konto", () => {
  it("am PC angeheftet → am Laptop (andere Knoten-IDs) im Schnellzugriff; Lösen am Laptop gilt am PC", () => {
    const pc = device();
    const laptop = device();
    expect(pc.file).not.toBe(laptop.file);
    setFavorite(pc.s, [pc.file], true);
    expect(pc.s.personalSetup![pc.s.me]!.fileFavorites).toEqual([`project:${P}|Pläne/A.pdf`]);
    // nicht mehr am Knoten (sonst bliebe er am PC, wenn der Laptop ihn löst)
    expect(pc.s.files.find((f) => f.id === pc.file)!.favorite).toBeUndefined();
    // Konto-Einstellung kommt am Laptop an
    laptop.s.personalSetup = { ...laptop.s.personalSetup, [laptop.s.me]: { ...pc.s.personalSetup![pc.s.me]! } };
    expect(favoritesOf(laptop.s, [R]).map((f) => f.id)).toEqual([laptop.file]);
    expect(isFavorite(laptop.s, laptop.s.files.find((f) => f.id === laptop.file)!)).toBe(true);
    setFavorite(laptop.s, [laptop.file], false);
    pc.s.personalSetup = { ...pc.s.personalSetup, [pc.s.me]: { ...laptop.s.personalSetup![laptop.s.me]! } };
    expect(favoritesOf(pc.s, [R])).toEqual([]);
  });

  it("Ordner nie gezeigt: als fehlend gemeldet (zum Nachladen aus dem Datei-Index), nicht still weg", () => {
    const { s } = device();
    s.personalSetup = { ...s.personalSetup, [s.me]: { ...(s.personalSetup?.[s.me] ?? ({} as never)), fileFavorites: [`project:${P}|Archiv/2025/B.pdf`] } };
    expect(missingFavorites(s, [R])).toEqual([{ rootId: R, rel: "Archiv/2025/B.pdf" }]);
  });

  it("vor 0.1.21 am Knoten gemerkt: einmal ins Konto übernommen (nur ergänzt); Ordner nur dieses Geräts bleiben am Knoten", () => {
    const { s, file } = device();
    s.files.find((f) => f.id === file)!.favorite = true;
    s.personalSetup = { ...s.personalSetup, [s.me]: { ...(s.personalSetup?.[s.me] ?? ({} as never)), fileFavorites: ["company|Vorlagen"] } };
    expect(adoptDeviceFavorites(s)).toBe(1);
    expect(s.personalSetup![s.me]!.fileFavorites).toEqual(["company|Vorlagen", `project:${P}|Pläne/A.pdf`]);
    expect(adoptDeviceFavorites(s)).toBe(0);
    // Laufwerk/Download: kein Schlüssel übers Konto
    const drive = { ...s.fileRoots.find((r) => r.id === R)!, id: "root:drive:x", drive: { volume: "v", name: "USB", kind: "removable" as const } };
    s.fileRoots.push(drive);
    const usb = createFile(s, { rootId: drive.id, parentId: null, name: "C.pdf", content: { type: "text", text: "" } });
    expect(favoriteKey(s, usb)).toBeNull();
    setFavorite(s, [usb.id], true);
    expect(s.files.find((f) => f.id === usb.id)!.favorite).toBe(true);
  });
});
