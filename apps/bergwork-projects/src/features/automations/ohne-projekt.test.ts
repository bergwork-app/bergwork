// #190 (Rückmeldung 25.11.2026): der Fehler kommt auch, wenn auf Unternehmen gestellt ist / nicht jede Automation braucht ein Projekt / im Code als Variable festlegen, die durch Zuordnung gefüllt wird und nicht in der Oberfläche steht.
// - Kontextvariable `{ type: "context", context: "project" }`: die Zuordnung füllt sie (Vorlage/Projekt: je Projekt,
//   Unternehmen ohne Projekt: null = über alle Projekte), kein gespeicherter Wert;
// - `required: true`: auf Ebenen ohne Projekt nicht angeboten bzw. läuft dort nicht (nie rot, „braucht ein Projekt“);
// - bleibender Fehler: einmal melden, nach dem dritten gleichen Fehler angehalten (übersteht den Neustart) – bis sich
//   etwas ändert.
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { State } from "../../domain/types";
import { contextValues, findAutomation, manifestProblems, projectsOf, runsOf as runsOfState, saveAutomation, setAutomationValues, settingValues, type AutomationDef } from "../../domain/automations";
import { applyExternal, getState, mutate, startDemo } from "../../store/store";
import { __test, isPaused, resumeAutomation, saveFromCode, waitingOf } from "./engine";

const gemeldet = vi.hoisted(() => [] as string[]);
vi.mock("../../platform/hinweis-melden", async (orig) => ({ ...(await orig<typeof import("../../platform/hinweis-melden")>()), meldeLaut: (h: { key: string }) => void gemeldet.push(h.key) }));

async function settle() {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 10));
}

const code = (id: string, trigger: string, settings: string, body: string) => `export const manifest = { id: "${id}", name: "${id}", version: "1.0.0", trigger: ${trigger}, settings: ${settings}, permissions: ["projects.read"] };
export default async function (event, bw, settings) {
${body}
}
`;

async function save(input: Parameters<typeof saveFromCode>[0]) {
  const r = await saveFromCode(input);
  if ("problems" in r) throw new Error(r.problems.join("; "));
  return r.def;
}

const runs = (id: string) => runsOfState(getState(), id).filter((r) => r.status !== "preview");
/** Zeitplan-Takt in 6-Minuten-Schritten (jeder Takt ist fällig) */
async function ticks(n: number, from = Date.now()) {
  for (let i = 1; i <= n; i++) {
    await __test.tick(new Date(from + i * 6 * 60_000));
    await settle();
  }
}

describe("Automation ohne Projekt (#190)", () => {
  it("Paket mit eigener Projekt-Prüfung auf Ebene Unternehmen: dreimal derselbe Fehler, dann angehalten bis zur Änderung", async () => {
    startDemo();
    __test.reset();
    const id = "test.rechnung-alt";
    await save({ code: code(id, '{ schedule: "*/5 * * * *" }', "{ tage: { type: \"number\", default: 14 } }", '  if (!event.project) throw new Error("Hinterlege die Automation in einem Projekt oder einer Projektvorlage");'), scope: "company", enabled: true });
    await ticks(6);
    expect(runs(id)).toHaveLength(3);
    expect(runs(id).every((r) => r.status === "error" && /Hinterlege/.test(r.error ?? ""))).toBe(true);
    expect(isPaused(id)).toBe(true);
    // ein roter Hinweis, nicht einer je Lauf
    expect(gemeldet.filter((k) => k === `automation:abbruch:${id}`)).toHaveLength(1);
    expect(getState().automationHalts?.[id]).toMatchObject({ count: 3, error: expect.stringMatching(/Hinterlege/) });
    // Neustart: gespeicherter Stand, weiter angehalten
    const saved = JSON.parse(JSON.stringify(getState())) as State;
    applyExternal((d) => void Object.assign(d, saved));
    await ticks(2, Date.now() + 60 * 60_000);
    expect(runs(id)).toHaveLength(3);
    // eine Einstellung geändert: läuft wieder (und hält nach drei gleichen Fehlern erneut an)
    const def = findAutomation(getState(), id)!.def;
    mutate("Wert", (d) => setAutomationValues(d, id, { ...settingValues(def), tage: 30 }));
    expect(isPaused(id)).toBe(false);
    await ticks(1, Date.now() + 2 * 60 * 60_000);
    expect(runs(id)).toHaveLength(4);
    // „Fortsetzen“ von Hand
    await ticks(3, Date.now() + 3 * 60 * 60_000);
    expect(isPaused(id)).toBe(true);
    resumeAutomation(id);
    expect(isPaused(id)).toBe(false);
  });

  it("Vorlage mit Zeitplan: scheitert es in einem Projekt, hält nur dieses an – die anderen laufen weiter", async () => {
    startDemo();
    __test.reset();
    const id = "test.ein-projekt";
    await save({ code: code(id, '{ schedule: "*/5 * * * *" }', "{}", '  if (event.project.id === "p-sonnenhain") throw new Error("Vorlage fehlt");\n  bw.log("ok");'), scope: "template", ownerId: "tpl-verm", enabled: true });
    const n = projectsOf(getState(), findAutomation(getState(), id)!).length;
    expect(n).toBeGreaterThan(1);
    expect(projectsOf(getState(), findAutomation(getState(), id)!).some((p) => p.id === "p-sonnenhain")).toBe(true);
    await ticks(5);
    const bad = runs(id).filter((r) => r.projectId === "p-sonnenhain");
    const good = runs(id).filter((r) => r.projectId !== "p-sonnenhain");
    expect(bad).toHaveLength(3);
    expect(good).toHaveLength(5 * (n - 1));
    expect(getState().automationHalts?.[`${id}|p-sonnenhain`]).toMatchObject({ count: 3 });
    expect(gemeldet.filter((k) => k === `automation:abbruch:${id}`)).toHaveLength(1);
  });

  it("Kontextvariable: Unternehmen läuft einmal über alle Projekte (null), Vorlage je Projekt mit dessen ID", async () => {
    startDemo();
    __test.reset();
    const body = '  const ids = settings.projekt ? [settings.projekt] : (await bw.projects_list({ scope: "company" })).projects.map((p) => p.id);\n  bw.log(settings.projekt === null ? "alle" : "eins", ids.length);';
    const ctx = '{ projekt: { type: "context", context: "project", label: "Projekt" } }';
    await save({ code: code("test.alle", '{ schedule: "*/5 * * * *" }', ctx, body), scope: "company", enabled: true });
    await save({ code: code("test.vorlage", '{ schedule: "*/5 * * * *" }', ctx, body), scope: "template", ownerId: "tpl-verm", enabled: true });
    await ticks(1);
    const company = runs("test.alle");
    expect(company).toHaveLength(1);
    expect(company[0]!.status, company[0]!.error).toBe("ok");
    expect(company[0]!.logs.join(" ")).toMatch(/^alle \d+/);
    expect(Number(company[0]!.logs[0]!.split(" ")[1])).toBeGreaterThan(1);
    const perProject = runs("test.vorlage");
    const tpl = findAutomation(getState(), "test.vorlage")!;
    expect(perProject.length).toBe(projectsOf(getState(), tpl).length);
    expect(perProject.every((r) => r.status === "ok" && r.logs[0] === "eins 1" && !!r.projectId)).toBe(true);
    // kein gespeicherter Wert, auch nicht über die Oberfläche
    mutate("Wert", (d) => setAutomationValues(d, "test.alle", { projekt: "p-fremd" }));
    expect(findAutomation(getState(), "test.alle")!.def.values ?? {}).toEqual({});
    expect(contextValues(tpl.def.manifest, "p-x")).toEqual({ projekt: "p-x" });
  });

  it("braucht ein Projekt: auf Ebene Unternehmen nicht angeboten, eine vorhandene läuft dort nie und ist nicht rot", async () => {
    startDemo();
    __test.reset();
    const src = code("test.braucht", '{ schedule: "*/5 * * * *" }', '{ projekt: { type: "context", context: "project", required: true } }', '  bw.log("Projekt", settings.projekt);');
    const refused = await saveFromCode({ code: src, scope: "company", enabled: true });
    expect("problems" in refused && refused.problems[0]).toMatch(/Projekt/);
    // in einer Vorlage geht es
    await save({ code: src, scope: "template", ownerId: "tpl-verm", enabled: true });
    await ticks(1);
    expect(runs("test.braucht").length).toBeGreaterThan(0);
    expect(runs("test.braucht").every((r) => r.status === "ok")).toBe(true);
    // aus einer geteilten Datei auf Unternehmensebene (von Hand eingetragen): wartet „braucht ein Projekt“, kein Lauf
    const def = findAutomation(getState(), "test.braucht")!.def;
    const before = runs("test.braucht").length;
    mutate("Umzug", (d) => saveAutomation(d, "company", { ...(JSON.parse(JSON.stringify(def)) as AutomationDef) }));
    const moved = findAutomation(getState(), "test.braucht")!;
    expect(moved.scope).toBe("company");
    expect(waitingOf(getState(), moved)).toBe("project");
    await ticks(3, Date.now() + 60 * 60_000);
    expect(runs("test.braucht")).toHaveLength(before);
    expect(isPaused("test.braucht")).toBe(false);
  });

  it("Manifest: context braucht context: \"project\"", () => {
    expect(manifestProblems({ name: "x", trigger: { manual: "none" }, settings: { p: { type: "context" } } })[0]).toMatch(/context/);
    expect(manifestProblems({ name: "x", trigger: { manual: "none" }, settings: { p: { type: "context", context: "project", required: true } } })).toEqual([]);
  });
});
