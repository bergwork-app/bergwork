// Etappe 7: Ebenen Unternehmen → Vorlage → Projekt (Rückmeldung 21.11.: Vorlagen-Automationen wirken live auch in
// bestehenden Projekten, je Projekt abschaltbar; Projekt-Automationen darf das Team bzw. die Verwaltung anlegen),
// Übernahme der Anhang-Regel als mitgelieferte Automation und der Weg Mail zugeordnet → Anhänge abgelegt.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import {
  adoptAttachmentRule,
  appliesTo,
  effectiveEntry,
  findAutomation,
  mayEditAutomations,
  projectsOf,
  saveAutomation,
  setOverride,
  type AutomationDef,
} from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION, attachmentsAutomation, ruleOf } from "../../domain/workspace";
import { archiveIncoming, assignConversation } from "../../domain/mail";
import { instantiate } from "../../domain/templates";
import { getState, mutate, onStateChange, startDemo, undo } from "../../store/store";
import { builtins } from "./builtins";
import { readManifest } from "./sandbox";
import { __test, adoptLegacyRules, drainQueue, saveFromCode } from "./engine";
import { manualAutomations } from "./menu";

const def = (id: string, trigger: object, extra: Partial<AutomationDef> = {}): AutomationDef => ({
  id,
  code: "x",
  manifest: { name: id, trigger: trigger as AutomationDef["manifest"]["trigger"], settings: { folder: { type: "text", default: "A" } } },
  enabled: true,
  createdBy: "u-alex",
  createdAt: "",
  updatedAt: "",
  approved: { by: "u-alex", at: "", hash: "" },
  ...extra,
});

async function settle() {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 10));
}

describe("Ebenen und Erben", () => {
  it("Vorlage wirkt in jedem Projekt dieser Vorlage (auch bestehenden), Projekt nur dort; Abweichungen von oben nach unten", () => {
    const s: State = seed();
    saveAutomation(s, "template", def("t-auto", { manual: "project" }), "tpl-verm");
    saveAutomation(s, "project", def("p-auto", { manual: "project" }), "p-kirchplatz");
    saveAutomation(s, "company", def("c-auto", { event: "file.created" }));
    const t = findAutomation(s, "t-auto")!;
    expect(t).toMatchObject({ scope: "template", ownerId: "tpl-verm" });
    expect(projectsOf(s, t).map((p) => p.id).sort()).toEqual(s.projects.filter((p) => !p.archived && p.templateId === "tpl-verm").map((p) => p.id).sort());
    expect(appliesTo(s, t, "p-sonnenhain")).toBe(true);
    expect(appliesTo(s, t, "p-kirchplatz")).toBe(false);
    expect(appliesTo(s, findAutomation(s, "p-auto")!, "p-kirchplatz")).toBe(true);
    expect(appliesTo(s, findAutomation(s, "p-auto")!, "p-sonnenhain")).toBe(false);

    // Unternehmen: Vorlage ändert Werte, ein Projekt schaltet ab
    const c = findAutomation(s, "c-auto")!;
    setOverride(s, { kind: "template", id: "tpl-verm" }, "c-auto", { values: { folder: "Vorlage" } });
    setOverride(s, { kind: "project", id: "p-uferbogen" }, "c-auto", { enabled: false });
    expect(effectiveEntry(s, c, { kind: "project", id: "p-sonnenhain" }).def).toMatchObject({ enabled: true, values: { folder: "Vorlage" } });
    expect(effectiveEntry(s, c, { kind: "project", id: "p-uferbogen" }).def.enabled).toBe(false);
    expect(effectiveEntry(s, c, { kind: "project", id: "p-kirchplatz" }).def.values).toBeUndefined();
    // eine Vorlage kann eine im Unternehmen abgeschaltete Automation für ihre Projekte einschalten
    saveAutomation(s, "company", def("c-off", { manual: "file" }, { enabled: false }));
    setOverride(s, { kind: "template", id: "tpl-gebaeude" }, "c-off", { enabled: true });
    expect(effectiveEntry(s, findAutomation(s, "c-off")!, { kind: "project", id: "p-kirchplatz" }).def.enabled).toBe(true);
    // „wieder erben“
    setOverride(s, { kind: "project", id: "p-uferbogen" }, "c-auto", null);
    expect(s.projects.find((p) => p.id === "p-uferbogen")!.automationOverrides).toBeUndefined();

    // Rechtsklick: nur, was im Projekt des Ziels gilt
    const names = (projectId: string) => manualAutomations(s, "project", projectId).map((d) => d.id);
    expect(names("p-sonnenhain")).toEqual(["t-auto"]);
    expect(names("p-kirchplatz")).toEqual(["p-auto"]);
    setOverride(s, { kind: "project", id: "p-sonnenhain" }, "t-auto", { enabled: false });
    expect(names("p-sonnenhain")).toEqual([]);
  });

  it("Rechte: Vorlage mit Vorlagen-Recht, Projekt das Team (oder Verwaltung), sonst nicht", () => {
    const s: State = seed();
    s.setup!.editTemplates = "selected";
    s.setup!.editTemplatesIds = [];
    s.me = "u-mira";
    expect(mayEditAutomations(s, "personal")).toBe(true);
    expect(mayEditAutomations(s, "template", "tpl-verm")).toBe(false);
    expect(mayEditAutomations(s, "project", "p-uferbogen")).toBe(true); // Team
    expect(mayEditAutomations(s, "project", "p-muehlenhof")).toBe(false); // nicht im Team
  });
});

describe("in der App", () => {
  it("Vorlagen-Automation läuft beim Anlegen nur in Projekten dieser Vorlage; abgeschaltet im Projekt = kein Lauf", async () => {
    startDemo();
    __test.reset();
    const code = `export const manifest = { id: "test.tpl", name: "Vorlagen-Gruß", trigger: { event: "project.created" }, permissions: ["projects.read"] };
export default async function (event) { return "hallo " + event.project.title; }`;
    const saved = await saveFromCode({ code, scope: "template", ownerId: "tpl-verm", enabled: true });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    expect(findAutomation(getState(), "test.tpl")).toMatchObject({ scope: "template", ownerId: "tpl-verm" });
    expect(findAutomation(getState(), "test.tpl")!.def.approved?.by).toBe(getState().me);
    const off = onStateChange(__test.onChange);
    let a = "";
    let b = "";
    try {
      mutate("A", (d) => void (a = instantiate(d, { templateId: "tpl-verm", number: "26-100", name: "Mit Vorlage", ownerId: d.me })));
      mutate("B", (d) => void (b = instantiate(d, { templateId: "tpl-gebaeude", number: "26-101", name: "Andere Vorlage", ownerId: d.me })));
      await settle();
      await drainQueue();
    } finally {
      off();
    }
    const runs = getState().automationRuns!.filter((r) => r.automationId === "test.tpl");
    expect(runs.map((r) => r.projectId)).toEqual([a]);
    expect(runs[0]!.logs.join(" ")).toContain("Mit Vorlage");
    expect(b).toBeTruthy();
  });

  it("Übernahme der Anhang-Regel: Werte, Vorlagen- und Projekt-Ausnahmen bleiben; danach legt die Automation ab", async () => {
    startDemo();
    __test.reset();
    // Ausgangslage wie bisher: Unternehmensregel, eine Vorlage mit eigener Regel, ein Projekt mit eigener Regel
    mutate("Regeln", (d) => {
      d.setup!.attachmentRule = { enabled: true, path: "{Eingang}/{Datum} {Betreff}", skipInlineImages: true };
      d.templates.find((t) => t.id === "tpl-gebaeude")!.attachmentRule = { enabled: true, path: "Pläne/{Absender}", skipInlineImages: true };
      d.projects.find((p) => p.id === "p-uferbogen")!.attachmentRule = { enabled: false, path: "{Eingang}/{Datum} {Betreff}", skipInlineImages: true };
    });
    const before = getState();
    const expected = Object.fromEntries(before.projects.map((p) => [p.id, ruleOf(before, p.id)]));
    expect(await adoptLegacyRules()).toBe(true);
    expect(await adoptLegacyRules()).toBe(false); // nur einmal
    const s = getState();
    const auto = attachmentsAutomation(s)!;
    expect(auto).toMatchObject({ id: ATTACHMENTS_AUTOMATION, enabled: true, builtin: "mail-attachments", values: { path: "{Eingang}/{Datum} {Betreff}" } });
    expect(auto.approved?.by).toBe(s.me);
    expect(s.templates.find((t) => t.id === "tpl-gebaeude")!.attachmentRule).toBeUndefined();
    expect(s.templates.find((t) => t.id === "tpl-gebaeude")!.automationOverrides?.[auto.id]).toEqual({ values: { path: "Pläne/{Absender}" } });
    expect(s.projects.find((p) => p.id === "p-uferbogen")!.automationOverrides?.[auto.id]).toEqual({ enabled: false });
    // jede Projektregel wie vorher
    for (const p of s.projects) expect(ruleOf(s, p.id), p.id).toEqual({ ...expected[p.id], emptyFolders: expected[p.id]!.emptyFolders ?? true });

    // alter Weg ruht: Zuordnen allein legt nichts mehr ab
    const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && !m.archivedFolderId)!;
    mutate("frei", (d) => void (d.conversations[mail.conversationId] = undefined as unknown as string));
    const direct = structuredClone(getState());
    assignConversation(direct, mail.conversationId, "p-sonnenhain");
    expect(direct.mails.find((m) => m.id === mail.id)!.archivedFolderId).toBeUndefined();
    expect(archiveIncoming(direct, direct.mails.find((m) => m.id === mail.id)!)).toBeUndefined();

    // neuer Weg: Mail zuordnen → Ereignis „zugeordnet“ → Automation → Anhänge im Projekt
    const off = onStateChange(__test.onChange);
    try {
      mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, "p-sonnenhain"));
      await settle();
      await drainQueue();
    } finally {
      off();
    }
    const run = getState().automationRuns!.find((r) => r.automationId === ATTACHMENTS_AUTOMATION);
    expect(run?.status, run?.error).toBe("ok");
    expect(run?.calls.map((c) => c.op)).toEqual(["mail_attachments_file"]);
    const after = getState();
    const filed = after.files.filter((f) => f.sourceMailId === mail.id && f.kind === "file" && f.rootId === "root:p-sonnenhain");
    expect(filed.length).toBeGreaterThan(0);
    expect(after.mails.find((m) => m.id === mail.id)!.archivedFolderId).toBeTruthy();
  });

  it("Zuordnen: Ereignis sofort still eingetragen, Ablegen + Protokoll + Abhaken später in EINER Änderung", async () => {
    // 0.1.16: Eintragen, Ablegen, Protokoll und Abhaken waren vier Änderungen (je ein Neuzeichnen), als Mikrotasks vor
    // dem Bild – ab dem zweiten Zuordnen ~280 statt ~140 ms (interne Notiz measurement-mail-assign-0116)
    startDemo();
    __test.reset();
    await adoptLegacyRules();
    const s = getState();
    const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && !m.archivedFolderId)!;
    mutate("frei", (d) => void (d.conversations[mail.conversationId] = undefined as unknown as string));
    let phase: "sync" | "micro" | "later" = "sync";
    const seen: string[] = [];
    const states: State[] = [];
    const offLog = onStateChange((_prev, next) => {
      seen.push(phase);
      states.push(next);
    });
    const off = onStateChange(__test.onChange);
    try {
      mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, "p-sonnenhain"));
      phase = "micro";
      for (let i = 0; i < 200; i++) await null;
      phase = "later";
      await settle();
      await drainQueue();
    } finally {
      off();
      offLog();
    }
    expect(seen[0]).toBe("sync");
    // direkt danach genau eine: das Ereignis in der Warteschlange (dauerhaft, ohne Neuzeichnen), noch nichts abgelegt
    expect(seen.filter((p) => p === "micro")).toEqual(["micro"]);
    const queued = states[seen.indexOf("micro")]!;
    expect(queued.automationQueue).toHaveLength(1);
    expect(queued.files.some((f) => f.sourceMailId === mail.id)).toBe(false);
    // später: die Lauf-ID vor dem Start (Absturzschutz, still, nur `automationInflight`), dann genau eine Änderung mit
    // dem Lauf samt Ablegen, Protokoll und Abhaken
    expect(seen.filter((p) => p === "later")).toEqual(["later", "later"]);
    const begun = states[seen.indexOf("later")]!;
    expect(Object.keys(begun.automationInflight ?? {})).toHaveLength(1);
    expect(begun.files).toBe(queued.files);
    const run = states.at(-1)!;
    expect(run.files.some((f) => f.sourceMailId === mail.id && f.rootId === "root:p-sonnenhain")).toBe(true);
    expect(run.automationRuns?.[0]).toMatchObject({ automationId: ATTACHMENTS_AUTOMATION, status: "ok" });
    expect(run.automationQueue ?? []).toEqual([]);
    expect(run.automationRuns![0]!.undo).toHaveLength(1);
    // ein Strg Z nimmt Zuordnen und Ablegen zusammen zurück (#407; bis dahin zwei Schritte: erst das Ablegen, dann das
    // Zuordnen – so nicht gewollt), das nächste dann die Änderung davor
    undo();
    expect(getState().files.some((f) => f.sourceMailId === mail.id && !f.trashedAt && f.rootId === "root:p-sonnenhain")).toBe(false);
    expect(getState().conversations[mail.conversationId]).toBeFalsy();
    expect(getState().mails.find((m) => m.id === mail.id)!.archivedFolderId).toBeFalsy();
    // „Lauf rückgängig“ bleibt möglich (eigene Gegenänderung des Laufs)
    expect(run.automationRuns![0]!.undo![0]!.length).toBeGreaterThan(0);
  });

  it("mitgelieferte Anhänge-Automation: Kopf passt zur Übernahme (Ereignis, Einstellungen, Rechte)", async () => {
    const b = builtins().find((x) => x.key === "mail-attachments")!;
    const { manifest } = await readManifest(b.code());
    expect(manifest).toMatchObject({ id: ATTACHMENTS_AUTOMATION, trigger: { event: "mail.assigned" }, permissions: ["mail.read", "files.write:project"] });
    expect(Object.keys((manifest as { settings: object }).settings)).toEqual(["path", "skipInlineImages", "emptyFolders", "saveMail"]);
    // Übernahme ohne alte Regel: Vorgaben aus dem Code
    const s: State = seed();
    delete (s.setup as { attachmentRule?: unknown }).attachmentRule;
    adoptAttachmentRule(s, { id: ATTACHMENTS_AUTOMATION, code: b.code(), manifest: manifest as AutomationDef["manifest"], enabled: true, createdBy: s.me, createdAt: "", updatedAt: "" });
    expect(attachmentsAutomation(s)?.values?.path).toBe("*Eingang*/{Datum} - {Absender}");
  });
});
