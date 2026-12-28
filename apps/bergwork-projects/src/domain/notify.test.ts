// Windows-Benachrichtigungen (#250): dieselben Ereignisse wie die Glocke – Mail, Chat, Benachrichtigung eines
// Kollegen; je Art abschaltbar, nichts Eigenes, kein Sturm nach dem Hochfahren (eine Sammelmeldung).
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { produce } from "immer";
import { earlierEvent, notifyAny, notifyBatch, notifyEvents, notifyOn } from "./notify";
import type { State } from "./types";

const at = (min: number) => new Date(Date.parse("2026-11-27T10:00:00Z") + min * 60_000).toISOString();
const SINCE = at(0);

function base(notify: Record<string, boolean> = {}): State {
  return produce(seed(), (d) => void (d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, notify }));
}

describe("Systembenachrichtigungen (#250)", () => {
  it("Chat und Kollegen ohne Eingriff an, Mail wie gewählt; je Art abschaltbar", () => {
    const s = base();
    expect(notifyOn(s, "chat")).toBe(true);
    expect(notifyOn(s, "notices")).toBe(true);
    expect(notifyOn(s, "mail")).toBe(false);
    expect(notifyAny(s)).toBe(true);
    expect(notifyAny(base({ chat: false, notices: false }))).toBe(false);
  });

  it("neue Chatnachricht eines anderen: eine Meldung je Chat; eigene, stumme und der offene Chat nicht", () => {
    const prev = base();
    const c = prev.channels.find((x) => x.memberIds.includes(prev.me) && x.memberIds.some((id) => id !== prev.me))!;
    const other = c.memberIds.find((id) => id !== prev.me)!;
    const next = produce(prev, (d) => {
      d.chat.push({ id: "c1", channelId: c.id, authorId: other, text: "Hallo", at: at(1), reactions: [] });
      d.chat.push({ id: "c2", channelId: c.id, authorId: other, text: "Plan ist da", at: at(2), reactions: [] });
      d.chat.push({ id: "c3", channelId: c.id, authorId: d.me, text: "Danke", at: at(3), reactions: [] });
    });
    const ev = notifyEvents(prev, next, { since: SINCE }).filter((e) => e.kind === "chat");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.body).toBe("Plan ist da");
    expect(ev[0]!.href).toContain(`/chat/${c.id}`);
    expect(notifyEvents(prev, next, { since: SINCE, muted: { [c.id]: true } }).filter((e) => e.kind === "chat")).toEqual([]);
    expect(notifyEvents(prev, next, { since: SINCE, openChannel: c.id }).filter((e) => e.kind === "chat")).toEqual([]);
    expect(notifyEvents(prev, produce(next, (d) => void (d.personalSetup![d.me]!.notify = { chat: false })), { since: SINCE }).filter((e) => e.kind === "chat")).toEqual([]);
  });

  it("#278: Chat-Zählung fürs Protokoll – neu von anderen, gemeldet, stumm, offen, vor dem Start, abgeschaltet", () => {
    const prev = base();
    const [c, d2] = prev.channels.filter((x) => x.memberIds.includes(prev.me) && x.memberIds.some((id) => id !== prev.me));
    const other = c!.memberIds.find((id) => id !== prev.me)!;
    const next = produce(prev, (d) => {
      d.chat.push({ id: "t1", channelId: c!.id, authorId: other, text: "Eins", at: at(1), reactions: [] });
      d.chat.push({ id: "t2", channelId: d2!.id, authorId: other, text: "Zwei", at: at(-5), reactions: [] });
      d.chat.push({ id: "t3", channelId: c!.id, authorId: d.me, text: "Eigene", at: at(2), reactions: [] });
    });
    expect(notifyBatch(prev, next, { since: SINCE }).chat).toMatchObject({ fresh: 2, chats: 1, muted: 0, open: 0, earlier: 1, off: false });
    expect(notifyBatch(prev, next, { since: SINCE, muted: { [c!.id]: true } }).chat).toMatchObject({ fresh: 2, chats: 0, muted: 1 });
    expect(notifyBatch(prev, next, { since: SINCE, openChannel: c!.id }).chat).toMatchObject({ fresh: 2, chats: 0, open: 1 });
    const off = produce(next, (d) => void (d.personalSetup![d.me]!.notify = { chat: false }));
    expect(notifyBatch(prev, off, { since: SINCE }).chat).toMatchObject({ fresh: 2, chats: 0, off: true });
    // ohne neue Chatnachrichten keine Zählung (keine Protokollzeile)
    expect(notifyBatch(prev, prev, { since: SINCE }).chat).toBeUndefined();
  });

  it("Benachrichtigung eines Kollegen: Meldung mit Titel aus der eigenen Kopie, Klick führt zum Objekt", () => {
    const prev = base();
    const task = prev.tasks.find((x) => !x.deleted && !x.completedAt)!;
    const colleague = prev.people.find((p) => p.id !== prev.me)!;
    // aus der Datei des Kollegen: nur die Planner-ID (eigene Kopie der Aufgabe mit eigener lokaler ID)
    const next = produce(prev, (d) => {
      d.tasks.find((x) => x.id === task.id)!.graph = { id: "planner-1" } as never;
      d.notices = [{ id: "n-1", from: colleague.id, to: d.me, projectId: task.projectId, kind: "task", link: { g: "planner-1" }, title: "", at: at(1), file: "f-1" }];
    });
    const ev = notifyEvents(prev, next, { since: SINCE }).filter((e) => e.kind === "notices");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.title).toContain(colleague.name);
    expect(ev[0]!.body).toBe(task.title);
    expect(ev[0]!.href).toBe(`#/project/${task.projectId}/tasks/${task.id}`);
    // eigene Benachrichtigung (an einen Kollegen) meldet nichts
    const own = produce(prev, (d) => void (d.notices = [{ id: "n-2", from: d.me, to: colleague.id, projectId: task.projectId, kind: "task", item: task.id, title: task.title, at: at(1) }]));
    expect(notifyEvents(prev, own, { since: SINCE }).filter((e) => e.kind === "notices")).toEqual([]);
  });

  it("vor dem Start Eingegangenes: keine Einzelmeldungen, eine Sammelmeldung „n neue Mails“", () => {
    const prev = base({ mail: true });
    const own = prev.mailboxes.find((m) => m.kind === "personal" && m.ownerId === prev.me)!.id;
    const tpl = prev.mails.find((m) => m.mailboxId === own)!;
    const next = produce(prev, (d) => {
      for (let i = 0; i < 12; i++) d.mails.push({ ...tpl, id: `m-alt-${i}`, folderId: `${own}:inbox`, read: false, isDraft: false, from: { name: "Kunde", email: "kunde@example.org" }, subject: `Alt ${i}`, date: at(-60 - i), shared: undefined });
      d.mails.push({ ...tpl, id: "m-neu", folderId: `${own}:inbox`, read: false, isDraft: false, from: { name: "Kunde", email: "kunde@example.org" }, subject: "Neu", date: at(5), shared: undefined });
    });
    const b = notifyBatch(prev, next, { since: SINCE });
    expect(b.events.filter((e) => e.kind === "mail").map((e) => e.body)).toEqual(["Neu"]);
    expect(b.earlier).toBe(12);
    expect(earlierEvent(b.earlier, b.earlierMails)!.body).toMatch(/12/);
    expect(earlierEvent(0, 0)).toBeNull();
  });
});
