// „Neu aus Microsoft 365 laden“ (graph/rebuild.ts, GraphSync.rebuild; Rückmeldung 23.11.2026: immer einen Weg geben, es
// selbst zu beheben): alles wird vollständig neu gelesen. Wartende Aufträge gehen dabei nie verloren, Gerätesachen
// bleiben. Seit #291 (Rückmeldung 30.11.2026: zuerst ist alles weg, dann kommen Projekte wieder, aber fast alle offenen
// Punkte fehlen): der bisherige Stand bleibt sichtbar, bis der neue übernommen ist; was der Abruf nicht liest, bleibt; nichts
// wird nach Outlook geschrieben, was vorher schon so war; geklärte Hinweise verschwinden.

import { afterEach, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { assignConversation } from "../domain/mail";
import { backToInbox } from "../domain/mail-ort";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { getLaden } from "../store/laden";
import { hinweiseNachStart, resetAuftragHinweise } from "./auftrag-hinweis";
import { harness, type Harness } from "./testing";

afterEach(() => {
  resetHinweise();
  resetAuftragHinweise();
});

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const open = (s: State) => s.tasks.filter((x) => !x.deleted).length;

describe("Neu aus Microsoft 365 laden", () => {
  it("verfälschter Zwischenspeicher wird neu gelesen; wartender Auftrag und Gerätesachen bleiben", async () => {
    const h = await harness();
    const before = h.store.getState();
    const task = before.tasks.find((x) => x.graph?.id)!;
    const [mail, other] = before.mails.filter((m) => m.graph?.id && !m.isDraft);
    expect(task && mail && other).toBeTruthy();
    const mailCount = before.mails.length;

    // Planner gestört: die Änderung an der Aufgabe wartet in der Warteschlange
    h.mock.inject({ method: "PATCH", path: /\/planner\/tasks\//, status: 503, times: 50 });
    await h.change((d) => void (d.tasks.find((x) => x.id === task.id)!.title = "Lokal geändert, wartet"));
    expect(h.sync.queue.ops.some((o) => o.ref === task.id)).toBe(true);
    const waiting = h.sync.queue.ops.map((o) => o.key);

    // Zwischenspeicher verfälscht (wie nach einem fehlerhaften Abgleich): Betreff falsch, eine Geistermail, eine fehlt
    h.store.applyExternal((d) => {
      d.mails.find((m) => m.id === mail!.id)!.subject = "Falscher Stand";
      // eigene Message-ID: sonst ist sie dieselbe Nachricht unter alter ID und wird beim vollen Lesen wiedererkannt (0.1.63)
      d.mails.push({ ...structuredClone(other!), id: "m-geist", subject: "Gibt es nicht mehr", internetMessageId: "<geist@example.org>", graph: { ...other!.graph!, id: "AAMk-geist" } } as State["mails"][number]);
      d.mails = d.mails.filter((m) => m.id !== other!.id);
      // Gerätesachen
      d.automationBackground = { keep: true };
      d.automationDone = ["lauf-1"];
      d.automationScan = { "root-geraet": "2026-11-23T08:00:00.000Z" };
    });

    expect(await h.sync.rebuild()).toBe("done");
    const after = h.store.getState();

    // neu gelesen
    expect(after.mails.find((m) => m.id === mail!.id)?.subject).toBe(mail!.subject);
    expect(after.mails.some((m) => m.id === "m-geist")).toBe(false);
    expect(after.mails.some((m) => m.id === other!.id)).toBe(true);
    expect(after.mails.length).toBe(mailCount);
    // wartender Auftrag samt lokalem Stand unverändert
    expect(h.sync.queue.ops.map((o) => o.key)).toEqual(waiting);
    expect(after.tasks.find((x) => x.id === task.id)?.title).toBe("Lokal geändert, wartet");
    // Gerätesachen
    expect(after.automationBackground).toEqual({ keep: true });
    expect(after.automationDone).toEqual(["lauf-1"]);
    expect(after.automationScan).toEqual({ "root-geraet": "2026-11-23T08:00:00.000Z" });
    // keine Löschung nach Microsoft 365 aus dem Neuladen
    expect(h.mock.requests.filter((r) => r.method === "DELETE")).toEqual([]);
  });

  it("ältere Chatnachrichten, die der Abruf nicht liest, bleiben sichtbar; Verfälschtes im gelesenen Bereich verschwindet", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const read = s0.chat.filter((m) => m.graph?.id);
    expect(read.length).toBeGreaterThan(0);
    const channelId = read[0]!.channelId;
    const oldest = read.filter((m) => m.channelId === channelId).map((m) => m.at).sort()[0]!;
    h.store.applyExternal((d) => {
      const base = structuredClone(read[0]!);
      // vor allem, was der Abruf liest (z. B. früher per „Ältere laden“ gekommen)
      d.chat.push({ ...base, id: "msg-alt", at: "2020-01-02T08:00:00.000Z", text: "Alt", graph: { ...base.graph!, id: "graph-alt" } });
      // im gelesenen Bereich, gibt es in Teams aber nicht (Geist)
      d.chat.push({ ...base, id: "msg-geist", at: new Date(Date.parse(oldest) + 1000).toISOString(), text: "Geist", graph: { ...base.graph!, id: "graph-geist" } });
    });
    expect(await h.sync.rebuild()).toBe("done");
    const after = h.store.getState();
    expect(after.chat.find((m) => m.id === "msg-alt")?.text).toBe("Alt");
    expect(after.chat.some((m) => m.id === "msg-geist")).toBe(false);
    for (const m of read) expect(after.chat.some((x) => x.id === m.id), m.id).toBe(true);
  });

  it("während des Lesens bleibt der bisherige Stand sichtbar, die Bereiche melden „lädt“; danach gleich viele Einträge", async () => {
    let probe: (() => void) | null = null;
    const h = await harness({ wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => (probe?.(), f(input, init))) as typeof fetch });
    await h.pull();
    // erster Start mit 0.1.65: info@-Altbestand wird angekündigt und im nächsten Abgleich geteilt (FUND 91) – erst danach zählen
    await h.pull();
    await h.sync.flush();
    const s0 = h.store.getState();
    const counts = { tasks: open(s0), mails: s0.mails.length, events: s0.events.length, chat: s0.chat.length, contacts: s0.contacts.length, pages: s0.pages.length };
    expect(counts.tasks && counts.mails && counts.events && counts.chat).toBeTruthy();
    const seen: { laden: string | null; tasks: number; mails: number; events: number; chat: number; contacts: number; pages: number }[] = [];
    probe = () => {
      const s = h.store.getState();
      seen.push({ laden: getLaden(), tasks: open(s), mails: s.mails.length, events: s.events.length, chat: s.chat.length, contacts: s.contacts.length, pages: s.pages.length });
    };
    expect(await h.sync.rebuild()).toBe("done");
    probe = null;
    expect(seen.length).toBeGreaterThan(10);
    // bei jeder Anfrage an Microsoft 365: Ladeanzeige an, nichts verschwunden
    for (const x of seen) {
      expect(x.laden).toBe("rebuild");
      expect(x.tasks).toBeGreaterThanOrEqual(counts.tasks);
      expect(x.mails).toBeGreaterThanOrEqual(counts.mails);
      expect(x.events).toBeGreaterThanOrEqual(counts.events);
      expect(x.chat).toBeGreaterThanOrEqual(counts.chat);
      expect(x.contacts).toBeGreaterThanOrEqual(counts.contacts);
      expect(x.pages).toBeGreaterThanOrEqual(counts.pages);
    }
    expect(getLaden()).toBeNull();
    const s1 = h.store.getState();
    expect({ tasks: open(s1), mails: s1.mails.length, events: s1.events.length, chat: s1.chat.length, contacts: s1.contacts.length, pages: s1.pages.length }).toEqual(counts);
  });

  it("ein Plan, den der Abruf diesmal nicht liest (gedrosselt), behält seine Aufgaben", async () => {
    const h = await harness();
    await h.pull();
    const s0 = h.store.getState();
    const planId = s0.tasks.find((x) => x.graph?.extra?.planId && !x.deleted)!.graph!.extra!.planId!;
    const ofPlan = s0.tasks.filter((x) => x.graph?.extra?.planId === planId && !x.deleted).map((x) => x.id);
    expect(ofPlan.length).toBeGreaterThan(0);
    h.mock.inject({ method: "GET", path: new RegExp(`/planner/plans/${planId}/tasks`), status: 503, times: 500 });
    expect(await h.sync.rebuild()).toBe("done");
    h.mock.clearInjections();
    const s1 = h.store.getState();
    for (const id of ofPlan) expect(s1.tasks.find((x) => x.id === id)?.deleted, id).toBeFalsy();
    expect(open(s1)).toBe(open(s0));
  });

  it("Neuladen verschiebt keine Mail, die vorher schon im Posteingang lag (Zuordnung unverändert)", async () => {
    const h = await harness();
    await h.pull();
    const s0 = h.store.getState();
    const box = s0.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s0.me)!;
    const project = s0.projects.find((p) => !p.archived)!;
    const msg = h.mock.receive(box.address, { subject: "Rückfrage zum Angebot", from: "kunde@extern.example", to: [box.address] });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    await h.change((d) => assignConversation(d, mail.conversationId, project.id));
    await flushAll(h);
    // bewusst zurück in den Posteingang, Zuordnung bleibt
    await h.change((d) => void backToInbox(d, mail.id));
    await flushAll(h);
    expect(h.store.getState().mails.find((m) => m.id === mail.id)!.folderId).toBe(`${box.id}:inbox`);
    const movesBefore = h.mock.allRequests().filter((r) => r.method === "POST" && r.path.endsWith("/move")).length;

    expect(await h.sync.rebuild()).toBe("done");
    await flushAll(h);
    const after = h.store.getState();
    expect(after.mails.find((m) => m.id === mail.id)!.folderId).toBe(`${box.id}:inbox`);
    expect(after.conversations[mail.conversationId]).toBe(project.id);
    expect(h.mock.allRequests().filter((r) => r.method === "POST" && r.path.endsWith("/move")).length).toBe(movesBefore);
    expect(h.sync.queue.ops.filter((o) => o.kind === "mail.move")).toEqual([]);

    // eine wirklich neue Antwort in derselben Konversation kommt weiter in den Projektordner
    const reply = h.mock.receive(box.address, { subject: "AW: Rückfrage zum Angebot", from: "kunde@extern.example", to: [box.address], conversationId: msg.conversationId });
    await h.pull();
    await flushAll(h);
    const r = h.store.getState().mails.find((m) => m.graph?.id === reply.id || m.subject === "AW: Rückfrage zum Angebot")!;
    expect(h.store.getState().mailFolders.find((f) => f.id === r.folderId)?.kind).toBe("project");
  });
});

describe("Gemerkte Hinweise werden neu bewertet", () => {
  it("Hinweis aus einer älteren Fassung: Eintrag weg → beim Start weg; „gleichzeitig anders geändert“ → nach dem Neuladen weg", async () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const had = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
    try {
      const h = await harness();
      await h.pull();
      const s0 = h.store.getState();
      const mail = s0.mails.find((m) => m.graph?.id && !m.isDraft && m.direction === "in")!;
      const elsewhere = s0.mailFolders.find((f) => f.mailboxId === mail.mailboxId && f.id !== mail.folderId && f.graph)!;
      const op = (key: string, ref: string) => ({ key, kind: "mail.move", ref, fields: { folderId: elsewhere.id }, base: { folderId: mail.folderId }, id: key, createdAt: 0, attempts: 1, waits: 0, nextAt: 0 });
      // wie 0.1.59 gespeichert: Verschieben scheiterte mit 412, Auftrag längst nicht mehr in der Warteschlange
      mem.set(
        "bw.hinweise.auftraege",
        JSON.stringify([
          { key: "auftrag:mail:clash", seit: 1, init: { key: "auftrag:mail:clash", bereich: "mail", was: "Mail-Änderung nicht in Outlook gespeichert", warum: "gleichzeitig anders geändert", ziel: { art: "mail" }, aktionen: [{ id: "neuLaden" }], refs: [mail.id] }, ops: [op(`mail.move:${mail.id}`, mail.id)] },
          { key: "auftrag:mail:rejected", seit: 1, init: { key: "auftrag:mail:rejected", bereich: "mail", was: "Mail-Änderung nicht in Outlook gespeichert", warum: "von Microsoft 365 abgelehnt", aktionen: [], refs: ["m-gibt-es-nicht"] }, ops: [op("mail.move:m-gibt-es-nicht", "m-gibt-es-nicht")] },
        ]),
      );
      resetAuftragHinweise();
      resetHinweise();
      hinweiseNachStart(h.store.getState(), h.sync.queue);
      // Eintrag gibt es nicht mehr: gleich beim Start weg; der andere bleibt, bis Microsoft 365 neu gelesen ist
      expect(getHinweise().map((x) => x.key)).toEqual(["auftrag:mail:clash"]);
      expect(h.sync.queue.ops).toEqual([]);

      expect(await h.sync.rebuild()).toBe("done");
      expect(getHinweise().filter((x) => x.key.startsWith("auftrag:"))).toEqual([]);
      expect(mem.get("bw.hinweise.auftraege") ?? "").not.toContain("auftrag:mail");
      // Neuladen schreibt dafür nichts nach Outlook
      expect(h.sync.queue.ops.filter((o) => o.kind === "mail.move")).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: had, configurable: true, writable: true });
    }
  });

  it("Auftrag ohne Marke, dessen Ziel nach einem Abgleich schon erreicht ist (Mail liegt im Zielordner), verschwindet", async () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const had = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
    try {
      const h = await harness();
      await h.pull();
      const mail = h.store.getState().mails.find((m) => m.graph?.id && !m.isDraft && m.direction === "in")!;
      const op = { key: `mail.move:${mail.id}`, kind: "mail.move", ref: mail.id, fields: { folderId: mail.folderId }, id: "x", createdAt: 0, attempts: 1, waits: 0, nextAt: 0 };
      mem.set("bw.hinweise.auftraege", JSON.stringify([{ key: "auftrag:mail:rejected", seit: 1, init: { key: "auftrag:mail:rejected", bereich: "mail", was: "x", warum: "y", aktionen: [], refs: [mail.id] }, ops: [op] }]));
      resetAuftragHinweise();
      resetHinweise();
      hinweiseNachStart(h.store.getState(), h.sync.queue);
      // beim Start (gespeicherter Stand) noch nicht entschieden
      expect(getHinweise().map((x) => x.key)).toEqual(["auftrag:mail:rejected"]);
      await h.pull();
      expect(getHinweise().filter((x) => x.key.startsWith("auftrag:"))).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: had, configurable: true, writable: true });
    }
  });
});

// Übergang auf unveränderliche IDs (0.1.63, Wache 17:45/18:35): Verdrahtung über das volle Lesen (`applyMailbox` mit
// `res.full`) – dieselbe Nachricht unter alter ID wird wiedererkannt, kein zweiter Eintrag, die alte ID ist weg
describe("Update auf unveränderliche IDs: Mail unter alter ID", () => {
  it("einmal volles Lesen nach dem Update erkennt dieselbe Nachricht unter alter ID wieder", async () => {
    const h = await harness();
    // eingegangene Mail ohne berg:work-ID (die würde sie ohnehin wiederfinden): nur die Message-ID verbindet
    const me = h.sync.status().account!.email;
    h.mock.receive(me, { subject: "Übergang alte ID", from: "kunde@extern.example", to: [me], internetMessageId: "<uebergang-voll@example.org>" });
    await h.pull();
    const before = h.store.getState();
    const other = before.mails.find((m) => m.internetMessageId === "<uebergang-voll@example.org>")!;
    const msgId = other.internetMessageId!;
    // Stand wie nach dem Puls bis 0.1.62: dieselbe Mail nur unter einer veralteten ID
    h.store.applyExternal((d) => {
      const m = d.mails.find((x) => x.id === other.id)!;
      m.graph = { ...m.graph!, id: "AAMk-veraltet" };
      // Gerätesache am Eintrag, die ein neu angelegter Eintrag nicht hätte (Ablage-Kennung)
      m.archivedFolderId = "root:merkmal";
    });
    // wie nach dem Update auf 0.1.63: alte MAIL_PROPS_VERSION → der normale Abgleich liest das Fenster einmal voll
    const address = before.mailboxes.find((b) => b.id === other.mailboxId)!.address;
    await h.kv.set(`mailProps:${address.toLowerCase()}`, 3);
    await h.pull();
    const after = h.store.getState();
    const same = after.mails.filter((m) => m.internetMessageId === msgId && m.mailboxId === other.mailboxId && !m.shared);
    expect(same.length).toBe(1);
    expect(same[0]!.id).toBe(other.id);
    expect(same[0]!.graph!.id).not.toBe("AAMk-veraltet");
    // derselbe Eintrag hat die neue ID übernommen – nicht verworfen und neu angelegt
    expect(same[0]!.archivedFolderId).toBe("root:merkmal");
  });
});
