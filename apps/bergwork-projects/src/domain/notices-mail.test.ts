// #285 (Rückmeldung 30.11.2026: Benachrichtigungen zu Mails kommen doppelt; neue, schon zugeordnete Mail ohne Benachrichtigung):
// neue Mails zählen im eigenen Postfach in jedem Ordner außer Gesendet/Entwürfe/Gelöscht und in Firmenpostfächern mit
// Zugriff; Kopien derselben Nachricht (Message-ID) ergeben einen Eintrag; Zählung fürs Protokoll.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { ackFields, emptyMailTally, noticeFeed, SINCE_KEY, STICKY_KEY } from "./notices";
import { notifyEvents } from "./notify";
import { produce } from "immer";
import type { MailMessage, State } from "./types";

const NOW = Date.parse("2026-11-27T10:00:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const SEEN = { [SINCE_KEY]: at(-60) };

function setup() {
  const s = structuredClone(seed());
  s.mails = [];
  const own = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
  const info = s.mailboxes.find((b) => b.kind === "shared")!;
  const project = s.projects.find((p) => !p.archived)!;
  s.mailFolders.push({ id: `${own.id}:p-285`, mailboxId: own.id, parentId: null, name: "Projekt", kind: "project", projectId: project.id });
  const other = s.people.find((p) => p.id !== s.me)!;
  let n = 0;
  const mail = (over: Partial<MailMessage>): MailMessage => {
    n += 1;
    const m: MailMessage = { id: `m-285-${n}`, mailboxId: own.id, folderId: `${own.id}:inbox`, conversationId: `conv-285-${n}`, direction: "in", from: { name: other.name, email: "kunde@example.invalid" }, to: [], cc: [], subject: `Betreff ${n}`, body: "", date: at(-5), read: false, done: false, flagged: false, attachments: [], ...over };
    s.mails.push(m);
    return m;
  };
  return { s, own, info, project, mail };
}

const mailEntries = (s: State, seen: Record<string, string> = SEEN, tally = emptyMailTally()) => noticeFeed(s, { seen, now: NOW }, tally).filter((e) => e.kind === "mail");

describe("Glocke: welche Mails zählen (#285)", () => {
  it("eigenes Postfach in jedem Ordner außer Gesendet, Entwürfe, Gelöscht; Firmenpostfach mit Zugriff", () => {
    const { s, own, info, project, mail } = setup();
    const inProject = mail({ folderId: `${own.id}:p-285` });
    const inArchive = mail({ folderId: `${own.id}:archive` });
    mail({ folderId: `${own.id}:sent` });
    mail({ folderId: `${own.id}:trash` });
    const shared = mail({ mailboxId: info.id, folderId: `${info.id}:inbox` });
    const feed = mailEntries(s);
    expect(feed.map((e) => e.title).sort()).toEqual([inProject.subject, inArchive.subject, shared.subject].sort());
    // im Projektordner: ! am Projekt, auch ohne Zuordnung der Konversation
    expect(feed.find((e) => e.title === inProject.subject)?.projectId).toBe(project.id);
    expect(feed.find((e) => e.title === shared.subject)?.target?.scope).toBe("company");
    // Firmenpostfach, das ich in Bergwork nicht sehe: zählt nicht
    s.setup = { ...(s.setup ?? {}), mailboxAccess: { [info.id]: { policy: "selected", personIds: [] } } } as State["setup"];
    expect(mailEntries(s).map((e) => e.title)).not.toContain(shared.subject);
  });

  it("Kopien derselben Nachricht (Message-ID, ohne sie gleicher Fingerabdruck): ein Eintrag; Haken an einem nimmt alle", () => {
    const { s, info, mail } = setup();
    const a = mail({ internetMessageId: "<abc@example.invalid>", conversationId: "conv-x" });
    mail({ internetMessageId: "<ABC@example.invalid>", conversationId: "conv-x", id: "m-285-copy" });
    mail({ internetMessageId: "<abc@example.invalid>", conversationId: "conv-x", mailboxId: info.id, folderId: `${info.id}:inbox` });
    // ohne Message-ID: gleiche Unterhaltung, Absender, Minute, Betreff
    mail({ conversationId: "conv-y", subject: "Ohne ID", date: at(-7) });
    mail({ conversationId: "conv-y", subject: "Ohne ID", date: at(-7) });
    const tally = emptyMailTally();
    const feed = mailEntries(s, SEEN, tally);
    expect(feed).toHaveLength(2);
    expect(tally).toMatchObject({ checked: 5, shown: 2, copies: 3 });
    // Ziel: die eigene Kopie
    expect(feed.find((e) => e.title === a.subject)?.target?.scope).toBe("personal");
    const seen = { ...SEEN, ...ackFields(feed.filter((e) => e.title === a.subject), NOW) };
    expect(mailEntries(s, seen).map((e) => e.title)).toEqual(["Ohne ID"]);
    // Häkchen von vor #285 (Schlüssel einer Kopie) gilt weiter
    expect(mailEntries(s, { ...SEEN, "m:m-285-copy": at(0) }).map((e) => e.title)).toEqual(["Ohne ID"]);
    // erledigt an einer Kopie: erledigt
    s.mails.find((m) => m.id === "m-285-copy")!.done = true;
    expect(mailEntries(s).map((e) => e.title)).toEqual(["Ohne ID"]);
  });

  it("Zählung fürs Protokoll: Postfach, Ordner, vor Start, eigene, gelesen, abgehakt", () => {
    const { s, own, info, mail } = setup();
    s.setup = { ...(s.setup ?? {}), mailboxAccess: { [info.id]: { policy: "selected", personIds: [] } } } as State["setup"];
    mail({ mailboxId: info.id, folderId: `${info.id}:inbox` });
    mail({ folderId: `${own.id}:sent` });
    mail({ date: at(-120) });
    const meMail = s.people.find((p) => p.id === s.me)!.email;
    mail({ from: { name: "Ich", email: meMail } });
    mail({ read: true });
    const acked = mail({});
    const feed = mailEntries(s);
    const seen = { ...SEEN, ...ackFields(feed.filter((e) => e.title === acked.subject), NOW) };
    const tally = emptyMailTally();
    mailEntries(s, seen, tally);
    expect(tally).toEqual({ checked: 6, shown: 0, copies: 0, skipped: { mailbox: 1, folder: 1, before: 1, own: 1, read: 1, done: 0, acked: 1 } });
    // ab dem Startpunkt `sticky` bleibt auch gelesen (#278)
    expect(mailEntries(s, { ...SEEN, [STICKY_KEY]: at(-60) }).length).toBe(2);
  });

  it("Windows-Meldung: gleiche Regel, eine Meldung je Nachricht, Kopie einer bekannten Nachricht meldet nichts", () => {
    const { s, own, info } = setup();
    const prev = produce(s, (d) => void (d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, notify: { mail: true } }));
    const base = { direction: "in" as const, from: { name: "Kunde", email: "kunde@example.invalid" }, to: [], cc: [], body: "", read: false, done: false, flagged: false, attachments: [], date: at(1) };
    const next = produce(prev, (d) => {
      d.mails.push({ ...base, id: "t1", mailboxId: own.id, folderId: `${own.id}:p-285`, conversationId: "c1", subject: "Im Projektordner", internetMessageId: "<t1@x>" });
      d.mails.push({ ...base, id: "t2", mailboxId: info.id, folderId: `${info.id}:inbox`, conversationId: "c1", subject: "Im Projektordner", internetMessageId: "<t1@x>" });
      d.mails.push({ ...base, id: "t3", mailboxId: own.id, folderId: `${own.id}:sent`, conversationId: "c2", subject: "Gesendet", internetMessageId: "<t3@x>" });
    });
    const ev = notifyEvents(prev, next, { since: at(0) }).filter((e) => e.kind === "mail");
    expect(ev.map((e) => e.body)).toEqual(["Im Projektordner"]);
    // später taucht eine weitere Kopie auf (z. B. verschoben): keine zweite Meldung
    const later = produce(next, (d) => void d.mails.push({ ...base, id: "t4", mailboxId: own.id, folderId: `${own.id}:inbox`, conversationId: "c1", subject: "Im Projektordner", internetMessageId: "<t1@x>" }));
    expect(notifyEvents(next, later, { since: at(0) }).filter((e) => e.kind === "mail")).toEqual([]);
  });
});
