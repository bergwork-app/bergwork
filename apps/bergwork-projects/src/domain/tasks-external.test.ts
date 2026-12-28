import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { bucketsOf, openCountOf } from "./selectors";
import { moveTask } from "./tasks";
import { externalCandidates, externalsInUse, externalsOf, extKey, matchesPeople, setExternals, tasksAtContact, toggleExternal, wantsExternal } from "./tasks-external";
import { applyFilters, buildColumns, NO_FILTERS } from "../features/tasks/model";

const P = "p-sonnenhain";
const task = (s: ReturnType<typeof seed>, title: string) => s.tasks.find((t) => t.projectId === P && t.title === title)!;

describe("Externe Zuständige", () => {
  it("weist Kontakte zu, protokolliert und entfernt wieder", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    toggleExternal(s, t.id, "c-lenz");
    expect(externalsOf(s, t).map((c) => c.id)).toEqual(["c-lenz"]);
    expect(t.history!.at(-1)!.text).toBe("Extern bei Clara Lenz (Studio Lenz Architekten)");
    toggleExternal(s, t.id, "c-lenz");
    expect(t.externalIds).toBeUndefined();
    expect(t.history!.at(-1)!.text).toMatch(/^Nicht mehr extern bei/);
  });

  it("ignoriert unbekannte Kontakte und doppelte IDs", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    setExternals(s, t.id, ["c-amt", "c-amt", "gibt-es-nicht"]);
    expect(t.externalIds).toEqual(["c-amt"]);
  });

  it("lässt die interne Zuständigkeit und „Meine“ Zählung unberührt", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    const before = openCountOf(s, P, "personal").tasks;
    setExternals(s, t.id, ["c-amt"]);
    expect(t.assigneeIds).toEqual(["u-lukas"]);
    expect(openCountOf(s, P, "personal").tasks).toBe(before);
  });

  it("bietet beim Wechsel nach „wartet extern“ die Zuweisung an, solange niemand eingetragen ist", () => {
    const s = seed();
    const t = task(s, "Vorabsteckung");
    const waiting = bucketsOf(s, P).find((b) => b.kind === "waiting")!;
    expect(wantsExternal(s, t.id)).toBe(false);
    moveTask(s, t.id, waiting.id);
    expect(wantsExternal(s, t.id)).toBe(true);
    setExternals(s, t.id, ["c-roth"]);
    expect(wantsExternal(s, t.id)).toBe(false);
  });

  it("listet Projektkontakte zuerst, ohne Vorschläge", () => {
    const s = seed();
    const p = s.projects.find((x) => x.id === P)!;
    const roleContact = p.roles.flatMap((r) => r.contactIds)[0];
    const { project, others } = externalCandidates(s, P);
    if (roleContact) expect(project.map((c) => c.id)).toContain(roleContact);
    expect([...project, ...others].every((c) => c.status === "confirmed")).toBe(true);
    expect(project.some((c) => others.includes(c))).toBe(false);
  });

  it("findet Aufgaben bei einem Kontakt, offene zuerst", () => {
    const s = seed();
    const { open, done } = tasksAtContact(s, "c-vogt");
    expect(open.map((t) => t.title)).toContain("Baulasten und Kanalplan anfragen");
    expect(done).toEqual([]);
  });

  it("filtert nach Externen und zeigt sie als eigene Personenspalten", () => {
    const s = seed();
    const tasks = s.tasks.filter((t) => !t.deleted);
    const atAmt = applyFilters(s, tasks, { ...NO_FILTERS, people: [extKey("c-amt")] });
    expect(atAmt.map((t) => t.title)).toEqual(["Übernahme beim Amt beantragen"]);
    expect(atAmt.every((t) => matchesPeople(t, [extKey("c-amt")]))).toBe(true);
    const cols = buildColumns(s, tasks, "person", null);
    const extCols = cols.filter((c) => c.externalId);
    expect(extCols.map((c) => c.externalId).sort()).toEqual(externalsInUse(s, tasks).map((c) => c.id).sort());
    expect(extCols.find((c) => c.externalId === "c-amt")!.tasks).toHaveLength(1);
    // „Nicht zugewiesen“ heißt: weder intern noch extern
    const none = cols.find((c) => c.personId === null)!;
    expect(none.tasks.every((t) => !t.assigneeIds.length && !t.externalIds?.length)).toBe(true);
  });
});
