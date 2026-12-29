// Vertragstest geteilte Projektmails (Kern-Paket A, Rückmeldung 12.11.: das ist ein Kernpunkt): Der Chef ordnet eine Mail aus
// seinem Postfach einem Projekt zu → Kopie als .eml + index.json im Projektordner. Ein zweites Konto (Projektleitung)
// sieht sie im Projekt, antwortet aus dem eigenen Postfach mit In-Reply-To/References (Thread beim Empfänger korrekt),
// die Antwort wird ebenfalls geteilt; Erledigt gilt pro Projekt und kommt beim Chef im Outlook-Original an.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";
import { contextMailboxes, listConversations, replyInput, sendMail, setConversationDone } from "../domain/mail-actions";
import { copiesOf } from "../domain/mail-share";
import { parseMime } from "./mime";
import { DATEN_NAME } from "./datenbibliothek";
import { b64, drivePath, unb64 } from "./mock/store";
import type { MailIndexDoc } from "./mailshare";
import { harness } from "./testing";

const P = "p-uferbogen";
const people = seed().people;
const TOBIAS = people.find((p) => p.id === "u-tobias")!.email;
const ALEX = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Awaited<ReturnType<typeof harness>>) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const lastIndex = (h: Awaited<ReturnType<typeof harness>>): MailIndexDoc =>
  h.mock
    .allRequests()
    .filter((r) => r.method === "PUT" && /\.bergwork\/mails\/index\.json/.test(r.path) && r.path.includes(h.store.getState().projects.find(p=>p.id===P)!.graph!.extra!.folderId!))
    .map((r) => (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as MailIndexDoc)
    .at(-1)!;

describe("Geteilte Projektmails in Microsoft 365", () => {
  it("Chef teilt, zweites Konto sieht die Mail, antwortet mit korrekten Headern, Erledigt gilt pro Projekt", async () => {
    // ------------------------------------------------ Chef: Mail kommt an, wird dem Projekt zugeordnet
    const chef = await harness({ user: TOBIAS });
    const incoming = chef.mock.receive(TOBIAS, { subject: "Grenzstein am Uferbogen", from: "erika.sommer@example.org", body: "Guten Tag, der Grenzstein im Süden fehlt seit den Bauarbeiten." });
    await chef.pull();
    const original = chef.store.getState().mails.find((m) => m.graph?.id === incoming.id)!;
    expect(original.internetMessageId).toMatch(/^<.+>$/);
    await chef.change((d) => assignConversation(d, original.conversationId, P));
    await flushAll(chef);
    // Original-MIME aus dem eigenen Postfach, .eml und Index im Projektordner
    expect(chef.mock.requests.some((r) => r.method === "GET" && r.path.startsWith(`/me/messages/${incoming.id}/$value`))).toBe(true);
    const eml = chef.mock.requests.find((r) => r.method === "PUT" && /\.bergwork\/mails\/[^/]+\.eml:\/content/.test(r.path) && String(r.body).includes(original.internetMessageId!))!;
    expect(parseMime(String(eml.body)).messageId).toBe(original.internetMessageId);
    const index = lastIndex(chef);
    expect(index.mails).toHaveLength(1);
    expect(index.mails[0]).toMatchObject({ messageId: original.internetMessageId, sharedBy: TOBIAS, subject: "Grenzstein am Uferbogen", done: false, direction: "in" });
    const chefCopy = copiesOf(chef.store.getState(), original.conversationId)[0]!;
    expect(chefCopy.graph?.id).toBeTruthy();

    // ------------------------------------------------ zweites Konto (Projektleitung) sieht sie im Mail-Reiter
    const alex = await harness({ mock: chef.mock, user: ALEX });
    // projekt.json des Mocks stammt aus den Beispieldaten (Personen-IDs „u-alex“) – im Projektteam ist das Konto per Entra-ID
    await alex.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(alex);
    const sa = alex.store.getState();
    const copy = sa.mails.find((m) => m.shared && m.internetMessageId === original.internetMessageId)!;
    expect(copy).toBeTruthy();
    expect(copy.body).toContain("Grenzstein im Süden");
    expect(sa.people.find((p) => p.id === copy.shared!.by)?.email).toBe(TOBIAS);
    const boxes = contextMailboxes(sa, { scope: "personal", projectId: P });
    expect(listConversations(sa, boxes, "project:all", P).some((c) => c.mails.some((m) => m.id === copy.id))).toBe(true);

    // ------------------------------------------------ Antworten aus dem eigenen Postfach (Allen antworten)
    const input = replyInput(sa, copy, "replyAll");
    expect(input.to.map((a) => a.email.toLowerCase())).toEqual(expect.arrayContaining(["erika.sommer@example.org", TOBIAS.toLowerCase()]));
    await alex.change((d) => void sendMail(d, { ...input, body: "Wir kommen am Dienstag vorbei." }));
    await flushAll(alex);
    const post = alex.mock.requests.find((r) => r.method === "POST" && r.path === "/me/messages" && /text\/plain/.test(r.headers["content-type"] ?? ""))!;
    expect(post).toBeTruthy();
    const mime = parseMime(new TextDecoder().decode(Uint8Array.from(atob(String(post.body).trim()), (c) => c.charCodeAt(0))));
    expect(mime.inReplyTo).toBe(original.internetMessageId);
    expect(mime.references).toEqual([original.internetMessageId]);
    expect(mime.from?.email.toLowerCase()).toBe(ALEX.toLowerCase());
    // beim Chef (Empfänger) im selben Verlauf: Header bleiben, Konversation gleich
    const atChef = [...chef.mock.mailbox(TOBIAS).messages.values()].find((m) => m._inReplyTo === original.internetMessageId)!;
    expect(atChef).toBeTruthy();
    expect(atChef.conversationId).toBe(incoming.conversationId);
    // die Antwort ist ebenfalls im Projekt geteilt
    expect(alex.sync.queue.recent.filter((r) => r.result === "failed").map((r) => ({ kind: r.op.kind, text: r.text }))).toEqual([]);
    expect(lastIndex(alex).mails.map((e) => e.sharedBy)).toEqual([TOBIAS, ALEX]);

    // ------------------------------------------------ Erledigt pro Projekt: Alex hakt ab → beim Chef in Outlook erledigt
    await alex.change((d) => setConversationDone(d, copy.conversationId, contextMailboxes(d, { scope: "personal", projectId: P }), true));
    await flushAll(alex);
    expect(lastIndex(alex).mails.find((e) => e.sharedBy === TOBIAS)!.done).toBe(true);
    await chef.pull();
    await flushAll(chef);
    expect(chef.store.getState().mails.find((m) => m.id === original.id)!.done).toBe(true);
    expect(chef.mock.mailbox(TOBIAS).messages.get(chef.store.getState().mails.find((m) => m.id === original.id)!.graph!.id)?.flag?.flagStatus).toBe("complete");

    // ------------------------------------------------ Lösen: Kopien des Chefs verschwinden auch beim zweiten Konto
    await chef.change((d) => assignConversation(d, original.conversationId, null));
    await flushAll(chef);
    expect(lastIndex(chef).mails.map((e) => e.sharedBy)).toEqual([ALEX]);
    await alex.pull();
    expect(alex.store.getState().mails.some((m) => m.shared && m.internetMessageId === original.internetMessageId)).toBe(false);
    expect(chef.mock.violations ?? []).toEqual([]);
  });

  it("unveränderte Mail-Liste (index.json) wird beim nächsten vollen Durchgang nicht neu geladen, geänderte schon", async () => {
    // Rückmeldung 25.11.2026: stellt die App zu viele Anfragen an OneDrive? – 14–20 Mail-Listen je vollem Durchgang
    let clock = Date.now();
    const chef = await harness({ user: TOBIAS, now: () => clock });
    const incoming = chef.mock.receive(TOBIAS, { subject: "Grenzstein Nord", from: "erika.sommer@example.org", body: "Der Stein fehlt." });
    await chef.pull();
    const original = chef.store.getState().mails.find((m) => m.graph?.id === incoming.id)!;
    await chef.change((d) => assignConversation(d, original.conversationId, P));
    await flushAll(chef);
    const alex = await harness({ mock: chef.mock, user: ALEX, now: () => clock });
    await alex.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(alex);
    await alex.sync.syncNow();
    expect(alex.store.getState().mails.some((m) => m.shared && m.internetMessageId === original.internetMessageId)).toBe(true);
    // Inhalte von Projektdateien per Element-ID (projekt.json, index.json, termine.json …; .eml und App-Dateien per Pfad)
    const indexReads = () => chef.mock.allRequests().filter((r) => r.method === "GET" && /\/items\/[^/:]+\/content$/.test(r.path)).length;
    // voller Durchgang (Zeit für den vollen Durchgang abgelaufen), nichts geändert: keine Mail-Liste geladen
    const before = indexReads();
    clock += 11 * 60_000;
    await alex.sync.syncNow();
    expect(indexReads()).toBe(before);
    // Chef teilt eine zweite Mail: die geänderte Liste kommt beim nächsten Abgleich an
    const second = chef.mock.receive(TOBIAS, { subject: "Grenzstein Nord", from: "erika.sommer@example.org", body: "Nachtrag.", conversationId: incoming.conversationId });
    await chef.pull();
    await flushAll(chef);
    clock += 11 * 60_000;
    await alex.sync.syncNow();
    expect(indexReads()).toBeGreaterThan(before);
    const copies = alex.store.getState().mails.filter((m) => m.shared && m.conversationId === alex.store.getState().mails.find((x) => x.internetMessageId === original.internetMessageId)?.conversationId);
    expect(copies.length).toBe(2);
    void second;
  });
});

it.each(["eigene", "anderer Besitzer", "weiter geteilt", "ersetzt", "mit Spiegel", "Spiegel weiter geteilt"])("Entfernen auf dem Zweitgerät – %s", async (fall) => {
  const spiegel = fall.includes("Spiegel");
  const first = await harness({ user: TOBIAS });
  if (spiegel) {
    const main = [...first.mock.tenant.drives.values()].find((d) => d.webUrl === first.mock.seed.state.setup!.projectsStorage.url)!;
    first.mock.bibliothekAnlegen(main.id, DATEN_NAME);
    await first.sync.pruefeDatenbibliothek!();
  }
  const mail = first.mock.receive(TOBIAS, { subject: "Höhen", from: "nils@example.org", body: "Höhe 430" });
  await first.pull();
  const original = first.store.getState().mails.find((m) => m.graph?.id === mail.id)!;
  await first.change((d) => assignConversation(d, original.conversationId, P));
  await flushAll(first);
  const h = await harness({ mock: first.mock, user: TOBIAS });
  const s = h.store.getState();
  const copy = s.mails.find((m) => m.shared && m.internetMessageId === original.internetMessageId)!;
  expect(copy.shared?.by).toBe(s.me);
  const { driveId, folderId } = s.projects.find((p) => p.id === P)!.graph!.extra!;
  const drive = h.mock.tenant.drives.get(driveId!)!;
  const index = drivePath(drive, folderId!, ".bergwork/mails/index.json")!;
  const read = () => (JSON.parse(unb64(index.content!)) as MailIndexDoc).mails;
  const [entry] = read();
  const path = ".bergwork/mails/" + entry!.file;
  const eml = drivePath(drive, folderId!, path)!;
  expect(eml).toBeTruthy();
  const data = [...h.mock.tenant.drives.values()].find((d) => d.name === DATEN_NAME);
  if (spiegel) expect(data?.items.has(entry!.item!)).toBe(true);
  else expect(drive.items.has(entry!.item!)).toBe(true);
  if (fall === "ersetzt") {
    drive.items.delete(eml.id);
    drive.items.set("neu", { ...eml, id: "neu" });
  }
  if (fall === "anderer Besitzer" || fall.endsWith("weiter geteilt")) {
    const other = { ...entry!, sharedBy: ALEX };
    index.content = b64(JSON.stringify({ format: 1, mails: fall.endsWith("weiter geteilt") ? [entry, other] : [other] }));
    index.version++;
  }
  await h.change((d) => assignConversation(d, copy.conversationId, null));
  await flushAll(h);
  const weg = fall === "eigene" || fall === "mit Spiegel";
  if (spiegel) expect(data!.items.has(entry!.item!)).toBe(!weg);
  if (fall === "ersetzt") expect(drive.items.has("neu")).toBe(true);
  else {
    expect(drive.items.has(eml.id)).toBe(!weg);
    expect(read().map((e) => e.sharedBy)).toEqual(weg ? [] : [ALEX]);
  }
  expect(h.mock.violations).toEqual([]);
});
