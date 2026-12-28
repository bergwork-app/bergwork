// Rückmeldung 23.11.2026 (Auftrag projects-0120-sandbox, Teil 2 und 3): Rechtsklick-Automation nur an passenden
// Dateitypen (`trigger: { manual: "file", extensions: [".mwt"] }`, alte Form gilt weiter) und eine Meldung an den
// Nutzer am Ende des Laufs (`bw.notify`, nur Text, „Ordner öffnen“ nur für einen vorhandenen Ordner).
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { COMPANY_ROOT } from "../../domain/files";
import { describeTrigger, manifestProblems, saveAutomation, setAutomationTrigger, triggerOf, type AutomationDef } from "../../domain/automations";
import { getState, mutate, startDemo } from "../../store/store";
import { getUI } from "../../store/ui";
import { __test, noticeOf, runManually, saveFromCode } from "./engine";
import { manualAutomations } from "./menu";

const def = (id: string, trigger: object): AutomationDef => ({
  id,
  code: "x",
  manifest: { name: id, trigger: trigger as AutomationDef["manifest"]["trigger"] },
  enabled: true,
  createdBy: "u-alex",
  createdAt: "",
  updatedAt: "",
  approved: { by: "u-alex", at: "", hash: "" },
});

const node = (id: string, name: string, kind: "file" | "folder", parentId: string | null = null) => ({ id, rootId: COMPANY_ROOT, parentId, name, kind, createdAt: "", modifiedAt: "", modifiedBy: "u-alex" });

describe("Dateifilter beim Rechtsklick", () => {
  it("mit `extensions` nur an passenden Dateien (Groß/Klein egal, auch ohne Punkt), ohne an jeder Datei und jedem Ordner", () => {
    const s: State = seed();
    s.files.push(node("f-mwt", "Projekt.MWT", "file"), node("f-pdf", "Plan.pdf", "file"), node("f-dir", "Export.mwt", "folder"));
    saveAutomation(s, "company", def("access", { manual: "file", extensions: [".mwt"] }));
    saveAutomation(s, "company", def("ohne-punkt", { manual: "file", extensions: ["mwt", "dxf"] }));
    saveAutomation(s, "company", def("alle", { manual: "file" }));
    const ids = (file: string) => manualAutomations(s, "file", null, file).map((d) => d.id);
    expect(ids("f-mwt")).toEqual(["access", "ohne-punkt", "alle"]);
    expect(ids("f-pdf")).toEqual(["alle"]);
    expect(ids("f-dir")).toEqual(["alle"]);
  });

  it("Kopf: `extensions` nur bei { manual: \"file\" } und als Liste von Endungen; Beschreibung nennt sie", () => {
    const ok = { name: "x", trigger: { manual: "file", extensions: [".mwt", "pdf"] } };
    expect(manifestProblems(ok)).toEqual([]);
    expect(manifestProblems({ name: "x", trigger: { manual: "file" } })).toEqual([]);
    expect(manifestProblems({ name: "x", trigger: { manual: "project", extensions: [".mwt"] } })).toHaveLength(1);
    expect(manifestProblems({ name: "x", trigger: { manual: "file", extensions: ".mwt" } })).toHaveLength(1);
    expect(manifestProblems({ name: "x", trigger: { manual: "file", extensions: [] } })).toHaveLength(1);
    expect(manifestProblems({ name: "x", trigger: { manual: "file", extensions: ["*.mwt"] } })).toHaveLength(1);
    expect(describeTrigger({ manual: "file", extensions: [".mwt", "pdf"] })).toMatch(/\(\.mwt, \.pdf\)$/);
  });

  it("geänderter Auslöser in der Oberfläche behält die Endungen", () => {
    const s: State = seed();
    saveAutomation(s, "company", def("access", { manual: "none", extensions: undefined }));
    const d = s.setup!.automations!.find((x) => x.id === "access")!;
    d.manifest.triggers = [{ manual: "file", extensions: [".MWT"] }];
    expect(setAutomationTrigger(s, "access", { manual: "file", extensions: [".MWT"] })).toBeNull();
    expect(triggerOf(d)).toEqual({ manual: "file", extensions: [".mwt"] });
  });
});

describe("Meldung an den Nutzer", () => {
  it("nur Text, gekürzt; Ordner nur, wenn es ihn gibt", () => {
    const s: State = seed();
    s.files.push(node("f-aus", "Ausgang", "folder"), node("f-acc", "Access", "folder", "f-aus"));
    expect(noticeOf(s, "  <b>3   Dateien</b>\n geschrieben ", {})).toEqual({ text: "<b>3 Dateien</b> geschrieben" });
    expect(noticeOf(s, "x".repeat(1000), {}).text).toHaveLength(300);
    expect(noticeOf(s, "fertig", { folder: { path: "ausgang/Access" } }).folder).toEqual({ rootId: COMPANY_ROOT, folderId: "f-acc" });
    expect(noticeOf(s, "fertig", { folder: "Ausgang" }).folder).toEqual({ rootId: COMPANY_ROOT, folderId: "f-aus" });
    expect(noticeOf(s, "fertig", { folder: { path: "Gibt/es/nicht" } }).folder).toBeUndefined();
    expect(noticeOf(s, "fertig", { folder: { projectId: "p-unbekannt", path: "" } }).folder).toBeUndefined();
    expect(noticeOf(s, "kaputt", { level: "error" })).toEqual({ text: "kaputt", error: true });
  });

  it("Lauf: Hinweis mit Text und „Ordner öffnen“; Fehler deutlich mit Text", async () => {
    startDemo();
    __test.reset();
    mutate("Ordner", (d) => void d.files.push(node("f-out", "Export", "folder")));
    const code = (body: string) => `export const manifest = { name: "Meldung", trigger: { manual: "none" } };
export default async function (event, bw) { ${body} }`;
    const ok = await saveFromCode({ code: code(`bw.notify("3 Dateien geschrieben", { folder: { area: "company", path: "Export" } }); return 3;`), scope: "personal", enabled: true });
    if ("problems" in ok) throw new Error(ok.problems.join("; "));
    const run = (await runManually(ok.def.id))!;
    expect(run).toMatchObject({ status: "ok", notice: { text: "3 Dateien geschrieben", folder: { rootId: COMPANY_ROOT, folderId: "f-out" } } });
    expect(getState().automationRuns!.find((r) => r.id === run.id)!.logs).toContain("Meldung: 3 Dateien geschrieben");
    const toast = getUI().toasts.at(-1)!;
    expect(toast.text).toBe("„Meldung“: 3 Dateien geschrieben");
    expect(toast.action?.label).toBe("Ordner öffnen");

    const bad = await saveFromCode({ code: code(`bw.notify("Keine Punkte gefunden", { level: "error" }); throw new Error("leer");`), scope: "personal", enabled: true });
    if ("problems" in bad) throw new Error(bad.problems.join("; "));
    const failed = (await runManually(bad.def.id))!;
    expect(failed.status).toBe("error");
    expect(getUI().toasts.at(-1)!.text).toBe("Automation „Meldung“ ist fehlgeschlagen: Keine Punkte gefunden");
  });
});
