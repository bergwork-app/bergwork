// Rückmeldung 23.11.2026 (Foto: Projekteinstellungen 0.1.18, Reiter „Mailanhänge“ mit Ordner Eingang/Ausgang und
// Anhang-Regel, darunter „Noch keine Automationen“, obwohl seine persönliche „Mailanhänge ablegen“ lief): in den Projekteigenschaften ein Reiter mit den Automationen des Projekts; der Eingangsordner ist büroeigen und gehört nicht in eine Projektvariable, ein Platzhalter ist besser
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { MailMessage, State } from "../../domain/types";
import { effectiveEntry, findAutomation, saveAutomation, setOverride, type AutomationDef } from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION, legacyFilingOff } from "../../domain/workspace";
import { archiveIncoming } from "../../domain/mail";
import { defaultDropFolder, ensureDropTarget, inboxFolderId, inboxPatternOf, projectDropTarget } from "../../domain/files-drop";
import { levelEntries } from "./LevelAutomations";

const PID = "p-sonnenhain";
const ROOT = `root:${PID}`;

const def = (id: string, extra: Partial<AutomationDef> = {}): AutomationDef => ({
  id,
  code: "x",
  manifest: { name: id, trigger: { manual: "project" } },
  enabled: true,
  createdBy: "u-alex",
  createdAt: "",
  updatedAt: "",
  approved: { by: "u-alex", at: "", hash: "" },
  ...extra,
});

const top = (s: State) => s.files.filter((f) => f.rootId === ROOT && f.parentId === null && f.kind === "folder" && !f.trashedAt);
const nameOf = (s: State, id: string | null | undefined) => s.files.find((f) => f.id === id)?.name;

describe("Reiter „Automationen“: was auf dem Projekt wirkt", () => {
  it("zeigt Projekt, Vorlage, Unternehmen und meine persönlichen; in der Vorlage keine persönlichen", () => {
    const s: State = seed();
    const templateId = s.projects.find((p) => p.id === PID)!.templateId!;
    saveAutomation(s, "personal", def("mine"));
    saveAutomation(s, "company", def("firm"));
    saveAutomation(s, "template", def("tpl"), templateId);
    saveAutomation(s, "project", def("here"), PID);
    saveAutomation(s, "project", def("elsewhere"), "p-kirchplatz");
    const rows = levelEntries(s, { kind: "project", id: PID }).filter((r) => ["mine", "firm", "tpl", "here", "elsewhere"].includes(r.entry.def.id));
    expect(rows.map((r) => [r.entry.def.id, r.entry.scope, r.inherited])).toEqual([
      ["here", "project", false],
      ["tpl", "template", true],
      ["firm", "company", true],
      ["mine", "personal", true],
    ]);
    expect(levelEntries(s, { kind: "template", id: templateId }).some((r) => r.entry.scope === "personal")).toBe(false);
    expect(levelEntries(s, { kind: "new", templateId }).some((r) => r.entry.def.id === "mine")).toBe(true);
  });

  it("persönliche Automation je Projekt abschalten: nur dort aus, „Wieder erben“ schaltet sie wieder ein", () => {
    const s: State = seed();
    saveAutomation(s, "personal", def("mine"));
    const entry = findAutomation(s, "mine")!;
    setOverride(s, { kind: "project", id: PID }, "mine", { enabled: false });
    expect(effectiveEntry(s, entry, { kind: "project", id: PID }).def.enabled).toBe(false);
    expect(effectiveEntry(s, entry, { kind: "project", id: "p-kirchplatz" }).def.enabled).toBe(true);
    setOverride(s, { kind: "project", id: PID }, "mine", null);
    expect(effectiveEntry(s, entry, { kind: "project", id: PID }).def.enabled).toBe(true);
  });
});

describe("Eingangsordner: Muster des Unternehmens statt Projektvariable", () => {
  it("Vorgabe *Eingang* trifft 01_ wie 03_", () => {
    const s: State = seed();
    expect(inboxPatternOf(s)).toBe("*Eingang*");
    const incoming = top(s).find((f) => f.name === "01_Eingang")!;
    incoming.name = "03_Eingang";
    expect(nameOf(s, inboxFolderId(s, PID))).toBe("03_Eingang");
    expect(nameOf(s, projectDropTarget(s, PID)!.parentId)).toBe("03_Eingang");
  });

  it("das Muster ist änderbar (auch mit Unterordner)", () => {
    const s: State = seed();
    s.setup!.inboxPattern = "*Bilder*";
    expect(nameOf(s, defaultDropFolder(s, ROOT))).toBe("07_Bilder");
    const sub = s.files.find((f) => f.rootId === ROOT && f.kind === "folder" && f.parentId !== null)!;
    const parent = nameOf(s, sub.parentId)!;
    s.setup!.inboxPattern = `${parent.slice(0, 3)}*/${sub.name}`;
    expect(inboxFolderId(s, PID)).toBe(sub.id);
  });

  it("passt kein Ordner, wird er beim Ablegen angelegt (ohne *) – genau einmal", () => {
    const s: State = seed();
    s.setup!.inboxPattern = "*Posteingang*";
    expect(projectDropTarget(s, PID)!.parentId).toBeNull();
    const before = s.files.length;
    const target = ensureDropTarget(s, PID)!;
    expect(nameOf(s, target.parentId)).toBe("Posteingang");
    expect(s.files.find((f) => f.id === target.parentId)!.parentId).toBeNull();
    expect(ensureDropTarget(s, PID)!.parentId).toBe(target.parentId);
    expect(s.files.length).toBe(before + 1);
  });

  it("eine alte gespeicherte Ordnerrolle zählt nicht mehr: ohne Treffer wird der Ordner angelegt", () => {
    const s: State = seed();
    s.setup!.inboxPattern = "*Posteingang*";
    const bilder = top(s).find((f) => f.name === "07_Bilder")!;
    (s.projects.find((p) => p.id === PID)! as unknown as { folderRoles: object }).folderRoles = { incoming: bilder.id };
    expect(nameOf(s, ensureDropTarget(s, PID)!.parentId)).toBe("Posteingang");
  });
});

describe("Alte Anhang-Regel ruht neben der eigenen Automation", () => {
  it("persönliche „Mailanhänge ablegen“ ohne Übernahme im Unternehmen: die Regel legt nicht zusätzlich ab", () => {
    const s: State = seed();
    s.setup!.automations = [];
    const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && s.conversations[m.conversationId])! as MailMessage;
    delete mail.archivedFolderId;
    expect(legacyFilingOff(s)).toBe(false);
    saveAutomation(s, "personal", def("own-attachments", { manifest: { id: ATTACHMENTS_AUTOMATION, name: "Mailanhänge ablegen", trigger: { event: "mail.assigned" } } }));
    expect(legacyFilingOff(s)).toBe(true);
    const before = s.files.length;
    archiveIncoming(s, mail);
    expect(s.files.length).toBe(before);
    expect(mail.archivedFolderId).toBeUndefined();
  });
});
