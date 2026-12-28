// Schnell-Anlegen ohne Projekt (bedienlogik-0121.md): Enter/„Anlegen“ tut nicht still nichts, sondern öffnet die
// Projektwahl; gibt es noch kein Projekt, führt der Hinweis zu „Neues Projekt“.
import { describe, expect, it } from "vitest";
import { askProject } from "./quickText";
import { getUI } from "../../store/ui";
import type { Project } from "../../domain/types";

describe("Schnell-Anlegen ohne Projekt", () => {
  it("mit Projekten: Projektwahl öffnen", () => {
    let opened = 0;
    askProject([{ id: "p" } as Project], () => (opened += 1));
    expect(opened).toBe(1);
  });

  it("ohne Projekt: Hinweis mit Ausweg „Neues Projekt“", () => {
    let opened = 0;
    askProject([], () => (opened += 1));
    expect(opened).toBe(0);
    const last = getUI().toasts.at(-1)!;
    expect(last.text).toBe("Aufgaben gehören zu einem Projekt");
    expect(last.action?.label).toBe("Neues Projekt");
    last.action!.run();
    expect(getUI().dialog).toMatchObject({ type: "new-project" });
  });
});
