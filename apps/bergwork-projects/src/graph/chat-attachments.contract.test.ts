// Vertragstest Chat-Anhänge (Rückmeldung 23.11.2026 mit 0.1.19, live mit Martin: Chat-Anhänge gelten in der App als gesendet, kommen aber nicht an; Teams zeigt auf beiden Konten nur eine leere Nachricht).
// Ursache: Anhänge wurden nie in OneDrive/SharePoint abgelegt; die Nachricht ging mit leerem Text und ohne Anhang an
// Teams, berg:work zeigte die lokale Kopie samt Anhang. Regel von Microsoft („Send chatMessage with file attachment“):
// Datei liegt in OneDrive (Chat: „Microsoft Teams Chat Files“ der sendenden Person, freigegeben für die Mitglieder) bzw.
// im Dateiordner des Kanals; `attachments[].id` ist die GUID aus dem eTag des driveItems, `contentUrl` dessen webUrl,
// und der Text trägt `<attachment id="…">`. Bilder gehen eingebettet als hostedContents. Der Mock setzt das durch.

import { describe, expect, it, vi } from "vitest";
import type { Attachment, ChatChannel, State } from "../domain/types";
import { resendChat, sendChat } from "../domain/chat";
import { forwardChat } from "../domain/chat-tools";
import { seed } from "../domain/seed";
import { recentLog } from "../platform/applog";
import { chatContentPath } from "../features/chat/content";
import { CHAT_FILES_FOLDERS, chatAttachmentKind, etagGuid } from "./exec-teams";
import { harness, type Harness } from "./testing";
import { b64, itemGuid, itemPath, putFile, drivePath, type Json, type MockDrive, type MockDriveItem } from "./mock/store";
import { guidFrom } from "./util";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const JANA = mail("u-jana");
const LUKAS = mail("u-lukas");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const text = (name: string, body: string, mime = "application/pdf"): Attachment => ({ id: `att-${name}`, name, mime, size: body.length, content: { type: "text", text: body } });
/** Blob-Speicher der App (IndexedDB) für die Tests: 1×1-PNG */
const blob = async (key: string) => (key.startsWith("k") ? PNG : null);
const me = (h: Harness) => h.sync.status().account!.userId;
const myDrive = (h: Harness) => h.mock.tenant.drives.get(h.mock.tenant.userDrives.get(me(h))!)!;
const aadOf = (h: Harness, address: string) => [...h.mock.tenant.users.values()].find((u) => u.mail.toLowerCase() === address.toLowerCase())!.id;
const personOf = (s: State, address: string) => s.people.find((p) => p.email.toLowerCase() === address.toLowerCase())!;

/** Chat, dessen Mitglieder genau diese Personen (neben mir) sind */
function chatWith(s: State, ...addresses: string[]): ChatChannel {
  const ids = addresses.map((a) => personOf(s, a).id);
  return s.channels.find((c) => c.kind === "chat" && c.graph && c.memberIds.length === ids.length + 1 && ids.every((id) => c.memberIds.includes(id)))!;
}

function chatStore(h: Harness, ch: ChatChannel): Map<string, Json> {
  if (ch.kind === "chat") return h.mock.tenant.chats.get(ch.graph!.id)!.messages;
  return h.mock.tenant.team!.channels.get(ch.graph!.id)!.messages;
}

/** driveItem zur Anhang-ID (eTag-GUID) */
function itemOf(h: Harness, guid: string): { d: MockDrive; item: MockDriveItem } | undefined {
  for (const d of h.mock.tenant.drives.values()) for (const item of d.items.values()) if (itemGuid(item.id) === guid.toUpperCase()) return { d, item };
  return undefined;
}

async function flushAll(h: Harness) {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
}

async function send(h: Harness, ch: ChatChannel, body: string, attachments: Attachment[], opts: { parentId?: string } = {}) {
  let id: string | null = null;
  await h.change((d) => void (id = sendChat(d, ch.id, body, { attachments, parentId: opts.parentId })));
  await flushAll(h);
  return h.store.getState().chat.find((m) => m.id === id)!;
}

describe("Mock wie Teams: Regeln für Datei-Anhänge", () => {
  it("erfundene Anhang-ID (nicht die eTag-GUID) → Teams lässt den Anhang weg, die Nachricht ist leer", async () => {
    const h = await harness();
    const ch = chatWith(h.store.getState(), JANA);
    const drive = myDrive(h);
    const item = putFile(drive, drive.rootId, "Plan.pdf", b64("%PDF plan"), "application/pdf", me(h));
    const url = `${drive.webUrl}/${itemPath(drive, item)}`;
    // so schickte 0.1.19 einen Anhang mit Verweis: ID aus der lokalen Anhang-ID gebildet
    const wrong = guidFrom("att-local-1");
    const res = await h.sync.transport.request<Json>({ method: "POST", path: `/chats/${ch.graph!.id}/messages`, body: { body: { contentType: "html", content: `<p></p><attachment id="${wrong}"></attachment>` }, attachments: [{ id: wrong, contentType: "reference", contentUrl: url, name: "Plan.pdf" }] } });
    expect(res.status).toBe(201);
    expect(res.body.attachments).toEqual([]);
    expect(res.body.body.content).toBe("<p></p>");
    // mit der GUID aus dem eTag kommt er an
    const right = etagGuid(`"{${itemGuid(item.id)}},1"`)!;
    const ok = await h.sync.transport.request<Json>({ method: "POST", path: `/chats/${ch.graph!.id}/messages`, body: { body: { contentType: "html", content: `<attachment id="${right}"></attachment>` }, attachments: [{ id: right, contentType: "reference", contentUrl: url, name: "Plan.pdf" }] } });
    expect(ok.body.attachments).toHaveLength(1);
    // Anhang ohne <attachment> im Text: 400 wie Teams
    const bad = await h.sync.transport.request<Json>({ method: "POST", path: `/chats/${ch.graph!.id}/messages`, body: { body: { contentType: "html", content: "<p>x</p>" }, attachments: [{ id: right, contentType: "reference", contentUrl: url, name: "Plan.pdf" }] } });
    expect(bad.status).toBe(400);
    expect(h.mock.violations).toEqual([]);
  });

  it("Nachrichten-IDs eindeutig wie in Teams – auch zwei Nachrichten in derselben Millisekunde (vorher überschrieb die zweite zu etwa 1:1000 die erste)", async () => {
    const h = await harness();
    const ch = chatWith(h.store.getState(), JANA);
    const path = `/chats/${ch.graph!.id}/messages`;
    const now = Date.now();
    // genau der Fall, der den Beitrag überschrieb: gleiche Uhr, Zufall um eins versetzt, eine Nachricht mehr im Speicher
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const dice = vi.spyOn(Math, "random").mockReturnValueOnce(0.5).mockReturnValueOnce(0.499);
    try {
      const a = await h.sync.transport.request<Json>({ method: "POST", path, body: { body: { contentType: "html", content: "<p>erste</p>" } } });
      const b = await h.sync.transport.request<Json>({ method: "POST", path, body: { body: { contentType: "html", content: "<p>zweite</p>" } } });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(a.body.id).not.toBe(b.body.id);
      expect(chatStore(h, ch).get(a.body.id)!.body.content).toBe("<p>erste</p>");
      expect(chatStore(h, ch).get(b.body.id)!.body.content).toBe("<p>zweite</p>");
    } finally {
      clock.mockRestore();
      dice.mockRestore();
    }
  });

  it("so wie 0.1.19 gesendet (Anhang nie hochgeladen): Teams zeigt eine leere Nachricht – jetzt kommt der Anhang an", async () => {
    const h = await harness();
    const ch = chatWith(h.store.getState(), JANA);
    const m = await send(h, ch, "", [text("Lageplan.pdf", "%PDF lageplan")]);
    const posted = chatStore(h, ch).get(m.graph!.id)!;
    expect(posted.attachments).toHaveLength(1);
    expect(posted.body.content).toContain(`<attachment id="${posted.attachments[0].id}">`);
  });
});

describe("Chat-Anhänge kommen in Teams an", () => {
  it("1:1-Chat: Datei in „Microsoft Teams Chat Files“, für die andere Person freigegeben; Bild eingebettet; Jana öffnet beides, Lukas nicht", async () => {
    const a = await harness({ blob });
    const s = a.store.getState();
    const ch = chatWith(s, JANA);
    const m = await send(a, ch, "Plan und Foto", [text("Lageplan.pdf", "%PDF lageplan"), { id: "att-foto", name: "Foto.png", mime: "image/png", size: 68, content: { type: "blob", key: "k-foto" } }]);
    expect(m.graph?.id).toBeTruthy();
    expect(m.sendError).toBeUndefined();
    // in Teams: Datei-Verweis mit der eTag-GUID, Text trägt den Verweis, Bild als hostedContent
    const posted = chatStore(a, ch).get(m.graph!.id)!;
    expect(posted.attachments).toHaveLength(1);
    const ref = posted.attachments[0];
    const found = itemOf(a, ref.id)!;
    expect(found).toBeTruthy();
    expect(found.item.name).toBe("Lageplan.pdf");
    expect(CHAT_FILES_FOLDERS as readonly string[]).toContain(found.d.items.get(found.item.parentId!)!.name);
    expect(found.d.id).toBe(myDrive(a).id);
    expect(found.item.grants).toEqual([aadOf(a, JANA)]);
    expect(Object.keys(posted._hosted ?? {})).toHaveLength(1);
    expect(posted.body.content).toMatch(/<img src="https:\/\/graph\.microsoft\.com\/v1\.0\/chats\/[^"]+\/hostedContents\/[^"]+\/\$value"/);
    // lokal: Verweise wie aus Teams gelesen (Öffnen im Browser, Vorschau über Graph)
    expect(m.attachments!.map((x) => chatAttachmentKind(x))).toEqual(["link", "image"]);
    expect(m.attachments![0]!.graph).toMatchObject({ id: ref.id, webUrl: ref.contentUrl, extra: { share: "1" } });

    // Jana (zweite Person, eigenes Gerät): sieht Text, Datei und Bild und kann beide öffnen
    const jana = await harness({ mock: a.mock, user: JANA });
    const theirs = jana.store.getState().chat.find((x) => x.graph?.id === m.graph!.id)!;
    expect(theirs.text).toBe("Plan und Foto");
    const img = theirs.attachments!.find((x) => x.inline)!;
    const file = theirs.attachments!.find((x) => !x.inline)!;
    expect(file.name).toBe("Lageplan.pdf");
    const r1 = await jana.sync.transport.request<string>({ method: "GET", path: chatContentPath(file)!, responseType: "base64" });
    expect(r1.status).toBe(200);
    expect(atob(r1.body)).toBe("%PDF lageplan");
    const r2 = await jana.sync.transport.request<string>({ method: "GET", path: chatContentPath(img)!, responseType: "base64" });
    expect(r2.status).toBe(200);
    expect(r2.body).toBe(PNG);

    // Lukas ist nicht im Chat: kein Zugriff auf die Datei im OneDrive von Alex
    const lukas = await harness({ mock: a.mock, user: LUKAS });
    const denied = await lukas.sync.transport.request<string>({ method: "GET", path: chatContentPath(file)!, responseType: "base64" });
    expect(denied.status).toBe(403);
    expect(a.mock.violations).toEqual([]);
  }, 60_000);

  it("Gruppenchat: mehrere Dateien, eine große (Upload-Sitzung), für alle Mitglieder freigegeben", async () => {
    const a = await harness();
    const ch = chatWith(a.store.getState(), JANA, LUKAS);
    const big = "x".repeat(5 * 1024 * 1024 + 123);
    const m = await send(a, ch, "Unterlagen", [text("A.pdf", "%PDF a"), text("B.txt", "b", "text/plain"), text("Punktwolke.las", big, "application/octet-stream")]);
    expect(m.sendError).toBeUndefined();
    const posted = chatStore(a, ch).get(m.graph!.id)!;
    expect(posted.attachments.map((x: Json) => x.name)).toEqual(["A.pdf", "B.txt", "Punktwolke.las"]);
    const items = posted.attachments.map((x: Json) => itemOf(a, x.id)!.item);
    expect(items[2]!.content!.length).toBe(b64(big).length);
    expect(a.mock.uploadLog.length).toBeGreaterThan(1);
    for (const item of items) expect([...(item.grants ?? [])].sort()).toEqual([aadOf(a, JANA), aadOf(a, LUKAS)].sort());
    expect(a.mock.violations).toEqual([]);
  }, 60_000);

  it("Kanal (Beitrag und Antwort): Datei im Dateiordner des Kanals in der Team-Ablage, keine Freigabe nötig", async () => {
    const a = await harness();
    const ch = a.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!;
    const post = await send(a, ch, "Absteckprotokoll", [text("Protokoll.pdf", "%PDF protokoll")]);
    const reply = await send(a, ch, "", [text("Skizze.pdf", "%PDF skizze")], { parentId: post.id });
    const store = chatStore(a, ch);
    const teamDrive = a.mock.tenant.drives.get(a.mock.tenant.groupDrives.get(a.mock.tenant.team!.id)!)!;
    for (const [m, name] of [[post, "Protokoll.pdf"], [reply, "Skizze.pdf"]] as const) {
      expect(m.sendError).toBeUndefined();
      const posted = store.get(m.graph!.id)!;
      expect(posted.attachments).toHaveLength(1);
      const found = itemOf(a, posted.attachments[0].id)!;
      expect(found.d.id).toBe(teamDrive.id);
      expect(found.item.name).toBe(name);
      expect(found.d.items.get(found.item.parentId!)!.name).toBe(a.mock.tenant.team!.channels.get(ch.graph!.id)!.displayName);
      expect(found.item.grants).toBeUndefined();
    }
    expect(store.get(reply.graph!.id)!.replyToId).toBe(post.graph!.id);
    // ein Mitglied des Teams öffnet die Datei
    const jana = await harness({ mock: a.mock, user: JANA });
    const file = jana.store.getState().chat.find((x) => x.graph?.id === reply.graph!.id)!.attachments![0]!;
    expect((await jana.sync.transport.request({ method: "GET", path: chatContentPath(file)!, responseType: "base64" })).status).toBe(200);
    expect(a.mock.violations).toEqual([]);
  }, 60_000);

  it("Datei aus der Projektablage: vorhandenes driveItem verlinken (kein Hochladen), im Chat freigeben", async () => {
    const a = await harness();
    const ch = chatWith(a.store.getState(), JANA);
    // Projektablage: Bibliothek der Firmen-Site (ohne Besitzer)
    const drive = [...a.mock.tenant.drives.values()].find((d) => !d.owner)!;
    const folder = drivePath(drive, drive.rootId, "26-014 Neubau Sonnenhain", true)!;
    const item = putFile(drive, folder.id, "Absteckplan.pdf", b64("%PDF absteckplan"), "application/pdf");
    a.mock.clearRequests();
    const m = await send(a, ch, "", [{ id: "att-p", name: "Absteckplan.pdf", mime: "application/pdf", size: 16, source: { driveId: drive.id, itemId: item.id } }]);
    expect(m.sendError).toBeUndefined();
    const posted = chatStore(a, ch).get(m.graph!.id)!;
    expect(posted.attachments[0].id).toBe(itemGuid(item.id));
    expect(a.mock.requests.filter((r) => r.method === "PUT" || /createUploadSession/.test(r.path))).toEqual([]);
    expect(item.grants).toEqual([aadOf(a, JANA)]);
    expect(a.mock.violations).toEqual([]);
  });

  it("Weiterleiten einer empfangenen Datei in einen anderen Chat: über die Adresse auflösen, für die neuen Mitglieder freigeben", async () => {
    const a = await harness();
    const s0 = a.store.getState();
    const toJana = chatWith(s0, JANA);
    const sent = await send(a, toJana, "Plan", [text("Plan.pdf", "%PDF plan")]);
    const toLukas = chatWith(a.store.getState(), LUKAS);
    let id: string | null = null;
    await a.change((d) => void (id = forwardChat(d, sent.id, toLukas.id)));
    await flushAll(a);
    const fwd = a.store.getState().chat.find((m) => m.id === id)!;
    expect(fwd.sendError).toBeUndefined();
    const posted = chatStore(a, toLukas).get(fwd.graph!.id)!;
    expect(posted.attachments[0].id).toBe(sent.attachments![0]!.graph!.id);
    expect([...itemOf(a, posted.attachments[0].id)!.item.grants!].sort()).toEqual([aadOf(a, JANA), aadOf(a, LUKAS)].sort());
    expect(a.mock.violations).toEqual([]);
  });

  it("Bearbeiten behält Datei und Bild", async () => {
    const a = await harness({ blob });
    const ch = chatWith(a.store.getState(), JANA);
    const m = await send(a, ch, "erst", [text("Plan.pdf", "%PDF plan"), { id: "att-i", name: "Bild.png", mime: "image/png", size: 68, content: { type: "blob", key: "k" } }]);
    await a.change((d) => {
      const x = d.chat.find((y) => y.id === m.id)!;
      x.text = "dann";
      x.edited = true;
    });
    await flushAll(a);
    const posted = chatStore(a, ch).get(m.graph!.id)!;
    expect(posted.body.content).toContain("dann");
    expect(posted.attachments).toHaveLength(1);
    expect(posted.body.content).toContain("/hostedContents/");
    expect(a.mock.violations).toEqual([]);
  });

  it("Antwort verloren (504) nach dem Senden: kein zweites Hochladen, keine zweite Nachricht", async () => {
    const a = await harness();
    const ch = chatWith(a.store.getState(), JANA);
    a.mock.inject({ method: "POST", path: /^\/chats\/.+\/messages$/, status: 504, after: true });
    let id: string | null = null;
    await a.change((d) => void (id = sendChat(d, ch.id, "", { attachments: [text("Plan.pdf", "%PDF plan")] })));
    for (let i = 0; i < 6 && a.sync.queue.size; i += 1) {
      for (const op of a.sync.queue.ops) op.nextAt = 0;
      await a.sync.flush();
    }
    expect(a.sync.queue.size).toBe(0);
    const msgs = [...chatStore(a, ch).values()].filter((x) => x.attachments?.length);
    expect(msgs).toHaveLength(1);
    const drive = myDrive(a);
    expect([...drive.items.values()].filter((i) => i.name.startsWith("Plan"))).toHaveLength(1);
    expect(a.store.getState().chat.find((m) => m.id === id)!.graph?.id).toBe(msgs[0]!.id);
  });
});

describe("Nie „gesendet“ ohne Beleg", () => {
  it("Teams übernimmt den Anhang nicht: Nachricht „nicht gesendet“ mit Grund, Protokollzeile ohne Namen, Erneut senden", async () => {
    const a = await harness();
    const ch = chatWith(a.store.getState(), JANA);
    // Teams antwortet 201, hat den Anhang aber nicht (leere Nachricht wie bei Florian und Martin)
    a.mock.inject({ method: "POST", path: /^\/chats\/.+\/messages$/, status: 201, body: { id: "999", body: { contentType: "html", content: "<p></p>" }, attachments: [] } });
    const m = await send(a, ch, "", [text("Geheimplan Müller.pdf", "%PDF")]);
    expect(m.graph?.id).toBe("999");
    expect(m.sendError?.text).toBe("Anhang ist in Teams nicht angekommen");
    const line = recentLog().find((l) => l.includes("Anhänge nicht übernommen"))!;
    expect(line).toContain("Dateien 0/1");
    expect(recentLog().join("\n")).not.toContain("Müller");
    // Erneut senden: neue Nachricht kommt an, die leere wird gelöscht
    a.mock.tenant.chats.get(ch.graph!.id)!.messages.set("999", { id: "999", replyToId: null, messageType: "message", from: { user: { id: me(a) } }, body: { content: "<p></p>" }, attachments: [], reactions: [] });
    let id: string | null = null;
    await a.change((d) => void (id = resendChat(d, m.id)));
    await flushAll(a);
    const s = a.store.getState();
    const again = s.chat.find((x) => x.id === id)!;
    expect(again.sendError).toBeUndefined();
    expect(chatStore(a, ch).get(again.graph!.id)!.attachments).toHaveLength(1);
    expect(s.chat.find((x) => x.id === m.id)?.deleted).toBe(true);
    expect(a.mock.tenant.chats.get(ch.graph!.id)!.messages.get("999")!.deletedDateTime).toBeTruthy();
  });

  it("Hochladen abgelehnt (403): keine Nachricht an Teams, Fehler an der Nachricht", async () => {
    const a = await harness();
    const ch = chatWith(a.store.getState(), JANA);
    a.mock.inject({ method: "PUT", path: /:\/content/, status: 403, times: 5 });
    a.mock.clearRequests();
    const m = await send(a, ch, "Plan", [text("Plan.pdf", "%PDF plan")]);
    expect(m.graph).toBeUndefined();
    expect(m.sendError?.text).toBeTruthy();
    expect(a.mock.requests.filter((r) => r.method === "POST" && /\/messages$/.test(r.path))).toEqual([]);
    expect(recentLog().some((l) => l.includes("Nachricht nicht gesendet (1 Anhänge)") && !l.includes("Plan.pdf"))).toBe(true);
  });

  it("Warteschlange gibt eine wartende Nachricht auf: „Nicht gesendet“ statt ewig „Wird gesendet …“", async () => {
    const a = await harness();
    const ch = a.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!;
    // Antwort auf einen Beitrag, der nie in Teams ankommt (gelöscht, bevor er gesendet wurde): wartet auf ihn
    await a.change((d) => {
      d.chat.push({ id: "msg-nie", channelId: ch.id, authorId: d.me, text: "", at: new Date().toISOString(), reactions: [], deleted: true });
      d.chat.push({ id: "msg-antwort", channelId: ch.id, authorId: d.me, text: "Antwort", at: new Date().toISOString(), parentId: "msg-nie", reactions: [] });
    });
    for (let i = 0; i < 205 && a.sync.queue.size; i += 1) {
      for (const op of a.sync.queue.ops) op.nextAt = 0;
      await a.sync.flush();
    }
    expect(a.sync.queue.size).toBe(0);
    const m = a.store.getState().chat.find((x) => x.id === "msg-antwort")!;
    expect(m.graph).toBeUndefined();
    expect(m.sendError?.text).toBeTruthy();
  }, 60_000);

  it("Inhalt fehlt (Datei nicht mehr im Speicher): ehrlicher Fehler statt leerer Nachricht", async () => {
    const a = await harness({ blob: async () => null });
    const ch = chatWith(a.store.getState(), JANA);
    const m = await send(a, ch, "", [{ id: "att-x", name: "Weg.pdf", mime: "application/pdf", size: 10, content: { type: "blob", key: "fehlt" } }]);
    expect(m.graph).toBeUndefined();
    expect(m.sendError?.text).toContain("Weg.pdf");
  });
});
