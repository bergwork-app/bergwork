// #371 (Büro-Protokoll 21.12.2026, abstrakt): Seit einem „Neu aus Microsoft 365 laden“ lehnte Microsoft das Mail-Delta
// mit $expand (Bergwork-Eigenschaften, Antwort-Kopfzeilen In-Reply-To/References) in allen Ordnern ab („Parsing OData
// Select and Expand failed: Value cannot be null“). Der Abgleich las „ohne“ weiter und merkte sich diesen Delta-Link –
// ab da kam keine Antwort-Kopfzeile mehr an. Antworten in einer neuen Outlook-Unterhaltung und spätere Antworten auf eine
// vom Kollegen zugeordnete Mail fanden ihr Projekt nicht mehr (Zuordnung über `mails.json`-Schlüssel in References).
// Dazu: Antworten auf die geteilte Kopie eines Kollegen gingen ganz als Klartext (Formatierung, Signatur weg).
// Alle Daten erfunden.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { assignConversation } from "../domain/mail";
import { quote, replyInput, sendMail } from "../domain/mail-actions";
import { htmlToText, toRich } from "../domain/mail-compose";
import { recentLog } from "../platform/applog";
import { createMockGraph, type MockGraph } from "./mock/server";
import { KOPF_JE_MINUTE, KOPF_PAKET, kopfKandidaten } from "./kopf-nachlesen";
import { resetThrottle, setThrottleClock } from "./throttle";
import { harness, type Harness } from "./testing";

const P = "p-uferbogen";
const people = seed().people;
const ICH = people.find((p) => p.id === "u-tobias")!.email;
const KOLLEGE = people.find((p) => p.id === "u-alex")!.email;
const KUNDE = "kunde.371@example.org";
const DELTA_EXPAND = /\/mailFolders\/[^/]+\/messages\/delta\?.*(\$|%24)expand/;
const ABGELEHNT = { error: { code: "BadRequest", message: "Parsing OData Select and Expand failed: Value cannot be null." } };

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const mailOf = (h: Harness, graphId: string) => h.store.getState().mails.find((m) => m.graph?.id === graphId);
const projectOf = (h: Harness, graphId: string) => {
  const s = h.store.getState();
  const m = mailOf(h, graphId);
  return m ? s.conversations[m.conversationId] : undefined;
};
const conversationOf = (s: State, graphId: string) => s.mails.find((m) => m.graph?.id === graphId)!.conversationId;
/** Einzel-GETs des Hintergrund-Lesers (Teile eines `$batch`, im Mock einzeln aufgezeichnet) */
const KOPF_GET = /^\/(me|users\/[^/]+)\/messages\/[^/?]+\?\$select=id,internetMessageId&\$expand=/;
const kopfGets = (mock: MockGraph) => mock.allRequests().filter((r) => r.method === "GET" && KOPF_GET.test(r.path));
/** Hintergrund-Leser bis „idle“ laufen lassen (je Schritt 4 s weiter, wie der Puls-Takt mit Budget) */
async function nachlesen(h: Harness, tick: () => void = () => undefined, max = 2000) {
  for (let i = 0; i < max; i += 1) {
    const r = await h.sync.kopfNachlesen!();
    if (r === "idle") return i;
    tick();
  }
  throw new Error("Hintergrund-Leser nicht fertig");
}

/** Mandant wie im Büro: Delta mit $expand immer abgelehnt (Liste und Einzel-GET mit $expand gehen) */
function refusingMock() {
  const mock = createMockGraph({});
  mock.inject({ method: "GET", path: DELTA_EXPAND, status: 400, times: 100_000, body: ABGELEHNT });
  return mock;
}

/** Beide im Projektteam */
async function team(mock = refusingMock()): Promise<{ ich: Harness; kollege: Harness }> {
  const ich = await harness({ mock, user: ICH });
  const kollege = await harness({ mock, user: KOLLEGE });
  const meK = kollege.store.getState().me;
  await ich.change((d) => {
    const p = d.projects.find((x) => x.id === P)!;
    for (const who of [d.me, meK]) if (!p.memberIds.includes(who)) p.memberIds.push(who);
  });
  await flushAll(ich);
  await kollege.pull();
  return { ich, kollege };
}

describe("#371 Mail-Delta ohne $expand: Antwort-Kopfzeilen gezielt nachgelesen", () => {
  it("eigene Zuordnung, Antwort kommt in einer neuen Outlook-Unterhaltung → im Projekt", async () => {
    const h = await harness({ mock: refusingMock(), user: ICH });
    const first = h.mock.receive(ICH, { subject: "Grenzpunkt Nord", from: KUNDE, internetMessageId: "<anfang-371a@example.org>" });
    await h.pull();
    await h.change((d) => assignConversation(d, conversationOf(d, first.id), P));
    await flushAll(h);
    expect(projectOf(h, first.id)).toBe(P);
    // Antwort mit geändertem Betreff: Outlook legt sie in eine neue Unterhaltung, die Kopfzeilen nennen die erste Mail
    const reply = h.mock.receive(ICH, { subject: "Rückfrage Abmarkung", from: KUNDE, conversationId: "AAQkAD-conv-neu-371a", internetMessageId: "<antwort-371a@example.org>", inReplyTo: "<anfang-371a@example.org>", references: ["<anfang-371a@example.org>"] });
    await h.pull();
    await nachlesen(h);
    await flushAll(h);
    expect(h.mock.requests.some((r) => r.status === 400 && DELTA_EXPAND.test(r.path))).toBe(true);
    expect(mailOf(h, reply.id)!.references).toEqual(["<anfang-371a@example.org>"]);
    expect(projectOf(h, reply.id)).toBe(P);
    // Protokoll: Lücken der Zuordnung nur als Anzahlen
    const gaps = recentLog().filter((l) => /Mail-Zuordnung: \d+ Antworten ohne Projekt/.test(l));
    expect(gaps.length).toBeGreaterThan(0);
    for (const l of gaps) expect(l).not.toMatch(/Abmarkung|Grenzpunkt|@/);
  });

  it("Kollege ordnet zu, spätere Antwort kommt nur bei mir an (neue Unterhaltung) → bei mir im Projekt", async () => {
    const { ich, kollege } = await team();
    const first = kollege.mock.receive(KOLLEGE, { subject: "Lageplan", from: KUNDE, internetMessageId: "<anfang-371b@example.org>" });
    await kollege.pull();
    await kollege.change((d) => assignConversation(d, conversationOf(d, first.id), P));
    await flushAll(kollege);
    const reply = ich.mock.receive(ICH, { subject: "AW: Lageplan", from: KUNDE, internetMessageId: "<antwort-371b@example.org>", inReplyTo: "<anfang-371b@example.org>", references: ["<anfang-371b@example.org>"] });
    await ich.pull();
    await nachlesen(ich);
    await flushAll(ich);
    expect(mailOf(ich, reply.id)!.references).toEqual(["<anfang-371b@example.org>"]);
    expect(projectOf(ich, reply.id)).toBe(P);
  });

  it("Rückfall bleibt gemerkt: der nächste Abgleich (Delta-Link ohne $expand) liest die Kopfzeilen neuer Mails trotzdem", async () => {
    const mock = createMockGraph({});
    // nur beim ersten Lesen abgelehnt (wie „Neu laden“ am 17.12.), danach ginge $expand wieder – der Link bleibt ohne
    mock.inject({ method: "GET", path: DELTA_EXPAND, status: 400, times: 100_000, body: ABGELEHNT });
    const h = await harness({ mock, user: ICH });
    mock.clearInjections();
    const first = h.mock.receive(ICH, { subject: "Höhenbezug", from: KUNDE, internetMessageId: "<anfang-371c@example.org>" });
    await h.pull();
    await h.change((d) => assignConversation(d, conversationOf(d, first.id), P));
    await flushAll(h);
    await nachlesen(h);
    const reply = h.mock.receive(ICH, { subject: "Nachtrag Höhenbezug", from: KUNDE, conversationId: "AAQkAD-conv-neu-371c", internetMessageId: "<antwort-371c@example.org>", inReplyTo: "<anfang-371c@example.org>", references: ["<anfang-371c@example.org>"] });
    h.mock.clearRequests();
    await h.pull();
    await nachlesen(h);
    await flushAll(h);
    // kein neuer 400 (Delta-Link bleibt), nur die neue Mail einzeln
    expect(h.mock.requests.some((r) => r.status === 400 && DELTA_EXPAND.test(r.path))).toBe(false);
    expect(kopfGets(h.mock).filter((r) => r.path.includes(`/messages/${reply.id}?`)).length).toBe(1);
    expect(mailOf(h, reply.id)!.references).toEqual(["<anfang-371c@example.org>"]);
    expect(projectOf(h, reply.id)).toBe(P);
  });

  it("Gerät mit altem Delta-Link ohne Eigenschaften (bis 0.1.93): eine Prüfanfrage, kein volles Neulesen, Kopfzeilen kommen", async () => {
    const mock = refusingMock();
    const h = await harness({ mock, user: ICH });
    const reply = h.mock.receive(ICH, { subject: "AW: Absteckung", from: KUNDE, internetMessageId: "<antwort-371d@example.org>", inReplyTo: "<anfang-371d@example.org>", references: ["<anfang-371d@example.org>"] });
    await h.pull();
    // Zustand wie nach 0.1.93: Kopfzeilen nie gelesen, keine Marke der Ordner, keine Prüfung
    h.store.applyExternal((d) => {
      for (const m of d.mails) {
        delete m.kopfGelesen;
        if (m.graph?.id === reply.id) m.references = undefined;
      }
    });
    const address = ICH.toLowerCase();
    await h.kv.set(`mailPlain:${address}`, []);
    await h.kv.set(`mailPlainProbe:${address}`, false);
    mock.clearRequests();
    await h.pull();
    const deltas = mock.requests.filter((r) => r.method === "GET" && /\/messages\/delta/.test(r.path));
    // genau eine Prüfanfrage mit $expand; sonst die gemerkten Links (kein Lesen von vorn mit Fenster-Filter)
    expect(deltas.filter((r) => DELTA_EXPAND.test(r.path)).length).toBe(1);
    expect(deltas.filter((r) => !DELTA_EXPAND.test(r.path) && !/deltatoken/i.test(r.path))).toEqual([]);
    await nachlesen(h);
    expect(mailOf(h, reply.id)!.references).toEqual(["<anfang-371d@example.org>"]);
    // beim nächsten Abgleich keine weitere Prüfung
    mock.clearRequests();
    await h.pull();
    expect(mock.requests.filter((r) => DELTA_EXPAND.test(r.path)).length).toBe(0);
  });

  it("Mandant ohne Ablehnung: nichts einzeln nachgelesen", async () => {
    const h = await harness({ user: ICH });
    h.mock.receive(ICH, { subject: "AW: Abnahme", from: KUNDE, internetMessageId: "<antwort-371g@example.org>", inReplyTo: "<anfang-371g@example.org>", references: ["<anfang-371g@example.org>"] });
    await h.pull();
    expect(await h.sync.kopfNachlesen!()).toBe("idle");
    expect(kopfGets(h.mock)).toEqual([]);
  });
});

/** Mailbox wie im Büro: viele Ordner, Mails im ganzen Fenster, ein Drittel Antworten */
function bueroPostfach(mock: MockGraph, ordner: number, jeOrdner: number) {
  const box = mock.mailbox(ICH);
  const inbox = mock.folder(ICH, "inbox");
  const root = inbox.parentFolderId;
  const ids: string[] = [];
  let seq = 900_000;
  for (let f = 0; f < ordner; f += 1) {
    const fid = f === 0 ? inbox.id : `AAMkAD-f371-${f}`;
    if (f > 0) box.folders.set(fid, { id: fid, displayName: `Ordner ${f}`, parentFolderId: root, childFolderCount: 0 });
    for (let n = 0; n < jeOrdner; n += 1) {
      const id = `AAMkAD-m371-${f}-${n}`;
      const antwort = n % 3 === 0;
      const at = new Date(Date.now() - ((f * jeOrdner + n) % 10) * 86_400_000 - n * 60_000).toISOString();
      box.messages.set(id, { id, conversationId: `AAQkAD-c371-${f}-${n}`, parentFolderId: fid, subject: antwort ? `AW: Vorgang ${f}-${n}` : `Vorgang ${f}-${n}`, body: { contentType: "text", content: "x" }, from: { emailAddress: { name: "K", address: KUNDE } }, toRecipients: [], ccRecipients: [], bccRecipients: [], receivedDateTime: at, sentDateTime: at, isRead: true, isDraft: false, flag: { flagStatus: "notFlagged" }, categories: [], hasAttachments: false, changeKey: "k", internetMessageId: `<m371-${f}-${n}@example.org>`, _attachments: [], _seq: 0, ...(antwort ? { _inReplyTo: `<v371-${f}-${n}@example.org>`, _references: [`<v371-${f}-${n}@example.org>`] } : {}) });
      box.log.push({ seq: seq++, folder: fid, id, type: "upsert" });
      ids.push(id);
    }
  }
  return ids;
}

describe("#371b Last nach dem Update: gezielt, gedrosselt, fortsetzbar", () => {
  it("31 Ordner, 930 Mails, Ablehnung in allen: Abgleich ohne Einzel-GETs, danach höchstens 60 je Minute in Paketen zu 4", async () => {
    let clock = Date.now();
    const mock = refusingMock();
    bueroPostfach(mock, 31, 30);
    const h = await harness({ mock, user: ICH, now: () => clock });
    const s = h.store.getState();
    const own = s.mails.filter((m) => m.graph?.id?.startsWith("AAMkAD-m371-"));
    expect(own.length).toBe(930);
    // der Abgleich selbst fragt keine Mail einzeln (beim Start nicht blockierend)
    expect(kopfGets(mock)).toEqual([]);
    // eine Projekt-Unterhaltung: deren Mail braucht keine Kopfzeilen
    await h.change((d) => assignConversation(d, own[1]!.conversationId, P));
    const kandidaten = kopfKandidaten(h.store.getState(), new Set(h.store.getState().mailFolders.map((f) => f.graph?.id).filter((x): x is string => !!x)));
    expect(kandidaten.some((m) => m.id === own[1]!.id)).toBe(false);
    expect(kandidaten.length).toBeGreaterThanOrEqual(929);
    mock.resetConcurrency();
    // Puls-Takt 3 s; je Minute zählen
    const start = clock;
    // je Postfach und Minute (die Outlook-Grenze gilt je App und Postfach; die Beispieldaten haben ein Firmenpostfach)
    const perMinute = new Map<string, number>();
    const before = new Map<string, number>();
    const boxOf = (path: string) => /^\/(me|users\/[^/]+)\//.exec(path)![1]!;
    const steps = await nachlesen(h, () => {
      const counts = new Map<string, number>();
      for (const r of kopfGets(mock)) counts.set(boxOf(r.path), (counts.get(boxOf(r.path)) ?? 0) + 1);
      const minute = Math.floor((clock - start) / 60_000);
      for (const [box, n] of counts) {
        const key = `${box}:${minute}`;
        perMinute.set(key, (perMinute.get(key) ?? 0) + n - (before.get(box) ?? 0));
        before.set(box, n);
      }
      clock += 3_000;
    }, 5_000);
    const gets = kopfGets(mock);
    const batches = mock.allRequests().filter((r) => r.method === "POST" && r.path === "/$batch" && String(JSON.stringify(r.body)).includes("internetMessageId&"));
    // nur Kandidaten, jede Mail höchstens einmal, nicht die Mail der Projekt-Unterhaltung
    expect(new Set(gets.map((r) => r.path)).size).toBe(gets.length);
    expect(gets.some((r) => r.path.includes(`/messages/${own[1]!.graph!.id}?`))).toBe(false);
    expect(gets.length).toBeGreaterThanOrEqual(929);
    for (const n of perMinute.values()) expect(n).toBeLessThanOrEqual(KOPF_JE_MINUTE);
    for (const b of batches) expect((b.body as { requests: unknown[] }).requests.length).toBeLessThanOrEqual(KOPF_PAKET);
    for (const [k, n] of Object.entries(mock.concurrency())) expect(n, k).toBeLessThanOrEqual(4);
    const minutes = (clock - start) / 60_000;
    // ≈ 930 / 60 ≈ 16 min, über die Zeit verteilt
    expect(minutes).toBeGreaterThanOrEqual(15);
    expect(minutes).toBeLessThan(20);
    // Antworten zuerst: die ersten Pakete sind Antworten
    const firstIds = gets.slice(0, 20).map((r) => /messages\/([^?]+)\?/.exec(r.path)![1]!);
    const replies = firstIds.filter((id) => /^\s*(re|aw|antw|wg|fw|fwd|sv|vs)\s*:/i.test(mock.mailbox(ICH).messages.get(id)!.subject));
    expect(replies.length).toBe(20);
    // Kopfzeilen im Zustand, alle Kandidaten gelesen
    const after = h.store.getState();
    const withRefs = after.mails.filter((m) => m.graph?.id?.startsWith("AAMkAD-m371-") && m.references?.length);
    expect(withRefs.length).toBe(310);
    expect(kopfKandidaten(after, new Set(after.mailFolders.map((f) => f.graph?.id).filter((x): x is string => !!x)))).toEqual([]);
    // Fortschritt im Protokoll, nur Anzahlen
    const lines = recentLog().filter((l) => /Mail-Merkmale nachgelesen/.test(l));
    expect(lines.some((l) => /Mail-Merkmale nachgelesen \d+ von \d+, davon mit Antwort-Kopfzeilen \d+ – fertig/.test(l))).toBe(true);
    for (const l of lines) expect(l).not.toMatch(/@|Vorgang|AW:/);
    void steps;
  }, 120_000);

  it("429 bei einem Teil: sofort anhalten, Pause mindestens 60 s, dann weiter; fortsetzbar ohne Doppeltes", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    try {
      const mock = refusingMock();
      bueroPostfach(mock, 2, 10);
      const h = await harness({ mock, user: ICH, now: () => clock });
      mock.inject({ method: "GET", path: KOPF_GET, status: 429, retryAfter: 5, times: 1 });
      const r1 = await h.sync.kopfNachlesen!();
      expect(r1).toBe("throttled");
      const n1 = kopfGets(mock).length;
      expect(n1).toBeLessThanOrEqual(KOPF_PAKET);
      // gleich danach und 30 s später: nichts gesendet
      clock += 3_000;
      expect(await h.sync.kopfNachlesen!()).toBe("throttled");
      clock += 30_000;
      expect(await h.sync.kopfNachlesen!()).toBe("throttled");
      expect(kopfGets(mock).length).toBe(n1);
      clock += 31_000;
      await nachlesen(h, () => void (clock += 3_000));
      const gets = kopfGets(mock).filter((r) => r.status === 200);
      // jede Mail genau einmal erfolgreich gelesen
      expect(new Set(gets.map((r) => r.path)).size).toBe(gets.length);
      expect(h.store.getState().mails.filter((m) => m.graph?.id?.startsWith("AAMkAD-m371-") && m.kopfGelesen).length).toBe(20);
    } finally {
      resetThrottle();
      setThrottleClock(() => Date.now());
    }
  });
});

describe("#371 Antwort auf die geteilte Kopie eines Kollegen bleibt HTML", () => {
  it("eigener Teil mit Formatierung, Verlauf aus dem Text des Originals, keine Klartext-Rückfallzeile", async () => {
    const { ich, kollege } = await team(createMockGraph({}));
    await ich.change((d) => void (d.setup!.shareProjectMails = true));
    await flushAll(ich);
    const incoming = ich.mock.receive(ICH, { subject: "Grenzstein Süd", from: KUNDE, body: "Guten Tag, der Grenzstein im Süden fehlt seit den Bauarbeiten.", internetMessageId: "<anfang-371f@example.org>" });
    await ich.pull();
    await ich.change((d) => assignConversation(d, conversationOf(d, incoming.id), P));
    await flushAll(ich);
    await kollege.pull();
    await flushAll(kollege);
    const sk = kollege.store.getState();
    const copy = sk.mails.find((m) => m.shared && m.internetMessageId === "<anfang-371f@example.org>")!;
    expect(copy).toBeTruthy();
    const input = replyInput(sk, copy, "replyAll");
    const own = "<div><b>Wir kommen am Dienstag.</b></div>";
    const rich = toRich(input, quote(copy));
    await kollege.change((d) => void sendMail(d, { ...rich, html: own, body: `${htmlToText(own)}${quote(copy)}` }));
    await flushAll(kollege);
    const got = [...ich.mock.mailbox(ICH).messages.values()].find((m) => m._inReplyTo === "<anfang-371f@example.org>")!;
    expect(got, "beim Zuordner zugestellt").toBeTruthy();
    expect(got.body.contentType).toBe("html");
    expect(got.body.content).toContain("<b>Wir kommen am Dienstag.</b>");
    expect(got.body.content.split("der Grenzstein im Süden fehlt").length - 1).toBe(1);
    expect(got.body.content).toContain("appendonsend");
    // recentLog ist ein Ringpuffer (300 Zeilen): die letzten Zeilen ansehen, kein Abschnitt ab einer Länge
    const lines = recentLog();
    expect(lines.filter((l) => /Mail geht als Klartext mit Zitat/.test(l))).toEqual([]);
    expect(lines.some((l) => /aus dem Text des Originals \(kein Original-HTML, geteilte Kopie\)/.test(l))).toBe(true);
  });
});
