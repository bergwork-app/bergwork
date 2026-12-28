// #296 (Rückmeldung 03.12.2026: Unterordner beim Anlegen von Projekten prüfen): Vorlagenordner mit
// Platzhaltern. Ein eingesetzter Wert darf keinen Ordnernamen erzeugen, den Windows, OneDrive oder SharePoint ablehnen
// oder anders anlegen: „/“ und „\“ hätten auf der Platte zwei Ebenen statt einer erzeugt (Flurstück „1287/4“), „:“
// lehnt Windows ab, einen Punkt am Ende schneidet es still ab (danach zwei Ordner im Zustand).
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { instantiate } from "./templates";
import { validateName } from "./files";
import type { ProjectTemplate, State, TemplateFolder } from "./types";

const f = (name: string, ...children: TemplateFolder[]): TemplateFolder => ({ name, children });

function template(s: State): ProjectTemplate {
  const t: ProjectTemplate = {
    id: "tpl-296",
    name: "Unterordner",
    description: "",
    icon: "file",
    version: 1,
    createdAt: "2026-12-03T10:00:00Z",
    createdBy: s.me,
    active: true,
    folders: [
      f("01_Grundlagen", f("Flst. f{variablen.flurstueck}", f("Leer")), f("Auftraggeber f{variablen.auftraggeber}")),
      f("02_Pläne", f("02_Pläne", f("02_Pläne"))),
      f("03 f{variablen.fehlt}"),
    ],
    buckets: [],
    tasks: [],
    variables: [
      { key: "flurstueck", label: "Flurstück", type: "text", value: "" },
      { key: "auftraggeber", label: "Auftraggeber", type: "text", value: "" },
      { key: "fehlt", label: "Fehlt", type: "text", value: "" },
    ],
    roles: [],
    mailDrafts: [],
  };
  s.templates.push(t);
  return t;
}

describe("Projekt aus Vorlage mit Unterordnern (#296)", () => {
  it("eingesetzte Werte ergeben gültige Ordnernamen auf genau einer Ebene; Baum vollständig, leere und gleichnamige Ordner inklusive", () => {
    const s = seed();
    template(s);
    instantiate(s, { id: "p-296", templateId: "tpl-296", name: "Neubau Uferweg", number: "26-296", ownerId: s.me, memberIds: [], roleContacts: {}, variables: { flurstueck: "1287/4", auftraggeber: 'Bau: Müller "Nord" GmbH.' } });
    const root = "root:p-296";
    const nodes = s.files.filter((x) => x.rootId === root && x.kind === "folder");
    const path = (id: string | null): string => {
      const n = nodes.find((x) => x.id === id)!;
      return n.parentId ? `${path(n.parentId)}/${n.name}` : n.name;
    };
    const paths = nodes.map((n) => path(n.id)).sort();
    expect(paths).toEqual([
      "01_Grundlagen",
      "01_Grundlagen/Auftraggeber Bau Müller Nord GmbH",
      "01_Grundlagen/Flst. 1287 4",
      "01_Grundlagen/Flst. 1287 4/Leer",
      "02_Pläne",
      "02_Pläne/02_Pläne",
      "02_Pläne/02_Pläne/02_Pläne",
      "03 f{variablen.fehlt}",
    ]);
    for (const n of nodes) expect(validateName(n.name), n.name).toBeNull();
    for (const n of nodes) expect(n.name.endsWith("."), n.name).toBe(false);
  });
});
