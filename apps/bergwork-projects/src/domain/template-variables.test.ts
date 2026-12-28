// #284: Eigenschaften direkt in der Vorlage und beim Projekt anlegen – Schlüssel, Umbenennen, Vererbung.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { addTemplateVariable, freeVariableKey, instantiate, renameTemplateVariable, withExtraVariables } from "./templates";
import type { ProjectTemplate, State } from "./types";
import { companySetup } from "./workspace";

function emptyTemplate(s: State, id = "tpl-x"): ProjectTemplate {
  const t: ProjectTemplate = { id, name: "X", description: "", icon: "file", version: 1, createdAt: "2026-11-30T10:00:00Z", createdBy: s.me, active: true, folders: [], buckets: [], tasks: [], variables: [], roles: [], mailDrafts: [] };
  s.templates.push(t);
  return t;
}

describe("Eigenschaften in der Vorlage (#284)", () => {
  it("hinzufügen vergibt eindeutige Schlüssel", () => {
    const s = seed();
    const t = emptyTemplate(s);
    expect(addTemplateVariable(t, "Neue Eigenschaft")).toBe("neue_eigenschaft");
    expect(addTemplateVariable(t, "Neue Eigenschaft")).toBe("neue_eigenschaft_2");
    expect(addTemplateVariable(t, "Größe", "number")).toBe("groesse");
    expect(t.variables.map((v) => v.type)).toEqual(["text", "text", "number"]);
    expect(freeVariableKey("???", [])).toBe("eigenschaft");
  });

  it("umbenennen: Schlüssel folgt dem Namen, Platzhalter in Entwurf und Notizseite ziehen mit", () => {
    const s = seed();
    const t = emptyTemplate(s);
    addTemplateVariable(t, "Neue Eigenschaft");
    t.mailDrafts.push({ to: "", subject: "Betreff f{variables.neue_eigenschaft}", body: "Wert: f{variablen.neue_eigenschaft}" });
    t.notesPage = { title: "Start", text: "- f{variables.neue_eigenschaft}" };
    expect(renameTemplateVariable(s, t, 0, "  Bereich Nord ")).toBe(true);
    expect(t.variables[0]).toMatchObject({ key: "bereich_nord", label: "Bereich Nord" });
    expect(t.mailDrafts[0]!.subject).toBe("Betreff f{variables.bereich_nord}");
    expect(t.mailDrafts[0]!.body).toBe("Wert: f{variables.bereich_nord}");
    expect(t.notesPage.text).toBe("- f{variables.bereich_nord}");
    // leerer Name wird abgelehnt
    expect(renameTemplateVariable(s, t, 0, "  ")).toBe(false);
    expect(t.variables[0]!.label).toBe("Bereich Nord");
  });

  it("umbenennen: auch Aufgaben (Titel, Notiz, Checkliste) und Ordnernamen der Vorlage ziehen mit (Wache 13:38)", () => {
    const s = seed();
    const t = emptyTemplate(s);
    addTemplateVariable(t, "Neue Eigenschaft");
    t.folders.push({ name: "Akte f{variables.neue_eigenschaft}", children: [{ name: "Unter f{variables.neue_eigenschaft}", children: [] }, { name: "Fest", children: [] }] });
    t.tasks.push({ title: "Prüfen f{variables.neue_eigenschaft}", bucket: 0, color: "none", notes: "Notiz f{variables.neue_eigenschaft}", checklist: ["Punkt f{variables.neue_eigenschaft}", "ohne"] } as unknown as ProjectTemplate["tasks"][number]);
    expect(renameTemplateVariable(s, t, 0, "Bereich Nord")).toBe(true);
    const json = JSON.stringify({ folders: t.folders, tasks: t.tasks });
    expect(json).not.toContain("neue_eigenschaft");
    expect(t.folders[0]!.name).toBe("Akte f{variables.bereich_nord}");
    expect(t.folders[0]!.children[0]!.name).toBe("Unter f{variables.bereich_nord}");
    expect(t.folders[0]!.children[1]!.name).toBe("Fest");
    expect(json).toContain("Punkt f{variables.bereich_nord}");
    expect(json).toContain("Notiz f{variables.bereich_nord}");
  });

  it("umbenennen: Schlüssel bleibt, sobald ein Projekt aus der Vorlage oder die Termin-Eigenschaft ihn nutzt", () => {
    const s = seed();
    const t = emptyTemplate(s);
    addTemplateVariable(t, "Kennung");
    addTemplateVariable(t, "Stichtag", "date");
    instantiate(s, { templateId: t.id, name: "Aus X", number: "", ownerId: s.me });
    renameTemplateVariable(s, t, 0, "Kennzahl");
    expect(t.variables[0]).toMatchObject({ key: "kennung", label: "Kennzahl" });

    const u = emptyTemplate(s, "tpl-y");
    addTemplateVariable(u, "Stichtag", "date");
    s.setup = { ...companySetup(s), deadlineVariable: "stichtag" };
    renameTemplateVariable(s, u, 0, "Abgabe");
    expect(u.variables[0]).toMatchObject({ key: "stichtag", label: "Abgabe" });
  });

  it("neues Projekt aus der Vorlage erbt die angelegte Eigenschaft samt eingetragenem Wert", () => {
    const s = seed();
    const t = emptyTemplate(s);
    const key = addTemplateVariable(t, "Kennung");
    t.variables[0]!.required = true;
    const id = instantiate(s, { templateId: t.id, name: "Mit Kennung", number: "", ownerId: s.me, variables: { [key]: "A-7" } });
    const p = s.projects.find((x) => x.id === id)!;
    expect(p.variables).toEqual([{ key: "kennung", label: "Kennung", type: "text", value: "A-7", required: true }]);
  });
});

describe("eigene Eigenschaften beim Projekt anlegen (#284)", () => {
  it("hängen sich an die geerbten an, Schlüssel eindeutig, ohne Namen weggelassen", () => {
    const out = withExtraVariables(
      [{ key: "kennung", label: "Kennung", type: "text", value: "" }],
      [
        { label: "Kennung", type: "number", value: "3" },
        { label: "  ", type: "text", value: "verworfen" },
        { label: "Fertig am", type: "date", value: "2026-12-01" },
      ],
    );
    expect(out.map((v) => [v.key, v.label, v.type, v.value])).toEqual([
      ["kennung", "Kennung", "text", ""],
      ["kennung_2", "Kennung", "number", "3"],
      ["fertig_am", "Fertig am", "date", "2026-12-01"],
    ]);
  });

  it("auch ohne Vorlage landen sie im neuen Projekt", () => {
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "Leer mit Feld", number: "", ownerId: s.me, extraVariables: [{ label: "Bereich", type: "text", value: "Nord" }] });
    expect(s.projects.find((x) => x.id === id)!.variables).toEqual([{ key: "bereich", label: "Bereich", type: "text", value: "Nord" }]);
  });
});
