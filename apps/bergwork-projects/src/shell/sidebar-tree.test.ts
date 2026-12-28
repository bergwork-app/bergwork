// Projektleiste als Baum (Rückmeldung 20.11.2026): je Projekt-Überordner eine Gruppe (Firma zuerst, dann persönliche),
// darin Zwischenebenen nach Tiefe, einklappbar; in „Meine“ ohne leere Gruppen.

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { FolderTree } from "./Sidebar";
import { emptyState, personId } from "../graph/map";
import { applyLocalTree } from "../domain/storage-pick";
import { addProjectFolder } from "../domain/project-bases";
import type { State, StorageLocation } from "../domain/types";

const firma: StorageLocation = { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\firma" };
const privat: StorageLocation = { kind: "network", site: "", library: "", path: "", url: "\\\\nas\\privat" };

function state(): State {
  const s = emptyState();
  s.me = personId("me");
  s.company.name = "Muster GmbH";
  s.setup = { ...(s.setup as NonNullable<State["setup"]>), projectsStorage: firma, projectDepth: 1 };
  applyLocalTree(s, firma, [{ id: "2025", name: "2025", children: [{ id: "a", name: "Alpha" }] }, { id: "2026", name: "2026", children: [{ id: "b", name: "Beta" }] }, { id: "Leer", name: "Leer", children: [] }], 1);
  const { id } = addProjectFolder(s, { name: "Meine Projekte", storage: privat }) as { id: string };
  applyLocalTree(s, privat, [{ id: "g", name: "Gartenhaus" }], 0, new Date(), id);
  return s;
}

const html = (s: State, closed: Record<string, boolean> = {}, hideEmpty = false) =>
  renderToString(createElement(FolderTree, { s, projects: s.projects, hideEmpty, closed, toggle: () => {}, revealId: null, row: (p) => createElement("div", { key: p.id, "data-project": p.id }, p.name), onBaseMenu: () => {} }));
const order = (text: string, words: string[]) => words.map((w) => text.indexOf(w));

describe("Projektleiste als Baum", () => {
  it("Firma zuerst, darin Jahresgruppen mit Projekten; dann der persönliche Überordner", () => {
    const s = state();
    const out = html(s);
    // Gruppe heißt wie der Ordner (\\nas\firma → „firma“), nicht wie die Firma (steht in der Bereichszeile darüber)
    const idx = order(out, [">firma<", "2025", "Alpha", "2026", "Beta", "Meine Projekte", "Gartenhaus"]);
    expect(out).not.toContain(">Muster GmbH<");
    expect(idx.every((x) => x >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(out).toContain("Leer");
  });

  it("zugeklappte Gruppe/Überordner zeigt ihre Projekte nicht; „Meine“ blendet leere Gruppen aus", () => {
    const s = state();
    const g25 = s.projectGroups!.find((g) => g.name === "2025")!.id;
    expect(html(s, { [`group:${g25}`]: true })).not.toContain("Alpha");
    const base = s.personalSetup![s.me]!.projectFolders![0]!.id;
    expect(html(s, { [`base:${base}`]: true })).not.toContain("Gartenhaus");
    expect(html(s, {}, true)).not.toContain(">Leer<");
  });
});
