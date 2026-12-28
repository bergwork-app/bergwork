// Von Hand geänderte Bergwork-Dateien lesen und je Feld prüfen (domain/doc-read.ts; Vertrag: graph/dateien-von-hand.contract.test.ts)

import { describe, expect, it } from "vitest";
import { checkDoc, parseDocBytes, parseDocText } from "./doc-read";

const enc = (s: string) => new TextEncoder().encode(s);
const utf16 = (s: string, be = false) => {
  const out = new Uint8Array(2 + s.length * 2);
  out.set(be ? [0xfe, 0xff] : [0xff, 0xfe]);
  for (let i = 0; i < s.length; i += 1) {
    const [lo, hi] = [s.charCodeAt(i) & 0xff, s.charCodeAt(i) >> 8];
    out[2 + i * 2] = be ? hi : lo;
    out[3 + i * 2] = be ? lo : hi;
  }
  return out;
};

describe("parseDoc", () => {
  it("UTF-8, UTF-8 mit BOM, UTF-16 LE/BE, Windows-1252 (Umlaute)", () => {
    const t = '{"name":"Grüße"}';
    expect(parseDocBytes(enc(t))).toEqual({ ok: true, doc: { name: "Grüße" } });
    expect(parseDocBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...enc(t)]))).toEqual({ ok: true, doc: { name: "Grüße" } });
    expect(parseDocBytes(utf16(t))).toEqual({ ok: true, doc: { name: "Grüße" } });
    expect(parseDocBytes(utf16(t, true))).toEqual({ ok: true, doc: { name: "Grüße" } });
    expect(parseDocBytes(new Uint8Array([...enc('{"name":"Gr'), 0xfc, ...enc('n"}')]))).toEqual({ ok: true, doc: { name: "Grün" } });
  });

  it("leer, kaputt, kein Objekt: unlesbar mit Grund", () => {
    expect(parseDocText("")).toMatchObject({ ok: false, problem: "empty" });
    expect(parseDocText("  \n")).toMatchObject({ ok: false, problem: "empty" });
    expect(parseDocText('{"a": 1 "b": 2}')).toMatchObject({ ok: false, problem: "syntax" });
    expect(parseDocText("[1]")).toMatchObject({ ok: false, problem: "notObject" });
    expect(parseDocText("null")).toMatchObject({ ok: false, problem: "notObject" });
    expect(parseDocText("﻿{}")).toEqual({ ok: true, doc: {} });
  });
});

describe("checkDoc", () => {
  const known = { id: "p-1", memberIds: ["u-1"], variables: [{ key: "a", value: "x" }], roles: [], m365: {}, costCenter: "K1" };

  it("gültig gilt, unbekannte Felder bleiben, optionales Feld gelöscht = geleert", () => {
    const doc = { ...known, memberIds: ["u-1", "u-2"], zukunft: { x: 1 } } as Record<string, unknown>;
    delete doc.costCenter;
    const c = checkDoc("projekt.json", doc, known);
    expect(c.invalid).toEqual([]);
    expect(c.doc).toEqual(doc);
  });

  it("falscher Typ und fehlendes Pflichtfeld: bekannter Wert; ohne bekannten Wert leere Liste", () => {
    const c = checkDoc("projekt.json", { id: "p-1", memberIds: "alle", roles: [], m365: {}, costCenter: 5 }, known);
    expect(c.invalid).toEqual(["memberIds", "variables", "costCenter"]);
    expect(c.doc.memberIds).toEqual(["u-1"]);
    expect(c.doc.variables).toEqual(known.variables);
    expect(c.doc.costCenter).toBe("K1");
    expect(checkDoc("projekt.json", { id: "p-2", memberIds: 3, roles: [], m365: {}, variables: [] }, null).doc.memberIds).toEqual([]);
  });

  it("Listeneinträge einzeln: ungültige fallen weg, Zahl als Variablenwert wird Text", () => {
    const c = checkDoc("projekt.json", { ...known, memberIds: ["u-1", 7], variables: [{ key: "a", value: 12 }, { value: "ohne Schlüssel" }] }, known);
    expect(c.invalid).toEqual(["memberIds[1]", "variables[1]"]);
    expect(c.doc.memberIds).toEqual(["u-1"]);
    expect(c.doc.variables).toEqual([{ key: "a", value: "12" }]);
  });

  it("Einstellungen: Typ wie der bekannte Wert bzw. die bekannte Art", () => {
    const c = checkDoc("einrichtung.json", { company: {}, templates: [], setup: { numberScheme: 5, projectDepth: "tief", neu: "frei", currency: "CHF" } }, { setup: { numberScheme: "{yy}-{nnn}" } });
    expect(c.invalid).toEqual(["setup.numberScheme", "setup.projectDepth"]);
    expect(c.doc.setup).toEqual({ numberScheme: "{yy}-{nnn}", neu: "frei", currency: "CHF" });
    const p = checkDoc("einstellungen.json", { format: 2, "setup.workDays": "Mo-Fr", "setup.weekHours": 20, "device.d1": 5 }, { "setup.workDays": [1, 2] });
    expect(p.invalid).toEqual(["setup.workDays", "device.d1"]);
    expect(p.doc).toEqual({ format: 2, "setup.workDays": [1, 2], "setup.weekHours": 20 });
  });
});
