import { describe, expect, it } from "vitest";
import { CLASH, merge3, overlay, sameJson } from "./doc-merge";

describe("Dreiwege-Zusammenführen der Bergwork-Dateien", () => {
  it("Variablen je Schlüssel: verschiedene Einträge bleiben beide, derselbe verschieden ist Widerspruch", () => {
    const base = [{ key: "a", value: "1" }, { key: "b", value: "2" }];
    const local = [{ key: "a", value: "1" }, { key: "b", value: "M" }];
    const remote = [{ key: "a", value: "F" }, { key: "b", value: "2" }];
    expect(merge3(base, local, remote)).toEqual([{ key: "a", value: "F" }, { key: "b", value: "M" }]);
    expect(merge3(base, [{ key: "a", value: "X" }, base[1]], remote)).toBe(CLASH);
  });

  it("Listen von IDs als Menge: Zugänge und Abgänge beider Seiten", () => {
    expect(merge3(["u1", "u2"], ["u1", "u2", "u3"], ["u2", "u4"])).toEqual(["u2", "u4", "u3"]);
  });

  it("Einträge mit Zeitstempel: beide geändert → neuerer gewinnt; Löschen gegen Ändern → Änderung bleibt", () => {
    const base = { "<m1>": { by: "f", at: "2026-11-01" } };
    expect(merge3(base, { "<m1>": { by: "m", at: "2026-11-03" } }, { "<m1>": { by: "f", at: "2026-11-02", removed: true } })).toEqual({ "<m1>": { by: "m", at: "2026-11-03" } });
    const comments = [{ id: "c1", text: "a", at: "1" }];
    expect(merge3(comments, [], [{ id: "c1", text: "b", at: "2" }])).toEqual([{ id: "c1", text: "b", at: "2" }]);
    expect(merge3(comments, [], comments)).toEqual([]);
  });

  it("Schlüsselreihenfolge zählt nicht", () => {
    expect(sameJson({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
  });

  it("Liste ohne Schlüssel, andere Seite hat nur Felder einer neueren Fassung ergänzt: eigene Liste, fremde Felder bleiben", () => {
    // Ordnerbaum der Vorlage (Einträge ohne id/key/graphId); 0.1.23 ergänzt `color`, 0.1.22 benennt einen Ordner um
    const base = [{ name: "Pläne" }, { name: "Post", role: "mail" }];
    const remote = [{ name: "Pläne", color: "blau" }, { name: "Post", role: "mail", color: "rot" }];
    // Eintrag ergänzt
    expect(merge3(base, [...base, { name: "Fotos" }], remote)).toEqual([...remote, { name: "Fotos" }]);
    // gleiche Länge: an Ort und Stelle geändert → Feld der neueren Fassung bleibt an dieser Stelle
    expect(merge3(base, [{ name: "Planung" }, { name: "Post", role: "mail" }], remote)).toEqual([{ name: "Planung", color: "blau" }, { name: "Post", role: "mail", color: "rot" }]);
    // umsortiert: Einträge über den Inhalt
    expect(merge3(base, [base[1], base[0]], remote)).toEqual([remote[1], remote[0]]);
  });

  it("Liste ohne Schlüssel, nicht sicher zuzuordnen: Widerspruch bleibt (nie still verworfen)", () => {
    const base = [{ name: "Pläne" }, { name: "Post" }];
    // beide Seiten haben bekannte Felder geändert
    expect(merge3(base, [{ name: "Planung" }, base[1]], [{ name: "Zeichnungen", color: "blau" }, base[1]])).toBe(CLASH);
    // umbenannt und zugleich ergänzt bzw. gelöscht, die andere Seite hat an diesem Eintrag ein neues Feld
    const remote = [{ name: "Pläne", color: "blau" }, { name: "Post" }];
    expect(merge3(base, [{ name: "Planung" }, base[1], { name: "Fotos" }], remote)).toBe(CLASH);
    expect(merge3(base, [base[1]], remote)).toBe(CLASH);
    // gelöscht ohne fremdes Feld daran: kein Widerspruch
    expect(merge3(base, [base[0]], remote)).toEqual([remote[0]]);
  });

  it("Liste ohne Schlüssel bei unverändertem ETag: Unbekanntes einer neueren Fassung bleibt an den Einträgen", () => {
    const base = [{ name: "Pläne" }, { name: "Post" }];
    const remote = [{ name: "Pläne", color: "blau" }, { name: "Post" }];
    expect(overlay(base, [{ name: "Pläne" }, { name: "Post" }, { name: "Neu" }], remote)).toEqual([{ name: "Pläne", color: "blau" }, { name: "Post" }, { name: "Neu" }]);
  });
});
