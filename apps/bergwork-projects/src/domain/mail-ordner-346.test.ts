// Windows-Abnahme 0.1.78 (#346): Die zweite Mail desselben Absenders am selben Tag landete beim Ablegen der Anhänge in
// einem neuen Ordner „<Datum> - <Absender> (3)“ statt im vorhandenen gleichnamigen. Jetzt nimmt die Ablage bei gleichem
// Zielnamen den vorhandenen Ordner (wie online „anlegen mit fail, bei 409 übernehmen“); „(n)“ gibt es nur noch für
// gleichnamige Dateien darin. Beispieldaten, Namen erfunden.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { AttachmentRule, MailMessage, State } from "./types";
import { archiveIncoming, assignConversation, fileMailCopy } from "./mail";
import { getState, mutate, startDemo } from "../store/store";
import { setAttachmentRule } from "./workspace";

const PID = "p-sonnenhain";
const ROOT = `root:${PID}`;
const RULE: AttachmentRule = { enabled: true, path: "Korrespondenz/{Datum} - {Absender}", skipInlineImages: false };

/** zweite Mail desselben Absenders am selben Tag, eigener Anhang (Name wie beim ersten, damit „(2)“ bei der Datei greift) */
function zwilling(d: State, from: MailMessage, id: string, subject: string): MailMessage {
  const m: MailMessage = { ...structuredClone(from), id, subject, conversationId: `c-${id}`, internetMessageId: `<${id}@example.org>`, archivedFolderId: undefined, graph: undefined };
  m.date = new Date(Date.parse(from.date) + 60 * 60_000).toISOString();
  d.mails.push(m);
  // Zuordnen legt nach der Regel des Projekts ab (wie die Automation)
  assignConversation(d, m.conversationId, PID);
  const drin = d.mails.find((x) => x.id === id)!;
  if (!drin.archivedFolderId) archiveIncoming(d, drin, RULE);
  return m;
}

const kinder = (s: State, parentId: string) => s.files.filter((f) => f.rootId === ROOT && f.parentId === parentId && !f.trashedAt);

describe("Ordner je Mail: gleicher Zielname nimmt den vorhandenen Ordner (#346)", () => {
  it("zwei Mails desselben Absenders am selben Tag: ein Ordner, beide Anhänge darin, kein „(2)“/„(3)“ am Ordner", () => {
    startDemo();
    const erste = getState().mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared)!;
    mutate("Zuordnen", (d) => {
      setAttachmentRule(d, PID, RULE);
      const m = d.mails.find((x) => x.id === erste.id)!;
      m.archivedFolderId = undefined;
      assignConversation(d, m.conversationId, PID);
      // der Tag ist so früh gewählt, dass zwei Stunden später noch derselbe Tag ist
      m.date = "2026-12-17T07:00:00.000Z";
      // frisch: was die Beispieldaten zu dieser Mail schon abgelegt haben, weg
      d.files = d.files.filter((f) => f.sourceMailId !== m.id);
      m.archivedFolderId = undefined;
    });
    let zweite!: MailMessage;
    let dritte!: MailMessage;
    const vorlage = getState().mails.find((x) => x.id === erste.id)!;
    mutate("Ablegen", (d) => {
      const m = d.mails.find((x) => x.id === erste.id)!;
      archiveIncoming(d, m, RULE);
      zweite = zwilling(d, vorlage, "m-zweite", "Nachtrag");
      dritte = zwilling(d, vorlage, "m-dritte", "Noch ein Nachtrag");
      fileMailCopy(d, d.mails.find((x) => x.id === dritte.id)!, RULE);
    });
    const s = getState();
    const ordner = (id: string) => s.mails.find((m) => m.id === id)!.archivedFolderId!;
    expect(ordner(zweite.id)).toBe(ordner(erste.id));
    expect(ordner(dritte.id)).toBe(ordner(erste.id));
    const tag = s.files.find((f) => f.id === ordner(erste.id))!;
    const geschwister = kinder(s, tag.parentId!).filter((f) => f.kind === "folder");
    expect(geschwister.map((f) => f.name)).toEqual([tag.name]);
    expect(geschwister.some((f) => / \(\d+\)$/.test(f.name))).toBe(false);
    // die Anhänge aller drei Mails im selben Ordner; gleichnamige Dateien bekommen „(2)“, „(3)“, die .eml ihren Namen
    const dateien = kinder(s, tag.id).filter((f) => f.kind === "file");
    const n = erste.attachments.length;
    expect(dateien.filter((f) => !f.mailCopy)).toHaveLength(3 * n);
    expect(dateien.filter((f) => f.mailCopy).map((f) => f.sourceMailId)).toEqual([dritte.id]);
    expect(new Set(dateien.map((f) => f.name.toLowerCase())).size).toBe(dateien.length);
  });

  it("vorhandener gleichnamiger Ordner (von Hand bzw. vom Kollegen, ohne Mail): wird genommen", () => {
    startDemo();
    const mail = getState().mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared)!;
    let vorher = "";
    mutate("Ablegen", (d) => {
      const m = d.mails.find((x) => x.id === mail.id)!;
      m.archivedFolderId = undefined;
      assignConversation(d, m.conversationId, PID);
      // derselbe Ordner, den die Regel ergäbe, liegt schon da (ohne `sourceMailId`)
      archiveIncoming(d, m, RULE);
      const tag = d.files.find((f) => f.id === m.archivedFolderId)!;
      delete tag.sourceMailId;
      for (const f of d.files) if (f.parentId === tag.id) f.trashedAt = new Date().toISOString();
      vorher = tag.id;
      m.archivedFolderId = undefined;
      archiveIncoming(d, m, RULE);
    });
    const s = getState();
    expect(s.mails.find((m) => m.id === mail.id)!.archivedFolderId).toBe(vorher);
    const tag = s.files.find((f) => f.id === vorher)!;
    expect(kinder(s, tag.parentId!).filter((f) => f.kind === "folder").map((f) => f.name)).toEqual([tag.name]);
  });
});
