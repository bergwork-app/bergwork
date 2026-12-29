// #419 Alltagsreihe (Rückmeldung 26.12.2026): Termine wie im Büro ändern, einmal und zweimal kurz hintereinander, mit und
// ohne Gäste. Der Nachbau schreibt dazwischen um wie Exchange: Leerraum und Zeilenenden im Text, Ort samt Raum in einem
// Feld, `changeKey` ändert sich von selbst, Zusagen kommen herein. Erwartet: kein Konflikt, keine Rückfrage, jede
// Änderung genau einmal draußen.
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarEvent, State } from "../domain/types";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { detachOccurrence } from "../domain/calendar-series";
import { expandEvent } from "../domain/recurrence";
import { dumpableKv } from "./bestand-fixture";
import { harness, type Harness } from "./testing";

afterEach(() => vergissAussenFreigaben());

type G = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const E = "ev-alltag";
const GAST = "gast.alltag@extern.example";
const zeit = (stunde: number, tag = 2) => {
  const d = new Date(Date.now() + tag * 86_400_000);
  d.setUTCHours(stunde, 0, 0, 0);
  return d.toISOString();
};
const plus = (iso: string, h = 1) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const termin = (h: Harness, id = E) => h.store.getState().events.find((e) => e.id === id)!;
const kasten = (h: Harness) => h.mock.mailbox(h.sync.status().account!.email).events as unknown as Map<string, G>;

/** Exchange schreibt um: am Termin und an seinen Ausnahmen */
function wieExchange(h: Harness, runde: number) {
  const id = termin(h).graph!.id;
  for (const g of kasten(h).values()) {
    if (g.id !== id && g.seriesMasterId !== id) continue;
    if (typeof g.subject === "string") g.subject = g.subject.trim();
    if (g.body?.content) g.body = { ...g.body, content: `${String(g.body.content).trim().replace(/\n{2,}/g, "\n\n").replace(/\n/g, "\r\n")}\r\n` };
    const orte = (g.locations ?? []) as { displayName: string }[];
    if (orte.length > 1) g.location = { displayName: orte.map((o) => o.displayName).join("; ") };
    for (const a of (g.attendees ?? []) as G[]) a.status = { response: "accepted", time: new Date().toISOString() };
    g.changeKey = `${g.changeKey ?? "ck"}-ex${runde}`;
  }
}

async function start(gaeste: boolean, mehr: Partial<CalendarEvent> = {}) {
  const asked: { an: { email: string; art: string }[] }[] = [];
  const h = await harness({ kv: dumpableKv({}), aussen: "send", asked });
  await h.change((d) => {
    aussenFreigeben(E);
    d.events.push({ id: E, ownerId: d.me, title: "Baubesprechung", start: zeit(8), end: zeit(9), attendeeIds: [], location: "Büro", room: "Raum 1", ...(gaeste ? { external: [{ name: "Gast Alltag", email: GAST }] } : {}), ...mehr } as CalendarEvent);
  });
  await abarbeiten(h);
  await h.pull();
  await abarbeiten(h);
  wieExchange(h, 0);
  h.mock.clearPost();
  asked.length = 0;
  return { h, asked };
}

type Schritt = { name: string; serie?: boolean; tun: (e: CalendarEvent, runde: number) => void; dort: (g: G, runde: number) => void };
const SCHRITTE: Schritt[] = [
  { name: "verschieben", tun: (e, r) => { e.start = zeit(10 + r); e.end = zeit(11 + r); }, dort: (g, r) => expect(Date.parse(`${g.start.dateTime}Z`)).toBe(Date.parse(zeit(10 + r))) },
  { name: "Titel", tun: (e, r) => void (e.title = `Baubesprechung Los ${r} `), dort: (g, r) => expect(g.subject.trim()).toBe(`Baubesprechung Los ${r}`) },
  { name: "Beschreibung", tun: (e, r) => void (e.description = `Punkt 1 \n\n\nPunkt ${r + 1}`), dort: (g, r) => expect(String(g.body.content)).toContain(`Punkt ${r + 1}`) },
  { name: "Ort", tun: (e, r) => void (e.location = `Baustelle ${r}`), dort: (g, r) => expect(g.locations.map((o: G) => o.displayName)).toContain(`Baustelle ${r}`) },
  { name: "Erinnerung", tun: (e, r) => void (e.reminderMin = 15 * r), dort: (g, r) => expect(g.reminderMinutesBeforeStart).toBe(15 * r) },
  { name: "Serie: Titel", serie: true, tun: (e, r) => void (e.title = `Jour fixe ${r}`), dort: (g, r) => expect(g.subject.trim()).toBe(`Jour fixe ${r}`) },
];

describe.each([false, true])("Alltag, Gäste: %s", (gaeste) => {
  for (const s of SCHRITTE) for (const mal of [1, 2]) {
    it(`${s.name}, ${mal}×`, async () => {
      const { h, asked } = await start(gaeste, s.serie ? { recurrence: { freq: "daily", interval: 1 } } : {});
      const id = termin(h).graph!.id;
      const ab = h.mock.allRequests().length;
      for (let r = 1; r <= mal; r += 1) {
        await h.change((d: State) => {
          aussenFreigeben(E);
          s.tun(d.events.find((e) => e.id === E)!, r);
        });
        await abarbeiten(h);
        // vor dem nächsten Abgleich: Exchange hat umgeschrieben, Zusagen sind da
        wieExchange(h, r);
      }
      const patches = h.mock.allRequests().slice(ab).filter((r) => r.method === "PATCH" && r.path.endsWith(`/events/${id}`) && r.status >= 200 && r.status < 300);
      expect(termin(h).graph?.conflict ?? null).toBeNull();
      expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
      expect(asked).toEqual([]);
      expect(patches).toHaveLength(mal);
      s.dort(kasten(h).get(id)!, mal);
      const mails = h.mock.post();
      expect(mails.filter((p) => p.art !== "update")).toEqual([]);
      expect(mails.filter((p) => p.an.toLowerCase() === GAST).length).toBeLessThanOrEqual(gaeste ? mal : 0);
      // der Abgleich danach ändert nichts mehr und findet keinen Konflikt
      await h.pull();
      await abarbeiten(h);
      expect(termin(h).graph?.conflict ?? null).toBeNull();
      expect(h.sync.queue.size).toBe(0);
    });
  }

  for (const mal of [1, 2]) {
    it(`einzelnes Vorkommen verschieben, ${mal}×`, async () => {
      const { h, asked } = await start(gaeste, { recurrence: { freq: "daily", interval: 1 } });
      const occ = expandEvent(termin(h), new Date(), new Date(Date.now() + 10 * 86_400_000))[2]!;
      let id = "";
      await h.change((d) => {
        id = detachOccurrence(d, occ.id, { start: plus(occ.start), end: plus(occ.end) })!;
        aussenFreigeben(id);
      });
      await abarbeiten(h);
      wieExchange(h, 1);
      if (mal === 2) {
        await h.change((d) => {
          aussenFreigeben(id);
          const e = d.events.find((x) => x.id === id)!;
          e.start = plus(occ.start, 2);
          e.end = plus(occ.end, 2);
        });
        await abarbeiten(h);
        wieExchange(h, 2);
      }
      const einzeln = termin(h, id);
      expect(einzeln.graph?.id).toBeTruthy();
      expect(einzeln.graph?.conflict ?? null).toBeNull();
      expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
      expect(asked).toEqual([]);
      const dort = kasten(h).get(einzeln.graph!.id)!;
      expect(Date.parse(`${dort.start.dateTime}Z`)).toBe(Date.parse(plus(occ.start, mal)));
      const mails = h.mock.post();
      expect(mails.filter((p) => p.art !== "update")).toEqual([]);
      expect(mails.filter((p) => p.an.toLowerCase() === GAST).length).toBeLessThanOrEqual(gaeste ? mal : 0);
    });
  }
});

it("Teams-Besprechung: Zeit, Titel und Ort gehen hinaus, nur die Beschreibung bleibt zurück und steht im Hinweis", async () => {
  const { h, asked } = await start(true, { online: true });
  const id = termin(h).graph!.id;
  const g = kasten(h).get(id)!;
  g.isOnlineMeeting = true;
  g.onlineMeeting = { joinUrl: "https://teams.example/besprechung" };
  const bodyVorher = structuredClone(g.body);
  await h.change((d) => {
    aussenFreigeben(E);
    const e = d.events.find((x) => x.id === E)!;
    e.start = zeit(12);
    e.end = zeit(13);
    e.title = "Neuer Titel";
    e.location = "Baustelle";
    e.description = "Bitte Pläne mitbringen";
  });
  await abarbeiten(h);
  const dort = kasten(h).get(id)!;
  expect(Date.parse(`${dort.start.dateTime}Z`)).toBe(Date.parse(zeit(12)));
  expect(dort.subject).toBe("Neuer Titel");
  expect(dort.locations.map((o: G) => o.displayName)).toContain("Baustelle");
  expect(dort.body).toEqual(bodyVorher);
  expect(termin(h).graph?.conflict?.text).toMatch(/Outlook/);
  expect(JSON.stringify(h.store.getState().graph?.notices ?? [])).toContain("Bitte Pläne mitbringen");
  expect(h.sync.queue.size).toBe(0);
  // Der tatsächliche Inhalt weicht ab, weil Teams die Beschreibung zurückhält.
  expect(asked.map((q) => q.an.map((a) => [a.art, a.email]))).toEqual([[["update", GAST]]]);
  // der Abgleich danach nimmt Zeit und Titel nicht zurück
  await h.pull();
  expect(termin(h).title).toBe("Neuer Titel");
  expect(Date.parse(termin(h).start)).toBe(Date.parse(zeit(12)));
});

it("Projekt umordnen, das ein Kollege über die Projektdaten zugeordnet hat: kein Konflikt, der Letzte gilt", async () => {
  const { h } = await start(false);
  const [p1, p2] = h.store.getState().projects.map((p) => p.id);
  h.store.applyExternal((d) => void (d.events.find((e) => e.id === E)!.projectId = p1!));
  await h.change((d) => {
    aussenFreigeben(E);
    d.events.find((e) => e.id === E)!.projectId = p2!;
  });
  await abarbeiten(h);
  expect(termin(h).graph?.conflict ?? null).toBeNull();
  expect(termin(h).projectId).toBe(p2);
  expect(h.sync.queue.size).toBe(0);
});

describe("Dienst nimmt If-Match nie an: nichts hängt für immer", () => {
  const ohneKennung = (h: Harness) => h.mock.inject({ method: "PATCH", path: /\/events\/[^/]+$/, header: "if-match", status: 412, times: 9999 });
  it("ohne Gäste: Titel geht im dritten Versuch ohne If-Match hinaus", async () => {
    const { h } = await start(false);
    const id = termin(h).graph!.id;
    ohneKennung(h);
    await h.change((d) => {
      aussenFreigeben(E);
      d.events.find((e) => e.id === E)!.title = "Ohne Kennung";
    });
    await abarbeiten(h);
    expect(kasten(h).get(id)!.subject).toBe("Ohne Kennung");
    expect(h.sync.queue.size).toBe(0);
  });
  it("ohne Gäste: Löschen geht im dritten Versuch ohne If-Match", async () => {
    const { h } = await start(false);
    const id = termin(h).graph!.id;
    h.mock.inject({ method: "DELETE", path: /\/events\/[^/]+$/, header: "if-match", status: 412, times: 9999 });
    await h.change((d) => {
      aussenFreigeben(E);
      d.events = d.events.filter((e) => e.id !== E);
    });
    await abarbeiten(h);
    expect(kasten(h).has(id)).toBe(false);
    expect(h.sync.queue.size).toBe(0);
  });
  it("mit Gästen: erst nach 10 Minuten mit derselben abgelehnten Fassung ohne If-Match, nicht vorher", async () => {
    let jetzt = Date.now();
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h = await harness({ kv: dumpableKv({}), aussen: "send", asked, now: () => jetzt });
    await h.change((d) => {
      aussenFreigeben(E);
      d.events.push({ id: E, ownerId: d.me, title: "Baubesprechung", start: zeit(8), end: zeit(9), attendeeIds: [], external: [{ name: "Gast Alltag", email: GAST }] } as CalendarEvent);
    });
    await abarbeiten(h);
    const id = termin(h).graph!.id;
    ohneKennung(h);
    await h.change((d) => {
      aussenFreigeben(E);
      d.events.find((e) => e.id === E)!.title = "Später ohne Kennung";
    });
    await abarbeiten(h);
    expect(kasten(h).get(id)!.subject).toBe("Baubesprechung");
    expect(h.sync.queue.size).toBe(1);
    jetzt += 11 * 60_000;
    await abarbeiten(h);
    expect(kasten(h).get(id)!.subject).toBe("Später ohne Kennung");
    expect(h.sync.queue.size).toBe(0);
  });
});
