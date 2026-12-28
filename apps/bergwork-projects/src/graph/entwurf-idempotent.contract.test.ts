// #283: Entwurf anlegen ist idempotent. Scheiterte ein Versuch nach dem Anlegen (Anhangs-Abruf), legte jeder weitere
// einen neuen Outlook-Entwurf an – die Graph-ID ging mit dem Fehlschlag verloren. Dazu: App-Links (`bergwork://`) gehen
// nicht an Empfänger außerhalb des Unternehmens, und eigene verwaiste Entwürfe gesendeter Mails werden aufgeräumt.

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MailMessage, State } from "../domain/types";
import { saveDraft, sendMail } from "../domain/mail-actions";
import { DELETE_ASK } from "../domain/delete-guard";
import { dumpRequests, harness } from "./testing";
import { PROP_LOCAL_ID } from "./util";
import { verwaisteLoeschen } from "./exec-mail";
import { recentLog } from "../platform/applog";

afterAll(() => dumpRequests());

type H = Awaited<ReturnType<typeof harness>>;
type Input = Parameters<typeof saveDraft>[1];

const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

/** Warteschlange leer und kein Lauf mehr unterwegs (der Abgleich reiht das Aufräumen selbst ein und startet es) */
const settle = async (h: H) => {
  for (let i = 0; i < 100 && (h.sync.queue.size || h.sync.queue.busy); i += 1) {
    await flushAll(h);
    await new Promise((r) => setTimeout(r, 20));
  }
};

const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const drafts = (h: H, address: string) => [...h.mock.mailbox(address).messages.values()].filter((m) => m.isDraft === true);
const inFolder = (h: H, address: string, name: string) => {
  const f = h.mock.folder(address, name);
  return [...h.mock.mailbox(address).messages.values()].filter((m) => m.parentFolderId === f.id);
};
const posts = (h: H, path: RegExp) => h.mock.allRequests().filter((r) => r.method === "POST" && path.test(r.path.split("?")[0]!));
const ATT = { id: "att-probe", name: "Probe.txt", mime: "text/plain", size: 5, content: { type: "text" as const, text: "Probe" } };
const ATT_LIST = /\/messages\/[^/]+\/attachments(\?|$)/;

describe("Entwurf anlegen ist idempotent (#283)", () => {
  it("Antwort-Entwurf: Anhangs-Abruf scheitert zweimal, beim dritten Speichern klappt es → genau ein Entwurf", async () => {
    const h = await harness();
    const s = h.store.getState();
    const box = ownBox(s);
    const incoming = s.mails.find((m) => m.mailboxId === box.id && m.direction === "in" && m.graph && !m.isDraft)!;
    const before = drafts(h, box.address).length;
    const replies = posts(h, /\/createReply$/).length;
    h.mock.inject({ method: "GET", path: ATT_LIST, status: 400, times: 2 });
    const input: Input = { mailboxId: box.id, to: [incoming.from], cc: [], bcc: [], subject: `AW: ${incoming.subject}`, body: "Antwort 1", attachments: [ATT], inReplyTo: incoming.id, conversationId: incoming.conversationId };
    let id = "";
    await h.change((d) => void (id = saveDraft(d, input)));
    // erster Versuch gescheitert, Graph-ID trotzdem an der Mail
    const first = h.store.getState().mails.find((m) => m.id === id)!;
    expect(first.graph?.id).toBeTruthy();
    await h.change((d) => void saveDraft(d, { ...input, id, body: "Antwort 2" } as Input));
    await h.change((d) => void saveDraft(d, { ...input, id, body: "Antwort 3" } as Input));
    expect(h.sync.queue.ops.filter((o) => o.kind === "mail.draft")).toEqual([]);
    expect(posts(h, /\/createReply$/).length - replies, "createReply-Aufrufe").toBe(1);
    expect(drafts(h, box.address).length - before, "neue Entwürfe in Outlook").toBe(1);
    const local = h.store.getState().mails.find((m) => m.id === id)!;
    expect(local.graph?.id).toBe(first.graph!.id);
    const remote = h.mock.mailbox(box.address).messages.get(local.graph!.id)!;
    expect((remote._attachments as { name: string }[]).map((a) => a.name)).toEqual(["Probe.txt"]);
  });

  it("Senden: Anhangs-Abruf scheitert (Auftrag wiederholt), dann gesendet → kein Entwurf bleibt liegen", async () => {
    const h = await harness();
    const s = h.store.getState();
    const box = ownBox(s);
    const before = drafts(h, box.address).length;
    const created = posts(h, /\/messages$/).length;
    // mehr Fehlschläge, als der Transport selbst wiederholt: der Auftrag kommt in die Wiederholung
    h.mock.inject({ method: "GET", path: ATT_LIST, status: 500, times: 6 });
    let id = "";
    await h.change((d) => void (id = sendMail(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject: "Probe Senden", body: "Text", attachments: [ATT] })));
    await flushAll(h);
    expect(h.sync.queue.ops.filter((o) => o.kind === "mail.send")).toEqual([]);
    expect(h.mock.allRequests().filter((r) => r.method === "GET" && ATT_LIST.test(r.path) && r.status === 500)).toHaveLength(6);
    expect(posts(h, /\/messages$/).length - created, "angelegte Entwürfe").toBe(1);
    expect(drafts(h, box.address).length - before, "Entwürfe in Outlook").toBe(0);
    expect(inFolder(h, box.address, "sentitems").filter((m) => m.subject === "Probe Senden")).toHaveLength(1);
    expect(h.store.getState().mails.find((m) => m.id === id)!.sendError).toBeUndefined();
  });
});

describe("App-Links an Empfänger außerhalb des Unternehmens (#283)", () => {
  const LINK = "bergwork://o/task?p=P1&pd=D1&pi=I1&g=G1&w=https%3A%2F%2Ftasks.office.com%2Fx";
  const sentBody = (h: H, address: string, subject: string) => {
    const m = inFolder(h, address, "sentitems").find((x) => x.subject === subject)!;
    return String(m.body?.content ?? "");
  };

  it("Klartext: aus „Titel: bergwork://…“ wird der Titel", async () => {
    const h = await harness();
    const box = ownBox(h.store.getState());
    await h.change((d) => void sendMail(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject: "Linkprobe außen", body: `Rückruf Bauleitung: ${LINK}\n\nGruß`, attachments: [] }));
    const body = sentBody(h, box.address, "Linkprobe außen");
    expect(body).not.toContain("bergwork://");
    expect(body).not.toContain("tasks.office.com");
    expect(body).toContain("Rückruf Bauleitung");
  });

  it("HTML: <a href=\"bergwork://…\">Titel</a> wird zum Titel", async () => {
    const h = await harness();
    const box = ownBox(h.store.getState());
    const html = `<p>Siehe <a href="${LINK.replace(/&/g, "&amp;")}">Rückruf Bauleitung</a> und ${LINK.replace(/&/g, "&amp;")}</p>`;
    await h.change((d) => void sendMail(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject: "Linkprobe HTML", body: "Siehe Rückruf Bauleitung", html, attachments: [] }));
    const body = sentBody(h, box.address, "Linkprobe HTML");
    expect(body).not.toContain("bergwork://");
    expect(body).toContain("Rückruf Bauleitung");
  });

  it("nur Kollegen: der Link bleibt", async () => {
    const h = await harness();
    const s = h.store.getState();
    const box = ownBox(s);
    const colleague = s.people.find((p) => p.id !== s.me && p.email?.endsWith(`@${box.address.split("@")[1]}`))!;
    await h.change((d) => void sendMail(d, { mailboxId: box.id, to: [{ name: colleague.name, email: colleague.email }], cc: [], bcc: [], subject: "Linkprobe innen", body: `Rückruf Bauleitung: ${LINK}`, attachments: [] }));
    expect(sentBody(h, box.address, "Linkprobe innen")).toContain("bergwork://o/task");
  });
});

/** gesendete Mail aus der App, danach `n` Entwürfe mit ihrer Bergwork-ID in Outlook (wie ein verlorener Versuch) */
async function sentWithOrphans(n: number, editedLater = 0) {
  const h = await harness();
  const box = ownBox(h.store.getState());
  let id = "";
  await h.change((d) => void (id = sendMail(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject: "Waisenprobe", body: "Text", attachments: [] })));
  await h.pull();
  const sent = h.store.getState().mails.find((m) => m.id === id)!;
  expect(sent.isDraft ?? false).toBe(false);
  const orphan = (later: boolean) => {
    const msg = h.mock.sent(box.address, { subject: "AW: Waisenprobe", to: ["x@extern.example"], folder: "drafts" });
    msg.isDraft = true;
    msg.singleValueExtendedProperties = [{ id: PROP_LOCAL_ID, value: id }];
    if (later) msg.createdDateTime = new Date(Date.now() - 3_600_000).toISOString();
    return msg.id as string;
  };
  const ids = [...Array.from({ length: n }, () => orphan(false)), ...Array.from({ length: editedLater }, () => orphan(true))];
  // Fremder Entwurf des Nutzers (ohne Bergwork-ID) bleibt in jedem Fall
  const userDraft = h.mock.sent(box.address, { subject: "Eigener Entwurf", to: ["x@extern.example"], folder: "drafts" });
  userDraft.isDraft = true;
  await h.pull();
  await settle(h);
  await h.pull();
  return { h, box, id, ids, userDraft: userDraft.id as string, mail: (): MailMessage => h.store.getState().mails.find((m) => m.id === id)! };
}

describe("Eigene verwaiste Entwürfe aufräumen (#283)", () => {
  it("Schalter aus (Standard): nichts gelöscht, Protokoll meldet die gefundenen", async () => {
    expect(verwaisteLoeschen.an).toBe(false);
    const { h, ids, mail } = await sentWithOrphans(3, 1);
    expect(mail().isDraft ?? false).toBe(false);
    expect(h.mock.allRequests().filter((r) => r.method === "DELETE" && /\/messages\//.test(r.path))).toEqual([]);
    for (const x of ids) expect(h.mock.mailbox(ownBox(h.store.getState()).address).messages.get(x)?.isDraft).toBe(true);
    expect(recentLog().some((l) => /4 verwaiste eigene Entwürfe gefunden .* nicht gelöscht \(Schalter aus\)/.test(l))).toBe(true);
  });
});

describe("Eigene verwaiste Entwürfe aufräumen, Schalter an (#283)", () => {
  beforeEach(() => void (verwaisteLoeschen.an = true));
  afterEach(() => void (verwaisteLoeschen.an = false));
  it("gesendete Mail bleibt gesendet; unveränderte eigene Entwürfe gehen in „Gelöschte Elemente“, später geänderte bleiben", async () => {
    const { h, box, ids, userDraft, mail } = await sentWithOrphans(3, 1);
    expect(mail().isDraft ?? false).toBe(false);
    const deleted = inFolder(h, box.address, "deleteditems").map((m) => m.id);
    expect(ids.slice(0, 3).every((x) => deleted.includes(x))).toBe(true);
    expect(deleted).not.toContain(ids[3]);
    expect(h.mock.mailbox(box.address).messages.get(ids[3]!)?.isDraft).toBe(true);
    expect(h.mock.mailbox(box.address).messages.get(userDraft)?.isDraft).toBe(true);
  });

  it(`mehr als ${DELETE_ASK} auf einmal: nichts gelöscht (Lösch-Bremse)`, async () => {
    const { h, box, ids, mail } = await sentWithOrphans(DELETE_ASK + 1);
    expect(mail().isDraft ?? false).toBe(false);
    const deleted = inFolder(h, box.address, "deleteditems").map((m) => m.id);
    expect(ids.some((x) => deleted.includes(x))).toBe(false);
    expect(h.mock.allRequests().filter((r) => r.method === "DELETE" && /\/messages\//.test(r.path))).toEqual([]);
  });
});

describe("App-Links in Terminbeschreibungen an Teilnehmer außerhalb des Unternehmens (#283)", () => {
  const LINK = "bergwork://o/task?p=P1&g=G1";
  async function eventWith(external: { name: string; email: string }[]) {
    const h = await harness({ aussen: "send" });
    const title = `Terminprobe ${external.length}`;
    await h.change((d) => void d.events.push({ id: `ev-probe-${external.length}`, ownerId: d.me, title, start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 90_000_000).toISOString(), attendeeIds: [], external, description: `Rückruf Bauleitung: ${LINK}` }));
    await flushAll(h);
    const ev = [...h.mock.tenant.mailboxes.values()].flatMap((b) => [...b.events.values()]).find((e) => e.subject === title)!;
    return String(ev.body?.content ?? "");
  }
  it("mit externem Teilnehmer: nur der Titel", async () => {
    const body = await eventWith([{ name: "X", email: "x@extern.example" }]);
    expect(body).toContain("Rückruf Bauleitung");
    expect(body).not.toContain("bergwork://");
  });
  it("ohne externe Teilnehmer: der Link bleibt", async () => {
    expect(await eventWith([])).toContain(LINK);
  });
});

describe("Externer kommt später zu einem Termin mit App-Link: Außenwirkung (#283, 0.1.62)", () => {
  const LINK = "bergwork://o/task?p=P1&g=G1";
  const TEXT = `Rückruf Bauleitung: ${LINK}\nBitte Unterlagen mitbringen`;
  const X = { name: "X", email: "x@extern.example" };
  const outlookEvent = (h: H, title: string) => [...h.mock.tenant.mailboxes.values()].flatMap((b) => [...b.events.values()]).find((e) => e.subject === title)!;
  const patches = (h: H) => h.mock.allRequests().filter((r) => r.method === "PATCH" && /\/events\/[^/?]+(\?|$)/.test(r.path));

  /** Termin mit Kollegen anlegen, dann `add` (Externer bzw. zweiter Kollege); `asked` = Rückfragen nach dem Anlegen */
  async function scenario(description: string | undefined, add: "external" | "colleague") {
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ aussen: "send", asked });
    const s = h.store.getState();
    const colleagues = s.people.filter((p) => p.id !== s.me && !!p.email && p.email.endsWith(`@${s.company.domain}`));
    const [c1, c2] = [colleagues[0]!, colleagues[1]!];
    const title = `Terminprobe ${add} ${description ? "mit" : "ohne"} Link`;
    await h.change((d) => void d.events.push({ id: "ev-probe", ownerId: d.me, title, start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 90_000_000).toISOString(), attendeeIds: [c1.id], ...(description ? { description } : {}) }));
    await flushAll(h);
    if (description?.includes(LINK)) expect(String(outlookEvent(h, title).body?.content ?? ""), "intern: Link geht mit").toContain(LINK);
    asked.length = 0;
    h.mock.clearRequests();
    await h.change((d) => {
      const e = d.events.find((x) => x.id === "ev-probe")!;
      if (add === "external") e.external = [X];
      else e.attendeeIds = [c1.id, c2.id];
    });
    await flushAll(h);
    const an = asked.flatMap((a) => a.an.map((y) => `${y.art}:${y.email.toLowerCase()}`)).sort();
    return { h, title, c1, c2, an, patchBodies: patches(h).map((r) => r.body as Record<string, unknown>) };
  }

  it("Externer kommt zu Termin mit App-Link: Rückfrage nennt alle (Einladung + Aktualisierung), Outlook gekürzt, lokal bleibt der Link", async () => {
    const { h, title, c1, an, patchBodies } = await scenario(TEXT, "external");
    expect(an).toEqual([`invite:${X.email}`, `update:${c1.email.toLowerCase()}`].sort());
    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]!.body, "Beschreibung geht mit").toBeTruthy();
    expect(patchBodies[0]!.singleValueExtendedProperties, "keine Eigenschaft mit dem Originaltext").toBeUndefined();
    const g = outlookEvent(h, title);
    expect(JSON.stringify(g)).not.toContain("bergwork:");
    expect(String(g.body?.content ?? "")).toContain("Rückruf Bauleitung");
    expect(String(g.body?.content ?? "")).toContain("Bitte Unterlagen mitbringen");
    await h.pull();
    expect(h.store.getState().events.find((e) => e.id === "ev-probe")!.description).toBe(TEXT);
  });

  it("Externer kommt zu Termin ohne App-Link: nur die Einladung an ihn, Beschreibung geht nicht mit", async () => {
    const { an, patchBodies } = await scenario("Bitte Unterlagen mitbringen", "external");
    expect(an).toEqual([`invite:${X.email}`]);
    expect(patchBodies.map((b) => "body" in b)).toEqual([false]);
  });

  it("nur Kollegen: zweiter Kollege kommt dazu – nur dessen Einladung, Beschreibung mit Link geht nicht mit", async () => {
    const { an, c2, patchBodies } = await scenario(TEXT, "colleague");
    expect(an).toEqual([`invite:${c2.email.toLowerCase()}`]);
    expect(patchBodies.map((b) => "body" in b)).toEqual([false]);
  });

  it("in Outlook von Hand geändert: dessen Text gilt", async () => {
    const { h, title } = await scenario(TEXT, "external");
    h.mock.outlook(ownBox(h.store.getState()).address).edit(outlookEvent(h, title).id, { body: { contentType: "text", content: "Neuer Text aus Outlook" } });
    await h.pull();
    expect(h.store.getState().events.find((e) => e.id === "ev-probe")!.description).toBe("Neuer Text aus Outlook");
  });
});
