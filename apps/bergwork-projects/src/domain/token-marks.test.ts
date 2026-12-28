// f{} im Entwurf (Rückmeldung 20.11.: im Entwurf schon den fertigen Wert sehen und mit einem Klick, dass er aus f{} kommt)

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { describeToken, setTokenValue, tokenGaps } from "./templates";
import { insertValue, markAt, resolveTyped, shiftMarks } from "./token-marks";
import { filledMarks } from "./refill";

describe("Marken wandern beim Tippen mit", () => {
  const marks = [{ start: 6, end: 10, token: "project.name" }];
  it("davor tippen verschiebt, dahinter bleibt, hinein tippen macht normalen Text", () => {
    expect(shiftMarks(marks, "Hallo Haus!", "Hallo, Haus!")).toEqual([{ start: 7, end: 11, token: "project.name" }]);
    expect(shiftMarks(marks, "Hallo Haus!", "Hallo Haus!!")).toEqual(marks);
    expect(shiftMarks(marks, "Hallo Haus!", "Hallo Hxaus!")).toEqual([]);
    expect(shiftMarks(marks, "Hallo Haus!", "Hallo Hau!")).toEqual([]);
  });
  it("Wert einsetzen merkt die Stelle", () => {
    const r = insertValue("Projekt: ", [], 9, 9, "Sonnenhain", "project.name");
    expect(r).toEqual({ text: "Projekt: Sonnenhain", marks: [{ start: 9, end: 19, token: "project.name" }] });
    expect(markAt(r.marks, 12)?.token).toBe("project.name");
    expect(markAt(r.marks, 3)).toBeUndefined();
  });
});

describe("getippte Platzhalter sofort aufgelöst, Lücken sichtbar", () => {
  it("mit Wert → Wert + Marke; ohne Wert → bleibt als Lücke; \\f{} bleibt wörtlich", () => {
    const s = seed();
    const p = s.projects[0]!;
    p.number = "";
    const ctx = { project: p, state: s };
    const r = resolveTyped("Zu f{projekt.name} (Nr. f{projekt.nummer}) \\f{x}", [], ctx);
    expect(r.text).toBe(`Zu ${p.name} (Nr. f{projekt.nummer}) \\f{x}`);
    expect(r.marks).toEqual([{ start: 3, end: 3 + p.name.length, token: "projekt.name" }]);
    const gaps = tokenGaps(r.text, ctx);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.info).toMatchObject({ key: "project.number", status: "empty", origin: { kind: "project", field: "number" } });
    // nachtragen → nächstes Auflösen setzt ein
    expect(setTokenValue(s, p.id, gaps[0]!.info.origin, "26-099")).toBe(true);
    expect(resolveTyped(r.text, r.marks, { project: p, state: s }).text).toBe(`Zu ${p.name} (Nr. 26-099) \\f{x}`);
  });
  it("Herkunft: Projekt, Variable, Rolle, ich, unbekannt", () => {
    const s = seed();
    const p = s.projects.find((x) => x.variables.length && x.roles.length)!;
    const ctx = { project: p, state: s };
    expect(describeToken("projekt.name", ctx)).toMatchObject({ display: "f{projekt.name}", status: "ok", value: p.name, origin: { kind: "project", field: "name" } });
    expect(describeToken(`variablen.${p.variables[0]!.key}`, ctx).origin).toEqual({ kind: "variable", key: p.variables[0]!.key });
    expect(describeToken(`rollen.${p.roles[0]!.key}.email`, ctx).origin).toEqual({ kind: "role", key: p.roles[0]!.key, field: "email" });
    expect(describeToken("ich.name", ctx)).toMatchObject({ status: "ok", origin: { kind: "me", field: "name" } });
    expect(describeToken("gibts.nicht", ctx)).toMatchObject({ status: "unknown", origin: { kind: "unknown" } });
  });
});

describe("Entwurf aus Vorlage: eingesetzte Werte wiederfinden", () => {
  const source = "Hallo f{roles.client.name},\nzu f{project.title}: f{project.number}";
  const values = ["Frau Meier", "26-014 Sonnenhain", "f{project.number}"];
  it("unveränderter Entwurf: alle Werte, Lücke (roher Platzhalter) nicht als Wert", () => {
    const text = "Hallo Frau Meier,\nzu 26-014 Sonnenhain: f{project.number}";
    expect(filledMarks(source, values, text)).toEqual([
      { start: 6, end: 16, token: "roles.client.name" },
      { start: 21, end: 38, token: "project.title" },
    ]);
  });
  it("von Hand geänderter Wert zählt nicht mehr, Rest bleibt an neuer Stelle", () => {
    const text = "Liebe Frau Meier, guten Tag,\nzu 26-014 Sonnenhaim: f{project.number}";
    expect(filledMarks(source, values, text)).toEqual([{ start: 6, end: 16, token: "roles.client.name" }]);
  });
});
