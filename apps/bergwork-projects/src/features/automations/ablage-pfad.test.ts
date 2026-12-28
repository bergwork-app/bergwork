// Rückmeldung 23.11.2026 (Lauf 07:06 „fehlgeschlagen: Unbekannter Platzhalter {01_Eingang}“, Ordner danach in 03_Eingang
// umbenannt): den fehlenden Ordner anlegen statt einen Fehler zu zeigen; ein Platzhalter im Namen, weil der Ordner mal 01_Eingang und mal 03_Eingang heißt. Die Ablage scheitert nie am Pfad: fehlende
// Ordner werden angelegt, `{…}` ohne Bedeutung ist ein Ordnername, `*` trifft einen vorhandenen Ordner, eine fehlende
// Eingangsrolle wird über den Namen gefunden. Beide Operationen (Anhänge, .eml) lösen den Pfad gleich auf.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { MailMessage, State } from "../../domain/types";
import { setAutomationValues, settingValues } from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION, attachmentsAutomation } from "../../domain/workspace";
import { archiveIncoming, assignConversation, attachmentFolder, fileMailCopy } from "../../domain/mail";
import { roleFolderId } from "../../domain/folder-roles";
import { getState, mutate, onStateChange, startDemo } from "../../store/store";
import { __test, adoptLegacyRules, drainQueue, rerunFailed, retryPathFailures } from "./engine";

const PID = "p-sonnenhain";
const ROOT = `root:${PID}`;

async function settle() {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 10));
}

const top = (s: State) => s.files.filter((f) => f.rootId === ROOT && f.parentId === null && f.kind === "folder" && !f.trashedAt);
const nameOf = (s: State, id: string | null | undefined) => s.files.find((f) => f.id === id)?.name;

/** Wie bei Florian: Eingang heißt jetzt 03_Eingang */
function renamedIncoming(d: State) {
  const incoming = top(d).find((f) => f.name === "01_Eingang")!;
  incoming.name = "03_Eingang";
}

async function setup(path: string) {
  startDemo();
  __test.reset();
  expect(await adoptLegacyRules()).toBe(true);
  const auto = attachmentsAutomation(getState())!;
  mutate("Einstellungen", (d) => setAutomationValues(d, auto.id, { ...settingValues(auto), path, saveMail: true }));
  const mail = getState().mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && !m.archivedFolderId)!;
  mutate("frei", (d) => {
    d.conversations[mail.conversationId] = undefined as unknown as string;
    renamedIncoming(d);
  });
  return mail;
}

async function assign(mail: MailMessage) {
  const off = onStateChange(__test.onChange);
  try {
    mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, PID));
    await settle();
    await drainQueue();
  } finally {
    off();
  }
  return getState().automationRuns!.find((r) => r.automationId === ATTACHMENTS_AUTOMATION)!;
}

describe("Mailanhänge ablegen: der Pfad scheitert nie", () => {
  it("{01_Eingang} nach dem Umbenennen: Ordner wird angelegt, Anhänge und .eml im selben Ordner, Hinweis im Protokoll", async () => {
    const mail = await setup("{01_Eingang}/{Datum} - {Absender}");
    const run = await assign(mail);
    expect(run.status, run.error).toBe("ok");
    expect(run.calls.map((c) => [c.op, c.ok])).toEqual([["mail_attachments_file", true], ["mail_file_eml", true]]);
    const s = getState();
    const folder = s.files.find((f) => f.id === s.mails.find((m) => m.id === mail.id)!.archivedFolderId)!;
    expect(nameOf(s, folder.parentId)).toBe("01_Eingang");
    expect(s.files.find((f) => f.id === folder.parentId)!.parentId).toBeNull();
    const inFolder = s.files.filter((f) => f.parentId === folder.id && f.kind === "file" && !f.trashedAt);
    expect(inFolder.some((f) => f.mailCopy)).toBe(true);
    expect(inFolder.some((f) => !f.mailCopy)).toBe(true);
    expect(run.logs).toContain("{01_Eingang} ist kein Platzhalter – wird als Ordnername verwendet");
    expect(run.logs).toContain("Ordner „01_Eingang“ angelegt");
  });

  it("*_Eingang trifft den umbenannten 03_Eingang, kein neuer Ordner oben", async () => {
    const mail = await setup("*_Eingang/{Datum} - {Absender}");
    const before = top(getState()).length;
    const run = await assign(mail);
    expect(run.status, run.error).toBe("ok");
    const s = getState();
    const folder = s.files.find((f) => f.id === s.mails.find((m) => m.id === mail.id)!.archivedFolderId)!;
    expect(nameOf(s, folder.parentId)).toBe("03_Eingang");
    expect(top(s).length).toBe(before);
    expect(s.files.filter((f) => f.parentId === folder.id && f.mailCopy).length).toBe(1);
  });

  it("{Eingang}: der Ordner, der zum Muster des Unternehmens passt (03_Eingang)", async () => {
    const mail = await setup("{Eingang}/{Datum} - {Absender}");
    const run = await assign(mail);
    expect(run.status, run.error).toBe("ok");
    const s = getState();
    expect(nameOf(s, roleFolderId(s, PID, "incoming"))).toBe("03_Eingang");
    const folder = s.files.find((f) => f.id === s.mails.find((m) => m.id === mail.id)!.archivedFolderId)!;
    expect(nameOf(s, folder.parentId)).toBe("03_Eingang");
  });

  it("fehlgeschlagener Lauf: „Erneut ausführen“ holt ihn genau einmal nach", async () => {
    const mail = await setup("{Eingang}/{Datum} - {Absender}");
    // Stand 0.1.18 nachgestellt: Lauf mit Pfadfehler im Protokoll, ohne gespeichertes Ziel (nur Betreff und Projekt)
    const failed = { id: "run-alt", automationId: ATTACHMENTS_AUTOMATION, name: "Mailanhänge ablegen", scope: "personal" as const, trigger: "mail.assigned", subject: mail.subject, projectId: PID, at: new Date().toISOString(), ms: 9, status: "error" as const, calls: [], logs: [], error: "Unbekannter Platzhalter {01_Eingang}" };
    mutate("zuordnen ohne Automation", (d) => {
      d.conversations[mail.conversationId] = PID;
      (d.automationRuns ??= []).unshift(failed);
    });
    const run = await rerunFailed("run-alt");
    expect(run?.status, run?.error).toBe("ok");
    expect(run?.target).toEqual({ kind: "mail", id: mail.id });
    const s = getState();
    expect(s.mails.find((m) => m.id === mail.id)!.archivedFolderId).toBeTruthy();
    expect(s.automationRuns!.find((r) => r.id === "run-alt")!.retriedBy).toBe(run!.id);
    expect(await rerunFailed("run-alt")).toBeNull();
  });

  it("nach dem Update: Pfad-Fehler der letzten Tage werden einmal von selbst nachgeholt", async () => {
    const mail = await setup("{01_Eingang}/{Datum} - {Absender}");
    const failed = { id: "run-0706", automationId: ATTACHMENTS_AUTOMATION, name: "Mailanhänge ablegen", scope: "personal" as const, trigger: "mail.assigned", subject: mail.subject, projectId: PID, at: new Date().toISOString(), ms: 9, status: "error" as const, calls: [], logs: [], error: "Unbekannter Platzhalter {01_Eingang} (at default (automation.js:24:39))" };
    const other = { ...failed, id: "run-anders", error: "Graph 503" };
    mutate("zuordnen ohne Automation", (d) => {
      d.conversations[mail.conversationId] = PID;
      (d.automationRuns ??= []).unshift(failed, other);
    });
    expect(await retryPathFailures()).toBe(1);
    expect(await retryPathFailures()).toBe(0);
    const s = getState();
    expect(s.mails.find((m) => m.id === mail.id)!.archivedFolderId).toBeTruthy();
    expect(s.automationRuns!.find((r) => r.id === "run-anders")!.retriedBy).toBeUndefined();
  });
});

describe("Ablage-Pfad (Domäne)", () => {
  const mailOf = (s: State) => s.mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && !m.archivedFolderId)!;
  const fresh = () => {
    startDemo();
    const s = structuredClone(getState()) as State;
    const m = mailOf(s);
    s.conversations[m.conversationId] = PID;
    return { s, m };
  };

  it("mehrere Treffer für *: der erste nach Name – im Hinweis genannt", () => {
    const { s, m } = fresh();
    const second = { ...top(s).find((f) => f.name === "01_Eingang")!, id: "f-zweiter", name: "03_Eingang" };
    s.files.push(second);
    const notes: string[] = [];
    const id = attachmentFolder(s, PID, m, { enabled: true, path: "*Eingang*/Post", skipInlineImages: true }, notes);
    expect(nameOf(s, s.files.find((f) => f.id === id)!.parentId)).toBe("01_Eingang");
    expect(notes).toContain("„*Eingang*“ trifft 2 Ordner – genommen: 01_Eingang");
    const id2 = attachmentFolder(s, PID, m, { enabled: true, path: "*Eingang*/Ablage", skipInlineImages: true });
    expect(nameOf(s, s.files.find((f) => f.id === id2)!.parentId)).toBe("01_Eingang");
  });

  it("* ohne Treffer: angelegt wird der Name ohne *", () => {
    const { s, m } = fresh();
    const notes: string[] = [];
    const id = attachmentFolder(s, PID, m, { enabled: true, path: "*_Korrespondenz", skipInlineImages: true }, notes);
    expect(nameOf(s, id)).toBe("Korrespondenz");
    expect(notes).toContain("Ordner „Korrespondenz“ angelegt");
  });

  it("Anhänge und .eml landen bei jedem Pfad im selben Ordner", () => {
    for (const path of ["{01_Eingang}/{Datum} - {Absender}", "*Eingang*/{Jahr}/{Betreff}", "{Eingang}/{Datum}", "Neu/Tief/{Absender}"]) {
      const { s, m } = fresh();
      const rule = { enabled: true, path, skipInlineImages: true };
      archiveIncoming(s, s.mails.find((x) => x.id === m.id)!, rule);
      const eml = fileMailCopy(s, s.mails.find((x) => x.id === m.id)!, rule)!;
      expect(eml.node.parentId, path).toBe(s.mails.find((x) => x.id === m.id)!.archivedFolderId);
    }
  });
});
