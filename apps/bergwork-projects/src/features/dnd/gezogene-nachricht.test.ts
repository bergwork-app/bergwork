// Rückmeldung 24.11.2026: beim Ziehen einer gesendeten Mail auf „Wartet extern“ wurde die ursprüngliche Mail genommen
// statt der Antwort. Gezogen wird genau die Nachricht, die die Zeile zeigt (bzw. ohne Angabe die
// neueste der Konversation); bei einer eigenen, gesendeten Antwort stehen Notiz und Verweis der Aufgabe auf ihr.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { MailMessage, State } from "../../domain/types";
import { seed } from "../../domain/seed";
import { attachConversationToTask, taskFromConversation } from "../../domain/dnd";
import { listConversations } from "../../domain/mail-actions";
import { applyExternal, getState, startDemo } from "../../store/store";
import { toTasks } from "./targets";

const CONV = "conv-maier-anfrage";

/** Eigene Antwort (gesendet, neuer als die Anfrage) in die Konversation legen */
function withReply(s: State): MailMessage {
  const first = s.mails.filter((m) => m.conversationId === CONV && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date))[0]!;
  const reply: MailMessage = {
    ...structuredClone(first),
    id: "m-eigene-antwort",
    direction: "out",
    folderId: `${first.mailboxId}:sent`,
    from: { name: "Alex Weber", email: s.mailboxes.find((b) => b.id === first.mailboxId)!.address },
    to: [first.from],
    cc: [],
    subject: `AW: ${first.subject}`,
    body: "Guten Tag Herr Maier,\n\nwir brauchen noch den Lageplan mit der Hallenkante. Bitte schicken Sie ihn uns.",
    date: new Date(Date.parse(first.date) + 3600_000).toISOString(),
    internetMessageId: "<eigene-antwort@kerbler.example>",
    attachments: [],
    read: true,
    done: true,
  };
  s.mails.push(reply);
  return reply;
}

describe("Mail auf Aufgaben ziehen: die gezogene Nachricht zählt", () => {
  it("ohne Angabe: die neueste Nachricht, auch die eigene Antwort (nicht die ursprüngliche Mail)", () => {
    const s = seed();
    const reply = withReply(s);
    const id = taskFromConversation(s, CONV, { projectId: "p-muehlenhof" })!;
    const t = s.tasks.find((x) => x.id === id)!;
    expect(t.notes).toContain("Eigene Mail an");
    expect(t.notes).toContain("Lageplan mit der Hallenkante");
    expect(t.attachments?.[0]).toMatchObject({ conversationId: CONV, messageId: reply.internetMessageId, name: expect.stringMatching(/gesendet am/) });
  });

  it("mit Angabe: genau diese Nachricht (die ursprüngliche Anfrage bleibt wählbar)", () => {
    const s = seed();
    withReply(s);
    const first = s.mails.filter((m) => m.conversationId === CONV && m.direction === "in").sort((a, b) => a.date.localeCompare(b.date))[0]!;
    const id = taskFromConversation(s, CONV, { projectId: "p-muehlenhof" }, new Date(), first.id)!;
    const t = s.tasks.find((x) => x.id === id)!;
    expect(t.notes).toContain("Aus Mail von");
    expect(t.attachments?.[0]?.name).not.toMatch(/gesendet am/);
  });

  it("auf eine bestehende Aufgabe: Verweis und Notiz auf die gezogene Antwort", () => {
    const s = seed();
    const reply = withReply(s);
    const t = s.tasks.find((x) => x.projectId === "p-sonnenhain" && !x.deleted)!;
    expect(attachConversationToTask(s, t.id, CONV, reply.id)).toBe(true);
    const after = s.tasks.find((x) => x.id === t.id)!;
    expect(after.notes).toContain("Eigene Mail an");
    expect(after.attachments?.find((a) => a.conversationId === CONV)?.messageId).toBe(reply.internetMessageId);
  });

  it("Zeile aus „Gesendet“ auf „Wartet extern“ gezogen: die Zeile trägt die Antwort, die Aufgabe verweist auf sie", () => {
    startDemo();
    let reply!: MailMessage;
    applyExternal((d) => void (reply = withReply(d)));
    const s = getState();
    // was die Mail-Zeile beim Ziehen mitgibt (MailView: `mailId` = die in der Zeile gezeigte Nachricht)
    const row = listConversations(s, [reply.mailboxId], `${reply.mailboxId}:sent`, null).find((c) => c.id === CONV)!;
    expect(row.latest.id).toBe(reply.id);
    const waiting = s.buckets.find((b) => b.projectId === "p-muehlenhof" && /wartet/i.test(b.name)) ?? s.buckets.find((b) => b.projectId === "p-muehlenhof")!;
    const before = new Set(getState().tasks.map((t) => t.id));
    toTasks({ kind: "mail", items: [{ kind: "mail", id: CONV, title: row.subject, mailId: row.latest.id }] }, { projectId: "p-muehlenhof", bucketId: waiting.id });
    const created = getState().tasks.filter((t) => !before.has(t.id));
    expect(created).toHaveLength(1);
    expect(created[0]!.bucketId).toBe(waiting.id);
    expect(created[0]!.notes).toContain("Eigene Mail an");
    expect(created[0]!.attachments?.[0]?.messageId).toBe(reply.internetMessageId);
  });
});
