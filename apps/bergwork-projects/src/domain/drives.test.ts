// „Dieser PC“ (Rückmeldung 23.11.2026): Laufwerke als Wurzeln, USB-Stick anheften und wiedererkennen, nie indizieren.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { State } from "./types";
import type { Drive } from "../platform/types";
import { browseOnly, driveHere, driveName, driveRootId, dropCopies, ortEntscheiden, ortPruefen, pinDriveFolder, setDrivePinned, setDriveSearch, substEntscheiden, substVerdacht, syncDrives, thisPcRoots } from "./drives";
import { localRoots } from "../platform/localfs";
import { rootsFor } from "./files";

const DEV = "dev-1";
const C: Drive = { path: "C:\\", label: "", letter: "C", kind: "fixed", system: true, volume: "1A2B3C4D", total: 100, free: 40 };
const STICK: Drive = { path: "E:\\", label: "AUSSENDIENST", letter: "E", kind: "removable", system: false, volume: "5E6F7A8B", total: 32, free: 20 };
const T0 = new Date("2026-11-23T08:00:00Z");

function pc(): State {
  const s = seed();
  s.devices = [...(s.devices ?? []), { id: DEV, userId: s.me, name: "PC", platform: "windows", syncs: [], lastSeen: T0.toISOString() }];
  return s;
}

describe("Dieser PC", () => {
  it("legt je Laufwerk eine Wurzel an, Name wie im Explorer, nur beim Öffnen gelesen", () => {
    const s = pc();
    expect(syncDrives(s, [C, STICK], DEV, "\\", { now: T0 })).toBe(true);
    const roots = thisPcRoots(s, DEV);
    expect(roots.map((r) => r.label)).toEqual(["Lokaler Datenträger (C:)", "AUSSENDIENST (E:)"]);
    expect(roots.every(browseOnly)).toBe(true);
    expect(localRoots(s, DEV).get(driveRootId(STICK.volume))).toBe("E:\\");
    // nicht unter den Ablagen von „Meine Dateien“ (die Laufwerke stehen im eigenen Abschnitt)
    expect(rootsFor(s, "personal", null).some((r) => r.drive)).toBe(false);
    // zweiter Abgleich ohne Änderung ändert nichts
    expect(syncDrives(s, [C, STICK], DEV, "\\", { now: T0 })).toBe(false);
  });

  it("nicht angehefteter Stick verschwindet beim Abziehen samt gespiegelter Knoten", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const id = driveRootId(STICK.volume);
    s.files.push({ id: "f1", rootId: id, parentId: null, name: "Plan.pdf", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: s.me });
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    expect(s.fileRoots.some((r) => r.id === id)).toBe(false);
    expect(s.files.some((f) => f.id === "f1")).toBe(false);
  });

  it("angehefteter Stick bleibt mit „zuletzt gesehen“ und wird unter anderem Buchstaben wiedererkannt", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const id = driveRootId(STICK.volume);
    setDrivePinned(s, id, true, DEV);
    const later = new Date("2026-11-23T12:00:00Z");
    syncDrives(s, [C], DEV, "\\", { now: later });
    const absent = s.fileRoots.find((r) => r.id === id)!;
    expect(absent.drive!.pinned).toBe(true);
    expect(absent.localPaths?.[DEV]).toBeUndefined();
    expect(absent.drive!.lastSeen).toBe(later.toISOString());
    expect(localRoots(s, DEV).has(id)).toBe(false);
    expect(thisPcRoots(s, DEV).map((r) => r.id)).toContain(id);
    // wieder eingesteckt, diesmal als F:
    syncDrives(s, [C, { ...STICK, path: "F:\\", letter: "F" }], DEV, "\\", { now: later });
    const back = s.fileRoots.filter((r) => r.drive?.volume === STICK.volume);
    expect(back).toHaveLength(1);
    expect(back[0]!.localPaths?.[DEV]).toBe("F:\\");
    expect(back[0]!.label).toBe("AUSSENDIENST (F:)");
  });

  it("angehefteter Ordner auf dem Stick folgt dem Datenträger", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const folder = pinDriveFolder(s, driveRootId(STICK.volume), "Projekte/Außendienst", "Außendienst", DEV, "\\")!;
    expect(pinDriveFolder(s, driveRootId(STICK.volume), "projekte/außendienst", "Außendienst", DEV, "\\")).toBe(folder);
    expect(localRoots(s, DEV).get(folder)).toBe("E:\\Projekte\\Außendienst");
    expect(rootsFor(s, "personal", null).some((r) => r.id === folder)).toBe(true);
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    expect(s.fileRoots.find((r) => r.id === folder)!.localPaths).toBeUndefined();
    syncDrives(s, [C, { ...STICK, path: "G:\\", letter: "G" }], DEV, "\\", { now: T0 });
    expect(localRoots(s, DEV).get(folder)).toBe("G:\\Projekte\\Außendienst");
    // lösen: Eintrag weg, Ordner auf dem Stick bleibt (keine Plattenoperation, nur Zustand)
    setDrivePinned(s, folder, false, DEV);
    expect(s.fileRoots.some((r) => r.id === folder)).toBe(false);
  });

  it("„In Suche aufnehmen“ meldet das Laufwerk als normale Ablage an", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const id = driveRootId(C.volume);
    setDriveSearch(s, id, true);
    expect(browseOnly(s.fileRoots.find((r) => r.id === id))).toBe(false);
    setDriveSearch(s, id, false);
    expect(browseOnly(s.fileRoots.find((r) => r.id === id))).toBe(true);
  });

  it("Ziehen zwischen Datenträgern kopiert, innerhalb einer Ablage verschiebt es", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const project = s.fileRoots.find((r) => r.kind === "project")!.id;
    const stick = driveRootId(STICK.volume);
    expect(dropCopies(s, [project], stick)).toBe(true);
    expect(dropCopies(s, [stick], project)).toBe(true);
    expect(dropCopies(s, [stick], stick)).toBe(false);
    expect(dropCopies(s, [project], project)).toBe(false);
  });

  it("Namen ohne Bezeichnung wie der Explorer", () => {
    expect(driveName({ name: "", kind: "removable", letter: "E" })).toBe("USB-Laufwerk (E:)");
    expect(driveName({ name: "", kind: "network", letter: "Z" })).toBe("Netzlaufwerk (Z:)");
    expect(driveName({ name: "Daten", kind: "fixed" })).toBe("Daten");
  });

  it("Web-Vorschau ohne Platte: Inhalt eines fehlenden, angehefteten Sticks bleibt", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const id = driveRootId(STICK.volume);
    setDrivePinned(s, id, true, DEV);
    s.files.push({ id: "f2", rootId: id, parentId: null, name: "Bericht.pdf", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: s.me });
    syncDrives(s, [C], DEV, "\\", { now: T0, mirror: false });
    expect(s.files.some((f) => f.id === "f2")).toBe(true);
    syncDrives(s, [C], DEV, "\\", { now: T0, mirror: true });
    expect(s.files.some((f) => f.id === "f2")).toBe(false);
  });
});

describe("Zwei Laufwerke mit derselben Kennung (#406)", () => {
  // subst X: → C:\Projekte trug vor #406 die Seriennummer von C:; Rust gibt ihm jetzt eine eigene (subst:<ZIEL>)
  const X_ALT: Drive = { path: "X:\\", label: "", letter: "X", kind: "fixed", system: false, volume: C.volume };
  const X: Drive = { ...X_ALT, volume: "subst:C:\\PROJEKTE", subst: "C:\\Projekte" };
  const pfad = (s: State, id: string) => s.fileRoots.find((r) => r.id === id)?.localPaths?.[DEV];

  it("Rotprobe: gleiche Seriennummer – nie „das letzte gewinnt“, Buchstabe und bisheriger Pfad entscheiden", () => {
    const s = pc();
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    const docs = pinDriveFolder(s, driveRootId(C.volume), "Users/muster", "muster", DEV, "\\")!;
    // vorher: X: (gleiche Nummer) ersetzte C:, C: und der Ordner zeigten auf X:\…
    syncDrives(s, [C, X_ALT], DEV, "\\", { now: T0 });
    expect(pfad(s, driveRootId(C.volume))).toBe("C:\\");
    expect(pfad(s, docs)).toBe("C:\\Users\\muster");
    expect(s.fileRoots.find((r) => r.id === driveRootId(C.volume))?.drive?.letter).toBe("C");
    // das zweite Laufwerk bekommt einen eigenen Eintrag statt den von C: zu übernehmen
    const zweit = s.fileRoots.filter((r) => r.drive && !r.drive.sub && r.drive.volume === C.volume);
    expect(zweit.map((r) => r.localPaths?.[DEV]).sort()).toEqual(["C:\\", "X:\\"]);
  });

  it("geklonte Platte: angeheftet am Buchstaben bleibt dort; unklar → nicht verbunden statt woandershin", () => {
    const D: Drive = { path: "D:\\", label: "DATEN", letter: "D", kind: "fixed", system: false, volume: "77AA77AA" };
    const E: Drive = { ...D, path: "E:\\", letter: "E" };
    const s = pc();
    syncDrives(s, [C, D], DEV, "\\", { now: T0 });
    const ort = pinDriveFolder(s, driveRootId(D.volume), "Projekte", "Projekte", DEV, "\\")!;
    syncDrives(s, [C, D, E], DEV, "\\", { now: T0 });
    syncDrives(s, [C, E, D], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe("D:\\Projekte");
    // ohne Buchstaben und ohne bisherigen Pfad lässt sich nicht entscheiden: nicht verbunden
    const r = s.fileRoots.find((x) => x.id === ort)!;
    delete r.drive!.letter;
    r.localPaths = undefined;
    r.location = undefined;
    expect(driveHere(r, [D, E], DEV)).toBeUndefined();
    syncDrives(s, [C, D, E], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
  });

  it("mit eigener Kennung (Rust #406): C: und das subst-Laufwerk sind zwei Einträge", () => {
    const s = pc();
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, driveRootId(C.volume))).toBe("C:\\");
    expect(pfad(s, driveRootId(X.volume))).toBe("X:\\");
    // am subst-Laufwerk angeheftet: bleibt dort, auch wenn derselbe Ordner unter anderem Buchstaben eingehängt wird
    const plan = pinDriveFolder(s, driveRootId(X.volume), "Plan", "Plan", DEV, "\\")!;
    syncDrives(s, [C, { ...X, path: "Y:\\", letter: "Y" }], DEV, "\\", { now: T0 });
    expect(pfad(s, plan)).toBe("Y:\\Plan");
  });

  /** Bestand vor #406: Ordner der Platte C:, der zuletzt unter X:\ lag (die Liste hatte C: durch X: ersetzt) */
  function bestand() {
    const s = pc();
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    const ort = pinDriveFolder(s, driveRootId(C.volume), "Plan", "Plan", DEV, "\\")!;
    const r = s.fileRoots.find((x) => x.id === ort)!;
    r.localPaths = { [DEV]: "X:\\Plan" };
    r.location = "X:\\Plan";
    // vor dem Fix angelegt: nicht geklärt
    delete r.drive!.geklaert;
    return { s, ort };
  }

  it("Bestand: verdächtiger Ordner bleibt nicht verbunden, bis geprüft ist, wo er liegt", () => {
    const { s, ort } = bestand();
    expect(substVerdacht(s, [C, X], DEV, "\\")).toEqual([{ rootId: ort, platte: "C:\\Plan", subst: "X:\\Plan", substVolume: X.volume, substLetter: "X" }]);
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
    expect(s.fileRoots.find((x) => x.id === ort)?.drive?.substUnklar).toBe("X");
    // auch ein weiterer Abgleich verbindet ihn nicht von selbst mit C:
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
  });

  it.each([
    ["nur unter dem subst-Laufwerk da: dorthin umhängen", false, true, "X:\\Plan"],
    ["nur auf der Platte da: bleibt auf C:", true, false, "C:\\Plan"],
    ["beides da: nicht raten, bleibt nicht verbunden", true, true, undefined],
    ["keins da: bleibt nicht verbunden", false, false, undefined],
  ] as const)("Bestand entschieden – %s (keine Datei bewegt)", (_name, platteDa, substDa, erwartet) => {
    const { s, ort } = bestand();
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    const dateien = s.files.length;
    const befunde = substVerdacht(s, [C, X], DEV, "\\").map((v) => ({ ...v, platteDa, substDa }));
    substEntscheiden(s, befunde, DEV);
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe(erwartet);
    expect(s.files.length).toBe(dateien);
    // entschieden: nie wieder verdächtigt
    if (erwartet) expect(substVerdacht(s, [C, X], DEV, "\\")).toEqual([]);
  });

  it("Rotprobe Lücke 1: Start ohne subst-Laufwerk – der Ordner springt nicht still auf C:, die Spur bleibt", () => {
    const { s, ort } = bestand();
    // erster Start nach dem Update, das Anmeldeskript hat X: noch nicht angelegt
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
    const ref = s.fileRoots.find((x) => x.id === ort)!.drive!;
    expect(ref.gemerkt?.[DEV]).toBe("X:\\Plan");
    expect(ortPruefen(s, DEV)).toEqual([{ rootId: ort, pfad: "C:\\Plan" }]);
    // auf der Platte nicht da: bleibt nicht verbunden, auch nach weiteren Abgleichen
    ortEntscheiden(s, DEV, [{ rootId: ort, pfad: "C:\\Plan", da: false }]);
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
  });

  it("Ablauf: Start ohne X:, dann erscheint X:, dann Neustart – der Ordner landet bei X:", () => {
    const { s, ort } = bestand();
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    ortEntscheiden(s, DEV, [{ rootId: ort, pfad: "C:\\Plan", da: false }]);
    // X: kommt (Anmeldeskript): über den gemerkten Pfad verdächtig, Blick auf die Platte entscheidet
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
    const v = substVerdacht(s, [C, X], DEV, "\\");
    expect(v.map((x) => x.rootId)).toEqual([ort]);
    substEntscheiden(s, v.map((x) => ({ ...x, platteDa: false, substDa: true })), DEV);
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe("X:\\Plan");
    // Neustart, X: wieder früh da: bleibt; Neustart ohne X: (noch nicht angelegt): nicht verbunden, nie C:
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe("X:\\Plan");
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe("X:\\Plan");
  });

  const D: Drive = { path: "D:\\", label: "DATEN", letter: "D", kind: "fixed", system: false, volume: "77AA77AA" };
  const auf = (d: Drive, l: string): Drive => ({ ...d, path: `${l}:\\`, letter: l });

  it("Rotprobe: externe USB-Platte (Windows meldet „fixed“) folgt jedem neuen Buchstaben, ganz und als Ordner", () => {
    const s = pc();
    syncDrives(s, [C, auf(D, "E")], DEV, "\\", { now: T0 });
    const ganz = driveRootId(D.volume);
    setDrivePinned(s, ganz, true, DEV);
    const ordner = pinDriveFolder(s, ganz, "Projekte", "Projekte", DEV, "\\")!;
    for (const l of ["F", "E", "G"]) {
      syncDrives(s, [C, auf(D, l)], DEV, "\\", { now: T0 });
      expect(pfad(s, ganz)).toBe(`${l}:\\`);
      expect(pfad(s, ordner)).toBe(`${l}:\\Projekte`);
    }
    expect(ortPruefen(s, DEV)).toEqual([]);
  });

  it("ungeklärter Bestand auf einer Festplatte: neuer Buchstabe → erst nachsehen, dann verbunden; danach geklärt", () => {
    const s = pc();
    syncDrives(s, [C, D], DEV, "\\", { now: T0 });
    const ort = pinDriveFolder(s, driveRootId(D.volume), "Projekte", "Projekte", DEV, "\\")!;
    delete s.fileRoots.find((x) => x.id === ort)!.drive!.geklaert;
    syncDrives(s, [C, auf(D, "E")], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBeUndefined();
    expect(ortPruefen(s, DEV)).toEqual([{ rootId: ort, pfad: "E:\\Projekte" }]);
    ortEntscheiden(s, DEV, [{ rootId: ort, pfad: "E:\\Projekte", da: true }]);
    syncDrives(s, [C, auf(D, "E")], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe("E:\\Projekte");
    expect(s.fileRoots.find((x) => x.id === ort)!.drive!.gemerkt).toBeUndefined();
    // jetzt geklärt: der nächste Wechsel folgt sofort
    syncDrives(s, [C, auf(D, "F")], DEV, "\\", { now: T0 });
    expect(pfad(s, ort)).toBe("F:\\Projekte");
  });

  it("USB-Stick: neuer Buchstabe ist normal, sofort verbunden (auch ungeklärt)", () => {
    const s = pc();
    syncDrives(s, [C, STICK], DEV, "\\", { now: T0 });
    const stick = pinDriveFolder(s, driveRootId(STICK.volume), "Messung", "Messung", DEV, "\\")!;
    delete s.fileRoots.find((x) => x.id === stick)!.drive!.geklaert;
    syncDrives(s, [C, { ...STICK, path: "F:\\", letter: "F" }], DEV, "\\", { now: T0 });
    expect(pfad(s, stick)).toBe("F:\\Messung");
  });

  it("Rotprobe Lücke 2: angeheftetes ganzes Laufwerk X: aus dem Bestand wird nicht still zu C:", () => {
    const s = pc();
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    // Bestand: der eine Eintrag der Platte zeigte zuletzt auf X: (subst ersetzte C: in der Liste) und wurde angeheftet
    const r = s.fileRoots.find((x) => x.id === driveRootId(C.volume))!;
    r.drive!.letter = "X";
    r.drive!.pinned = true;
    delete r.drive!.geklaert;
    r.localPaths = { [DEV]: "X:\\" };
    r.location = "X:\\";
    // Start ohne X:: nicht verbunden; C: bekommt einen eigenen Eintrag
    syncDrives(s, [C], DEV, "\\", { now: T0 });
    expect(pfad(s, r.id)).toBeUndefined();
    expect(s.fileRoots.filter((x) => x.drive && !x.drive.sub && x.localPaths?.[DEV] === "C:\\")).toHaveLength(1);
    // X: erscheint: der angeheftete Eintrag geht dorthin, kein zweiter X:-Eintrag
    syncDrives(s, [C, X], DEV, "\\", { now: T0 });
    expect(pfad(s, r.id)).toBe("X:\\");
    expect(s.fileRoots.filter((x) => x.drive && !x.drive.sub && x.localPaths?.[DEV] === "X:\\")).toHaveLength(1);
    expect(s.fileRoots.find((x) => x.id === r.id)!.drive!.pinned).toBe(true);
  });
});
