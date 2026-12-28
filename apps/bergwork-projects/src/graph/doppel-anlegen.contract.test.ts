// Doppelt angelegt nach verlorener Antwort (Rückmeldung 26.11.2026, Folge aus dem Planner-Fall, interne Notiz/
// wackler-tabs-ansicht-0136.md): Jede Neuanlage, die nach außen geht, wird bei Microsoft 365 ausgeführt, die Antwort
// geht verloren (504 nach Ausführung). Vor dem nächsten Versuch läuft ein Abgleich, der das neue Objekt schon liest.
// Erwartet: genau ein Objekt bei Microsoft 365 und genau eines lokal, beide verknüpft – je Objektart.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { replyInput, saveDraft } from "../domain/mail-actions";
import { assignConversation } from "../domain/mail";
import { seed } from "../domain/seed";
import { instantiate } from "../domain/templates";
import { dumpRequests, harness } from "./testing";
import type { MockGraph } from "./mock/server";

afterAll(() => dumpRequests());

type H = Awaited<ReturnType<typeof harness>>;

const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

/**
 * Neuanlage mit verlorener Antwort, dann Abgleich vor dem nächsten Versuch, dann Versuch und Abgleich. `status`: 504
 * bzw. 503 nach der Ausführung – 503 wiederholte der Transport bei eigenen Objekten selbst (#269: jetzt `once`)
 */
let status = 504;
/** `idempotent`: der Transport wiederholt 503 wie bisher selbst (zweiter Aufruf 409 → Übernahme), es wartet nichts */
async function lostAnswer(h: H, method: string, path: RegExp, change: (d: State) => void, kind: string, idempotent = false) {
  h.mock.inject({ method, path, status, after: true });
  await h.change(change);
  const op = h.sync.queue.ops.find((o) => o.kind === kind);
  if (idempotent && status === 503) expect(op, `${kind}: 503 wiederholt der Transport (409 → Übernahme)`).toBeUndefined();
  else {
    expect(op, `${kind} wartet nach verlorener Antwort`).toBeTruthy();
    expect(op!.unknown).toBe(true);
  }
  await h.pull();
  await flushAll(h);
  await h.pull();
  expect(h.sync.queue.ops.filter((o) => o.kind === kind)).toEqual([]);
}

const remote = (mock: MockGraph) => {
  const boxes = [...mock.tenant.mailboxes.values()];
  return {
    events: (title: string) => boxes.flatMap((b) => [...b.events.values()]).filter((e) => e.subject === title),
    contacts: (name: string) => boxes.flatMap((b) => [...b.contacts.values()]).filter((c) => c.displayName === name),
    messages: (subject: string) => boxes.flatMap((b) => [...b.messages.values()]).filter((m) => m.subject === subject),
    folders: (name: string) => boxes.flatMap((b) => [...b.folders.values()]).filter((f) => f.displayName === name),
    todo: (title: string) => [...mock.tenant.todo.values()].flatMap((u) => [...u.lists.values()]).flatMap((l) => [...l.tasks.values()]).filter((t) => t.title === title),
  };
};

describe.each([504, 503])("Neuanlage, Antwort verloren (%i nach der Ausführung), Abgleich zuerst: nichts doppelt", (code) => {
  beforeEach(() => void (status = code));
  it("Termin", async () => {
    const h = await harness();
    const title = "Absteckung Doppelprobe";
    await lostAnswer(h, "POST", /\/events$/, (d) => void d.events.push({ id: "ev-doppel", ownerId: d.me, title, start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 90_000_000).toISOString(), attendeeIds: [] }), "event.create");
    const r = remote(h.mock).events(title);
    expect(r).toHaveLength(1);
    const local = h.store.getState().events.filter((e) => e.title === title);
    expect(local.map((e) => e.graph?.id)).toEqual([r[0]!.id]);
  });

  it("Kontakt", async () => {
    const h = await harness();
    const name = "Erna Doppelprobe";
    await lostAnswer(h, "POST", /\/contacts$/, (d) => void d.contacts.push({ id: "c-doppel", name, emails: ["erna@doppel.example"], phones: [], status: "confirmed", ownerId: d.me, projectIds: [], source: "manual", createdAt: new Date().toISOString() }), "contact.create");
    const r = remote(h.mock).contacts(name);
    expect(r).toHaveLength(1);
    const local = h.store.getState().contacts.filter((c) => c.name === name);
    expect(local.map((c) => c.graph?.id)).toEqual([r[0]!.id]);
  });

  it("Mail-Entwurf", async () => {
    const h = await harness();
    const subject = "Doppelprobe Entwurf";
    const box = h.store.getState().mailboxes.find((m) => m.address.startsWith("alex"))!;
    await lostAnswer(h, "POST", /\/messages$/, (d) => void saveDraft(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject, body: "Text", attachments: [] }), "mail.draft");
    const r = remote(h.mock).messages(subject);
    expect(r).toHaveLength(1);
    const local = h.store.getState().mails.filter((m) => m.subject === subject);
    expect(local.map((m) => m.graph?.id)).toEqual([r[0]!.id]);
  });

  it("Antwort-Entwurf (createReply, Antwort verloren vor dem Nachtragen der Bergwork-ID)", async () => {
    const h = await harness();
    const box = h.store.getState().mailboxes.find((m) => m.address.startsWith("alex"))!;
    const incoming = h.store.getState().mails.find((m) => m.mailboxId === box.id && m.direction === "in" && m.graph && !m.isDraft)!;
    const subject = `AW: ${incoming.subject} (Doppelprobe)`;
    // Entwürfe zählen (der verwaiste trüge den Standardbetreff von createReply, nicht den eigenen)
    const drafts = () => [...h.mock.tenant.mailboxes.values()].flatMap((b) => [...b.messages.values()]).filter((m) => m.isDraft === true).length;
    const before = drafts();
    await lostAnswer(h, "POST", /\/createReply$/, (d) => void saveDraft(d, { mailboxId: box.id, to: [incoming.from], cc: [], bcc: [], subject, body: "Antwort", attachments: [], inReplyTo: incoming.id, conversationId: incoming.conversationId }), "mail.draft");
    expect(drafts() - before, "neue Entwürfe in Outlook").toBe(1);
    const r = remote(h.mock).messages(subject);
    expect(r.length).toBe(1);
    const local = h.store.getState().mails.filter((m) => m.subject === subject);
    expect(local.map((m) => m.graph?.id)).toEqual([r[0]!.id]);
  });

  it("Antwort-Entwurf auf eine geteilte Kollegenmail (MIME, Antwort verloren vor dem Nachtragen der Bergwork-ID, #221)", async () => {
    const people = seed().people;
    const TOBIAS = people.find((p) => p.id === "u-tobias")!.email;
    const ALEX = people.find((p) => p.id === "u-alex")!.email;
    const chef = await harness({ user: TOBIAS });
    const incoming = chef.mock.receive(TOBIAS, { subject: "Grenzstein Doppelprobe", from: "erika.sommer@example.org", body: "Der Grenzstein fehlt." });
    await chef.pull();
    const original = chef.store.getState().mails.find((m) => m.graph?.id === incoming.id)!;
    await chef.change((d) => assignConversation(d, original.conversationId, "p-uferbogen"));
    await flushAll(chef);
    const h = await harness({ mock: chef.mock, user: ALEX });
    await h.change((d) => void d.projects.find((p) => p.id === "p-uferbogen")!.memberIds.push(d.me));
    await flushAll(h);
    const copy = h.store.getState().mails.find((m) => m.shared && m.internetMessageId === original.internetMessageId)!;
    expect(copy).toBeTruthy();
    const subject = "AW: Grenzstein Doppelprobe (eigener Betreff)";
    const drafts = () => [...h.mock.mailbox(ALEX).messages.values()].filter((m) => m.isDraft === true);
    const before = drafts().length;
    await lostAnswer(h, "POST", /^\/me\/messages$/, (d) => void saveDraft(d, { ...replyInput(d, copy, "reply"), subject, body: "Wir kommen Dienstag." }), "mail.draft");
    expect(drafts().length - before, "neue Entwürfe im eigenen Postfach").toBe(1);
    const r = drafts().filter((m) => m.subject === subject);
    expect(r).toHaveLength(1);
    const local = h.store.getState().mails.filter((m) => m.subject === subject);
    expect(local.map((m) => m.graph?.id)).toEqual([r[0]!.id]);
  });

  it("Mail-Ordner", async () => {
    const h = await harness();
    const name = "Doppelprobe Ordner";
    const box = h.store.getState().mailboxes.find((m) => m.address.startsWith("alex"))!;
    await lostAnswer(h, "POST", /\/(childFolders|mailFolders)$/, (d) => void d.mailFolders.push({ id: `${box.id}:doppel`, mailboxId: box.id, parentId: `${box.id}:inbox`, name, kind: "custom" }), "mailFolder.create", true);
    const r = remote(h.mock).folders(name);
    expect(r).toHaveLength(1);
    const local = h.store.getState().mailFolders.filter((f) => f.name === name);
    expect(local.map((f) => f.graph?.id)).toEqual([r[0]!.id]);
  });

  it("To-Do-Aufgabe (persönliches Konto)", async () => {
    const h = await harness({ kind: "personal" });
    const title = "Doppelprobe To Do";
    const p = h.store.getState().projects.find((x) => x.id === "p-sonnenhain")!;
    const bucket = h.store.getState().buckets.find((b) => b.projectId === p.id && b.isDefault)!;
    await lostAnswer(h, "POST", /^\/me\/todo\/lists\/[^/]+\/tasks$/, (d) => void d.tasks.push({ id: "t-doppel", projectId: p.id, bucketId: bucket.id, title, notes: "", assigneeIds: [d.me], color: "default", order: 99, checklist: [], createdAt: new Date().toISOString() }), "task.create");
    const r = remote(h.mock).todo(title);
    expect(r).toHaveLength(1);
    const local = h.store.getState().tasks.filter((t) => t.title === title && !t.deleted);
    expect(local.map((t) => t.graph?.id)).toEqual([r[0]!.id]);
  });
});

// #269: eigene Objekte, deren Doppel sichtbar stören, wiederholt der Transport nicht mehr selbst (`once`); der nächste
// Versuch gleicht ab. 503 nach der Ausführung, ohne Abgleich dazwischen
describe("503 nach der Ausführung bei eigenen Objekten: nichts doppelt (#269)", () => {
  const title = (h: H) => h.store.getState().tasks;
  it("To-Do-Aufgabe mit Checkliste: 503 beim ersten Punkt – eine Aufgabe, jeder Punkt einmal, lokal verknüpft", async () => {
    const h = await harness({ kind: "personal" });
    const p = h.store.getState().projects.find((x) => x.id === "p-sonnenhain")!;
    const bucket = h.store.getState().buckets.find((b) => b.projectId === p.id && b.isDefault)!;
    h.mock.inject({ method: "POST", path: /\/checklistItems$/, status: 503, after: true });
    await h.change((d) => void d.tasks.push({ id: "t-cl", projectId: p.id, bucketId: bucket.id, title: "Doppelprobe Checkliste", notes: "", assigneeIds: [d.me], color: "default", order: 99, checklist: [{ id: "c1", text: "Pflöcke", done: false }, { id: "c2", text: "Farbe", done: false }], createdAt: new Date().toISOString() } as State["tasks"][number]));
    await flushAll(h);
    const r = remote(h.mock).todo("Doppelprobe Checkliste");
    expect(r).toHaveLength(1);
    const items = [...((r[0]!.checklistItems as { id: string; displayName: string }[]) ?? [])];
    expect(items.map((c) => c.displayName).sort()).toEqual(["Farbe", "Pflöcke"]);
    const local = title(h).find((t) => t.id === "t-cl")!;
    expect(local.graph?.id).toBe(r[0]!.id);
    expect(local.checklist.map((c) => c.id).sort()).toEqual(items.map((c) => c.id).sort());
  });

  it("To-Do-Checkliste erweitern: 503 beim neuen Punkt – der Punkt einmal", async () => {
    const h = await harness({ kind: "personal" });
    const t = title(h).find((x) => x.graph?.extra?.todoListId && !x.deleted)!;
    h.mock.inject({ method: "POST", path: /\/checklistItems$/, status: 503, after: true });
    await h.change((d) => void d.tasks.find((x) => x.id === t.id)!.checklist.push({ id: "c-neu", text: "Doppelprobe Punkt", done: false }));
    await flushAll(h);
    const task = [...h.mock.tenant.todo.values()].flatMap((u) => [...u.lists.values()]).flatMap((l) => [...l.tasks.values()]).find((x) => x.id === t.graph!.id)!;
    expect(((task.checklistItems as { displayName: string }[]) ?? []).filter((c) => c.displayName === "Doppelprobe Punkt")).toHaveLength(1);
    expect(h.sync.queue.size).toBe(0);
  });

  it("Anhang am Entwurf: 503 beim Hochladen – der Anhang einmal am Entwurf", async () => {
    const h = await harness();
    const box = h.store.getState().mailboxes.find((m) => m.address.startsWith("alex"))!;
    h.mock.inject({ method: "POST", path: /\/messages\/[^/]+\/attachments$/, status: 503, after: true });
    await h.change((d) => void saveDraft(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject: "Doppelprobe Anhang", body: "Text", attachments: [{ id: "att-d", name: "Plan.txt", mime: "text/plain", size: 4, content: { type: "text", text: "Plan" } }] }));
    await flushAll(h);
    const r = remote(h.mock).messages("Doppelprobe Anhang");
    expect(r).toHaveLength(1);
    expect(((r[0]!._attachments ?? r[0]!.attachments) as { name: string }[]).filter((a) => a.name === "Plan.txt")).toHaveLength(1);
  });

  it("Planner-Plan: 503 nach dem Anlegen – ein Plan im Team", async () => {
    const h = await harness();
    h.mock.inject({ method: "POST", path: /^\/planner\/plans$/, status: 503, after: true });
    await h.change((d) => void instantiate(d, { id: "p-plan503", templateId: null, name: "Doppelprobe Plan", number: "", ownerId: d.me, links: { outlook: "owner", sharedMailbox: false, channel: false, notes: "none" } }));
    await flushAll(h);
    expect([...h.mock.tenant.plans.values()].filter((x) => String(x.title).includes("Doppelprobe Plan"))).toHaveLength(1);
  });

  it("To-Do-Liste (persönliches Konto): 503 nach dem Anlegen – eine Liste", async () => {
    const h = await harness({ kind: "personal" });
    h.mock.inject({ method: "POST", path: /^\/me\/todo\/lists$/, status: 503, after: true });
    await h.change((d) => void instantiate(d, { id: "p-liste503", templateId: null, name: "Doppelprobe Liste", number: "", ownerId: d.me, links: { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } }));
    await flushAll(h);
    expect([...h.mock.tenant.todo.values()].flatMap((u) => [...u.lists.values()]).filter((l) => String(l.displayName).includes("Doppelprobe Liste"))).toHaveLength(1);
  });

  it("OneNote-Seite: 503 nach dem Anlegen – eine Seite", async () => {
    const h = await harness();
    // Notizen geöffnet (#307): Abschnitte erst dann bekannt
    await h.sync.readNotes!(null);
    const section = h.store.getState().sections.find((s) => s.graph)!;
    h.mock.inject({ method: "POST", path: /\/sections\/[^/]+\/pages$/, status: 503, after: true });
    await h.change((d) => void d.pages.push({ id: "pg-doppel", sectionId: section.id, title: "Doppelprobe Seite", blocks: [{ id: "b", type: "p", text: "Tor 2" }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), updatedBy: d.me, order: 9 }));
    await flushAll(h);
    const pages = [...h.mock.tenant.onenote.values()].flatMap((nb) => [...nb.pages.values()]).filter((pg) => pg.title === "Doppelprobe Seite");
    expect(pages).toHaveLength(1);
    expect(h.store.getState().pages.find((pg) => pg.id === "pg-doppel")!.graph?.id).toBe(pages[0]!.id);
  });
});
