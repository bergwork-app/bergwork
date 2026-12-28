// Automationen: Zeitpläne, Kopfprüfung, Ereignisse, Sandbox, neue Datei-Operationen und der ganze Weg
// „Projekt anlegen → Konfigurationsdatei aus Vorlage → Eintrag im XML“ mit Protokoll und „Lauf rückgängig“.
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { produce as immerProduce } from "immer";
import { produce } from "../../store/patches";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { createFile, COMPANY_ROOT, childrenOf } from "../../domain/files";
import { instantiate } from "../../domain/templates";
import { backgroundWanted, codeHash, fingerprint, cronProblem, fileFilterMatches, setAutomationTrigger, triggerChangeProblem, triggerChoices, triggerOf, describeSchedule, detectEvents, isActive, manifestProblems, nextRun, runsBetween } from "../../domain/automations";
import { grants, missingAccess, netAllowed } from "../../domain/permissions";
import { xmlGet } from "../../domain/xml-edit";
import { getState, mutate, startDemo, undo } from "../../store/store";
import type { OpContext } from "../api/ops";
import { handleRest } from "../api/rest";
import { automationsDe, automationsEn } from "../../i18n/automations";
import { __setLoader, readManifest, runCode } from "./sandbox";
import { builtins } from "./builtins";
import { aiGuide } from "./prompt";
import { __test, abortRun, automationView, decideFiles, drainQueue, pauseCatchUp, pumpAll, publishProblems, resumeCatchUp, runManually, saveFromCode, undoRun, usedOps } from "./engine";
import { getActivity, onActivity } from "../../store/automation-activity";
import { automationEntry, manualAutomations } from "./menu";
import { ensureCursor, cursorOf } from "../../domain/automation-backlog";
import { enqueueEvents, eventKey } from "../../domain/automation-backlog";

describe("Zeitpläne", () => {
  it("nächster Lauf, Wochentage, Bereiche, Schritte", () => {
    const mon = new Date(2026, 10, 23, 6, 30); // Montag
    expect(nextRun("0 7 * * 1-5", mon)).toEqual(new Date(2026, 10, 23, 7, 0));
    expect(nextRun("0 7 * * 1-5", new Date(2026, 10, 27, 8, 0))).toEqual(new Date(2026, 10, 30, 7, 0)); // Fr → Mo
    expect(nextRun("*/15 * * * *", new Date(2026, 10, 23, 6, 59))).toEqual(new Date(2026, 10, 23, 7, 0));
    expect(nextRun("30 6 1 * *", mon)).toEqual(new Date(2026, 11, 1, 6, 30));
    expect(nextRun("0 0 * * sun", mon)).toEqual(new Date(2026, 10, 29, 0, 0));
    expect(runsBetween("0 8,12,16 * * *", new Date(2026, 10, 23), new Date(2026, 10, 24)).map((d) => d.getHours())).toEqual([8, 12, 16]);
    expect(cronProblem("0 25 * * *")).toMatch(/0 25/);
    expect(cronProblem("@daily")).toBeNull();
  });

  it("in Worten", () => {
    expect(describeSchedule("0 7 * * 1-5")).toBe("Mo–Fr um 07:00");
    expect(describeSchedule("30 6 * * *")).toBe("Täglich um 06:30");
    expect(describeSchedule("*/15 * * * *")).toBe("Alle 15 Minuten");
    expect(describeSchedule("0 7 * * 1")).toMatch(/^Mo\.? um 07:00$/);
    expect(describeSchedule("0 7 1 * *")).toBe("0 7 1 * *");
  });
});

describe("Kopf und Rechte", () => {
  it("prüft Name, Auslöser, permissions und Paket-ID", () => {
    expect(manifestProblems({ name: "x", trigger: { event: "project.created" } })).toEqual([]);
    expect(manifestProblems({ trigger: { event: "project.created" } })).toHaveLength(1);
    expect(manifestProblems({ name: "x", trigger: { event: "nope" } })[0]).toMatch(/nope/);
    expect(manifestProblems({ name: "x", trigger: { schedule: "jeden Tag" } })[0]).toMatch(/jeden Tag/);
    expect(manifestProblems({ name: "x", trigger: { manual: "project" }, permissions: "files.read" })).toHaveLength(1);
    expect(manifestProblems({ name: "x", trigger: { manual: "project" }, permissions: ["files.write:project/outgoing", "net:api.example.com", "storage:company,project", "*"] })).toEqual([]);
    expect(manifestProblems({ id: "firma projekt", name: "x", trigger: { manual: "project" } })).toHaveLength(1);
  });

  it("Rechte-Namen wie im App-Manifest: Bereich, Platzhalter, Orte, Ordnerrollen", () => {
    const p = ["files.read:company/Vorlagen", "files.write:project/outgoing", "tasks.*"];
    expect(grants(p, { permission: "tasks.write" })).toBe(true);
    expect(grants(p, { permission: "mail.draft" })).toBe(false);
    expect(grants(p, { permission: "files.read", where: ["company/vorlagen/a.xml"] })).toBe(true);
    expect(grants(p, { permission: "files.read", where: ["company/Andere/a.xml"] })).toBe(false);
    expect(grants(p, { permission: "files.write", where: ["project/02_Ausgang/x.pdf", "project/outgoing/x.pdf"] })).toBe(true);
    expect(grants(p, { permission: "files.write", where: ["project/01_Eingang/x.pdf", "project/incoming/x.pdf"] })).toBe(false);
    // eingeschränktes Recht, Ort unbekannt (z. B. Suche über alles): nicht gewährt
    expect(grants(p, { permission: "files.read" })).toBe(false);
    expect(grants(["*"], { permission: "files.write", where: ["project/x"] })).toBe(true);
    expect(missingAccess(p, [{ permission: "mail.draft" }, { permission: "tasks.read" }])).toEqual(["mail.draft"]);
  });

  it("Unternehmens-Automation läuft nur in der freigegebenen Fassung", () => {
    const def = { id: "a", code: "x", manifest: { name: "x", trigger: { manual: "none" as const } }, enabled: true, createdBy: "u", createdAt: "", updatedAt: "" };
    expect(isActive({ def, scope: "personal" })).toBe(true);
    expect(isActive({ def, scope: "company" })).toBe(false);
    expect(isActive({ def: { ...def, approved: { by: "u", at: "", hash: fingerprint(def) } }, scope: "company" })).toBe(true);
    expect(isActive({ def: { ...def, code: "y", approved: { by: "u", at: "", hash: fingerprint(def) } }, scope: "company" })).toBe(false);
    // die alte, selbst berechenbare Prüfsumme reicht nicht mehr (B1)
    expect(isActive({ def: { ...def, approved: { by: "u", at: "", hash: codeHash("x") } }, scope: "company" })).toBe(false);
  });

  it("Hintergrundbetrieb nur mit Ereignis/Zeitplan; Weiterlaufen und Autostart abschaltbar", () => {
    const s = seed();
    const def = (trigger: object, enabled = true) => ({ id: "b", code: "x", manifest: { name: "x", trigger }, enabled, createdBy: "u", createdAt: "", updatedAt: "" });
    const withAuto = (d: ReturnType<typeof def>, pref?: State["automationBackground"]) => ({ ...s, personalSetup: { ...s.personalSetup, [s.me]: { ...s.personalSetup?.[s.me], automations: [d] } }, automationBackground: pref }) as State;
    // Autostart unabhängig von Automationen (#249), ohne Eingriff an
    expect(backgroundWanted(withAuto(def({ manual: "mail" })))).toEqual({ needed: false, keep: false, autostart: true });
    expect(backgroundWanted(withAuto(def({ event: "mail.received" }, false)))).toMatchObject({ needed: false });
    expect(backgroundWanted(withAuto(def({ schedule: "@daily" })))).toEqual({ needed: true, keep: true, autostart: true });
    expect(backgroundWanted(withAuto(def({ event: "file.created" }), { autostart: false }))).toEqual({ needed: true, keep: true, autostart: false });
    expect(backgroundWanted(withAuto(def({ event: "file.created" }), { keep: false }))).toEqual({ needed: true, keep: false, autostart: true });
    expect(backgroundWanted(withAuto(def({ manual: "mail" }), { autostart: false }))).toEqual({ needed: false, keep: false, autostart: false });
  });

  it("Auslöser in der Oberfläche: Zeitplan frei, Art nur aus triggers, Filter nur für Dateien; Ordner/Muster passen", () => {
    const manifest = { name: "x", trigger: { event: "file.created" as const }, triggers: [{ schedule: "0 7 * * *" }] };
    expect(triggerChoices(manifest).length).toBe(2);
    expect(triggerChangeProblem(manifest, { schedule: "30 6 * * 1-5" })).toBeNull();
    expect(triggerChangeProblem(manifest, { schedule: "kaputt" })).toBeTruthy();
    expect(triggerChangeProblem(manifest, { event: "file.created", folder: "{Eingang}", pattern: "*.pdf" })).toBeNull();
    expect(triggerChangeProblem(manifest, { event: "task.created" })).toMatch(/nicht vorgesehen/);
    expect(triggerChangeProblem({ trigger: { event: "task.created" as const } }, { event: "task.created", folder: "A" })).toMatch(/Datei/);
    const tr = { event: "file.created" as const, folder: "{Eingang}", pattern: "*.pdf; *.DWG" };
    expect(fileFilterMatches(tr, "01_Eingang/Scan/plan.PDF", { eingang: "01_Eingang" })).toBe(true);
    expect(fileFilterMatches(tr, "01_Eingang/plan.dwg", { eingang: "01_Eingang" })).toBe(true);
    expect(fileFilterMatches(tr, "01_Eingang/plan.txt", { eingang: "01_Eingang" })).toBe(false);
    expect(fileFilterMatches(tr, "02_Ausgang/plan.pdf", { eingang: "01_Eingang" })).toBe(false);
    expect(fileFilterMatches({ event: "file.created", folder: "Pläne" }, "Pläne-alt/x.pdf")).toBe(false);
    expect(triggerOf({ manifest, trigger: { schedule: "0 8 * * *" } })).toEqual({ schedule: "0 8 * * *" });
    expect(manifestProblems({ name: "x", trigger: { manual: "none" }, settings: { a: { type: "choice" } } })[0]).toMatch(/options/);
    expect(manifestProblems({ name: "x", trigger: { manual: "none" }, settings: { a: { type: "folder", base: "company" }, b: { type: "choice", options: ["zip", "7z"] }, c: { type: "person" } } })).toEqual([]);
  });

  it("geänderter Auslöser: gespeichert, gilt in der Engine, übersteht ein Update, Zurück zur Vorgabe", async () => {
    startDemo();
    const code = (sched: string) => `export const manifest = { id: "test.plan", name: "Plan", trigger: { schedule: "${sched}" }, permissions: ["projects.read"] };\nexport default async function () { return 1; }`;
    const saved = await saveFromCode({ code: code("0 7 * * *"), scope: "personal", enabled: true });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    mutate("", (d) => void setAutomationTrigger(d, saved.def.id, { schedule: "15 9 * * 1-5" }));
    expect(automationView(getState(), saved.def.id)!.trigger).toEqual({ schedule: "15 9 * * 1-5" });
    const again = await saveFromCode({ code: code("0 8 * * *"), scope: "personal", enabled: true });
    if ("problems" in again) throw new Error("problems");
    expect(again.def.trigger).toEqual({ schedule: "15 9 * * 1-5" });
    mutate("", (d) => void setAutomationTrigger(d, saved.def.id, null));
    expect(triggerOf(getState().personalSetup![getState().me]!.automations![0]!)).toEqual({ schedule: "0 8 * * *" });
  });

  it("findet aufgerufene Operationen im Code", () => {
    expect(usedOps('await bw.file_read({}); bw.call("task_create", {}); bw.xml.set(a,b,c); bw.gibtsnicht()')).toEqual(["file_read", "task_create"]);
  });
});

describe("Ereignisse", () => {
  it("neue Projekte, Aufgaben, erledigte Aufgaben, Dateien – nur, was gewünscht ist", () => {
    const prev = seed();
    const task = prev.tasks.find((x) => !x.deleted && !x.completedAt)!;
    const next = immerProduce(prev, (d) => {
      d.projects.push({ ...d.projects[0]!, id: "p-neu" });
      d.files.push({ id: "f-neu", rootId: COMPANY_ROOT, parentId: null, name: "a.txt", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: d.me });
    });
    const all = new Set(["project.created", "file.created", "task.created", "task.completed", "mail.received"] as const);
    expect(detectEvents(prev, next, all)).toEqual([
      { type: "project.created", id: "p-neu" },
      { type: "file.created", id: "f-neu" },
    ]);
    expect(detectEvents(prev, next, new Set(["task.created"] as const))).toEqual([]);
    expect(task).toBeTruthy();
  });
});

describe("Sandbox", () => {
  it("liest den Kopf und ruft Operationen asynchron auf", async () => {
    const code = `export const manifest = { name: "T", trigger: { manual: "none" } };
export default async function (event, bw, settings) {
  const a = await bw.echo({ n: event.n });
  const b = await bw.call("echo", { n: settings.k });
  console.log("summe", a.n + b.n);
  return bw.xml.set("<a><b>1</b></a>", "//b", a.n + b.n);
}`;
    expect(await readManifest(code)).toEqual({ manifest: { name: "T", trigger: { manual: "none" } }, hasDefault: true });
    // `meta` als älterer Name wird auch gelesen
    expect((await readManifest(code.replace("manifest", "meta"))).manifest).toEqual({ name: "T", trigger: { manual: "none" } });
    const logs: string[] = [];
    const out = await runCode(code, { n: 2 }, { k: 3 }, { ops: ["echo"], log: (l) => logs.push(l), call: async (_op, args) => args });
    expect(out).toBe("<a><b>5</b></a>");
    expect(logs).toEqual(["summe 5"]);
  });

  it("Fehler kommen lesbar zurück, Endlosschleifen werden abgebrochen, kein Netz", async () => {
    const host = { ops: ["boom"], log: () => undefined, call: async () => Promise.reject(new Error("nicht erlaubt")) };
    await expect(runCode(`export default async (e, bw) => { await bw.boom({}); }`, {}, {}, host)).rejects.toThrow(/nicht erlaubt/);
    await expect(runCode(`export default async () => { undefinedThing(); }`, {}, {}, host)).rejects.toThrow(/undefinedThing/);
    await expect(runCode(`export default async () => typeof fetch + typeof require + typeof process`, {}, {}, host)).resolves.toBe("undefinedundefinedundefined");
    await expect(readManifest(`export const meta = {`)).rejects.toThrow();
  });

  it("QuickJS nicht ladbar (z. B. „wasm fetching failed“): klarer Fehler, der nächste Versuch lädt neu", async () => {
    __setLoader(() => Promise.reject(new Error("wasm fetching failed")));
    await expect(readManifest("export const manifest = { name: 'x', trigger: { manual: 'none' } };")).rejects.toThrow(/wasm fetching failed/);
    const again = await readManifest("export const manifest = { name: 'x', trigger: { manual: 'none' } }; export default async () => 1;");
    expect(again.hasDefault).toBe(true);
  });

  it("bricht Endlosschleifen nach der CPU-Grenze ab", async () => {
    const { LIMITS } = await import("./sandbox");
    const old = LIMITS.cpuMs;
    LIMITS.cpuMs = 200;
    try {
      await expect(runCode(`export default async () => { for (;;) {} }`, {}, {}, { ops: [], log: () => undefined, call: async () => null })).rejects.toThrow(/interrupted/i);
    } finally {
      LIMITS.cpuMs = old;
    }
  });
});

// ---------------------------------------------------------------- Datei-Operationen der Schnittstelle

function apiSetup() {
  let s: State = seed();
  s.signedIn = true;
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => s,
    mutate: (_label, fn) => void (s = produce(s, fn).next),
    confirm: async () => true,
    now: () => new Date("2026-11-20T10:00:00"),
  };
  return { ctx, state: () => s };
}
const rest = (ctx: OpContext, method: string, url: string, body?: unknown) => {
  const [p, q = ""] = url.split("?");
  return handleRest(ctx, { method, path: `/api/v1${p}`, query: q, headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
};

describe("Dateiinhalte über die Schnittstelle", () => {
  it("schreibt, liest, kopiert, legt Ordner an – Kodierung bleibt", async () => {
    const { ctx, state } = apiSetup();
    const w = await rest(ctx, "POST", "/files/content", { projectId: "26-014", path: "Neu/Unter/conf.xml", text: "<a><n>x</n></a>" });
    expect(w.status).toBe(200);
    expect(JSON.parse(w.body)).toMatchObject({ path: "Neu/Unter/conf.xml", created: true });
    const r = JSON.parse((await rest(ctx, "GET", "/files/content?projectId=26-014&path=neu/unter/CONF.xml")).body);
    expect(r).toMatchObject({ text: "<a><n>x</n></a>", encoding: "utf-8", bom: false });
    // Windows-1252 bleibt Windows-1252
    await rest(ctx, "POST", "/files/content", { projectId: "26-014", path: "alt.ini", text: "Größe=1", encoding: "windows-1252" });
    await rest(ctx, "POST", "/files/content", { projectId: "26-014", path: "alt.ini", text: "Größe=2" });
    const ini = JSON.parse((await rest(ctx, "GET", "/files/content?projectId=26-014&path=alt.ini")).body);
    expect(ini).toMatchObject({ text: "Größe=2", encoding: "windows-1252", size: 7 });
    expect(state().files.find((f) => f.name === "alt.ini")!.versions).toHaveLength(1);
    // Kopieren aus der Unternehmensablage mit neuem Namen; zweites Mal mit skip
    const c1 = JSON.parse((await rest(ctx, "POST", "/files/copy", { fromProjectId: "26-014", from: "Neu/Unter/conf.xml", projectId: "26-014", to: "Kopie", name: "b.xml" })).body);
    expect(c1).toMatchObject({ path: "Kopie/b.xml", skipped: false });
    const c2 = JSON.parse((await rest(ctx, "POST", "/files/copy", { fromProjectId: "26-014", from: "Neu/Unter/conf.xml", projectId: "26-014", to: "Kopie", name: "b.xml", ifExists: "skip" })).body);
    expect(c2.skipped).toBe(true);
    expect((await rest(ctx, "POST", "/files/content", { projectId: "26-014", path: "alt.ini", text: "x", ifExists: "error" })).status).toBe(409);
    expect((await rest(ctx, "GET", "/files/content?projectId=26-014&path=gibts/nicht.txt")).status).toBe(404);
    const f = JSON.parse((await rest(ctx, "POST", "/files/folders", { area: "company", path: "Vorlagen/Programm" })).body);
    expect(f.path).toBe("Vorlagen/Programm");
  });

  it("Rechte des Pakets und fehlende Microsoft-Berechtigungen werden durchgesetzt", async () => {
    const { ctx } = apiSetup();
    const limited: OpContext = { ...ctx, permits: (needs) => missingAccess(["files.read:company", "files.write:project/outgoing"], needs) };
    const denied = await rest(limited, "POST", "/files/folders", { area: "company", path: "X" });
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.body).error).toMatch(/files\.write:company\/X/);
    // Ausgangsordner des Projekts (Rolle „outgoing“, im Beispiel „02_Ausgang“) ist erlaubt, der Eingang nicht
    expect((await rest(limited, "POST", "/files/content", { projectId: "26-014", path: "02_Ausgang/a.txt", text: "x" })).status).toBe(200);
    expect((await rest(limited, "POST", "/files/content", { projectId: "26-014", path: "01_Eingang/a.txt", text: "x" })).status).toBe(403);
    // Kopieren braucht Lesen an der Quelle und Schreiben am Ziel
    expect((await rest(limited, "POST", "/files/copy", { fromProjectId: "26-014", from: "02_Ausgang/a.txt", projectId: "26-014", to: "02_Ausgang" })).status).toBe(403);
    const { OPS } = await import("../api/ops");
    const op = OPS.find((o) => o.name === "folder_create")!;
    op.needs = ["Sites.Manage.All"];
    try {
      const r = await rest({ ...ctx, granted: () => ["Files.ReadWrite.All"] }, "POST", "/files/folders", { area: "company", path: "X" });
      expect(r.status).toBe(403);
      expect(JSON.parse(r.body).error).toMatch(/Sites\.Manage\.All/);
      expect((await rest({ ...ctx, granted: () => ["sites.manage.all"] }, "POST", "/files/folders", { area: "company", path: "X" })).status).toBe(201);
    } finally {
      delete op.needs;
    }
  });
});

// ---------------------------------------------------------------- Der ganze Weg in der App

const TEMPLATE = `<?xml version="1.0" encoding="utf-8"?>
<!-- Projektdatei des Fachprogramms -->
<Configuration>
  <Settings>
    <Entry key="ProjectName" value="Vorlage" />
  </Settings>
</Configuration>
`;

async function settle() {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 10));
}

describe("Automation in der App", () => {
  it("Projekt anlegen → Vorlage kopieren → Eintrag setzen; Protokoll; Lauf rückgängig", async () => {
    startDemo();
    __test.reset();
    mutate("Vorlage", (d) => {
      const folder = { id: "f-vorl", rootId: COMPANY_ROOT, parentId: null, name: "Testvorlagen", kind: "folder" as const, createdAt: "", modifiedAt: "", modifiedBy: d.me };
      d.files.push(folder);
      createFile(d, { rootId: COMPANY_ROOT, parentId: "f-vorl", name: "Projekt.xml", content: { type: "text", text: TEMPLATE } });
    });
    const b = builtins().find((x) => x.key === "config-file")!;
    const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: true, builtin: b.key, values: { template: "Testvorlagen/Projekt.xml", target: "Programm/Projekt.xml" } });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    expect(automationView(getState(), saved.def.id)).toMatchObject({ triggerText: "Wenn ein Projekt angelegt wird", uses: ["file_copy", "file_read", "file_write"], active: true });

    // Projekt anlegen wie in der Oberfläche
    let pid = "";
    const { onStateChange } = await import("../../store/store");
    const off = onStateChange(__test.onChange);
    try {
      mutate("Projekt", (d) => void (pid = instantiate(d, { templateId: null, number: "26-099", name: "Neubau Meier", ownerId: d.me })));
      await settle();
    } finally {
      off();
    }
    const s = getState();
    const run = s.automationRuns?.[0];
    expect(run?.status, run?.error).toBe("ok");
    expect(run?.subject).toMatch(/Neubau Meier/);
    const root = `root:${pid}`;
    const folder = childrenOf(s, root, null).find((n) => n.name === "Programm")!;
    const file = childrenOf(s, root, folder.id).find((n) => n.name === "Projekt.xml")!;
    const text = (file.content as { text: string }).text;
    expect(xmlGet(text, "//Entry[@key='ProjectName']/@value")).toBe("26-099 Neubau Meier");
    expect(text).toBe(TEMPLATE.replace('value="Vorlage"', 'value="26-099 Neubau Meier"'));
    expect(run!.calls.map((c) => c.op)).toEqual(["file_copy", "file_read", "file_write"]);
    // Schritte eines Laufs zusammengefasst (vor Platten-Zugriffen geschrieben, sonst eine Änderung am Ende)
    expect(run!.undo!.length).toBeGreaterThanOrEqual(1);

    // Lauf rückgängig: Ordner und Datei weg, Projekt bleibt
    expect(undoRun(run!.id)).toBe(true);
    const after = getState();
    expect(after.projects.some((p) => p.id === pid)).toBe(true);
    expect(childrenOf(after, root, null).some((n) => n.name === "Programm" && !n.trashedAt)).toBe(false);
    expect(after.automationRuns?.[0]?.undoneAt).toBeTruthy();
    // Strg Z stellt den Lauf wieder her
    undo();
    expect(childrenOf(getState(), root, null).some((n) => n.name === "Programm")).toBe(true);
  });

  it("Warteschlange übersteht einen Absturz: offene Ereignisse laufen beim Start, gleiche nie zweimal", async () => {
    startDemo();
    const b = builtins().find((x) => x.key === "project-folders")!;
    const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: true });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    const pid = getState().projects[0]!.id;
    const item = { key: eventKey(saved.def.id, "project.created", pid), automationId: saved.def.id, trigger: "project.created", target: { kind: "project" as const, id: pid }, at: new Date().toISOString(), depth: 0 };
    // wie vor dem Absturz gespeichert, aber nicht mehr ausgeführt
    mutate("", (d) => enqueueEvents(d, [item]), { undoable: false });
    expect(getState().automationQueue).toHaveLength(1);
    await drainQueue();
    expect(getState().automationQueue).toEqual([]);
    expect(getState().automationRuns?.[0]).toMatchObject({ automationId: saved.def.id, trigger: "project.created", status: "ok" });
    const runs = getState().automationRuns!.length;
    mutate("", (d) => enqueueEvents(d, [item]), { undoable: false });
    await drainQueue();
    expect(getState().automationRuns!.length).toBe(runs);
  });

  it("leere Warteschlange beim Start blockiert spätere Ereignisse nicht (Windows-Nachweis 21.11.)", async () => {
    startDemo();
    // wie beim Start: nichts offen – früher blieb `draining` danach für immer gesetzt
    await drainQueue();
    await drainQueue();
    const b = builtins().find((x) => x.key === "project-folders")!;
    const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: true });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    const pid = getState().projects[1]!.id;
    mutate("", (d) => enqueueEvents(d, [{ key: eventKey(saved.def.id, "project.created", pid), automationId: saved.def.id, trigger: "project.created", target: { kind: "project" as const, id: pid }, at: new Date().toISOString(), depth: 0 }]), { undoable: false });
    await drainQueue();
    expect(getState().automationQueue).toEqual([]);
    expect(getState().automationRuns?.[0]).toMatchObject({ automationId: saved.def.id, status: "ok" });
    // dasselbe für das Nachholen der Mails: ohne Mail-Automation sofort fertig, danach wieder aufrufbar
    await pumpAll();
    await pumpAll();
  });

  it("zurückgehaltene Ereignisse (Lawinenschutz) laufen erst nach „Alle nachholen“; „Überspringen“ nie", async () => {
    startDemo();
    const b = builtins().find((x) => x.key === "project-folders")!;
    const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: true });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    const [p1, p2] = getState().projects;
    const ev = (pid: string, held: string) => ({ key: eventKey(saved.def.id, "project.created", pid), automationId: saved.def.id, trigger: "project.created", target: { kind: "project" as const, id: pid }, at: new Date().toISOString(), depth: 0, held });
    mutate("", (d) => enqueueEvents(d, [ev(p1!.id, "g1"), ev(p2!.id, "g2")]), { undoable: false });
    const before = getState().automationRuns?.length ?? 0;
    await drainQueue();
    expect(getState().automationRuns?.length ?? 0).toBe(before);
    publishProblems();
    expect(getActivity().problems).toBeGreaterThanOrEqual(1);
    decideFiles("g1", "all");
    await drainQueue();
    expect(getState().automationRuns!.filter((r) => r.trigger === "project.created")).toHaveLength(1);
    decideFiles("g2", "skip");
    await drainQueue();
    expect(getState().automationQueue).toEqual([]);
    expect(getState().automationRuns![0]).toMatchObject({ trigger: "skip" });
  });

  it("⚡-Menü: laufender Lauf erscheint im Live-Stand und lässt sich abbrechen; Nachholen anhalten/fortsetzen", async () => {
    startDemo();
    const code = `export const manifest = { name: "Endlos", trigger: { manual: "none" }, permissions: ["projects.read"] };
export default async function (event, bw) { for (let i = 0; i < 450; i++) await bw.people_list({}); }`;
    const saved = await saveFromCode({ code, scope: "personal", enabled: true });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    // wie „Abbrechen“ im Menü, sobald der Lauf dort erscheint
    let seen: ReturnType<typeof getActivity>["running"][number] | undefined;
    const off = onActivity(() => {
      const live = getActivity().running[0];
      if (live && !seen) {
        seen = live;
        abortRun(live.id);
      }
    });
    const run = await runManually(saved.def.id);
    off();
    expect(seen).toMatchObject({ automationId: saved.def.id, name: "Endlos", kind: "run" });
    expect(run).toMatchObject({ status: "error", error: "Abgebrochen" });
    expect(getActivity().running).toEqual([]);
    // Nachholen anhalten: Cursor bleibt angehalten bis „Fortsetzen“
    const box = getState().mailboxes[0]!.id;
    mutate("", (d) => void ensureCursor(d, saved.def.id, box, new Date().toISOString()), { undoable: false });
    pauseCatchUp(saved.def.id, box);
    expect(cursorOf(getState(), saved.def.id, box)!.paused).toBe(true);
    resumeCatchUp(saved.def.id, box);
    expect(cursorOf(getState(), saved.def.id, box)!.paused).toBeUndefined();
    // gescheiterter letzter Lauf = Hinweis am Symbol
    publishProblems();
    expect(getActivity().problems).toBeGreaterThanOrEqual(1);
  });

  it("Rechtsklick: Automationen von Hand je Art (Mail/Datei/Projekt), eine direkt, mehrere als Untermenü", async () => {
    startDemo();
    const mk = (name: string, kind: string) => `export const manifest = { name: "${name}", trigger: { manual: "${kind}" }, permissions: ["projects.read"] };\nexport default async function (event, bw) { return event.project ? event.project.title : event.mail ? event.mail.subject : event.file ? event.file.name : ""; }`;
    const a = await saveFromCode({ code: mk("Projekt-Bericht", "project"), scope: "personal", enabled: true });
    const b = await saveFromCode({ code: mk("Mail prüfen", "mail"), scope: "personal", enabled: true });
    const c = await saveFromCode({ code: mk("Mail archivieren", "mail"), scope: "personal", enabled: false });
    if ("problems" in a || "problems" in b || "problems" in c) throw new Error("problems");
    const s = getState();
    expect(manualAutomations(s, "mail").map((d) => d.manifest.name)).toEqual(["Mail prüfen"]);
    const p = s.projects[0]!;
    const entry = automationEntry(s, "project", p.id) as { label: string; onSelect: () => void };
    expect(entry.label).toBe("„Projekt-Bericht“ ausführen");
    expect(automationEntry(s, "file", "f-x")).toBeNull();
    await saveFromCode({ id: c.def.id, code: c.def.code, scope: "personal", enabled: true });
    const sub = automationEntry(getState(), "mail", s.mails[0]!.id) as { items: { label: string }[] };
    expect(sub.items.map((i) => i.label)).toEqual(["Mail prüfen", "Mail archivieren"]);
    // ausführen mit dem Projekt als Ereignis
    const run = await runManually(a.def.id, { kind: "project", id: p.id });
    expect(run?.logs.join(" ")).toContain(p.name);
  });

  it("Netz nur zu Hosts aus net:<host>; * gewährt kein Netz; Probelauf schreibt nicht", async () => {
    expect(netAllowed(["net:api.example.com"], "https://api.example.com/v1?x=1")).toBe(true);
    expect(netAllowed(["net:api.example.com"], "https://api.example.com.evil.io/")).toBe(false);
    expect(netAllowed(["net:api.example.com"], "http://api.example.com/")).toBe(false);
    expect(netAllowed(["net:api.example.com"], "https://api.example.com:8443/")).toBe(false);
    expect(netAllowed(["net:*.example.com"], "https://a.b.example.com/")).toBe(true);
    expect(netAllowed(["net:*.example.com"], "https://example.com/")).toBe(false);
    expect(netAllowed(["net:http://kalk.local:8080"], "http://kalk.local:8080/x")).toBe(true);
    expect(netAllowed(["net:a.com, b.com"], "https://b.com/")).toBe(true);
    expect(netAllowed(["*", "net.*"], "https://api.example.com/")).toBe(false);
    expect(netAllowed(["net:api.example.com"], "https://u:p@api.example.com/")).toBe(false);
    expect(netAllowed(["net:api.example.com"], "file:///etc/passwd")).toBe(false);

    startDemo();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({ ok: 1, method: init?.method }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const code = `export const manifest = { name: "Kalkulation", trigger: { manual: "none" }, permissions: ["net:api.example.com"] };
export default async function (event, bw) {
  const r = await bw.http("https://api.example.com/preise", { headers: { authorization: "x" } });
  const p = await bw.http("https://api.example.com/buchen", { method: "POST", body: { a: 1 } });
  let denied = "";
  try { await bw.http("https://evil.io/"); } catch (e) { denied = e.message; }
  return [r.status, r.json().ok, p.status, denied].join("|");
}`;
      const saved = await saveFromCode({ code, scope: "personal", enabled: true });
      if ("problems" in saved) throw new Error(saved.problems.join("; "));
      const run = await runManually(saved.def.id);
      expect(run?.status).toBe("ok");
      expect(run?.logs.join(" ")).toContain("200|1|200|Netz zu „evil.io“ nicht erlaubt");
      expect(fetchMock.mock.calls.map((c) => [c[0], c[1]?.method, c[1]?.body])).toEqual([
        ["https://api.example.com/preise", "GET", undefined],
        ["https://api.example.com/buchen", "POST", '{"a":1}'],
      ]);
      expect(run?.calls.map((c) => `${c.op}:${c.ok}`)).toEqual(["http GET api.example.com:true", "http POST api.example.com:true", "http evil.io:false"]);
      // Probelauf: lesen ja, schreiben nein
      fetchMock.mockClear();
      const preview = await runManually(saved.def.id, undefined, { preview: true });
      expect(preview?.logs.join(" ")).toContain("200|1|0|");
      expect(fetchMock.mock.calls.map((c) => c[1]?.method)).toEqual(["GET"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Probelauf ändert nichts, zeigt aber die Aufrufe", async () => {
    startDemo();
    const b = builtins().find((x) => x.key === "project-folders")!;
    const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: false });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    const before = getState().files;
    const run = await runManually(saved.def.id, { kind: "project", id: getState().projects[0]!.id }, { preview: true });
    expect(run?.status).toBe("preview");
    expect(run?.calls.length).toBe(3);
    expect(run?.calls.every((c) => c.ok)).toBe(true);
    expect(getState().files).toBe(before);
  });

  it("speichern scheitert mit lesbaren Hinweisen", async () => {
    startDemo();
    const r = await saveFromCode({ code: `export const manifest = { name: "x", trigger: { event: "gibts" } };`, scope: "personal", enabled: true });
    expect("problems" in r && r.problems.join(" ")).toMatch(/gibts.*|default/);
  });
});

describe("Register", () => {
  it("jede Operation hat einen Rechte-Namen", async () => {
    const { OPS, PERMISSION } = await import("../api/ops");
    expect(OPS.filter((o) => !o.permission && !PERMISSION[o.name]).map((o) => o.name)).toEqual([]);
    // Namen wie im App-Manifest: <bereich>.<art>
    expect(OPS.filter((o) => !/^[a-z]+(\.[a-z]+)?$/.test(o.permission ?? PERMISSION[o.name]!)).map((o) => o.name)).toEqual([]);
  });

  it("gleiche Paket-ID ersetzt die vorhandene Automation (Update)", async () => {
    startDemo();
    const b = builtins().find((x) => x.key === "project-tasks")!;
    const a = await saveFromCode({ code: b.code(), scope: "personal", enabled: false });
    const c = await saveFromCode({ code: b.code().replace('"1.0.0"', '"1.1.0"'), scope: "personal", enabled: false });
    if ("problems" in a || "problems" in c) throw new Error("problems");
    expect(a.def.id).toBe("bergwork.project-tasks");
    expect(c.def.id).toBe(a.def.id);
    expect(c.def.manifest.version).toBe("1.1.0");
    expect(getState().personalSetup?.[getState().me]?.automations?.filter((d) => d.id === a.def.id)).toHaveLength(1);
  });
});

describe("Texte und Anleitung", () => {
  it("Englisch hat dieselben Schlüssel und Platzhalter", () => {
    const de = automationsDe as Record<string, unknown>;
    const en = automationsEn as Record<string, unknown>;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    const holes = (v: unknown) => [...JSON.stringify(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(de)) expect(holes(en[k]), k).toEqual(holes(de[k]));
  });

  it("Anleitung für KI nennt jede Operation mit Parametern", () => {
    const g = aiGuide();
    expect(g).toContain("bw.file_write({");
    expect(g).toContain('permission "files.write"');
    expect(g).toContain("bw.task_create({");
    expect(g).not.toContain("bw.automation_run(");
    expect(g).toContain("project.created");
  });

  it("jede mitgelieferte Automation lässt sich speichern", async () => {
    startDemo();
    for (const b of builtins()) {
      const r = await saveFromCode({ code: b.code(), scope: "personal", enabled: false });
      expect("problems" in r ? r.problems : [], b.key).toEqual([]);
    }
  });
});
