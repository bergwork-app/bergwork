// Regeln der Benachrichtigungen (#174/#184, domain/notices.ts): Mail und Chat nur ab dem Startpunkt, gesehen ≠ erledigt,
// Chat je Unterhaltung mit Anzahl, stumm zählt nicht, erledigt/gelöscht nimmt die Benachrichtigung weg.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { ackFields, feedKinds, mailNoticeKey, flaggedProjects, noticeFeed, notifyColleague, noticeTarget, openCount, SINCE_KEY, staleSeen, STICKY_KEY } from "./notices";
import type { State } from "./types";

const NOW = Date.parse("2026-11-27T10:00:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const base = (): State => {
  const s = structuredClone(seed());
  // Beispieldaten ohne Neues: alles vor dem Startpunkt gelesen
  for (const m of s.mails) m.read = true;
  return s;
};

describe("Benachrichtigungen", () => {
  it("Mail: ohne Startpunkt nichts; danach nur ungelesene eingehende im eigenen Posteingang, nicht von mir; gesehen bzw. gelesen bzw. erledigt weg", () => {
    const s = base();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const m = s.mails.find((x) => x.mailboxId === own.id && x.folderId === `${own.id}:inbox` && x.direction === "in")!;
    Object.assign(m, { read: false, done: false, date: at(-5) });
    expect(noticeFeed(s, { seen: {}, now: NOW }).filter((e) => e.kind === "mail")).toEqual([]);
    const seen: Record<string, string> = { [SINCE_KEY]: at(-10) };
    const feed = noticeFeed(s, { seen, now: NOW }).filter((e) => e.kind === "mail");
    expect(feed.map((e) => e.key)).toEqual([mailNoticeKey(m)]);
    // vor dem Startpunkt: nicht
    expect(noticeFeed(s, { seen: { [SINCE_KEY]: at(-1) }, now: NOW }).filter((e) => e.kind === "mail")).toEqual([]);
    // zur Kenntnis genommen: weg, Mail bleibt ungelesen und offen
    Object.assign(seen, ackFields(feed, NOW));
    expect(noticeFeed(s, { seen, now: NOW }).filter((e) => e.kind === "mail")).toEqual([]);
    expect(m.read).toBe(false);
    expect(m.done).toBe(false);
    // gelesen bzw. erledigt: auch ohne Haken weg
    const fresh = { [SINCE_KEY]: at(-10) };
    m.done = true;
    expect(noticeFeed(s, { seen: fresh, now: NOW }).filter((e) => e.kind === "mail")).toEqual([]);
    m.done = false;
    m.read = true;
    expect(noticeFeed(s, { seen: fresh, now: NOW }).filter((e) => e.kind === "mail")).toEqual([]);
  });

  it("Chat: eine Zeile je Unterhaltung mit Anzahl; stumm zählt nicht; abgehakt bis zur nächsten Nachricht", () => {
    const s = base();
    const c = s.channels.find((x) => x.memberIds.includes(s.me) && x.memberIds.some((id) => id !== s.me))!;
    const other = c.memberIds.find((id) => id !== s.me)!;
    s.chat = s.chat.filter((m) => m.channelId !== c.id);
    s.chat.push({ id: "m1", channelId: c.id, authorId: other, text: "Hallo", at: at(-3), reactions: [] }, { id: "m2", channelId: c.id, authorId: other, text: "Bist du da?", at: at(-2), reactions: [] });
    const seen: Record<string, string> = { [SINCE_KEY]: at(-10) };
    const reads = { [c.id]: at(-60) };
    const feed = noticeFeed(s, { seen, reads, now: NOW }).filter((e) => e.kind === "chat" && e.key === `c:${c.id}`);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ count: 2, preview: "Bist du da?", from: other, ackValue: at(-2) });
    expect(noticeFeed(s, { seen, reads, muted: { [c.id]: true }, now: NOW }).some((e) => e.key === `c:${c.id}`)).toBe(false);
    Object.assign(seen, ackFields(feed, NOW));
    expect(noticeFeed(s, { seen, reads, now: NOW }).some((e) => e.key === `c:${c.id}`)).toBe(false);
    s.chat.push({ id: "m3", channelId: c.id, authorId: other, text: "Noch was", at: at(-1), reactions: [] });
    expect(noticeFeed(s, { seen, reads, now: NOW }).find((e) => e.key === `c:${c.id}`)?.count).toBe(1);
    // ich habe geantwortet: gelesen
    s.chat.push({ id: "m4", channelId: c.id, authorId: s.me, text: "Ja", at: at(0), reactions: [] });
    expect(noticeFeed(s, { seen, reads, now: NOW }).some((e) => e.key === `c:${c.id}`)).toBe(false);
  });

  it("Kollege benachrichtigt mich: zählt, ! am Projekt; erledigt weg; gelöscht ohne Zahl; nur an Objekten in einem Projekt", () => {
    const s = base();
    const task = s.tasks.find((t) => !t.completedAt && !t.deleted)!;
    const colleague = s.people.find((p) => p.id !== s.me)!;
    // als hätte der Kollege benachrichtigt (aus dessen Datei: Absender = Kollege, an mich)
    const asColleague = { ...s, me: colleague.id } as State;
    const n = notifyColleague(asColleague, "task", task.id, s.me, NOW)!;
    s.notices = asColleague.notices;
    expect(n.from).toBe(colleague.id);
    let feed = noticeFeed(s, { seen: {}, now: NOW });
    expect(openCount(feed)).toBe(1);
    expect([...flaggedProjects(feed)]).toEqual([task.projectId]);
    expect(feed[0]!.title).toBe(task.title);
    // ich selbst kann mich nicht benachrichtigen
    expect(notifyColleague(s, "task", task.id, s.me, NOW)).toBeNull();
    task.completedAt = at(0);
    expect(noticeFeed(s, { seen: {}, now: NOW })).toEqual([]);
    delete task.completedAt;
    task.deleted = true;
    feed = noticeFeed(s, { seen: {}, now: NOW });
    expect(feed.map((e) => e.state)).toEqual(["gone"]);
    expect(openCount(feed)).toBe(0);
    // Mail ohne Projekt: kein Benachrichtigen (der Kollege könnte sie nicht öffnen)
    const loose = s.mails.find((m) => !s.conversations[m.conversationId] && !m.shared);
    if (loose) expect(noticeTarget(s, "mail", loose.id)).toBeNull();
    // älter als 30 Tage: weg
    s.notices = [{ ...n, at: new Date(NOW - 31 * 86_400_000).toISOString() }];
    task.deleted = false;
    expect(noticeFeed(s, { seen: {}, now: NOW })).toEqual([]);
  });
  it("! am Projekt auch für neue Mail in einem Gespräch des Projekts (Rückmeldung 27.11.2026); zur Kenntnis genommen → weg", () => {
    const s = base();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const m = s.mails.find((x) => x.mailboxId === own.id && x.folderId === `${own.id}:inbox` && x.direction === "in")!;
    const project = s.projects.find((p) => !p.archived)!;
    s.conversations[m.conversationId] = project.id;
    Object.assign(m, { read: false, done: false, date: at(-5) });
    const seen: Record<string, string> = { [SINCE_KEY]: at(-10) };
    // Beispieldaten mit Datum von heute (z. B. Chats) zählen gegen den festen Zeitpunkt sonst mit: vorher zur Kenntnis
    // genommen, geprüft wird nur die Mail
    const others = noticeFeed(s, { seen, now: NOW }).filter((e) => e.kind !== "mail");
    Object.assign(seen, ackFields(others, NOW));
    const quiet = { ...seen };
    const feed = noticeFeed(s, { seen, now: NOW });
    expect([...flaggedProjects(feed)]).toContain(project.id);
    Object.assign(seen, ackFields(feed.filter((e) => e.kind === "mail"), NOW));
    expect([...flaggedProjects(noticeFeed(s, { seen, now: NOW }))]).not.toContain(project.id);
    // ohne Projekt: zählt oben, aber kein !
    delete s.conversations[m.conversationId];
    const loose = noticeFeed(s, { seen: quiet, now: NOW });
    expect(loose.some((e) => e.kind === "mail")).toBe(true);
    expect([...flaggedProjects(loose)]).not.toContain(project.id);
  });

  it("#278: ab dem Startpunkt `sticky` bleiben Mail und Chat bis zum Haken – gelesen, geöffnet oder beantwortet nehmen sie nicht weg", () => {
    const s = base();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const m = s.mails.find((x) => x.mailboxId === own.id && x.folderId === `${own.id}:inbox` && x.direction === "in")!;
    Object.assign(m, { read: true, done: false, date: at(-5) });
    const c = s.channels.find((x) => x.memberIds.includes(s.me) && x.memberIds.some((id) => id !== s.me))!;
    const other = c.memberIds.find((id) => id !== s.me)!;
    s.chat = s.chat.filter((x) => x.channelId !== c.id);
    s.chat.push({ id: "s1", channelId: c.id, authorId: other, text: "Hallo", at: at(-4), reactions: [] });
    // gelesen (Teams/hier) und beantwortet
    s.chat.push({ id: "s2", channelId: c.id, authorId: s.me, text: "Ja", at: at(-3), reactions: [] });
    const reads = { [c.id]: at(-1) };
    const keys = (seen: Record<string, string>) => noticeFeed(s, { seen, reads, now: NOW }).map((e) => e.key);
    // ohne Startpunkt der Regel (älterer Stand): wie bisher weg
    expect(keys({ [SINCE_KEY]: at(-10) })).not.toContain(mailNoticeKey(m));
    expect(keys({ [SINCE_KEY]: at(-10) })).not.toContain(`c:${c.id}`);
    // mit Startpunkt davor: bleiben stehen
    const seen: Record<string, string> = { [SINCE_KEY]: at(-10), [STICKY_KEY]: at(-6) };
    // Beispieldaten mit Datum von heute (Mails, Chats) zählen gegen den festen Zeitpunkt sonst mit: vorher zur Kenntnis
    // genommen, geprüft werden nur die eigenen Einträge (wie im Test zum ! für Mail oben)
    const mine = new Set([mailNoticeKey(m), `c:${c.id}`]);
    Object.assign(seen, ackFields(noticeFeed(s, { seen, reads, now: NOW }).filter((e) => !mine.has(e.key)), NOW));
    const feed = noticeFeed(s, { seen, reads, now: NOW });
    expect(feed.map((e) => e.key)).toEqual(expect.arrayContaining([mailNoticeKey(m), `c:${c.id}`]));
    expect(feed.find((e) => e.key === `c:${c.id}`)?.count).toBe(1);
    expect(feedKinds(feed)).toMatchObject({ mail: 1, chat: 1 });
    // vor dem Startpunkt Eingegangenes zählt wie bisher nur ungelesen
    expect(keys({ [SINCE_KEY]: at(-10), [STICKY_KEY]: at(-4.5) })).not.toContain(mailNoticeKey(m));
    // erst der Haken nimmt sie weg; erledigt weiterhin auch
    Object.assign(seen, ackFields(feed, NOW));
    expect(keys(seen)).not.toContain(mailNoticeKey(m));
    expect(keys(seen)).not.toContain(`c:${c.id}`);
    m.done = true;
    expect(keys({ [SINCE_KEY]: at(-10), [STICKY_KEY]: at(-6) })).not.toContain(mailNoticeKey(m));
    // der Startpunkt wird nie als altes Häkchen aufgeräumt
    expect(staleSeen({ [STICKY_KEY]: "2000-01-01T00:00:00.000Z", [SINCE_KEY]: "2000-01-01T00:00:00.000Z", "m:x": "2000-01-01T00:00:00.000Z" }, NOW)).toEqual(["m:x"]);
  });

  it("nicht gesendete Mail: steht ohne Startpunkt da, führt zur jetzigen Unterhaltung; abgehakt, gesendet oder gelöscht weg", () => {
    const s = base();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const firma = s.mailboxes.find((m) => m.kind === "shared")!;
    const vorlage = s.mails.find((x) => x.mailboxId === own.id)!;
    const entwurf = (id: string, mailboxId: string) => ({ ...structuredClone(vorlage), id, mailboxId, folderId: `${mailboxId}:drafts`, conversationId: `conv-${id}`, isDraft: true, subject: id, sendError: { at: at(-60 * 24 * 40), text: "In Outlook geändert: Anhänge", pruefen: true as const } });
    s.mails.push(entwurf("eigene", own.id), entwurf("firma", firma.id));
    const feed = (seen = {}) => noticeFeed(s, { seen, now: NOW }).filter((e) => e.kind === "unsent");
    expect(feed().map((e) => [e.title, e.target?.scope])).toEqual([["eigene", "personal"], ["firma", "company"]]);
    expect(feedKinds(feed())).toMatchObject({ unsent: 2, unsure: 0 });
    const m = s.mails.find((x) => x.id === "eigene")!;
    m.conversationId = "AAQkAD-neu";
    expect(feed()[0]!.target!.id).toBe("AAQkAD-neu");
    expect(feed(ackFields(feed(), NOW))).toEqual([]);
    m.folderId = `${own.id}:trash`;
    delete s.mails.find((x) => x.id === "firma")!.sendError;
    expect(feed()).toEqual([]);
  });
});
