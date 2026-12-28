import { afterEach, describe, expect, it } from "vitest";
import { compareVersions, docFileOf, newerDoc, setAppVersion } from "./doc-format";
import { merge3, overlay } from "./doc-merge";

afterEach(() => setAppVersion(""));

describe("Versionsschutz geteilter Dateien", () => {
  it("vergleicht Fassungen numerisch", () => {
    expect(compareVersions("0.1.20", "0.1.9")).toBe(1);
    expect(compareVersions("0.1.19", "0.1.19")).toBe(0);
    expect(compareVersions("0.1.19", "0.2.0")).toBe(-1);
    expect(compareVersions("0.1.21-test", "0.1.21")).toBe(0);
  });

  it("erkennt die Datei am Pfad", () => {
    expect(docFileOf("/drives/d/items/i:/.bergwork/projekt.json")).toBe("projekt.json");
    expect(docFileOf("/me/drive/special/approot:/einstellungen.json")).toBe("einstellungen.json");
    expect(docFileOf("/drives/d/items/i:/.bergwork/vorschlaege.json")).toBeUndefined();
  });

  it("minApp: nur Fassungen darunter dürfen nicht schreiben; ohne bekannte Fassung zählt nur das Format", () => {
    const doc = { format: 1, minApp: "0.1.21" };
    expect(newerDoc(doc, "projekt.json")).toBeNull();
    setAppVersion("0.1.20");
    expect(newerDoc(doc, "projekt.json")).toEqual({ file: "projekt.json", minApp: "0.1.21" });
    setAppVersion("0.1.21");
    expect(newerDoc(doc, "projekt.json")).toBeNull();
  });

  it("höhere Bauart: nicht lesbar; einstellungen.json kennt Format 2", () => {
    expect(newerDoc({ format: 2 }, "projekt.json")).toMatchObject({ unreadable: true });
    expect(newerDoc({ format: 2 }, "einstellungen.json")).toBeNull();
    expect(newerDoc({ format: 3 }, "einstellungen.json")).toMatchObject({ unreadable: true });
    expect(newerDoc(null, "projekt.json")).toBeNull();
  });
});

describe("Schreiben ohne fremde Änderung: eigene Fassung, Unbekanntes bleibt", () => {
  it("unbekannte Felder oben, verschachtelt und in Einträgen bleiben; Entferntes bleibt entfernt", () => {
    const base = { a: 1, b: { x: 1, weg: 1 }, list: [{ key: "v1", value: "alt" }] };
    const local = { a: 2, b: { x: 2 }, list: [{ key: "v1", value: "neu" }] };
    const remote = { a: 1, b: { x: 1, weg: 1, neu: "n" }, list: [{ key: "v1", value: "alt", formel: "f" }], zukunft: true };
    expect(overlay(base, local, remote)).toEqual({ a: 2, b: { x: 2, neu: "n" }, list: [{ key: "v1", value: "neu", formel: "f" }], zukunft: true });
  });

  it("Dreiwege behält Felder, die die Basis nicht kennt", () => {
    const base = { x: 1 };
    const local = { x: 2 };
    const remote = { x: 1, neu: "n" };
    expect(merge3(base, local, remote)).toEqual({ x: 2, neu: "n" });
  });
});
