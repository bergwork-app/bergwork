// Vertragstest „gilt es fürs ganze Team?“ (Rückmeldung 23.11.2026: das muss zuverlässig funktionieren). Zwei Personen am selben Mandanten: Florian (Mock-Konto Tobias) und
// Martin (Mock-Konto Alex), jede mit eigenem Zustand und eigener Warteschlange. Geprüft wird, was eine Person setzt und
// das Team sehen muss – und dass Persönliches persönlich bleibt.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { assignConversation } from "../domain/mail";
import { addComment } from "../domain/tasks-planner";
import { addTask } from "../domain/tasks";
import { copyToMine, createContact } from "../domain/contacts";
import type { ProjectDoc, TeamDoc } from "./docs";
import type { EventLinkEntry } from "../domain/types";
import { filesHere } from "../domain/mail-filer";
import { drivePath } from "./mock/store";
import { localId } from "./util";
import { projectRootId } from "../domain/files";
import { harness, type Harness } from "./testing";

const P = "p-uferbogen";
const Q = "p-sonnenhain";
const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
/** projekt.json im Mock lesen (was Microsoft 365 gerade hat) */
const remoteDoc = (h: Harness, projectId: ID): ProjectDoc | undefined => {
  for (const drive of h.mock.tenant.drives.values())
    for (const item of drive.items.values())
      if (item.name === "projekt.json" && item.content) {
        const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0)))) as ProjectDoc;
        if (doc.id === projectId) return doc;
      }
  return undefined;
};
type ID = string;

/** .bergwork/mails.json eines Projekts direkt aus dem Mock (was Microsoft 365 gerade hat) */
const linkFile = (h: Harness, projectId: ID): Record<string, EventLinkEntry> | null => {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  const d = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  const item = drivePath(d, p.graph!.extra!.folderId!, ".bergwork/mails.json");
  if (!item?.content) return null;
  return (JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0)))) as { mails: Record<string, EventLinkEntry> }).mails;
};

/** Beide im Projektteam (projekt.json des Mocks kennt nur die Beispiel-IDs) */
async function team(): Promise<{ florian: Harness; martin: Harness }> {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  const meM = martin.store.getState().me;
  await florian.change((d) => {
    for (const id of [P, Q]) {
      const p = d.projects.find((x) => x.id === id)!;
      for (const who of [d.me, meM]) if (!p.memberIds.includes(who)) p.memberIds.push(who);
    }
  });
  await flushAll(florian);
  await martin.pull();
  return { florian, martin };
}

const conversationOf = (s: State, graphId: string) => s.mails.find((m) => m.graph?.id === graphId)!.conversationId;

describe("Team-Geltung: Mail-Zuordnung über alle Kopien", () => {
  for (const share of [false, true]) {
    it(`Florian ordnet eine Mail zu, die Martin in CC auch hat → Martin' eigene Kopie ist im Projekt (Teilen ${share ? "an" : "aus"})`, async () => {
      const { florian, martin } = await team();
      await florian.change((d) => void (d.setup!.shareProjectMails = share));
      await flushAll(florian);
      const msgId = `<cc-${share}-1@example.org>`;
      const atF = florian.mock.receive(FLORIAN, { subject: "Grenzstein am Uferbogen", from: "erika.sommer@example.org", cc: [MARTIN], internetMessageId: msgId });
      const atM = florian.mock.receive(MARTIN, { subject: "Grenzstein am Uferbogen", from: "erika.sommer@example.org", cc: [MARTIN], internetMessageId: msgId });
      await florian.pull();
      await martin.pull();
      await florian.change((d) => assignConversation(d, conversationOf(d, atF.id), P));
      await flushAll(florian);
      await martin.pull();
      await flushAll(martin);
      const sm = martin.store.getState();
      expect(sm.conversations[conversationOf(sm, atM.id)]).toBe(P);
      // auch in Outlook: Martin' Kopie liegt im Projektordner seines Postfachs (andere Geräte, Outlook selbst)
      const inOutlook = martin.mock.mailbox(MARTIN).messages.get(atM.id) ?? [...martin.mock.mailbox(MARTIN).messages.values()].find((m) => m.internetMessageId === msgId);
      expect(martin.mock.mailbox(MARTIN).folders.get(inOutlook!.parentFolderId)?.displayName).not.toBe("Posteingang");
      expect(florian.mock.violations ?? []).toEqual([]);
    });
  }
});

/** Mail, die beide haben (An Florian, CC Martin): Graph-IDs je Postfach */
async function sharedMail(florian: Harness, martin: Harness, tag: string) {
  const msgId = `<${tag}@example.org>`;
  const f = florian.mock.receive(FLORIAN, { subject: `Betreff ${tag}`, from: "erika.sommer@example.org", to: [FLORIAN], cc: [MARTIN], internetMessageId: msgId });
  const m = florian.mock.receive(MARTIN, { subject: `Betreff ${tag}`, from: "erika.sommer@example.org", to: [FLORIAN], cc: [MARTIN], internetMessageId: msgId });
  await florian.pull();
  await martin.pull();
  return { msgId, f: f.id as string, m: m.id as string };
}
const projectOf = (h: Harness, graphId: string) => {
  const s = h.store.getState();
  const mail = s.mails.find((m) => m.graph?.id === graphId);
  return mail ? s.conversations[mail.conversationId] : undefined;
};
const outlookFolderOf = (h: Harness, address: string, graphId: string) => {
  const box = h.mock.mailbox(address);
  return box.folders.get(box.messages.get(graphId)?.parentFolderId)?.displayName;
};
const lastLog = (h: Harness) => h.store.getState().sync.at(-1)?.text ?? "";
const logs = (h: Harness) => h.store.getState().sync.map((e) => e.text).join("\n");

describe("Team-Geltung: Mail-Zuordnung robust", () => {
  it("Lösen und Umziehen wirken für alle; Martin' Kopie geht mit, Outlook folgt", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "loesen");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, x.m)).toBe(P);
    expect(martin.store.getState().mails.find((m) => m.graph?.id === x.m)!.linkedBy).toBeTruthy();
    // Umziehen nach Q
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), Q));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, x.m)).toBe(Q);
    expect(linkFile(florian, P)?.[x.msgId]?.removed).toBe(true);
    // Lösen
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), null));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, x.m)).toBeUndefined();
    expect(outlookFolderOf(martin, MARTIN, x.m)).toBe("Posteingang");
    expect(lastLog(martin)).toContain("Posteingang");
  });

  it("Widerspruch: Martin ordnet seine Kopie später anders zu → gilt für beide, Florian sieht es im Protokoll", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "widerspruch");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    await new Promise((r) => setTimeout(r, 5));
    await martin.change((d) => assignConversation(d, conversationOf(d, x.m), Q));
    await flushAll(martin);
    await florian.pull();
    await flushAll(florian);
    expect(projectOf(florian, x.f)).toBe(Q);
    expect(projectOf(martin, x.m)).toBe(Q);
    expect(logs(florian)).toMatch(/neu zugeordnet|reassigned/);
    // kein Hin und Her: noch ein Abgleich auf beiden Seiten ändert nichts mehr
    await martin.pull();
    await florian.pull();
    expect(projectOf(florian, x.f)).toBe(Q);
    expect(projectOf(martin, x.m)).toBe(Q);
  });

  it("gleichzeitig zwei Projekte (ohne Abgleich dazwischen): früheste gilt für beide, die andere steht sichtbar daneben; eine ausdrückliche Wahl löst es", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "gleichzeitig");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await new Promise((r) => setTimeout(r, 5));
    await martin.change((d) => assignConversation(d, conversationOf(d, x.m), Q));
    await flushAll(florian);
    await flushAll(martin);
    for (let i = 0; i < 2; i += 1) {
      await florian.pull();
      await martin.pull();
      await flushAll(florian);
      await flushAll(martin);
    }
    // nichts überschrieben: beide Einträge stehen, beide sehen dasselbe Projekt und den Widerspruch
    expect(linkFile(florian, P)?.[x.msgId]?.removed).toBeUndefined();
    expect(linkFile(florian, Q)?.[x.msgId]?.removed).toBeUndefined();
    expect(projectOf(florian, x.f)).toBe(P);
    expect(projectOf(martin, x.m)).toBe(P);
    const conflictOf = (h: Harness, gid: string) => h.store.getState().mails.find((m) => m.graph?.id === gid)!.projectConflict?.map((c) => c.projectId);
    expect(conflictOf(florian, x.f)).toEqual([Q]);
    expect(conflictOf(martin, x.m)).toEqual([Q]);
    // Florian entscheidet sich ausdrücklich für Q: für alle Q, kein Widerspruch mehr
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), Q));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    await florian.pull();
    expect(linkFile(florian, P)?.[x.msgId]?.removed).toBe(true);
    expect(projectOf(florian, x.f)).toBe(Q);
    expect(projectOf(martin, x.m)).toBe(Q);
    expect(conflictOf(florian, x.f)).toBeUndefined();
    expect(conflictOf(martin, x.m)).toBeUndefined();
  });

  it("Drosselung (429), Serverfehler und verlorene Antwort beim Schreiben von mails.json: Zuordnung kommt trotzdem an", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "drossel");
    florian.mock.inject({ method: "PUT", path: /mails\.json/, status: 429, retryAfter: 0 });
    florian.mock.inject({ method: "PUT", path: /mails\.json/, status: 503 });
    florian.mock.inject({ method: "PUT", path: /mails\.json/, status: 504, after: true });
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    for (let i = 0; i < 6 && florian.sync.queue.size; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      await florian.sync.flush();
    }
    expect(linkFile(florian, P)?.[x.msgId]).toBeTruthy();
    await martin.pull();
    expect(projectOf(martin, x.m)).toBe(P);
  });

  it("neues Mitglied, zweiter PC von Florian, gelöschte Kopie", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "geraete");
    const y = await sharedMail(florian, martin, "geloescht");
    // Martin löscht seine Kopie von y, bevor Florian zuordnet
    await martin.change((d) => {
      const m = d.mails.find((z) => z.graph?.id === y.m)!;
      m.folderId = `${m.mailboxId}:trash`;
    });
    await florian.change((d) => {
      assignConversation(d, conversationOf(d, x.f), P);
      assignConversation(d, conversationOf(d, y.f), P);
    });
    await flushAll(florian);
    // Martin' neuer PC (oder neues Mitglied): frischer Zustand
    const martin2 = await harness({ mock: florian.mock, user: MARTIN });
    await flushAll(martin2);
    expect(projectOf(martin2, x.m)).toBe(P);
    // gelöschte Kopie bleibt im Papierkorb
    await martin.pull();
    await flushAll(martin);
    const trashed = martin.store.getState().mails.find((z) => z.graph?.id === y.m);
    expect(!trashed || trashed.folderId.endsWith(":trash")).toBe(true);
    // Florians zweiter PC schreibt nichts nach (kein Altbestand, keine doppelten Einträge)
    florian.mock.clearRequests();
    const florian2 = await harness({ mock: florian.mock, user: FLORIAN });
    await flushAll(florian2);
    expect(projectOf(florian2, x.f)).toBe(P);
    expect(florian.mock.requests.filter((r) => r.method === "PUT" && /mails\.json/.test(r.path))).toEqual([]);
  });

  it("Florians zweiter PC liest seine eigene ältere Verschiebung und überstimmt damit nicht Martin' neuere Wahl", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "zweitpc");
    const florian2 = await harness({ mock: florian.mock, user: FLORIAN });
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    await new Promise((r) => setTimeout(r, 5));
    await martin.change((d) => assignConversation(d, conversationOf(d, x.m), Q));
    await flushAll(martin);
    // PC 2 sieht erst jetzt die Verschiebung von PC 1 in Outlook und gleich die neuere Wahl von Martin
    await florian2.pull();
    await flushAll(florian2);
    await florian2.pull();
    await martin.pull();
    expect(projectOf(florian2, x.f)).toBe(Q);
    expect(projectOf(martin, x.m)).toBe(Q);
  });

  it("Martin verschiebt seine Kopie in Outlook in ein anderes Projekt → gilt für Florian ebenso", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "outlookmove");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    const target = martin.mock.folder(MARTIN, "Neubau Sonnenhain");
    const token = martin.mock.issueToken(MARTIN);
    const res = await martin.mock.fetch(`https://graph.microsoft.com/v1.0/me/messages/${x.m}/move`, { method: "POST", headers: { authorization: `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`, "content-type": "application/json" }, body: JSON.stringify({ destinationId: target.id }) });
    expect(res.status).toBe(201);
    await new Promise((r) => setTimeout(r, 5));
    await martin.pull();
    await flushAll(martin);
    await florian.pull();
    await flushAll(florian);
    expect(projectOf(martin, x.m)).toBe(Q);
    expect(projectOf(florian, x.f)).toBe(Q);
  });

  it("Altbestand: Zuordnung von vor 0.1.20 (nur der Outlook-Projektordner) wird nachgetragen und gilt dann für Martin", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "altbestand");
    // ein älterer App-Stand hat die Mail nur in den Outlook-Projektordner verschoben
    const target = florian.mock.folder(FLORIAN, "Teilung Uferbogen 12");
    const token = florian.mock.issueToken(FLORIAN);
    const res = await florian.mock.fetch(`https://graph.microsoft.com/v1.0/me/messages/${x.f}/move`, { method: "POST", headers: { authorization: `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`, "content-type": "application/json" }, body: JSON.stringify({ destinationId: target.id }) });
    expect(res.status).toBe(201);
    expect(linkFile(florian, P)?.[x.msgId]).toBeUndefined();
    // erster Start mit 0.1.20 (frischer Stand)
    const florianNeu = await harness({ mock: florian.mock, user: FLORIAN });
    await flushAll(florianNeu);
    expect(linkFile(florian, P)?.[x.msgId]?.by).toBe(florian.store.getState().me);
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, x.m)).toBe(P);
    // ein zweiter Start trägt nichts mehr nach
    florian.mock.clearRequests();
    const florianDrei = await harness({ mock: florian.mock, user: FLORIAN });
    await flushAll(florianDrei);
    expect(florian.mock.requests.filter((r) => r.method === "PUT" && /mails\.json/.test(r.path))).toEqual([]);
  });

  it("Anhänge: übernommene Zuordnung legt nichts ein zweites Mal ab", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "anhang");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    const sm = martin.store.getState();
    const mine = sm.mails.find((m) => m.graph?.id === x.m)!;
    expect(mine.linkedBy).toBe(florian.store.getState().me);
    expect(sm.files.some((f) => f.sourceMailId === mine.id)).toBe(false);
  });
});

describe("Team-Geltung 2: spätere Antworten, fehlende Rechte, persönliche Projektkontakte, Aufräumen", () => {
  it("spätere Antwort, die nur bei Martin ankommt, gehört zur Unterhaltung, die Florian zugeordnet hat", async () => {
    const { florian, martin } = await team();
    const first = florian.mock.receive(FLORIAN, { subject: "Grenzstein", from: "erika.sommer@example.org", internetMessageId: "<anfang@example.org>" });
    await florian.pull();
    await florian.change((d) => assignConversation(d, conversationOf(d, first.id), P));
    await flushAll(florian);
    // Erika antwortet später und setzt Martin in CC – Martin hat die erste Mail nie bekommen
    const reply = florian.mock.receive(MARTIN, { subject: "AW: Grenzstein", from: "erika.sommer@example.org", internetMessageId: "<antwort@example.org>", inReplyTo: "<anfang@example.org>", references: ["<anfang@example.org>"] });
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, reply.id)).toBe(P);
    expect(martin.store.getState().mails.find((m) => m.graph?.id === reply.id)!.references).toEqual(["<anfang@example.org>"]);
    expect(outlookFolderOf(martin, MARTIN, reply.id)).not.toBe("Posteingang");
  });

  it("keine Schreibrechte auf die Projektdaten: Zuordnung bleibt im eigenen Postfach, Hinweis an der Mail, kein Dauerversuch", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "rechte");
    florian.mock.inject({ method: "PUT", path: /mails\.json/, status: 403, times: 50 });
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    const mine = () => florian.store.getState().mails.find((m) => m.graph?.id === x.f)!;
    expect(projectOf(florian, x.f)).toBe(P);
    expect(mine().linkError?.projectId).toBe(P);
    const puts = () => florian.mock.allRequests().filter((r) => r.method === "PUT" && /mails\.json/.test(r.path)).length;
    const before = puts();
    await florian.pull();
    await flushAll(florian);
    await florian.pull();
    await flushAll(florian);
    expect(puts()).toBe(before);
    expect(projectOf(florian, x.f)).toBe(P);
  });

  it("persönlicher Kontakt in einer Projektrolle (kein Firmenpostfach) ist für Martin sichtbar, nie in seinem Outlook", async () => {
    const { florian, martin } = await team();
    const role = florian.store.getState().projects.find((p) => p.id === P)!.roles.find((r) => !r.kind || r.kind === "contact")!;
    await florian.change((d) => void createContact(d, { name: "Lena Privat", emails: ["lena@example.org"], ownerId: d.me, projectId: P, roleKey: role.key }));
    await flushAll(florian);
    expect(florian.store.getState().contacts.find((c) => c.name === "Lena Privat")!.graph?.extra?.mailbox).toBeUndefined();
    await martin.pull();
    await flushAll(martin);
    const sm = martin.store.getState();
    const ids = sm.projects.find((p) => p.id === P)!.roles.find((r) => r.key === role.key)!.contactIds;
    const c = sm.contacts.find((x) => x.id === ids[0])!;
    expect(c).toMatchObject({ name: "Lena Privat", emails: ["lena@example.org"], fromProject: P });
    // Martin' Abgleich legt den Kontakt nicht in seinem Outlook an
    expect(martin.mock.allRequests().some((r) => r.method === "POST" && /\/contacts$/.test(r.path) && JSON.stringify(r.body).includes("Lena Privat") && r.headers.authorization?.includes(MARTIN))).toBe(false);
  });

  it("persönlicher Projektkontakt: bleibt im Adressbuch des Besitzers, Kopie nur auf Wunsch, ohne Projekt", async () => {
    const { florian, martin } = await team();
    const role = florian.store.getState().projects.find((p) => p.id === P)!.roles.find((r) => !r.kind || r.kind === "contact")!;
    let id = "";
    await florian.change((d) => void (id = createContact(d, { name: "Lena Privat", emails: ["lena@example.org"], ownerId: d.me, projectId: P, roleKey: role.key })));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    // Martin bearbeitet die Karte: nichts geht nach Microsoft 365 (gehört Florian)
    const before = martin.mock.allRequests().length;
    await martin.change((d) => void (d.contacts.find((c) => c.id === id)!.phones = ["+49 1"]));
    await flushAll(martin);
    expect(martin.mock.allRequests().slice(before).filter((r) => r.method !== "GET")).toEqual([]);
    // „Zu meinen Kontakten“: eigene Kopie mit neuer ID, ohne Projekt, in Martin' Outlook
    let copy: string | undefined;
    await martin.change((d) => void (copy = copyToMine(d, id)));
    await flushAll(martin);
    const sm = martin.store.getState();
    const mine = sm.contacts.find((c) => c.id === copy)!;
    expect(mine).toMatchObject({ name: "Lena Privat", ownerId: sm.me, projectIds: [] });
    expect(mine.fromProject).toBeUndefined();
    expect(mine.graph?.id).toBeTruthy();
    expect(sm.contacts.find((c) => c.id === id)?.fromProject).toBe(P);
    // Florians Kontakt bleibt seiner, geteilt ist nur die eine Karte am Projekt
    await florian.pull();
    const sf = florian.store.getState();
    expect(sf.contacts.filter((c) => c.name === "Lena Privat").map((c) => [c.id, c.ownerId])).toEqual([[id, sf.me]]);
    expect(Object.keys(teamFile(florian, P)?.contacts ?? {})).toEqual([id]);
  });

  it("Aufräumen: alte gelöste Einträge fallen beim nächsten Schreiben weg, sobald kein Kollege sie mehr braucht; Zuordnungen bleiben", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "aufraeumen");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    // alter Grabstein und alte Zuordnung direkt in mails.json
    const p = florian.store.getState().projects.find((y) => y.id === P)!;
    const d = florian.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    const item = drivePath(d, p.graph!.extra!.folderId!, ".bergwork/mails.json")!;
    const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content!), (ch) => ch.charCodeAt(0)))) as { mails: Record<string, EventLinkEntry> };
    doc.mails["<alt-geloest@example.org>"] = { by: "u-x", at: "2026-01-01T00:00:00.000Z", removed: true };
    doc.mails["<alt-zugeordnet@example.org>"] = { by: "u-x", at: "2025-01-01T00:00:00.000Z" };
    item.content = btoa(unescape(encodeURIComponent(JSON.stringify(doc))));
    item.version += 1;
    // Martin noch mit 0.1.22 (nimmt alte Markierungen nicht zurück): der Grabstein bleibt
    const seenWith = (app: string) =>
      florian.store.applyExternal((dd) => {
        const team = dd.projects.find((q) => q.id === P)!;
        const known: Record<string, unknown> = {};
        for (const id of [team.ownerId, ...team.memberIds]) {
          const person = dd.people.find((q) => q.id === id);
          if (!person) continue;
          known[`aad-${id}`] = { email: person.email, devices: { g1: { app: id === dd.me ? "0.1.23" : app, seen: new Date().toISOString() } } };
        }
        dd.graph = { ...dd.graph!, personen: { at: new Date().toISOString(), people: known as never } };
      });
    const y = await sharedMail(florian, martin, "aufraeumen2");
    seenWith("0.1.22");
    await florian.change((dd) => assignConversation(dd, conversationOf(dd, y.f), P));
    await flushAll(florian);
    expect(linkFile(florian, P)!["<alt-geloest@example.org>"]).toBeTruthy();
    // alle im Projektteam haben mit einer Fassung abgeglichen, die Markierungen zurücknimmt: beim nächsten Schreiben weg
    const z = await sharedMail(florian, martin, "aufraeumen3");
    seenWith("0.1.23");
    await florian.change((dd) => assignConversation(dd, conversationOf(dd, z.f), P));
    await flushAll(florian);
    const after = linkFile(florian, P)!;
    expect(after["<alt-geloest@example.org>"]).toBeUndefined();
    expect(after["<alt-zugeordnet@example.org>"]).toBeTruthy();
    expect(after[x.msgId]).toBeTruthy();
    expect(after[y.msgId]).toBeTruthy();
  });
});

/** projekt.json im Mock so überschreiben, wie ein App-Stand ≤ 0.1.19 die ganze Datei schreibt (ohne neue Schlüssel) */
function writeAsOldApp(h: Harness, projectId: ID, change: (doc: ProjectDoc) => void) {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  const d = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  const item = drivePath(d, p.graph!.extra!.folderId!, ".bergwork/projekt.json")!;
  const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content!), (c) => c.charCodeAt(0)))) as ProjectDoc & Record<string, unknown>;
  delete doc.stamps;
  delete doc.conflicts;
  delete doc.contacts;
  change(doc);
  item.content = btoa(unescape(encodeURIComponent(JSON.stringify(doc))));
  item.version += 1;
}
/** .bergwork/projekt-team.json direkt aus dem Mock */
const teamFile = (h: Harness, projectId: ID): TeamDoc | null => {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  const d = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  const item = drivePath(d, p.graph!.extra!.folderId!, ".bergwork/projekt-team.json");
  return item?.content ? (JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0)))) as TeamDoc) : null;
};
const leadOf = (h: Harness) => h.store.getState().projects.find((p) => p.id === P)!;

describe("Team-Geltung: Projektleitung (Rückmeldung 23.11.: zwei Geräte setzten nacheinander die Projektleitung, die zweite überschrieb die erste)", () => {
  it("beide 0.1.20, Martin hat Florians Wahl noch nicht: die frühere gilt, Martin' Wahl steht sichtbar daneben; Übernehmen löst es", async () => {
    const { florian, martin } = await team();
    const F = florian.store.getState().me;
    const M = martin.store.getState().me;
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.ownerId = F));
    await flushAll(florian);
    // Martin' Schreiben scheitert zunächst (Netz), dazwischen liest sein Abgleich Florians Fassung – Änderung wartet
    martin.mock.inject({ method: "PUT", path: /projekt\.json/, status: 503, times: 1 });
    await martin.change((d) => void (d.projects.find((p) => p.id === P)!.ownerId = M));
    await martin.pull();
    for (let i = 0; i < 4 && martin.sync.queue.size; i += 1) await martin.sync.flush();
    expect(remoteDoc(florian, P)!.ownerId).toBe(F);
    expect(Object.values(teamFile(florian, P)?.conflicts?.ownerId ?? {}).map((c) => c.value)).toEqual([M]);
    // projekt.json selbst bleibt bei den Schlüsseln, die 0.1.19 kennt
    expect(Object.keys(remoteDoc(florian, P)!)).not.toContain("conflicts");
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      expect(leadOf(h).ownerId).toBe(F);
      expect(leadOf(h).conflicts?.ownerId?.[M]).toMatchObject({ value: M, by: M });
    }
    // Florian übernimmt Martin' Wahl ausdrücklich: gilt für beide, Widerspruch weg
    await florian.change((d) => {
      const p = d.projects.find((x) => x.id === P)!;
      p.ownerId = M;
      delete p.conflicts;
    });
    await flushAll(florian);
    await martin.pull();
    expect(leadOf(martin).ownerId).toBe(M);
    expect(leadOf(martin).conflicts?.ownerId).toBeUndefined();
    expect(teamFile(florian, P)?.stamps?.ownerId).toMatchObject({ value: M, by: F });
  });

  it("gemischt mit 0.1.19: ein älterer App-Stand überschreibt die Projektleitung still – 0.1.20 zeigt es an, der Stempel bleibt", async () => {
    const { florian, martin } = await team();
    const F = florian.store.getState().me;
    const M = martin.store.getState().me;
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.ownerId = F));
    await flushAll(florian);
    // Martin mit 0.1.19: schreibt die ganze Datei aus seinem Stand, ohne Stempel
    writeAsOldApp(florian, P, (doc) => {
      doc.ownerId = M;
      if (!doc.memberIds.includes(M)) doc.memberIds.push(M);
    });
    await florian.pull();
    await flushAll(florian);
    expect(leadOf(florian).ownerId).toBe(M);
    expect(leadOf(florian).conflicts?.ownerId?.overwritten).toMatchObject({ value: F, by: F, overwritten: true });
    expect(florian.store.getState().sync.some((e) => /älteren App-Stand|older app version/.test(e.text))).toBe(true);
    // nachgetragen: Stempel und Widerspruch stehen wieder in der Datei, ein zweites 0.1.20-Gerät sieht es auch
    expect(teamFile(florian, P)?.stamps?.ownerId?.value).toBe(F);
    const martinNeu = await harness({ mock: florian.mock, user: MARTIN });
    expect(leadOf(martinNeu).conflicts?.ownerId?.overwritten).toMatchObject({ value: F, overwritten: true });
    void martin;
  });

  it("gemischt mit 0.1.19 (Schreiben nach 412, nur geänderte Felder): Stempel bleibt, Überschreiben wird erkannt", async () => {
    const { florian } = await team();
    const F = florian.store.getState().me;
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.ownerId = F));
    await flushAll(florian);
    // 0.1.19 nach 412: liest die aktuelle Fassung und ändert nur ownerId (die Stempel-Datei fasst es nie an)
    writeAsOldApp(florian, P, (doc) => void (doc.ownerId = ""));
    await florian.pull();
    expect(leadOf(florian).ownerId).toBe("");
    expect(leadOf(florian).conflicts?.ownerId?.overwritten).toMatchObject({ value: F, overwritten: true });
  });

  it("Projekt öffnen liest frisch: Martin sieht Florians Projektleitung sofort, nicht erst nach dem nächsten Abgleich", async () => {
    const { florian, martin } = await team();
    const F = florian.store.getState().me;
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.ownerId = F));
    await flushAll(florian);
    expect(leadOf(martin).ownerId).not.toBe(F);
    expect(await martin.sync.refreshProject(P)).toBe(true);
    expect(leadOf(martin).ownerId).toBe(F);
    // gleich noch einmal: nicht mehr als alle 10 s
    expect(await martin.sync.refreshProject(P)).toBe(false);
  });
});

describe("Team-Geltung: wer legt ab, erneutes Zuordnen, erster Start (Folgen-Durchsicht 0.1.20)", () => {
  const mailOf = (h: Harness, gid: string) => h.store.getState().mails.find((m) => m.graph?.id === gid)!;

  it("spätere Antwort an beide nach übernommener Zuordnung: genau einer legt ab (wer zugeordnet hat)", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "ablage");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    // Antwort an beide (An Florian, CC Martin)
    const rf = florian.mock.receive(FLORIAN, { subject: "AW: Betreff ablage", from: "erika.sommer@example.org", to: [FLORIAN], cc: [MARTIN], internetMessageId: "<ablage-antwort@example.org>", inReplyTo: x.msgId, references: [x.msgId], conversationId: florian.mock.mailbox(FLORIAN).messages.get(x.f)!.conversationId });
    const rm = florian.mock.receive(MARTIN, { subject: "AW: Betreff ablage", from: "erika.sommer@example.org", to: [FLORIAN], cc: [MARTIN], internetMessageId: "<ablage-antwort@example.org>", inReplyTo: x.msgId, references: [x.msgId], conversationId: florian.mock.mailbox(MARTIN).messages.get(x.m)!.conversationId });
    await florian.pull();
    await martin.pull();
    expect(projectOf(florian, rf.id)).toBe(P);
    expect(projectOf(martin, rm.id)).toBe(P);
    expect(filesHere(florian.store.getState(), mailOf(florian, rf.id))).toBe(true);
    expect(filesHere(martin.store.getState(), mailOf(martin, rm.id))).toBe(false);
    // die ursprüngliche Mail ebenso
    expect(filesHere(florian.store.getState(), mailOf(florian, x.f))).toBe(true);
    expect(filesHere(martin.store.getState(), mailOf(martin, x.m))).toBe(false);
  });

  it("Antwort nur an Martin (Florian nicht unter den Empfängern): Martin legt ab, niemand verlässt sich auf Florian", async () => {
    const { florian, martin } = await team();
    const first = florian.mock.receive(FLORIAN, { subject: "Vermessung", from: "erika.sommer@example.org", internetMessageId: "<nur-martin@example.org>" });
    await florian.pull();
    await florian.change((d) => assignConversation(d, conversationOf(d, first.id), P));
    await flushAll(florian);
    const reply = florian.mock.receive(MARTIN, { subject: "AW: Vermessung", from: "erika.sommer@example.org", internetMessageId: "<nur-martin-aw@example.org>", inReplyTo: "<nur-martin@example.org>", references: ["<nur-martin@example.org>"] });
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, reply.id)).toBe(P);
    expect(filesHere(martin.store.getState(), mailOf(martin, reply.id))).toBe(true);
  });

  it("Martin ordnet die übernommene Mail ausdrücklich demselben Projekt zu: kein neuer Stempel, Florian legt weiter ab", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "nochmal");
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    await martin.pull();
    await flushAll(martin);
    const before = linkFile(florian, P)![x.msgId]!;
    // ausdrücklich: lösen und wieder demselben Projekt zuordnen
    await martin.change((d) => assignConversation(d, conversationOf(d, x.m), null));
    await martin.change((d) => assignConversation(d, conversationOf(d, x.m), P));
    await flushAll(martin);
    const after = linkFile(florian, P)![x.msgId]!;
    expect(after.removed).toBeUndefined();
    // wer zuerst zugeordnet hat, bleibt vermerkt (legt ab, weil er die Mail selbst bekommen hat)
    expect(after.firstBy ?? after.by).toBe(before.by);
    await martin.pull();
    expect(filesHere(martin.store.getState(), mailOf(martin, x.m))).toBe(false);
  });

  it("erster Start mit 0.1.20 und viele alte Zuordnungen: je Projekt ein Schreiben von mails.json", async () => {
    const { florian } = await team();
    const target = florian.mock.folder(FLORIAN, "Teilung Uferbogen 12");
    const token = florian.mock.issueToken(FLORIAN);
    const auth = `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`;
    const ids: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const m = florian.mock.receive(FLORIAN, { subject: `Alt ${i}`, from: "erika.sommer@example.org", internetMessageId: `<alt-${i}@example.org>` });
      ids.push(`<alt-${i}@example.org>`);
      // älterer App-Stand: nur in den Outlook-Projektordner verschoben
      await florian.mock.fetch(`https://graph.microsoft.com/v1.0/me/messages/${m.id}/move`, { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ destinationId: target.id }) });
    }
    florian.mock.clearRequests();
    const neu = await harness({ mock: florian.mock, user: FLORIAN });
    await flushAll(neu);
    const puts = florian.mock.requests.filter((r) => r.method === "PUT" && /mails\.json/.test(r.path));
    expect(puts.length).toBe(1);
    const file = linkFile(florian, P)!;
    expect(ids.every((k) => file[k])).toBe(true);
  });
});

describe("Team-Geltung: Projekt ohne Ordner in Microsoft 365 (Team-Protokoll-Fund)", () => {
  it("Mail-Zuordnung: sichtbar „nur in deinem Postfach“, nachgetragen, sobald der Ort bekannt ist; Martin bekommt sie dann", async () => {
    const { florian, martin } = await team();
    const x = await sharedMail(florian, martin, "ohneort");
    // das Projekt kennt (noch) keinen Ort in Microsoft 365 (z. B. Netzlaufwerk, Sync-Ordner noch nicht zugeordnet)
    // (seit dem Zusammenführen mit release/projects-0120 sucht `project.doc` den Ordner über den Ort der Ablage-Wurzel –
    // hier ist auch der unbekannt, sonst fände er ihn im Mock)
    const known = { ...florian.store.getState().projects.find((y) => y.id === P)!.graph!.extra! };
    const rootStorage = florian.store.getState().fileRoots.find((r) => r.id === projectRootId(P))?.storage;
    florian.store.applyExternal((d) => {
      const p = d.projects.find((y) => y.id === P)!;
      p.folderOnly = true;
      const { folderId: _f, driveId: _d, ...rest } = p.graph!.extra!;
      p.graph = { ...p.graph!, extra: rest };
      const root = d.fileRoots.find((r) => r.id === projectRootId(P));
      if (root) delete root.storage;
    });
    await florian.change((d) => assignConversation(d, conversationOf(d, x.f), P));
    await flushAll(florian);
    const mine = florian.store.getState().mails.find((m) => m.graph?.id === x.f)!;
    expect(projectOf(florian, x.f)).toBe(P);
    // nie still: Seit dem Merge mit einrichtung-finden-2/bestand-0120 sucht der Abgleich den Projektordner in Microsoft
    // 365 und trägt ihn wieder ein (project.doc `found`) – dann steht die Zuordnung gleich in mails.json; sonst bleibt
    // sie sichtbar „nur in deinem Postfach“
    const healed = !!florian.store.getState().projects.find((y) => y.id === P)!.graph?.extra?.folderId;
    if (healed) {
      expect(mine.linkError).toBeUndefined();
      expect(linkFile(florian, P)?.[x.msgId]).toBeTruthy();
    } else {
      expect(mine.linkError).toMatchObject({ projectId: P, local: true });
      expect(linkFile(martin, P)?.[x.msgId]).toBeUndefined();
    }
    // der Ort wird bekannt (Ordner angelegt bzw. Sync-Ordner zugeordnet): nachgetragen, ohne sechs Stunden zu warten
    florian.store.applyExternal((d) => {
      const p = d.projects.find((y) => y.id === P)!;
      delete p.folderOnly;
      p.graph = { ...p.graph!, extra: known };
      const root = d.fileRoots.find((r) => r.id === projectRootId(P));
      if (root && rootStorage) root.storage = rootStorage;
    });
    await florian.pull();
    await flushAll(florian);
    expect(linkFile(martin, P)?.[x.msgId]).toBeTruthy();
    await martin.pull();
    await flushAll(martin);
    expect(projectOf(martin, x.m)).toBe(P);
  });
});

// Aus graph/wahrheitsquellen.test.ts (Zweig fix/projects-wahrheitsquellen-klein, dort `it.fails`): „Letzte Aktivität“
// ist eine Ableitung in projekt.json – beim Zusammenführen gilt der spätere Zeitpunkt, nie ein Widerspruch.
describe("Letzte Aktivität beim gleichzeitigen Arbeiten", () => {
  it("zwei legen je eine Aufgabe im selben Projekt an → kein Widerspruch", async () => {
    const florian = await harness({ user: FLORIAN });
    const martin = await harness({ mock: florian.mock, user: MARTIN });
    await florian.pull();
    await martin.pull();
    await martin.change((d) => void addTask(d, { projectId: P, title: "Von Martin" }, new Date(Date.now() - 1000)));
    await flushAll(martin);
    await florian.change((d) => void addTask(d, { projectId: P, title: "Von Florian" }));
    await flushAll(florian);
    const p = florian.store.getState().projects.find((x) => x.id === P)!;
    expect(p.graph?.conflict).toBeUndefined();
    expect(p.conflicts?.lastActivity).toBeUndefined();
    expect(teamFile(florian, P)?.conflicts?.lastActivity).toBeUndefined();
    // der spätere Zeitpunkt steht in der Datei
    await martin.pull();
    expect(remoteDoc(florian, P)!.lastActivity).toBe([florian, martin].map((h) => h.store.getState().projects.find((x) => x.id === P)!.lastActivity).sort().at(-1));
  });

  it("gemischt mit 0.1.19: ein älterer Stand schreibt einen früheren Zeitpunkt – kein Widerspruch, der spätere bleibt", async () => {
    const { florian } = await team();
    await florian.change((d) => void addTask(d, { projectId: P, title: "Neu" }));
    await flushAll(florian);
    const mine = florian.store.getState().projects.find((x) => x.id === P)!.lastActivity;
    writeAsOldApp(florian, P, (doc) => void (doc.lastActivity = "2026-01-01T00:00:00.000Z"));
    await florian.pull();
    expect(florian.store.getState().projects.find((x) => x.id === P)!.lastActivity).toBe(mine);
    await florian.change((d) => void addTask(d, { projectId: P, title: "Noch eine" }));
    await flushAll(florian);
    const p = florian.store.getState().projects.find((x) => x.id === P)!;
    expect(p.conflicts?.lastActivity).toBeUndefined();
    expect(remoteDoc(florian, P)!.lastActivity >= mine).toBe(true);
  });
});

describe("Team-Geltung: echte Widersprüche bleiben sichtbar", () => {
  it("dieselbe Variable gleichzeitig verschieden geändert → frühere gilt, die andere steht sichtbar am Projekt (für beide)", async () => {
    const { florian, martin } = await team();
    const key = florian.store.getState().projects.find((p) => p.id === P)!.variables[0]!.key;
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value = "A"));
    await martin.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === key)!.value = "B"));
    await flushAll(florian);
    await flushAll(martin);
    expect(remoteDoc(florian, P)!.variables.find((v) => v.key === key)!.value).toBe("A");
    const M = martin.store.getState().me;
    expect(martin.store.getState().projects.find((p) => p.id === P)!.conflicts?.variables?.[M]?.by).toBe(M);
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      const p = h.store.getState().projects.find((x) => x.id === P)!;
      expect(p.variables.find((v) => v.key === key)!.value).toBe("A");
      const lost = p.conflicts?.variables?.[M];
      expect(lost?.by).toBe(M);
      expect((lost?.value as { key: string; value: string }[]).find((v) => v.key === key)!.value).toBe("B");
    }
  });

  it("Kontaktverweis aus einem älteren App-Stand (ID aus der Graph-ID) wird aufgelöst", async () => {
    const { florian, martin } = await team();
    const role = florian.store.getState().projects.find((p) => p.id === P)!.roles.find((r) => !r.kind || r.kind === "contact")!;
    await florian.change((d) => void createContact(d, { name: "Jonas Ried", emails: ["jonas.ried@example.org"], projectId: P, roleKey: role.key }));
    await flushAll(florian);
    const c = florian.store.getState().contacts.find((x) => x.name === "Jonas Ried")!;
    // Martin' älterer App-Stand schrieb die Rolle mit der ID aus der Graph-ID
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.roles.find((r) => r.key === role.key)!.contactIds = [localId("c", c.graph!.id)]));
    await flushAll(florian);
    await florian.pull();
    const sf = florian.store.getState();
    expect(sf.projects.find((p) => p.id === P)!.roles.find((r) => r.key === role.key)!.contactIds).toEqual([c.id]);
    void martin;
  });
});

describe("Team-Geltung: gleichzeitige Änderungen an projekt.json", () => {
  it("Florian ändert eine Variable, Martin gleichzeitig eine andere → beide Werte bleiben", async () => {
    const { florian, martin } = await team();
    const keys = florian.store.getState().projects.find((p) => p.id === P)!.variables.map((v) => v.key);
    expect(keys.length).toBeGreaterThan(1);
    await florian.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === keys[0])!.value = "von Florian"));
    await martin.change((d) => void (d.projects.find((p) => p.id === P)!.variables.find((v) => v.key === keys[1])!.value = "von Martin"));
    await flushAll(florian);
    await flushAll(martin);
    const doc = remoteDoc(florian, P)!;
    expect(doc.variables.find((v) => v.key === keys[0])!.value).toBe("von Florian");
    expect(doc.variables.find((v) => v.key === keys[1])!.value).toBe("von Martin");
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) {
      const vars = h.store.getState().projects.find((p) => p.id === P)!.variables;
      expect(vars.find((v) => v.key === keys[0])!.value).toBe("von Florian");
      expect(vars.find((v) => v.key === keys[1])!.value).toBe("von Martin");
    }
  });

  it("Kommentare an Aufgaben gleichzeitig (zwei Aufgaben und dieselbe) → kein Kommentar geht verloren", async () => {
    const { florian, martin } = await team();
    const tasks = florian.store.getState().tasks.filter((t) => t.projectId === P && t.graph);
    const [a, b] = [tasks[0]!, tasks[1]!];
    await florian.change((d) => void addComment(d, a.id, "Florian an A"));
    await martin.change((d) => void addComment(d, martin.store.getState().tasks.find((t) => t.graph?.id === b.graph!.id)!.id, "Martin an B"));
    await martin.change((d) => void addComment(d, martin.store.getState().tasks.find((t) => t.graph?.id === a.graph!.id)!.id, "Martin an A"));
    await flushAll(florian);
    await flushAll(martin);
    const doc = remoteDoc(florian, P)!;
    const texts = (gid: string) => (doc.tasks?.[gid]?.comments ?? []).map((c) => c.text).sort();
    expect(texts(a.graph!.id)).toEqual(["Florian an A", "Martin an A"]);
    expect(texts(b.graph!.id)).toEqual(["Martin an B"]);
    await florian.pull();
    const at = (h: Harness, gid: string) => (h.store.getState().tasks.find((t) => t.graph?.id === gid)!.comments ?? []).map((c) => c.text).sort();
    expect(at(florian, a.graph!.id)).toEqual(["Florian an A", "Martin an A"]);
    expect(at(florian, b.graph!.id)).toEqual(["Martin an B"]);
  });
});

describe("Team-Geltung: Kontakte am Projekt", () => {
  it("Florian legt in Bergwork einen Kontakt in einer Projektrolle an → Martin sieht denselben Kontakt in der Rolle", async () => {
    const { florian, martin } = await team();
    const role = florian.store.getState().projects.find((p) => p.id === P)!.roles.find((r) => !r.kind || r.kind === "contact")!;
    await florian.change((d) => void createContact(d, { name: "Hanna Vogel", emails: ["hanna.vogel@example.org"], projectId: P, roleKey: role.key }));
    await flushAll(florian);
    await martin.pull();
    const sm = martin.store.getState();
    const ids = sm.projects.find((p) => p.id === P)!.roles.find((r) => r.key === role.key)!.contactIds;
    expect(ids.map((id) => sm.contacts.find((c) => c.id === id)?.name)).toEqual(["Hanna Vogel"]);
  });
});

describe("Team-Geltung: Persönliches bleibt persönlich", () => {
  it("eigene Mails ohne Zuordnung und „nur für mich“ zugeordnete kommen bei Martin nicht an", async () => {
    const { florian, martin } = await team();
    const loose = florian.mock.receive(FLORIAN, { subject: "Privat: Arzttermin", from: "praxis@example.org", internetMessageId: "<privat-1@example.org>" });
    const mine = florian.mock.receive(FLORIAN, { subject: "Gehalt Florian", from: "lohn@example.org", internetMessageId: "<privat-2@example.org>" });
    await florian.pull();
    await florian.change((d) => assignConversation(d, conversationOf(d, mine.id), P, "bergwork", false));
    await flushAll(florian);
    await martin.pull();
    const sm = martin.store.getState();
    expect(sm.mails.some((m) => m.subject === "Privat: Arzttermin" || m.subject === "Gehalt Florian")).toBe(false);
    const doc = JSON.stringify(remoteDoc(florian, P));
    expect(doc).not.toContain("privat-1");
    expect(doc).not.toContain("privat-2");
    void loose;
  });
});

// #276 (Rückmeldung 30.11.2026): Martin ordnete eine Mail einem Projekt zu, in dessen Team er nicht stand – bis 0.1.59 schrieb
// seine App die Zuordnung nicht in die Projektdaten, Florian (im Team) sah sie nie. Alle Fälle oben stellten beide ins Team.
describe("Team-Geltung: Zuordnung von jemandem außerhalb des Projektteams (#276)", () => {
  async function onlyFlorian(): Promise<{ florian: Harness; martin: Harness }> {
    const florian = await harness({ user: FLORIAN });
    const martin = await harness({ mock: florian.mock, user: MARTIN });
    const meM = martin.store.getState().me;
    await florian.change((d) => {
      const p = d.projects.find((x) => x.id === P)!;
      p.ownerId = d.me;
      p.memberIds = [d.me];
    });
    await flushAll(florian);
    await martin.pull();
    expect(martin.store.getState().projects.find((x) => x.id === P)!.memberIds).not.toContain(meM);
    return { florian, martin };
  }

  it("Martin (nicht im Team) ordnet zu → steht in den Projektdaten, Florians Kopie ist im Projekt", async () => {
    const { florian, martin } = await onlyFlorian();
    const { msgId, f, m } = await sharedMail(florian, martin, "nicht-im-team-1");
    await martin.change((d) => assignConversation(d, conversationOf(d, m), P));
    await flushAll(martin);
    expect(linkFile(martin, P)?.[msgId]?.removed).toBeFalsy();
    expect(linkFile(martin, P)?.[msgId]).toBeTruthy();
    expect(martin.store.getState().mails.find((x) => x.graph?.id === m)?.linkError).toBeUndefined();
    await florian.pull();
    await flushAll(florian);
    expect(projectOf(florian, f)).toBe(P);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("damals abgelehnt („Nicht im Team von …“, vor 5 min): wird sofort nachgetragen, nicht erst nach 6 h", async () => {
    const { florian, martin } = await onlyFlorian();
    const { msgId, f, m } = await sharedMail(florian, martin, "nicht-im-team-2");
    // Stand wie mit 0.1.59: in Martin' Postfach zugeordnet, Projektdaten ohne Eintrag, Hinweis an der Mail
    await martin.change((d) => assignConversation(d, conversationOf(d, m), P));
    await flushAll(martin);
    // Eintrag wieder heraus (in Microsoft 365 und im bekannten Stand), Hinweis an der Mail wie damals
    const p = martin.store.getState().projects.find((x) => x.id === P)!;
    const item = drivePath(martin.mock.tenant.drives.get(p.graph!.extra!.driveId!)!, p.graph!.extra!.folderId!, ".bergwork/mails.json")!;
    const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content as string), (c) => c.charCodeAt(0)))) as { mails: Record<string, unknown> };
    delete doc.mails[msgId];
    item.content = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(doc))));
    await martin.change((d) => {
      delete d.mailLinks![P]!.entries[msgId];
      for (const x of d.mails) if (x.graph?.id === m) x.linkError = { projectId: P, text: `Nicht im Team von ${p.name}`, at: new Date(Date.now() - 5 * 60_000).toISOString() };
    });
    expect(linkFile(martin, P)?.[msgId]).toBeFalsy();
    await martin.pull();
    await flushAll(martin);
    expect(linkFile(martin, P)?.[msgId]).toBeTruthy();
    await florian.pull();
    await flushAll(florian);
    expect(projectOf(florian, f)).toBe(P);
  });
});
