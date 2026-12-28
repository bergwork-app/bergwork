// Kein zweites Senden nach unklarem Ausgang (Rückmeldung 27.11.2026: solche Fehler dürfen nicht noch einmal vorkommen). Die Prüfung sitzt im Abgleich (`mail.send`,
// graph/exec.ts) und greift bei jedem Senden derselben Mail-ID: automatische Wiederholung, „Erneut senden“ (Weg 5),
// „Bearbeiten“ → großes Fenster → „Senden“ (Weg 6), Postausgang nach einem Neustart. Wie lange echtes Exchange braucht,
// bis die gesendete Kopie auffindbar ist, ist ungemessen – der Mock zeigt sie hier erst nach 60 s (Fake-Uhr). Findet die
// Suche bis etwa 2 min nichts, sendet der Abgleich nie von selbst: „Nicht sicher, ob gesendet“, erst „Trotzdem senden“
// (Rückfrage in der Oberfläche) sendet – mit derselben Message-ID, sonst gar nicht. Taktung echt (Fake-Uhr, kein
// Vorziehen der Einträge): die übrigen Aufträge laufen während der Prüfung weiter.

import { afterAll, describe, expect, it } from "vitest";
import type { DraftInput } from "../domain/mail-actions";
import type { MailMessage, State } from "../domain/types";
import { sendAnyway, sendMail } from "../domain/mail-actions";
import { antwortEntwurf, eigeneAdressen } from "../features/mail/verlauf/logic";
import { recentLog } from "../platform/applog";
import { memoryKv } from "./auth";
import { dumpRequests, harness } from "./testing";
import type { KeyValueStore } from "./types";

afterAll(() => dumpRequests());

const KUNDE = "jana.hoffmann@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;

const arrived = (h: H, subject: string) => [...(h.mock.mailbox(KUNDE)?.messages.values() ?? [])].filter((m) => m.subject === subject && !m.isDraft);
const sendCalls = (h: H) => h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path));
const mail = (h: H, id: string) => h.store.getState().mails.find((m) => m.id === id)!;
const lastCheckLine = () => recentLog().filter((l) => /Senden #\S+: Prüfung /.test(l)).at(-1) ?? "";

async function setup(opts: { verzoegerungMs?: number; kv?: KeyValueStore; wrapFetch?: (f: typeof fetch) => typeof fetch; persistDurably?: (s: State) => Promise<boolean>; tokenFehler?: () => Error | null } = {}) {
  const uhr = { t: Date.now() };
  const h = await harness({ now: () => uhr.t, kv: opts.kv, wrapFetch: opts.wrapFetch, persistDurably: opts.persistDurably, tokenFehler: opts.tokenFehler });
  h.mock.gesendetVerzoegern(opts.verzoegerungMs ?? 60_000, () => uhr.t);
  const address = h.sync.status().account!.email;
  const msg = h.mock.receive(address, { subject: `Halle Termin ${Math.random().toString(36).slice(2, 7)}`, from: KUNDE });
  await h.pull();
  const s = h.store.getState();
  const original = s.mails.find((m) => m.graph?.id === msg.id)!;
  const boxes = s.mailboxes.filter((b) => b.ownerId === s.me).map((b) => b.id);
  const reply: DraftInput = { ...antwortEntwurf(s, original, "reply", boxes, eigeneAdressen(s, boxes)), html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" };
  return { h, uhr, reply };
}

/** Speicher mit Zusage „steht auf der Platte“ (Desktop: Rust-Journal mit fsync): löst nach dem Schreiben auf */
const platte = async () => true;

/**
 * Platten-Modell: nur was `persistDurably` bestätigt hat, übersteht ein hartes Ende (`stand()`); das Schreiben dauert
 * (fsync), `log` hält die Reihenfolge fest. `ok()` = gelingt dieses Schreiben?
 */
function plattenModell(ok: () => boolean = () => true) {
  const log: string[] = [];
  let stand: State | null = null;
  return {
    log,
    stand: () => stand,
    persistDurably: async (s: State) => {
      await new Promise((r) => setTimeout(r, 20));
      if (!ok()) {
        log.push("platte gescheitert");
        return false;
      }
      stand = structuredClone(s);
      log.push("platte");
      return true;
    },
  };
}

/** Webview-Speicher (localStorage der Warteschlange) verliert ab dem Einreihen von `mail.send` alle Schreibvorgänge */
function verliertNachEinreihen(): { kv: KeyValueStore; alt: KeyValueStore } {
  const neu = memoryKv();
  const alt = memoryKv();
  let eingefroren = false;
  return {
    alt,
    kv: {
      get: (k) => neu.get(k),
      async set(k, v) {
        await neu.set(k, v);
        if (eingefroren) return;
        await alt.set(k, v);
        if (k === "queue" && Array.isArray(v) && v.some((o: { kind?: string }) => o.kind === "mail.send")) eingefroren = true;
      },
    },
  };
}

const istSendeAufruf = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return (init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST" && /\/send$/.test(new URL(url, "http://x").pathname);
};

/** Abgleich in echter Taktung laufen lassen: Fake-Uhr in 5-s-Schritten vor, fällig ist, was seine Zeit erreicht hat */
async function laufe(h: H, uhr: { t: number }, sekunden: number) {
  for (let s = 0; s <= sekunden; s += 5) {
    await h.sync.flush();
    if (!h.sync.queue.size) return;
    uhr.t += 5_000;
  }
}

/** Senden derselben ID wie „Erneut senden“ (Thread.tsx `resend`) bzw. der Composer im großen Fenster (Composer.tsx `sendNow`) */
const sameId = (f: MailMessage): DraftInput => ({ id: f.id, mailboxId: f.mailboxId, to: f.to, cc: f.cc, bcc: f.bcc ?? [], subject: f.subject, body: f.body, html: f.html, quoted: f.quoted, attachments: f.attachments, conversationId: f.conversationId, inReplyTo: f.inReplyTo });

describe("Senden nach unklarem Ausgang: genau eine Zustellung", () => {
  it("Antwort verloren (504 nach Ausführung), Kopie erst nach 60 s auffindbar, ohne Klick: keine zweite Zustellung, „Wird geprüft …“, Protokoll mit Fund, Suchen und Dauer", async () => {
    const { h, uhr, reply } = await setup();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(arrived(h, reply.subject)).toHaveLength(1);
    // vor dem Fund: Prüfung läuft („Wird geprüft …“), nichts erneut gesendet
    uhr.t += 5_000;
    await h.sync.flush();
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, id).sendUnklar?.versuche).toBeGreaterThanOrEqual(1);
    expect(h.sync.queue.ops[0]?.error).toBe("Wird geprüft …");
    await laufe(h, uhr, 180);
    expect(h.sync.queue.size).toBe(0);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(sendCalls(h)).toHaveLength(1);
    const m = mail(h, id);
    expect(m.sendUnklar).toBeUndefined();
    expect(m.sendError).toBeUndefined();
    const line = lastCheckLine();
    expect(line).toMatch(/Prüfung nach unklarem Ausgang – gefunden in Gesendete Elemente, \d+ Suche\(n\), \d+ s – nicht erneut gesendet/);
    expect(Number(/, (\d+) s –/.exec(line)![1])).toBeGreaterThanOrEqual(60);
    // ohne Inhalte: weder Betreff noch Adresse im Protokoll
    expect(line).not.toContain(reply.subject);
    expect(line).not.toContain(KUNDE);
  });

  it("Weg 6: „Bearbeiten“ → großes Fenster → „Senden“ mit derselben ID nach verlorener Antwort (Kopie nach 60 s): genau eine Zustellung", async () => {
    const { h, uhr, reply } = await setup();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    uhr.t += 10_000;
    // Senden aus dem großen Fenster (Composer `sendNow`: dieselbe ID über sendMail)
    await h.change((x: State) => void sendMail(x, sameId(mail(h, id))));
    await laufe(h, uhr, 180);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(sendCalls(h)).toHaveLength(1);
    expect(mail(h, id).sendUnklar).toBeUndefined();
  });

  it("Kopie erst nach 150 s: nach 2 min „Nicht sicher, ob gesendet“, nichts von selbst gesendet – „Trotzdem senden“ bei 160 s findet sie: genau eine Zustellung", async () => {
    const { h, uhr, reply } = await setup({ verzoegerungMs: 150_000 });
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    const t0 = uhr.t;
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 140);
    const f = mail(h, id);
    expect(f.isDraft).toBe(true);
    expect(f.sendError?.unsicher).toBe(true);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(lastCheckLine()).toMatch(/nicht gefunden \(Gesendete Elemente, Postausgang\), \d+ Suche\(n\), \d+ s – nicht erneut gesendet, „Nicht sicher, ob gesendet“/);
    // ohne Klick geht auch später nichts raus
    uhr.t = t0 + 155_000;
    await h.sync.flush();
    expect(sendCalls(h)).toHaveLength(1);
    // „Trotzdem senden“ (Rückfrage bestätigt) 160 s nach dem ersten Senden: die Kopie ist inzwischen auffindbar
    uhr.t = t0 + 160_000;
    await h.change((x: State) => void sendAnyway(x, sameId(f)));
    await laufe(h, uhr, 30);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(sendCalls(h)).toHaveLength(1);
    expect(mail(h, id).isDraft).toBe(false);
    expect(mail(h, id).sendError).toBeUndefined();
  });

  it("Weg 5 im Zustand „Nicht sicher“: „Erneut senden“ bzw. Senden aus dem großen Fenster ohne „Trotzdem senden“ sendet nicht", async () => {
    const { h, uhr, reply } = await setup({ verzoegerungMs: 600_000 });
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 140);
    expect(mail(h, id).sendError?.unsicher).toBe(true);
    await h.change((x: State) => void sendMail(x, sameId(mail(h, id))));
    await laufe(h, uhr, 30);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, id).sendError?.unsicher).toBe(true);
  });

  it("Neustart mit Mail im Postausgang (Senden lief, Antwort kam nicht mehr an, App neu gestartet): genau eine Zustellung", async () => {
    const kv = memoryKv();
    let sent = false;
    // Gerät 1: der Sendeaufruf geht raus (Exchange sendet), die Antwort kommt nie an – die App wird beendet
    const one = await setup({
      kv,
      wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST" && /\/send$/.test(new URL(url, "http://x").pathname)) {
          void f(input, init).then(() => (sent = true));
          return new Promise<Response>(() => undefined);
        }
        return f(input, init);
      }) as typeof fetch,
    });
    let id = "";
    await one.h.store.mutate("Test", (x: State) => void (id = sendMail(x, one.reply)));
    void one.h.sync.flush();
    for (let i = 0; i < 200 && !sent; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(sent).toBe(true);
    expect(arrived(one.h, one.reply.subject)).toHaveLength(1);
    // der Merker „Sendeaufruf abgesetzt“ stand vor dem Aufruf fest (Entwurf und Auftrag)
    expect(one.h.store.getState().mails.find((m) => m.id === id)!.sendAbgesetzt).toBeTruthy();
    // Gerät neu gestartet: derselbe Speicher (Warteschlange), derselbe Stand, dasselbe Postfach
    const h = await harness({ mock: one.h.mock, kv, initial: one.h.store.getState(), now: () => one.uhr.t });
    // der Start arbeitet den Postausgang gleich ab: noch keine zweite Zustellung, der Auftrag prüft („Wird geprüft …“)
    expect(arrived(h, one.reply.subject)).toHaveLength(1);
    expect(h.sync.queue.ops.find((o) => o.kind === "mail.send")).toMatchObject({ unknown: true, neustart: true });
    await laufe(h, one.uhr, 180);
    expect(arrived(h, one.reply.subject)).toHaveLength(1);
    expect(h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path))).toHaveLength(1);
    expect(h.store.getState().mails.find((m) => m.id === id)!.sendUnklar).toBeUndefined();
  });

  it("503 beim Senden ohne Ausführung (keine Kopie): kein Wiederholen im HTTP-Client, Suche bis 2 min, dann „Nicht sicher, ob gesendet“ – ohne Klick keine Zustellung", async () => {
    const { h, uhr, reply } = await setup({ persistDurably: platte });
    h.mock.inject({ method: "POST", path: /\/send$/, status: 503 });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(sendCalls(h)).toHaveLength(1);
    expect(mail(h, id).sendUnklar).toBeTruthy();
    expect(mail(h, id).sendAbgesetzt).toBeTruthy();
    await laufe(h, uhr, 180);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(0);
    expect(mail(h, id).sendError?.unsicher).toBe(true);
  });

  it("504 ohne Ausführung (keine Kopie): sucht bis 2 min, sendet nicht von selbst („Nicht sicher, ob gesendet“) – erst „Trotzdem senden“ sendet, mit derselben Message-ID: genau eine Zustellung", async () => {
    const { h, uhr, reply } = await setup();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504 });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 300);
    expect(arrived(h, reply.subject)).toHaveLength(0);
    expect(sendCalls(h)).toHaveLength(1);
    const f = mail(h, id);
    expect(f.sendError?.unsicher).toBe(true);
    const ersteId = f.sendUnklar?.messageId;
    expect(ersteId).toBeTruthy();
    await h.change((x: State) => void sendAnyway(x, sameId(f)));
    await laufe(h, uhr, 30);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(arrived(h, reply.subject)[0]!.internetMessageId).toBe(ersteId);
    expect(mail(h, id).sendError).toBeUndefined();
    expect(lastCheckLine()).toMatch(/Prüfung vor „Trotzdem senden“ – nicht gefunden .* – gesendet auf „Trotzdem senden“ mit derselben Message-ID/);
  });

  it("„Trotzdem senden“, Exchange übernimmt die Message-ID am neuen Entwurf nicht: nach dem Klick genau eine Zustellung mit der ID von Exchange, Protokoll, kein Zustand ohne Ausweg", async () => {
    // erste Mail gesendet, ihre Kopie aber (noch) nicht auffindbar → „Nicht sicher“; der Nutzer sendet bewusst trotzdem
    const { h, uhr, reply } = await setup({ verzoegerungMs: 3_600_000 });
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 140);
    expect(mail(h, id).sendError?.unsicher).toBe(true);
    const vorher = arrived(h, reply.subject).length;
    h.mock.messageIdNichtAenderbar();
    h.mock.clearRequests();
    await h.change((x: State) => void sendAnyway(x, sameId(mail(h, id))));
    await laufe(h, uhr, 30);
    // nach dem Klick genau ein Sendeaufruf und genau eine Zustellung
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(vorher + 1);
    const m = mail(h, id);
    expect(m.isDraft).toBe(false);
    expect(m.sendError).toBeUndefined();
    expect(m.sendUnklar).toBeUndefined();
    expect(recentLog().some((l) => /\[mail\].*Senden #\S+: Message-ID nicht übernommen, gesendet nach Bestätigung/.test(l))).toBe(true);
  });

  it("App beendet während des Anhang-Uploads (Sendeaufruf nie abgesetzt), Speicher bringt den Merker vor dem Aufruf auf die Platte: nach dem Neustart normal gesendet, ohne Rückfrage – genau eine Zustellung", async () => {
    const kv = memoryKv();
    let hochladen = false;
    // Gerät 1: Entwurf angelegt, der Anhang lädt hoch – die App wird beendet, bevor `POST …/send` abgesetzt wird
    const one = await setup({
      kv,
      persistDurably: platte,
      wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST" && /\/attachments$/.test(new URL(url, "http://x").pathname)) {
          hochladen = true;
          return new Promise<Response>(() => undefined);
        }
        return f(input, init);
      }) as typeof fetch,
    });
    let id = "";
    const mitAnhang: DraftInput = { ...one.reply, attachments: [{ id: "att-plan", name: "Lageplan.pdf", mime: "application/pdf", size: 4, content: { type: "text", text: "PLAN" } }] };
    await one.h.store.mutate("Test", (x: State) => void (id = sendMail(x, mitAnhang)));
    void one.h.sync.flush();
    for (let i = 0; i < 200 && !hochladen; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(hochladen).toBe(true);
    expect(sendCalls(one.h)).toHaveLength(0);
    expect(one.h.store.getState().mails.find((m) => m.id === id)!.sendAbgesetzt).toBeUndefined();
    // Neustart: derselbe Speicher, derselbe Stand; der Merker fehlt und dieser Speicher hätte ihn vor dem Aufruf auf
    // die Platte gebracht – also nie gesendet
    const h = await harness({ mock: one.h.mock, kv, initial: one.h.store.getState(), now: () => one.uhr.t, persistDurably: platte });
    await laufe(h, one.uhr, 30);
    expect(h.sync.queue.size).toBe(0);
    expect(arrived(h, one.reply.subject)).toHaveLength(1);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.isDraft).toBeFalsy();
    expect(m.sendError).toBeUndefined();
    expect(m.sendUnklar).toBeUndefined();
    expect(m.sendAbgesetzt).toBeUndefined();
  });

  it("„Wird geprüft …“ hält die Warteschlange nicht auf: Termin und Mail B gehen sofort raus, Mail A wird später als gesendet erkannt", async () => {
    const { h, uhr, reply } = await setup();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let a = "";
    await h.change((x: State) => void (a = sendMail(x, reply)));
    expect(mail(h, a).sendUnklar).toBeTruthy();
    const titel = `Absteckung ${reply.subject}`;
    const betreffB = `B ${reply.subject}`;
    await h.change((x: State) => {
      x.events.push({ id: "ev-pruef", ownerId: x.me, title: titel, start: new Date(uhr.t + 86_400_000).toISOString(), end: new Date(uhr.t + 90_000_000).toISOString(), attendeeIds: [] });
      sendMail(x, { ...reply, inReplyTo: undefined, conversationId: undefined, subject: betreffB });
    });
    // ohne Vorziehen, ohne Uhr vor: B und der Termin sind durch, A prüft noch
    expect(arrived(h, betreffB)).toHaveLength(1);
    expect([...h.mock.mailbox(h.sync.status().account!.email)!.events.values()].some((e) => e.subject === titel)).toBe(true);
    expect(h.sync.queue.ops.map((o) => o.kind)).toEqual(["mail.send"]);
    expect(mail(h, a).sendUnklar).toBeTruthy();
    await laufe(h, uhr, 120);
    expect(h.sync.queue.size).toBe(0);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, a).sendUnklar).toBeUndefined();
  });

  it("eindeutige Ablehnung (409, nicht ausgeführt): „Nicht gesendet“ ohne Prüffenster, „Erneut senden“ sendet gleich – genau eine Zustellung", async () => {
    const { h, uhr, reply } = await setup();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 409 });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 0);
    const f = mail(h, id);
    expect(f.sendError).toBeTruthy();
    expect(f.sendError?.unklar).toBeUndefined();
    // eindeutige Antwort: Merker aufgelöst
    expect(f.sendAbgesetzt).toBeUndefined();
    expect(arrived(h, reply.subject)).toHaveLength(0);
    await h.change((x: State) => void sendMail(x, sameId(f)));
    await laufe(h, uhr, 0);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, id).sendError).toBeUndefined();
  });
});

// Haltbarkeit des Merkers „Sendeaufruf abgesetzt“ (Rückmeldung 27.11.2026, Nachzug zu 0.1.50): Der Merker muss auf der
// Platte stehen, bevor `POST …/send` abgeht. Die Warteschlange liegt im Webview-Speicher (localStorage, ohne fsync) –
// dauerhaft ist nur der Zustand (Desktop/Android: Rust-Journal `append` mit `sync_data`, store `persistDurably`).
// Modell hier: nur was `persistDurably` bestätigt hat, übersteht ein hartes Ende.
describe("Merker „Sendeaufruf abgesetzt“ steht vor POST …/send auf der Platte", () => {
  it("Reihenfolge: erst Merker auf der Platte (Schreiben abgewartet), dann der Sendeaufruf", async () => {
    const disk = plattenModell();
    let id = "";
    let merkerBeimAufruf: string | undefined;
    const { h, uhr, reply } = await setup({
      persistDurably: disk.persistDurably,
      wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (istSendeAufruf(input, init)) {
          disk.log.push("send");
          merkerBeimAufruf = disk.stand()?.mails.find((m) => m.id === id)?.sendAbgesetzt;
        }
        return f(input, init);
      }) as typeof fetch,
    });
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 0);
    expect(disk.log.slice(0, 2)).toEqual(["platte", "send"]);
    expect(merkerBeimAufruf).toBeTruthy();
    // Wartezeit bis „auf der Platte“ im Protokoll, ohne Inhalte (Wache 27.11.2026)
    const zeile = recentLog().filter((l) => /Senden #\S+: .*Merker auf der Platte nach \d+ ms/.test(l)).at(-1) ?? "";
    expect(Number(/nach (\d+) ms/.exec(zeile)?.[1])).toBeGreaterThanOrEqual(15);
    expect(zeile).not.toContain(reply.subject);
    expect(arrived(h, reply.subject)).toHaveLength(1);
  });

  it("hartes Ende direkt nach dem Sendeaufruf, Webview-Speicher hat „läuft“ und Merker der Warteschlange verloren: der Merker auf der Platte reicht – keine zweite Zustellung", async () => {
    const disk = plattenModell();
    const speicher = verliertNachEinreihen();
    let sent = false;
    let id = "";
    // Gerät 1: `POST …/send` geht raus (Exchange sendet), die Antwort kommt nie an – die App endet hart
    const one = await setup({
      kv: speicher.kv,
      persistDurably: disk.persistDurably,
      wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (istSendeAufruf(input, init)) {
          void f(input, init).then(() => (sent = true));
          return new Promise<Response>(() => undefined);
        }
        return f(input, init);
      }) as typeof fetch,
    });
    await one.h.store.mutate("Test", (x: State) => void (id = sendMail(x, one.reply)));
    void one.h.sync.flush();
    for (let i = 0; i < 200 && !sent; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(sent).toBe(true);
    // was das harte Ende übersteht: Zustand von der Platte (mit Merker), Warteschlange von vor dem Start des Auftrags
    const gespeichert = (await speicher.alt.get<{ kind: string; started?: boolean; data?: Record<string, unknown> }[]>("queue"))!.find((o) => o.kind === "mail.send")!;
    expect(gespeichert.started).toBeFalsy();
    expect(gespeichert.data?.sendeAufruf).toBeUndefined();
    expect(disk.stand()!.mails.find((m) => m.id === id)!.sendAbgesetzt).toBeTruthy();
    const h = await harness({ mock: one.h.mock, kv: speicher.alt, initial: disk.stand()!, now: () => one.uhr.t, persistDurably: plattenModell().persistDurably });
    expect(arrived(h, one.reply.subject)).toHaveLength(1);
    await laufe(h, one.uhr, 180);
    expect(arrived(h, one.reply.subject)).toHaveLength(1);
    expect(sendCalls(h)).toHaveLength(1);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.isDraft).toBeFalsy();
    expect(m.sendAbgesetzt).toBeUndefined();
    expect(lastCheckLine()).toMatch(/gefunden in .* – nicht erneut gesendet/);
  });

  it("Schreiben auf die Platte scheitert: kein Sendeaufruf, „Wartet aufs Speichern“, Merker zurück; danach genau eine Zustellung", async () => {
    let gelingt = false;
    const disk = plattenModell(() => gelingt);
    const { h, uhr, reply } = await setup({ persistDurably: disk.persistDurably });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    await laufe(h, uhr, 0);
    expect(sendCalls(h)).toHaveLength(0);
    expect(disk.log).toContain("platte gescheitert");
    const op = h.sync.queue.ops.find((o) => o.kind === "mail.send")!;
    expect(op.error).toBe("Wartet aufs Speichern");
    expect(op.data?.sendeAufruf).toBeUndefined();
    expect(op.unknown).toBeFalsy();
    expect(mail(h, id).sendAbgesetzt).toBeUndefined();
    gelingt = true;
    await laufe(h, uhr, 60);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, id).sendError).toBeUndefined();
  });

  it("Speicher ohne Zusage „auf der Platte“ (Web): App beendet beim Anhang-Upload – nach dem Neustart nie still gesendet, sondern Prüfung und „Nicht sicher, ob gesendet“", async () => {
    const kv = memoryKv();
    let hochladen = false;
    const one = await setup({
      kv,
      wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST" && /\/attachments$/.test(new URL(url, "http://x").pathname)) {
          hochladen = true;
          return new Promise<Response>(() => undefined);
        }
        return f(input, init);
      }) as typeof fetch,
    });
    let id = "";
    const mitAnhang: DraftInput = { ...one.reply, attachments: [{ id: "att-plan", name: "Lageplan.pdf", mime: "application/pdf", size: 4, content: { type: "text", text: "PLAN" } }] };
    await one.h.store.mutate("Test", (x: State) => void (id = sendMail(x, mitAnhang)));
    void one.h.sync.flush();
    for (let i = 0; i < 200 && !hochladen; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect(hochladen).toBe(true);
    const h = await harness({ mock: one.h.mock, kv, initial: one.h.store.getState(), now: () => one.uhr.t });
    expect(h.sync.queue.ops.find((o) => o.kind === "mail.send")).toMatchObject({ neustart: true });
    await laufe(h, one.uhr, 180);
    expect(sendCalls(h)).toHaveLength(0);
    expect(arrived(h, one.reply.subject)).toHaveLength(0);
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.isDraft).toBe(true);
    expect(m.sendError?.unsicher).toBe(true);
    expect(lastCheckLine()).toMatch(/nicht gefunden .* – nicht erneut gesendet, „Nicht sicher, ob gesendet“/);
  });
});

// Wache 27.11.2026: „unklar“ nur, wenn `POST …/send` wirklich abging und keine klare Antwort kam. Jede eindeutige Antwort
// (auch ein Fehler) löst den Merker „Sendeaufruf abgesetzt“ passend auf – sonst gälte der nächste Versuch fälschlich als
// unklar (Prüfung, „Nicht sicher, ob gesendet“ statt normal senden).
describe("Merker nach eindeutiger Antwort aufgelöst: „unklar“ nur ohne Antwort", () => {
  const pruefZeilen = () => recentLog().filter((l) => /Senden #\S+: Prüfung /.test(l)).length;

  it("429 auch nach den Wiederholungen des Transports (nicht ausgeführt): kein „Wird geprüft …“, Merker zurück, später normal gesendet – genau eine Zustellung", async () => {
    const { h, uhr, reply } = await setup({ persistDurably: platte });
    const vorher = pruefZeilen();
    h.mock.inject({ method: "POST", path: /\/send$/, status: 429, times: 5, retryAfter: 0 });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(sendCalls(h)).toHaveLength(5);
    expect(arrived(h, reply.subject)).toHaveLength(0);
    const op = h.sync.queue.ops.find((o) => o.kind === "mail.send")!;
    expect(op.unknown).toBeFalsy();
    expect(op.data?.sendeAufruf).toBeUndefined();
    const m = mail(h, id);
    expect(m.sendUnklar).toBeUndefined();
    expect(m.sendAbgesetzt).toBeUndefined();
    expect(m.sendError).toBeUndefined();
    expect(recentLog().some((l) => /Senden #\S+: nicht ausgeführt \(retry\) – Merker zurück/.test(l))).toBe(true);
    await laufe(h, uhr, 60);
    expect(sendCalls(h)).toHaveLength(6);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, id).isDraft).toBeFalsy();
    expect(pruefZeilen()).toBe(vorher);
  });

  it("Token-Abruf scheitert direkt vor dem Sendeaufruf (Status 0, nie abgesetzt): nicht unklar, Merker zurück, danach normal gesendet – genau eine Zustellung", async () => {
    // einmal stören: der Merker steht auf der Platte, dann scheitert der Token für `POST …/send` (Anmeldedienst gestört)
    let stoeren = 1;
    let kaputt = false;
    const { h, uhr, reply } = await setup({
      persistDurably: async () => {
        if (stoeren > 0) (stoeren -= 1), (kaputt = true);
        return true;
      },
      tokenFehler: () => (kaputt ? ((kaputt = false), new Error("temporarily_unavailable")) : null),
    });
    const vorher = pruefZeilen();
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(sendCalls(h)).toHaveLength(0);
    const op = h.sync.queue.ops.find((o) => o.kind === "mail.send")!;
    expect(op.paused).toBe("offline");
    expect(op.unknown).toBeFalsy();
    expect(mail(h, id).sendUnklar).toBeUndefined();
    expect(mail(h, id).sendAbgesetzt).toBeUndefined();
    await laufe(h, uhr, 120);
    expect(sendCalls(h)).toHaveLength(1);
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(pruefZeilen()).toBe(vorher);
  });

  it("504 nach Ausführung (Antwort verloren) bleibt unklar: Merker steht, „Wird geprüft …“ – Gegenstück", async () => {
    const { h, reply } = await setup({ persistDurably: platte });
    h.mock.inject({ method: "POST", path: /\/send$/, status: 504, after: true });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(arrived(h, reply.subject)).toHaveLength(1);
    expect(mail(h, id).sendUnklar).toBeTruthy();
    expect(mail(h, id).sendAbgesetzt).toBeTruthy();
    expect(h.sync.queue.ops.find((o) => o.kind === "mail.send")).toMatchObject({ unknown: true, error: expect.stringContaining("504") });
  });
});

// Rückmeldung 27.11.2026: Auf dem Sendeweg ist jede Antwort unklar außer einer eindeutigen Ablehnung (4xx außer 408/429)
// bzw. einem 429 mit Retry-After – auch 502/503 können von der Schicht davor kommen, nachdem Exchange gesendet hat.
describe("502/503 auf POST …/send nach dem Senden: Merker bleibt, Suche, ohne Klick keine zweite Zustellung", () => {
  for (const status of [503, 502]) {
    it(`${status} nach Ausführung: der HTTP-Client wiederholt nicht, „Wird geprüft …“, Kopie nach 60 s gefunden – genau eine Zustellung`, async () => {
      const { h, uhr, reply } = await setup({ persistDurably: platte });
      h.mock.inject({ method: "POST", path: /\/send$/, status, after: true });
      let id = "";
      await h.change((x: State) => void (id = sendMail(x, reply)));
      // Exchange hat gesendet, die Antwort war ein Fehler: ein Aufruf, eine Zustellung, Merker steht, Prüfung läuft
      expect(sendCalls(h)).toHaveLength(1);
      expect(arrived(h, reply.subject)).toHaveLength(1);
      expect(mail(h, id).sendAbgesetzt).toBeTruthy();
      expect(mail(h, id).sendUnklar).toBeTruthy();
      expect(h.sync.queue.ops.find((o) => o.kind === "mail.send")).toMatchObject({ unknown: true, error: expect.stringContaining(String(status)) });
      await laufe(h, uhr, 180);
      expect(sendCalls(h)).toHaveLength(1);
      expect(arrived(h, reply.subject)).toHaveLength(1);
      expect(mail(h, id).isDraft).toBeFalsy();
      expect(lastCheckLine()).toMatch(/nach unklarem Ausgang – gefunden in .* – nicht erneut gesendet/);
    });
  }

  it("429 ohne Retry-After (nicht sicher von Graph): unklar wie 503 – ein Aufruf, Merker steht, „Wird geprüft …“", async () => {
    const { h, reply } = await setup({ persistDurably: platte });
    h.mock.inject({ method: "POST", path: /\/send$/, status: 429 });
    let id = "";
    await h.change((x: State) => void (id = sendMail(x, reply)));
    expect(sendCalls(h)).toHaveLength(1);
    expect(mail(h, id).sendAbgesetzt).toBeTruthy();
    expect(mail(h, id).sendUnklar).toBeTruthy();
  });
});
