// #401: Ein Auftrag mit Wirkung nach außen läuft nie zweimal – auch wenn nach einem Neustart ein älterer Stand gilt.
// Drei Lagen, jeweils nachdem der Auftrag schon ausgeführt war:
// - „alte Schlange“: Zustand aktuell, die Warteschlange von vorher kommt zurück (#400, Android)
// - „beides alt“: Zustand und Warteschlange von vorher (Merker am Auftrag und an der Mail fehlen)
// - „Zustand alt“: die Warteschlange ist schon leer, der Zustand von vorher (hartes Ende, bevor er gespeichert war –
//   auch am Desktop: der Zustand folgt 400 ms nach der Warteschlange –, oder eine Sicherung wiederhergestellt)
// Gezählt wird beim Mock, was andere bekommen (`mock.post()`). Gegenrichtung: nie Ausgeführtes geht genau einmal hinaus.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { recentLog } from "../platform/applog";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import type { State } from "../domain/types";
import { saveDraft, sendMail } from "../domain/mail-actions";
import { deleteEvent } from "../domain/calendar";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { dumpableKv } from "./bestand-fixture";
import type { QueuedOp } from "./queue";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());
afterEach(() => vergissAussenFreigaben());

const KUNDE = "kunde@extern.example";
const morgen = (h: number) => {
  const d = new Date(Date.now() + 86_400_000);
  d.setUTCHours(h, 0, 0, 0);
  return d.toISOString();
};
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

/** Gerät, dessen Warteschlange (erste Fassung mit dem Auftrag, noch nicht begonnen) mitgeschrieben wird */
type Extra = Omit<NonNullable<Parameters<typeof harness>[0]>, "mock" | "initial" | "kv">;
async function geraet(mock?: Harness["mock"], initial?: State, inhalt: Record<string, unknown> = {}, extra: Extra = {}) {
  const kv = dumpableKv(inhalt);
  const schlangen: QueuedOp[][] = [];
  const set = kv.set.bind(kv);
  kv.set = async (key, value) => {
    if (key === "queue") schlangen.push(structuredClone(value as QueuedOp[]));
    return set(key, value);
  };
  const h = await harness({ kv, aussen: "send", ...extra, ...(mock ? { mock } : {}), ...(initial ? { initial: structuredClone(initial) } : {}) });
  return { h, kv, schlangen };
}
type Geraet = Awaited<ReturnType<typeof geraet>>;

interface Fall {
  name: string;
  kind: string;
  vorbereiten?: (h: Harness) => Promise<void>;
  tun: (d: State) => void;
  /** Was andere davon merken: Zahl beim Mock */
  zahl?: (h: Harness) => number;
}
/** Schreibaufrufe über alle Neustarts am selben Mock (ein Kanalbeitrag erreicht mehrere) */
const gesendet = (h: Harness, path: RegExp) => h.mock.allRequests().filter((r) => r.method === "POST" && path.test(r.path.split("?")[0]!)).length;
const post = (h: Harness) => h.mock.post().length;
const kollegen = (d: State) => d.people.filter((p) => p.id !== d.me && p.graph?.id && p.email);

const einladung = async (h: Harness) => {
  const g = (iso: string) => ({ dateTime: iso.replace("Z", ""), timeZone: "UTC" });
  h.mock.mailbox(h.sync.status().account!.email).events.set("AAMkAD-evt-401", { id: "AAMkAD-evt-401", subject: "Abstimmung 401", start: g(morgen(9)), end: g(morgen(10)), isAllDay: false, attendees: [], location: { displayName: "" }, type: "singleInstance", changeKey: "Dw1", webLink: "https://outlook.office365.com/calendar/item/x", responseStatus: { response: "notResponded" }, isOrganizer: false, isCancelled: false, responseRequested: true, organizer: { emailAddress: { address: KUNDE, name: "Kunde" } }, _cancelled: [] });
  await h.pull();
};
const termin = (d: State) => ({ id: "ev-401", ownerId: d.me, title: "Ortstermin 401", start: morgen(8), end: morgen(9), attendeeIds: [kollegen(d)[0]!.id] });
const einladen = (d: State) => {
  aussenFreigeben("ev-401");
  d.events.push(termin(d));
};

const FAELLE: Fall[] = [
  { name: "Mail senden", kind: "mail.send", tun: (d) => void sendMail(d, { mailboxId: d.mailboxes.find((m) => m.kind === "personal" && m.ownerId === d.me)!.id, to: [{ name: "Kunde", email: KUNDE }], cc: [], bcc: [], subject: "Angebot 401", body: "Text", attachments: [] }) },
  { name: "Termin mit Einladung", kind: "event.create", tun: einladen },
  { name: "Termin zusagen", kind: "event.respond", vorbereiten: einladung, tun: (d) => void (d.events.find((e) => e.graph?.id === "AAMkAD-evt-401")!.response = "accepted") },
  { name: "Teams-Beitrag im Kanal", kind: "message.post", tun: (d) => void d.chat.push({ id: "msg-401", channelId: d.channels.find((c) => c.projectId === "p-sonnenhain")!.id, authorId: d.me, text: "Betonage morgen 401", at: new Date().toISOString(), reactions: [] }), zahl: (h) => gesendet(h, /^\/teams\/.+\/messages$/) },
  { name: "Gruppenchat anlegen", kind: "chat.create", tun: (d) => void d.channels.push({ id: "ch-401", kind: "chat", name: "Absteckung 401", memberIds: [d.me, ...kollegen(d).slice(0, 2).map((p) => p.id)] }), zahl: (h) => [...h.mock.tenant.chats.values()].filter((c) => c.topic === "Absteckung 401").length },
  { name: "Aufgabe einem Kollegen zuweisen", kind: "task.create", tun: (d) => {
      const vorlage = d.tasks.find((t) => t.graph?.id && !t.graph.extra?.todoListId && !t.deleted)!;
      aussenFreigeben("t-401");
      d.tasks.push({ ...structuredClone(vorlage), id: "t-401", title: "Punkte prüfen 401", graph: undefined, notes: "", checklist: [], assigneeIds: [kollegen(d)[0]!.id] });
    } },
  { name: "Termin mit Teilnehmern verschieben", kind: "event.patch", vorbereiten: async (h) => {
      await h.change(einladen);
      await abarbeiten(h);
    }, tun: (d) => {
      const e = d.events.find((x) => x.id === "ev-401")!;
      e.start = morgen(12);
      e.end = morgen(13);
    } },
  { name: "Termin mit Teilnehmern absagen", kind: "event.delete", vorbereiten: async (h) => {
      await h.change(einladen);
      await abarbeiten(h);
    }, tun: (d) => void (d.events = d.events.filter((x) => x.id !== "ev-401")) },
];

/** Auftrag einmal ganz ausführen; liefert Zustand und Warteschlange unmittelbar davor */
async function einmal(fall: Fall, extra: Extra = {}) {
  const g = await geraet(undefined, undefined, {}, extra);
  await fall.vorbereiten?.(g.h);
  g.h.mock.clearPost();
  const vorher = (fall.zahl ?? post)(g.h);
  g.schlangen.length = 0;
  g.h.store.mutate("Test", fall.tun);
  const alterStand = structuredClone(g.h.store.getState());
  await g.h.sync.flush();
  await abarbeiten(g.h);
  const alteSchlange = g.schlangen.find((s) => s.some((o) => o.kind === fall.kind && !o.started))!;
  expect(alteSchlange, `${fall.kind} stand in der Warteschlange`).toBeTruthy();
  const zahl = (fall.zahl ?? post)(g.h);
  expect(zahl - vorher, "beim ersten Mal genau einmal").toBe(1);
  return { ...g, alterStand, alteSchlange, zahl };
}

const LAGEN = ["alte Schlange", "beides alt", "Zustand alt"] as const;
async function neustart(vor: Geraet & { alterStand: State; alteSchlange: QueuedOp[] }, lage: (typeof LAGEN)[number]) {
  vergissAussenFreigaben();
  const inhalt: Record<string, unknown> = { ...vor.kv.dump(), queue: lage === "Zustand alt" ? [] : vor.alteSchlange };
  // auch die Liste des Erledigten ist verloren bzw. älter
  if (lage === "beides alt") delete inhalt.queueErledigt;
  const { h } = await geraet(vor.h.mock, lage === "alte Schlange" ? vor.h.store.getState() : vor.alterStand, inhalt);
  await abarbeiten(h);
  await h.pull();
  await abarbeiten(h);
  return h;
}

describe.each(FAELLE)("$name: schon ausgeführt, nach dem Neustart gilt ein älterer Stand", (fall) => {
  it.each(LAGEN)("%s: geht nicht noch einmal hinaus", async (lage) => {
    const vor = await einmal(fall);
    const h = await neustart(vor, lage);
    expect((fall.zahl ?? post)(h), "was andere bekommen haben").toBe(vor.zahl);
    expect(h.sync.queue.ops.filter((o) => o.kind === fall.kind)).toEqual([]);
  });
});

const fall = (kind: string) => FAELLE.find((f) => f.kind === kind)!;
const ANLEGEN = ["event.create", "message.post", "chat.create", "task.create"];
/** Speicher mit Zusage (Desktop: Rust-Journal); `staende` = was nach einem harten Ende auf der Platte läge */
function platte() {
  const staende: State[] = [];
  return { staende, persistDurably: async (s: State) => (staende.push(structuredClone(s)), true) };
}
const frage = (h: Harness) => ({
  nachricht: h.store.getState().chat.find((m) => m.id === "msg-401")?.sendError?.text,
  chat: h.store.getState().channels.find((c) => c.id === "ch-401")?.createError?.text,
});

const terminPost = /^\/me\/events$/;
const terminSuche = /^\/me\/events\?\$filter=/;
const kennungen = (h: Harness) => h.mock.allRequests()
  .filter((r) => r.method === "POST" && terminPost.test(r.path))
  .map((r) => (r.body as { transactionId?: string }).transactionId);

describe("Anlegen ohne Neustart: ausgeführt, 504, in der Liste noch nicht sichtbar (#417)", () => {
  afterEach(() => {
    resetHinweise();
    resetAuftragHinweise();
  });
  const faelle = [
    { kind: "event.create", post: terminPost, suche: terminSuche, liste: "events" },
    { kind: "task.create", post: /^\/planner\/tasks$/, suche: /^\/planner\/plans\/[^/]+\/tasks/, liste: "tasks" },
  ] as const;
  it.each(faelle)("$kind: erster leerer Abruf, dann mit dem einen Eintrag verknüpft", async (f) => {
    let jetzt = Date.now();
    const { h } = await geraet(undefined, undefined, {}, { now: () => jetzt });
    const aktion = fall(f.kind);
    h.mock.clearPost();
    h.mock.inject({ method: "POST", path: f.post, status: 504, after: true });
    await h.change(aktion.tun);
    const auftrag = h.sync.queue.ops.find((o) => o.kind === f.kind)!;
    expect(auftrag.unknown).toBe(true);
    const zahl = () => (aktion.zahl ?? post)(h);
    expect(zahl()).toBe(1);
    h.mock.inject({ method: "GET", path: f.suche, status: 200, body: { value: [] } });
    jetzt = auftrag.nextAt;
    await h.sync.flush();
    expect(zahl(), "keine zweite Einladung, Zuweisung oder Nachricht").toBe(1);
    expect(h.sync.queue.ops).toContain(auftrag);
    expect(auftrag.nextAt).toBeGreaterThan(jetzt);
    jetzt = auftrag.nextAt;
    await h.sync.flush();
    expect(h.store.getState()[f.liste].find((x) => x.id === auftrag.ref)?.graph?.id).toBeTruthy();
    expect(gesendet(h, f.post)).toBe(1);
    expect(h.sync.queue.ops).not.toContain(auftrag);
    expect(h.store.getState().graph?.aufrufe).toBeUndefined();
    expect(h.mock.violations).toEqual([]);
  });

  it("Nachsuche selbst offline, danach leer: anhalten. Nur auf Wunsch erneut, dann mit neuer Kennung (#419)", async () => {
    let jetzt = Date.now();
    let offline = false;
    const { h } = await geraet(undefined, undefined, {}, { now: () => jetzt, tokenFehler: () => offline ? new Error("offline") : null });
    h.mock.inject({ method: "POST", path: terminPost, status: 504 });
    await h.change(einladen);
    const op = h.sync.queue.ops.find((o) => o.kind === "event.create")!;
    offline = true;
    jetzt = op.nextAt;
    await h.sync.flush();
    expect(op.paused).toBe("offline");
    offline = false;
    jetzt += 130_000;
    await h.sync.flush();
    expect(gesendet(h, terminPost)).toBe(1);
    expect(h.sync.queue.ops).not.toContain(op);
    const hinweis = getHinweise().find((hw) => hw.refs?.includes(op.ref))!;
    expect(hinweis.warum).toMatch(/nicht sicher|not sure/i);
    h.mock.inject({ method: "POST", path: terminPost, status: 504, after: true });
    await hinweis.erneut!();
    const ids = kennungen(h);
    // ausdrücklich „Erneut versuchen“: neue Kennung, sonst lehnte Exchange einen gelöschten ersten Termin dauerhaft ab
    expect(ids).toEqual([expect.any(String), expect.any(String)]);
    expect(ids[1]).not.toBe(ids[0]);
    // Die Zustimmung galt genau einmal. Auch die nächste verlorene Antwort wird geprüft.
    h.mock.inject({ method: "GET", path: terminSuche, status: 200, body: { value: [] } });
    jetzt += 10_000;
    await h.sync.flush();
    expect(gesendet(h, terminPost)).toBe(2);
    await abarbeiten(h);
    expect(h.mock.post().filter((p) => p.art === "invite")).toHaveLength(1);
    expect(h.store.getState().events.find((e) => e.id === op.ref)?.graph?.id).toBeTruthy();
  });

  it("Outlook meldet eine schon benutzte Kennung: über die lokale ID verknüpfen", async () => {
    const { h } = await geraet();
    h.mock.inject({ method: "POST", path: terminPost, status: 400, after: true, body: { error: { code: "ErrorDuplicateTransactionId" } } });
    await h.change(einladen);
    await abarbeiten(h);
    expect(h.store.getState().events.find((e) => e.id === "ev-401")?.graph?.id).toBeTruthy();
    expect(gesendet(h, terminPost)).toBe(1);
    expect(h.mock.post().filter((p) => p.art === "invite")).toHaveLength(1);
  });

  it("schon benutzte Kennung ohne Treffer: Warteschlange fehlt beim Neustart, nichts von selbst, nach „Erneut versuchen“ neue Kennung und eine Einladung", async () => {
    let jetzt = Date.now();
    const p = platte();
    const g = await geraet(undefined, undefined, {}, { persistDurably: p.persistDurably, now: () => jetzt });
    g.h.mock.inject({ method: "POST", path: terminPost, status: 409, body: { error: { code: "ErrorDuplicateTransactionId" } } });
    await g.h.change(einladen);
    const [id] = kennungen(g.h);
    expect(id).toBeTruthy();
    const stand = p.staende.find((s) => s.graph?.aufrufe)!;
    expect(JSON.stringify(stand.graph)).toContain(id);
    expect(g.schlangen.find((q) => q.some((o) => o.started && o.data?.transactionId === id))).toBeTruthy();
    jetzt += 130_000;
    const { h } = await geraet(g.h.mock, stand, { ...g.kv.dump(), queue: [] }, { now: () => jetzt });
    await abarbeiten(h);
    expect(gesendet(h, terminPost)).toBe(1);
    const hinweis = getHinweise().find((hw) => hw.refs?.includes("ev-401"))!;
    expect(hinweis.warum).toMatch(/nicht sicher|not sure/i);
    await hinweis.erneut!();
    await abarbeiten(h);
    const [, neu] = kennungen(h);
    expect(neu).toBeTruthy();
    expect(neu).not.toBe(id);
    expect(h.mock.post().filter((p) => p.art === "invite")).toHaveLength(1);
  });

  it("0.1.103: laufende Anlage ohne transactionId, bestehender Zeitstempel und leere Liste", async () => {
    const p = platte();
    const vor = await einmal(fall("event.create"), { persistDurably: p.persistDurably });
    const stand = vor.alterStand;
    const op = vor.alteSchlange.find((o) => o.kind === "event.create")!;
    op.started = true;
    stand.graph!.aufrufe = { [op.key]: new Date().toISOString() };
    vor.h.mock.inject({ method: "GET", path: terminSuche, status: 200, body: { value: [] } });
    const { h } = await geraet(vor.h.mock, stand, { queue: [op] });
    await abarbeiten(h);
    expect(gesendet(h, terminPost)).toBe(1);
    expect(h.store.getState().events.find((e) => e.id === op.ref)?.graph?.id).toBeTruthy();
  });

  it("0.1.103: noch nicht versendet, Speichern der Kennung scheitert vor dem ersten POST", async () => {
    let gespeichert = false;
    let offline = false;
    const alt = await geraet(undefined, undefined, {}, { tokenFehler: () => offline ? new Error("offline") : null });
    offline = true;
    await alt.h.change(einladen);
    const queue = alt.schlangen.find((q) => q.some((o) => o.kind === "event.create" && !o.started))!;
    const { h } = await geraet(alt.h.mock, alt.h.store.getState(), { queue }, { persistDurably: async () => gespeichert });
    expect(gesendet(h, terminPost)).toBe(0);
    const op = h.sync.queue.ops.find((o) => o.kind === "event.create")!;
    const id = op.data?.transactionId;
    expect(id).toBeTruthy();
    gespeichert = true;
    await abarbeiten(h);
    expect(kennungen(h)).toEqual([id]);
    expect(h.store.getState().graph?.aufrufe).toBeUndefined();
  });

});

describe("hartes Ende zwischen Ausführen und Speichern (Speicher mit Zusage)", () => {
  // Warteschlange danach: noch „läuft“, ganz verloren oder (localStorage der WebView) älter als der Zustand
  const SCHLANGEN = ["läuft noch", "leer", "älter"] as const;
  describe.each(ANLEGEN)("%s", (kind) => {
    it.each(SCHLANGEN)("Warteschlange %s: einmal, mit dem Vorhandenen verknüpft, ohne Nachfrage", async (art) => {
      const p = platte();
      const vor = await einmal(fall(kind), { persistDurably: p.persistDurably });
      const stand = p.staende.find((s) => s.graph?.aufrufe)!;
      expect(stand, "Merker vor dem Aufruf auf der Platte").toBeTruthy();
      expect(p.staende.at(-1)!.graph?.aufrufe, "mit dem Ergebnis wieder weg").toBeUndefined();
      const laeuft = vor.schlangen.find((q) => q.some((o) => o.kind === kind && o.started))!;
      vergissAussenFreigaben();
      const inhalt: Record<string, unknown> = { ...vor.kv.dump(), queue: art === "leer" ? [] : art === "älter" ? vor.alteSchlange : laeuft };
      delete inhalt.queueErledigt;
      const { h } = await geraet(vor.h.mock, stand, inhalt, { persistDurably: platte().persistDurably });
      await abarbeiten(h);
      await h.pull();
      expect((fall(kind).zahl ?? post)(h)).toBe(vor.zahl);
      expect(h.sync.queue.size).toBe(0);
      expect(h.store.getState().graph?.aufrufe).toBeUndefined();
      expect(frage(h)).toEqual({ nachricht: undefined, chat: undefined });
      const s = h.store.getState();
      const eintrag = [...s.events, ...s.chat, ...s.channels, ...s.tasks].filter((x) => ["ev-401", "msg-401", "ch-401", "t-401"].includes(x.id));
      expect(eintrag.map((x) => !!x.graph?.id)).toEqual([true]);
    });
  });

  it("die gespeicherte Warteschlange gibt Erledigtes erst frei, wenn der Zustand auf der Platte ist – einmal je Lauf", async () => {
    let frei = false;
    let schreiben = 0;
    const g = await geraet(undefined, undefined, {}, { persistDurably: async (s) => ((schreiben += 1), !!s.graph?.aufrufe || frei) });
    await g.h.change((d) => void d.contacts.push({ id: "c-401", name: "Erna Probe", emails: [], phones: [], status: "confirmed", ownerId: d.me, projectIds: [], source: "manual", createdAt: new Date().toISOString() }));
    schreiben = 0;
    await g.h.change((d) => {
      for (const n of [1, 2, 3]) d.chat.push({ id: `msg-${n}`, channelId: d.channels.find((c) => c.projectId === "p-sonnenhain")!.id, authorId: d.me, text: `Punkt ${n}`, at: new Date().toISOString(), reactions: [] });
    });
    const liegt = ((await g.kv.get<QueuedOp[]>("queue")) ?? []).filter((o) => o.kind === "message.post");
    expect(liegt.map((o) => o.started)).toEqual([true, true, true]);
    expect(g.h.sync.queue.size, "für die Anzeige erledigt").toBe(0);
    // je Nachricht der Merker, dazu einer für alle Ergebnisse
    expect(schreiben).toBe(4);
    frei = true;
    await g.h.sync.flush();
    expect(await g.kv.get("queue")).toEqual([]);
  });
});

describe("Gegenrichtung: nie Ausgeführtes geht hinaus, Unklares wird gefragt", () => {
  it.each(FAELLE)("$name: gestern offline, App zu, heute online – genau einmal, bei Gästen nach neuer Bestätigung", async (f) => {
    let offline = false;
    const g = await geraet(undefined, undefined, {}, { wrapFetch: (fetch) => ((...a: Parameters<typeof fetch>) => (offline ? Promise.reject(new TypeError("Failed to fetch")) : fetch(...a))) as typeof fetch });
    await f.vorbereiten?.(g.h);
    g.h.mock.clearPost();
    const vorher = (f.zahl ?? post)(g.h);
    offline = true;
    g.h.store.mutate("Test", f.tun);
    await g.h.sync.flush();
    expect((f.zahl ?? post)(g.h)).toBe(vorher);
    expect(g.h.sync.queue.ops.map((o) => o.kind)).toContain(f.kind);
    vergissAussenFreigaben();
    const asked: { an: { email: string; art: string }[] }[] = [];
    const { h } = await geraet(g.h.mock, g.h.store.getState(), g.kv.dump(), { asked, now: () => Date.now() + 86_400_000 });
    await abarbeiten(h);
    expect((f.zahl ?? post)(h) - vorher).toBe(1);
    expect(h.sync.queue.size).toBe(0);
    expect(frage(h)).toEqual({ nachricht: undefined, chat: undefined });
    if (f.kind.startsWith("event.")) {
      expect(asked).toHaveLength(1);
      expect(asked[0]!.an).toHaveLength(1);
    } else expect(asked).toEqual([]);
  });

  it("Teams-Nachricht „Nicht gesendet“ geht nach einem Neustart nicht von selbst hinaus", async () => {
    const f = fall("message.post");
    const g = await geraet();
    g.h.mock.inject({ method: "POST", path: /^\/teams\/.+\/messages$/, status: 400 });
    await g.h.change(f.tun);
    expect(frage(g.h).nachricht).toBeTruthy();
    const vorher = f.zahl!(g.h);
    const { h } = await geraet(g.h.mock, g.h.store.getState(), g.kv.dump());
    await abarbeiten(h);
    expect(f.zahl!(h)).toBe(vorher);
    expect(frage(h).nachricht).toBeTruthy();
  });

  it("Nachsehen verweigert (403): nichts geht hinaus, der Auftrag wartet sichtbar", async () => {
    const vor = await einmal(fall("event.create"));
    vor.h.mock.inject({ method: "GET", path: /\/me\/events(\?|$)/, status: 403, times: 999 });
    const h = await neustart(vor, "beides alt");
    expect(post(h)).toBe(vor.zahl);
    expect(h.sync.queue.ops.find((o) => o.kind === "event.create")?.paused).toBe("denied");
  });

  it("Mail: Entwurf von Hand gelöscht, während der Auftrag wartete → nicht gesendet, „Nicht sicher, ob gesendet“", async () => {
    const uhr = { t: Date.now() };
    const g = await geraet(undefined, undefined, {}, { now: () => uhr.t });
    const eingabe = (d: State) => ({ mailboxId: d.mailboxes.find((m) => m.kind === "personal" && m.ownerId === d.me)!.id, to: [{ name: "Kunde", email: KUNDE }], cc: [], bcc: [], subject: "Entwurf 401", body: "Text", attachments: [] });
    let id = "";
    await g.h.change((d) => void (id = saveDraft(d, eingabe(d))));
    const graph = g.h.store.getState().mails.find((m) => m.id === id)!.graph!.id;
    g.h.store.mutate("Senden", (d) => void sendMail(d, { ...eingabe(d), id }));
    const auftrag = { key: `mail.send:${id}`, kind: "mail.send", ref: id, id: "op-alt-1", createdAt: uhr.t, attempts: 0, waits: 0, nextAt: 0 };
    g.h.mock.mailbox(g.h.sync.status().account!.email).messages.delete(graph);
    g.h.mock.clearPost();
    const { h } = await geraet(g.h.mock, g.h.store.getState(), { ...g.kv.dump(), queue: [auftrag] }, { now: () => uhr.t });
    await h.sync.flush();
    uhr.t += 3 * 60_000;
    await abarbeiten(h);
    expect(h.mock.post()).toEqual([]);
    expect(h.store.getState().mails.find((m) => m.id === id)).toMatchObject({ isDraft: true, sendError: { unsicher: true } });
  });

  it("Mail wirklich abgelehnt: „Nicht gesendet“, auch nach einem Neustart; erneut gesendet kommt sie genau einmal an", async () => {
    const f = fall("mail.send");
    const g = await geraet();
    g.h.mock.inject({ method: "POST", path: /\/send$/, status: 400 });
    g.h.mock.clearPost();
    await g.h.change(f.tun);
    const { h } = await geraet(g.h.mock, g.h.store.getState(), g.kv.dump());
    await abarbeiten(h);
    const m = h.store.getState().mails.find((x) => x.subject === "Angebot 401")!;
    expect(m).toMatchObject({ isDraft: true, sendError: expect.anything() });
    expect(h.mock.post()).toEqual([]);
    await h.change((d) => void sendMail(d, { id: m.id, mailboxId: m.mailboxId, to: m.to, cc: [], bcc: [], subject: m.subject, body: m.body, attachments: [] }));
    await abarbeiten(h);
    expect(h.mock.post()).toHaveLength(1);
  });

  it("Terminantwort aus altem Stand, inzwischen anders geantwortet: die neuere bleibt, nichts geht hinaus", async () => {
    const vor = await einmal(fall("event.respond"));
    const ev = vor.h.mock.mailbox(vor.h.sync.status().account!.email).events.get("AAMkAD-evt-401")!;
    ev.responseStatus = { response: "declined", time: new Date(Date.now() + 60_000).toISOString() };
    const h = await neustart(vor, "beides alt");
    expect(post(h)).toBe(vor.zahl);
    expect((ev.responseStatus as { response: string }).response).toBe("declined");
  });

  it("Protokoll: Art und Kurz-Kennung, ohne Empfänger und Betreff", async () => {
    const vor = await einmal(fall("mail.send"));
    await neustart(vor, "beides alt");
    const zeilen = recentLog().filter((l) => l.includes("zweiter Lauf verhindert"));
    expect(zeilen.some((l) => /mail\.send #\S+ – gesendete Kopie in Gesendete Elemente/.test(l))).toBe(true);
    expect(zeilen.join("\n")).not.toMatch(/Angebot|kunde|extern/i);
  });
});

function schranke() {
  let auf!: () => void;
  const offen = new Promise<void>((resolve) => { auf = resolve; });
  return { auf, offen };
}

describe("Langsame Ergebnissicherung (#449)", () => {
  it("nächster Versand und Abruf laufen weiter, jede Freigabe gilt nur für ihren Stand", async () => {
    const start = [schranke(), schranke()];
    const weiter = [schranke(), schranke()];
    let n = 0;
    const g = await geraet(undefined, undefined, {}, { persistDurably: async (s) => {
      if (s.mails.some((m) => m.sendAbgesetzt)) return true;
      const i = n++;
      start[i]!.auf();
      await weiter[i]!.offen;
      return true;
    } });
    const { h, kv } = g;
    const liegt = () => (kv.dump().queue as QueuedOp[]).filter((o) => o.kind === "mail.send");
    h.mock.clearPost();
    const erster = h.change(fall("mail.send").tun);
    await start[0]!.offen;
    expect(h.sync.queue.busy).toBe(false);
    await erster;
    const a = liegt()[0]!;
    expect(a.started).toBe(true);
    await h.change(fall("mail.send").tun);
    await h.pull();
    expect(post(h)).toBe(2);
    expect(n).toBe(1);
    const b = liegt()[1]!;
    expect(b.started).toBe(true);
    weiter[0]!.auf();
    await start[1]!.offen;
    expect(liegt().map((o) => o.id)).toEqual([b.id]);
    expect(kv.dump().queueErledigt).toContain(a.id);
    expect(kv.dump().queueErledigt).not.toContain(b.id);
    const abmelden = h.sync.logout();
    await Promise.resolve();
    expect(liegt()).toHaveLength(1);
    weiter[1]!.auf();
    await abmelden;
    expect(liegt()).toEqual([]);
    expect(kv.dump().queueErledigt).toContain(b.id);
  });
  it("auch am zwanzigsten Ergebnis geht es weiter, Rückgängig bleibt wirksam", async () => {
    const weiter = schranke();
    let sicherungen = 0;
    const { h, kv } = await geraet(undefined, undefined, {}, { sendDelayMs: 10_000, persistDurably: async (s) => {
      if (s.graph?.aufrufe) return true;
      sicherungen++;
      await weiter.offen;
      return true;
    } });
    h.mock.clearRequests();
    await h.change((d) => {
      const channelId = d.channels.find((c) => c.projectId && c.graph?.id && c.kind !== "chat")!.id;
      for (let i = 0; i < 21; i++) d.chat.push({ id: `msg-langsam-${i}`, channelId, authorId: d.me, text: `Punkt ${i}`, at: new Date().toISOString(), reactions: [] });
    });
    const gesendetJetzt = () => gesendet(h, /^\/teams\/.+\/messages$/);
    expect(gesendetJetzt()).toBe(21);
    expect(sicherungen).toBe(1);
    await h.change(fall("mail.send").tun);
    expect(h.sync.queue.ops.some((o) => o.kind === "mail.send")).toBe(true);
    h.store.undo();
    await h.sync.flush();
    const liegt = () => kv.dump().queue as QueuedOp[];
    expect(liegt().filter((o) => o.kind === "message.post")).toHaveLength(21);
    expect(liegt().some((o) => o.kind === "mail.send")).toBe(false);
    weiter.auf();
    await h.sync.queue.idle();
    expect(sicherungen).toBe(2);
    expect(liegt()).toEqual([]);
    expect(gesendetJetzt()).toBe(21);
  });

  it("Beenden während der Sicherung lässt die Warteschlange des nächsten Starts in Ruhe", async () => {
    const weiter = schranke();
    const { h, kv } = await geraet(undefined, undefined, {}, { persistDurably: async (s) => {
      if (!s.mails.some((m) => m.sendAbgesetzt)) await weiter.offen;
      return true;
    } });
    await h.change(fall("mail.send").tun);
    h.sync.stop();
    await kv.set("queue", [{ id: "neu" }]);
    weiter.auf();
    await h.sync.queue.idle();
    expect(kv.dump().queue).toEqual([{ id: "neu" }]);
  });

  it("fehlende Bestätigung verhindert das Leeren beim Abmelden", async () => {
    let ok = false;
    const { h, kv } = await geraet(undefined, undefined, {}, { persistDurably: async (s) => ok || s.mails.some((m) => !!m.sendAbgesetzt) });
    await h.change(fall("mail.send").tun);
    await expect(h.sync.logout()).rejects.toThrow();
    expect(kv.dump().queue).toMatchObject([{ kind: "mail.send", started: true }]);
    ok = true;
    await h.sync.logout();
    expect(kv.dump().queue).toEqual([]);
  });

  it("Neustart vor und nach jeder Speicherbestätigung versendet keine zweite Mail", async () => {
    const staende: { state: State; kv: Record<string, unknown> }[] = [];
    let platte: State;
    const g = await geraet(undefined, undefined, {}, { persistDurably: async (s) => {
      if (platte) staende.push({ state: platte, kv: g.kv.dump() });
      platte = structuredClone(s);
      return true;
    } });
    const { h, kv } = g;
    const set = kv.set.bind(kv);
    kv.set = async (k, v) => {
      if (k === "queueErledigt") staende.push({ state: platte, kv: kv.dump() });
      await set(k, v);
      if (k === "queueErledigt") staende.push({ state: platte, kv: kv.dump() });
    };
    h.mock.clearPost();
    await h.change(fall("mail.send").tun);
    await h.sync.queue.idle();
    staende.push({ state: platte!, kv: kv.dump() });
    expect(staende).toHaveLength(4);
    expect(staende.map((s) => (s.kv.queue as QueuedOp[]).length)).toEqual([1, 1, 1, 0]);
    for (const stand of staende) {
      const neu = await geraet(h.mock, stand.state, stand.kv, { persistDurably: async () => true });
      await abarbeiten(neu.h);
      await neu.h.pull();
      expect(post(neu.h)).toBe(1);
      expect(neu.h.sync.queue.ops.filter((o) => o.kind === "mail.send")).toEqual([]);
      neu.h.sync.stop();
    }
  });
});
