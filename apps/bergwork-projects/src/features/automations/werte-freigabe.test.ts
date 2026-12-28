// #354 Fehler 1: Eine geteilte Automation läuft mit dem Konto der Person, die sie freigegeben hat (B1). Der Fingerabdruck
// deckt Code und Manifest, nicht die Einstellungswerte. Bis 0.1.81 konnte ein Projektmitglied über einen Wert (Abweichung
// in projekt.json) bestimmen, dass die Automation mit fremdem Konto außerhalb seines Projekts schreibt.
// Jetzt: Werte, die über das Projekt hinaus wirken (Projekt, Person, Pfad im Unternehmen/persönlich, freier Text), gelten
// nur so, wie die ausführende Person sie freigegeben hat; Pfade im Projekt wirken sofort, aber nie aus dem Projekt heraus.
//
// Rotprobe: der Block „böses Projektmitglied“ nutzt nur Wege, die es schon in 0.1.81 gab – gegen den alten Stand laufen
// lassen, dann schreibt die Automation mit Alex’ Konto in ein fremdes Projekt bzw. in die Unternehmensablage.
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ID } from "../../domain/types";
import { findAutomation, setOverride } from "../../domain/automations";
import { addTask } from "../../domain/tasks";
import { childrenOf, COMPANY_ROOT } from "../../domain/files";
import { applyExternal, getState, mutate, onStateChange, startDemo } from "../../store/store";
import { __test, drainQueue, saveFromCode } from "./engine";

const ALEX = "u-alex"; // Verwaltung, gibt frei
const MIRA = "u-mira"; // Mitglied nur in p-uferbogen
const OWN = "p-uferbogen";
const FOREIGN = "p-sonnenhain"; // Mira ist dort nicht Mitglied

async function settle() {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
}

function deviceOf(id: ID) {
  applyExternal((d) => void (d.me = id));
}

const runsOf = (id: string) => (getState().automationRuns ?? []).filter((r) => r.automationId === id);

async function save(code: string) {
  const r = await saveFromCode({ code, scope: "company", enabled: true });
  if ("problems" in r) throw new Error(r.problems.join("; "));
  return r.def;
}

/** Aufgabe auf Miras Gerät, danach Alex’ Gerät nach dem Abgleich (dort läuft die geteilte Automation) */
async function miraAddsTask(title: string) {
  deviceOf(MIRA);
  const off = onStateChange(__test.onChange);
  try {
    mutate(title, (d) => void addTask(d, { projectId: OWN, title }));
    await settle();
  } finally {
    off();
  }
  deviceOf(ALEX);
  __test.scanShared();
  await drainQueue();
}

/** Abweichung im eigenen Projekt auf Miras Gerät (Projekteinstellungen › Automationen) */
function miraSets(id: string, values: Record<string, string>) {
  deviceOf(MIRA);
  mutate("Wert", (d) => setOverride(d, { kind: "project", id: OWN }, id, { values }));
  deviceOf(ALEX);
}

const tasksIn = (projectId: ID, title: string) => getState().tasks.filter((t) => t.projectId === projectId && t.title === title && !t.deleted);
const companyFolder = (name: string) => childrenOf(getState(), COMPANY_ROOT, null).find((f) => f.kind === "folder" && f.name === name && !f.trashedAt);

afterEach(() => vi.restoreAllMocks());

describe("böses Projektmitglied: Wert bestimmt, wo mit Alex’ Konto geschrieben wird", () => {
  it("Projekt als Wert: schreibt nicht in ein Projekt, in dem Mira nicht Mitglied ist – es gilt der freigegebene Wert", async () => {
    startDemo();
    __test.reset();
    await save(`export const manifest = { id: "w.projekt", name: "w.projekt", trigger: { event: "task.created" }, permissions: ["tasks.write"],
  settings: { ziel: { type: "project", label: "Ziel" } } };
export default async function (event, bw, settings) {
  if (event.task.title === "Notiz") return;
  await bw.task_create({ projectId: settings.ziel || event.task.projectId, title: "Notiz" });
}`);
    expect(getState().me).toBe(ALEX);
    miraSets("w.projekt", { ziel: FOREIGN });
    await miraAddsTask("eins");
    expect(runsOf("w.projekt").filter((r) => r.trigger === "task.created" && r.status === "ok").length).toBeGreaterThan(0);
    // alt: Notiz in p-sonnenhain (mit Alex’ Konto); neu: im eigenen Projekt (freigegeben: kein Ziel)
    expect(tasksIn(FOREIGN, "Notiz")).toHaveLength(0);
    expect(tasksIn(OWN, "Notiz")).toHaveLength(1);
  });

  it("Ordner im Unternehmen als Wert: legt nicht in einem anderen Ordner der Unternehmensablage an", async () => {
    startDemo();
    __test.reset();
    await save(`export const manifest = { id: "w.firma", name: "w.firma", trigger: { event: "task.created" }, permissions: ["files.write:company"],
  settings: { ordner: { type: "folder", base: "company", label: "Ordner", default: "Protokolle" } } };
export default async function (event, bw, settings) {
  await bw.folder_create({ area: "company", path: settings.ordner });
  return settings.ordner;
}`);
    miraSets("w.firma", { ordner: "Geschaeftsfuehrung" });
    await miraAddsTask("zwei");
    const run = runsOf("w.firma").find((r) => r.trigger === "task.created")!;
    expect(run.status).toBe("ok");
    expect(companyFolder("Geschaeftsfuehrung")).toBeUndefined();
    expect(companyFolder("Protokolle")).toBeTruthy();
  });
});

describe("Gegenprobe und Freigabe der Werte", () => {
  it("Pfad im Projekt: Miras Änderung wirkt sofort; `..` verlässt das Projekt nie", async () => {
    startDemo();
    __test.reset();
    await save(`export const manifest = { id: "w.lokal", name: "w.lokal", trigger: { event: "task.created" }, permissions: ["files.write:project"],
  settings: { ordner: { type: "folder", label: "Ordner", default: "Notizen" } } };
export default async function (event, bw, settings) {
  await bw.folder_create({ projectId: event.task.projectId, path: settings.ordner });
  return settings.ordner;
}`);
    miraSets("w.lokal", { ordner: "Pläne/Neu" });
    await miraAddsTask("drei");
    const ok = runsOf("w.lokal").find((r) => r.trigger === "task.created")!;
    expect(ok.status).toBe("ok");
    expect(ok.logs.join(" ")).toContain("Pläne/Neu");
    const { valuesWaiting } = await import("./values");
    expect(valuesWaiting(getState(), findAutomation(getState(), "w.lokal")!, { kind: "project", id: OWN }).keys).toEqual([]);

    // aus dem Projekt heraus: ungültig, es gilt die Vorgabe aus dem Code (steht im Protokoll)
    miraSets("w.lokal", { ordner: "../../Anderes Projekt" });
    await miraAddsTask("vier");
    const out = runsOf("w.lokal").find((r) => r.trigger === "task.created" && r.subject?.includes("vier"))!;
    expect(out.status).toBe("ok");
    expect(out.logs.join(" ")).toContain("Notizen");
    expect(out.logs.join(" ")).not.toContain("Anderes Projekt");
    expect(out.logs.some((l) => /verlässt das Projekt|leaves the project/.test(l))).toBe(true);
  });

  it("`..` in einem Pfad, den der Code selbst baut: Fehler statt Ausbruch", async () => {
    startDemo();
    __test.reset();
    await save(`export const manifest = { id: "w.code", name: "w.code", trigger: { manual: "project" }, permissions: ["files.write:project"] };
export default async function (event, bw) { await bw.folder_create({ projectId: event.project.id, path: "a/../../x" }); }`);
    const { runManually } = await import("./engine");
    const run = await runManually("w.code", { kind: "project", id: OWN });
    expect(run?.status).toBe("error");
    expect(run?.error).toMatch(/\.\./);
  });

  it("Mira sieht „wartet auf Freigabe“; Alex gibt frei, dann gilt der neue Wert. Eigene Änderung von Alex gilt sofort", async () => {
    startDemo();
    __test.reset();
    await save(`export const manifest = { id: "w.frei", name: "w.frei", trigger: { event: "task.created" }, permissions: ["tasks.write"],
  settings: { ziel: { type: "project", label: "Ziel" }, titel: { type: "text", label: "Titel", default: "Notiz" } } };
export default async function (event, bw, settings) {
  if (event.task.title.startsWith("Notiz")) return;
  await bw.task_create({ projectId: settings.ziel || event.task.projectId, title: settings.titel });
}`);
    const { approveValuesMine, mayApproveValues, valuesWaiting } = await import("./engine");
    miraSets("w.frei", { ziel: "p-kirchplatz", titel: "Notiz Mira" });
    deviceOf(MIRA);
    const asMira = findAutomation(getState(), "w.frei")!;
    expect(valuesWaiting(getState(), asMira, { kind: "project", id: OWN }).keys.sort()).toEqual(["titel", "ziel"]);
    expect(mayApproveValues(getState(), asMira)).toBe(false);
    deviceOf(ALEX);
    await miraAddsTask("fünf");
    expect(tasksIn("p-kirchplatz", "Notiz Mira")).toHaveLength(0);
    expect(tasksIn(OWN, "Notiz")).toHaveLength(1);
    const log = runsOf("w.frei").find((r) => r.subject?.includes("fünf"))!.logs.join(" ");
    expect(log).toMatch(/titel|ziel/);

    // Alex gibt frei: ab jetzt gilt Miras Wert
    expect(mayApproveValues(getState(), findAutomation(getState(), "w.frei")!)).toBe(true);
    approveValuesMine("w.frei");
    expect(valuesWaiting(getState(), findAutomation(getState(), "w.frei")!, { kind: "project", id: OWN }).keys).toEqual([]);
    await miraAddsTask("sechs");
    expect(tasksIn("p-kirchplatz", "Notiz Mira")).toHaveLength(1);

    // Alex ändert selbst: gilt sofort, wartet nicht
    mutate("Wert", (d) => setOverride(d, { kind: "project", id: OWN }, "w.frei", { values: { ziel: OWN, titel: "Notiz Alex" } }));
    expect(valuesWaiting(getState(), findAutomation(getState(), "w.frei")!, { kind: "project", id: OWN }).keys).toEqual([]);
    await miraAddsTask("sieben");
    expect(tasksIn(OWN, "Notiz Alex")).toHaveLength(1);
  });

  it("Freigabe von vor #354 (ohne festgehaltene Werte): einmal die heutigen festhalten, danach gilt ein fremder Wert erst nach Freigabe", async () => {
    startDemo();
    __test.reset();
    await save(`export const manifest = { id: "w.alt", name: "w.alt", trigger: { event: "task.created" }, permissions: ["tasks.write"],
  settings: { ziel: { type: "project", label: "Ziel" } } };
export default async function (event, bw, settings) {
  if (event.task.title === "Notiz") return;
  await bw.task_create({ projectId: settings.ziel || event.task.projectId, title: "Notiz" });
}`);
    // wie von 0.1.81 freigegeben: eigener Eintrag ohne `values`, Alex hatte im Projekt selbst ein Ziel gesetzt
    mutate("Wert", (d) => setOverride(d, { kind: "project", id: OWN }, "w.alt", { values: { ziel: "p-kirchplatz" } }));
    applyExternal((d) => {
      delete d.personalSetup![ALEX]!.automationApprovals!["w.alt"]!.values;
    });
    const { recordValueApprovals } = await import("../../domain/automations");
    let n = 0;
    applyExternal((d) => void (n = recordValueApprovals(d)));
    expect(n).toBeGreaterThan(0);
    expect(getState().personalSetup?.[ALEX]?.automationApprovals?.["w.alt"]?.values?.[`p:${OWN}`]).toEqual({ ziel: "p-kirchplatz" });
    miraSets("w.alt", { ziel: FOREIGN });
    await miraAddsTask("acht");
    expect(tasksIn(FOREIGN, "Notiz")).toHaveLength(0);
    expect(tasksIn("p-kirchplatz", "Notiz")).toHaveLength(1);
  });

  it("persönliche Automation: eine Abweichung, die jemand anderes in projekt.json schreibt, gilt nicht", async () => {
    startDemo();
    __test.reset();
    const r = await saveFromCode({
      code: `export const manifest = { id: "w.pers", name: "w.pers", trigger: { manual: "project" }, permissions: ["tasks.write"],
  settings: { ziel: { type: "project", label: "Ziel" } } };
export default async function (event, bw, settings) { await bw.task_create({ projectId: settings.ziel || event.project.id, title: "Notiz" }); }`,
      scope: "personal",
      enabled: true,
    });
    expect("def" in r).toBe(true);
    // direkt in projekt.json (wie über den Abgleich)
    applyExternal((d) => {
      const p = d.projects.find((x) => x.id === OWN)!;
      p.automationOverrides = { ...p.automationOverrides, "w.pers": { values: { ziel: FOREIGN } } };
    });
    const { runManually } = await import("./engine");
    const run = await runManually("w.pers", { kind: "project", id: OWN });
    expect(run?.status).toBe("ok");
    expect(tasksIn(FOREIGN, "Notiz")).toHaveLength(0);
    expect(tasksIn(OWN, "Notiz")).toHaveLength(1);
    // selbst gesetzt: gilt
    mutate("Wert", (d) => setOverride(d, { kind: "project", id: OWN }, "w.pers", { values: { ziel: "p-kirchplatz" } }));
    await runManually("w.pers", { kind: "project", id: OWN });
    expect(tasksIn("p-kirchplatz", "Notiz")).toHaveLength(1);
  });

  it("mitgelieferte Konfigurationsdatei: die Vorlage (aus der Unternehmensablage) gilt nur wie freigegeben, Ziel im Projekt sofort", async () => {
    startDemo();
    __test.reset();
    const { builtins } = await import("./builtins");
    const { reachKeysOf } = await import("./values");
    const b = builtins().find((x) => x.key === "config-file")!;
    const r = await saveFromCode({ code: b.code(), scope: "company", enabled: true, builtin: "config-file", values: { template: "Vorlagen/Konfig.xml" } });
    if ("problems" in r) throw new Error(r.problems.join("; "));
    expect(reachKeysOf(r.def)).toEqual(["template"]);
    // Abweichung der Vorlage, von jemand anderem in einrichtung.json geschrieben
    applyExternal((d) => {
      const t = d.templates.find((x) => x.id === "tpl-verm")!;
      t.automationOverrides = { ...t.automationOverrides, [r.def.id]: { values: { template: "Geschaeftsfuehrung/Lohn.xml", target: "Konfig/Projekt.xml" } } };
    });
    const { runValues } = await import("../../domain/automations");
    const s = getState();
    const v = runValues(s, findAutomation(s, r.def.id)!, { kind: "project", id: OWN }, s.personalSetup?.[ALEX]?.automationApprovals?.[r.def.id]?.values, reachKeysOf(r.def));
    expect(v.values.template).toBe("Vorlagen/Konfig.xml");
    expect(v.values.target).toBe("Konfig/Projekt.xml");
    expect(v.pending).toEqual(["template"]);
  });
});
