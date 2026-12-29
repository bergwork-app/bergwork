// #417: Teilnehmer eines Termins. Graph ersetzt die Liste beim Schreiben ganz, und wer darin fehlt, bekommt eine Absage. Die App
// schreibt deshalb nur den eigenen Unterschied auf die frisch gelesene Liste. Gezählt wird beim Mock, wer Post bekommt.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { CalendarEvent, State } from "../domain/types";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { detachOccurrence, expandEvent } from "../domain/calendar-series";
import { onAppLog } from "../platform/applog";
import { dumpableKv } from "./bestand-fixture";
import { mergeOp, type GraphOp } from "./ops";
import { dumpRequests, harness, type Harness } from "./testing";
import { anwenden, uebernehmen, unterschied } from "./unterschied";

afterAll(() => dumpRequests());
afterEach(() => vergissAussenFreigaben());

const E = "ev-417";
const EVENT = /^\/me\/events\/[^/]+$/;
const KUNDE = "kunde@extern.example";
const NEU = "Neu.Outlook@extern.example";
const neu = NEU.toLowerCase();
type Json = Record<string, unknown>;
type Mail = { emailAddress: { name?: string; address: string }; type?: string; status?: { response?: string } };
type GEv = Json & { id: string; attendees: Mail[]; changeKey: string };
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
const kollegen = (s: State) => s.people.filter((p) => p.id !== s.me && p.graph?.id && p.email);
const termin = (h: Harness): CalendarEvent => h.store.getState().events.find((e) => e.id === E)!;
const kasten = (h: Harness) => h.mock.mailbox(h.sync.status().account!.email).events as unknown as Map<string, GEv>;
const inOutlook = (h: Harness) => kasten(h).get(termin(h).graph!.id)!;
const adressen = (g: GEv) => g.attendees.map((a) => a.emailAddress.address.toLowerCase()).sort();
const post = (h: Harness) => h.mock.post().map((p) => `${p.art} ${p.an.toLowerCase()}`).sort();
const outlookAendert = (h: Harness, fn: (g: GEv) => void) => {
  const g = inOutlook(h);
  fn(g);
  g.changeKey = `Dw-${Math.random()}`;
};
const aendern = (fn: (e: CalendarEvent, d: State) => void) => (d: State) => {
  aussenFreigeben(E);
  fn(d.events.find((e) => e.id === E)!, d);
};
/** Anmeldung derselben Person an einem anderen Gerät, für Aufrufe direkt am Mock */
const bearer = (h: Harness) => {
  const token = h.mock.issueToken(h.sync.status().account!.email);
  return `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`;
};
const von = (address: string, mehr: Partial<Mail> = {}): Mail => ({ emailAddress: { name: address.split("@")[0]!, address }, type: "required", status: { response: "none" }, ...mehr });
/** Körper der Schreibaufrufe an Termine */
function mitlesen(h: Harness) {
  const koerper: Json[] = [];
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 500, when: (b) => (koerper.push(b as Json), false) });
  return koerper;
}

/** Eigener Termin mit Kunde und Kollegin B, in Outlook angelegt und gelesen */
async function start(mehr: Partial<CalendarEvent> = {}, aussen: "send" | "skip" = "send", now?: () => number) {
  const kv = dumpableKv({});
  const asked: { an: { email: string; art: string }[] }[] = [];
  const h = await harness({ kv, aussen, asked, ...(now ? { now } : {}) });
  const [a, b] = kollegen(h.store.getState());
  await h.change((d) => {
    aussenFreigeben(E);
    d.events.push({ id: E, ownerId: d.me, title: "Ortstermin 417", start: morgen(8), end: morgen(9), attendeeIds: [b!.id], external: [{ name: "Kunde", email: KUNDE }], ...mehr } as CalendarEvent);
  });
  await abarbeiten(h);
  await h.pull();
  await abarbeiten(h);
  h.mock.clearPost();
  asked.length = 0;
  return { h, kv, asked, a: { ...a!, email: a!.email.toLowerCase() }, b: { ...b!, email: b!.email.toLowerCase() } };
}

describe("gleichzeitig in Outlook geändert", () => {
  it("dort kommt einer dazu, ich lade A ein: alle bleiben, Post nur an A, auch mein Stand kennt ihn", async () => {
    const { h, a, b } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual([a.email, b.email, KUNDE, neu].sort());
    expect(post(h)).toEqual([`invite ${a.email}`]);
    expect(termin(h).external?.map((x) => x.email.toLowerCase()).sort()).toEqual([KUNDE, neu].sort());
    // der nächste Auftrag nimmt ihn nicht zurück
    h.mock.clearPost();
    await h.change(aendern((e) => void (e.attendeeIds = e.attendeeIds.filter((id) => id !== a.id))));
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual([b.email, KUNDE, neu].sort());
    expect(post(h)).toEqual([`cancel ${a.email}`]);
  });

  it("dort kommt einer dazu, ich lade den Kunden aus: Absage nur an den Kunden", async () => {
    const { h, b } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    await h.change(aendern((e) => void delete e.external));
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual([b.email, neu].sort());
    expect(post(h)).toEqual([`cancel ${KUNDE}`]);
  });

  it("dort wird B ausgeladen, ich lade A ein: B kommt nicht zurück", async () => {
    const { h, a, b } = await start();
    outlookAendert(h, (g) => void (g.attendees = g.attendees.filter((x) => x.emailAddress.address.toLowerCase() !== b.email)));
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual([a.email, KUNDE].sort());
    expect(post(h)).toEqual([`invite ${a.email}`]);
    expect(termin(h).attendeeIds).toEqual([a.id]);
  });

  it("Art, Antwort, Raum und Gerät der anderen bleiben unverändert", async () => {
    const { h, a } = await start();
    const fremd = [von(NEU, { type: "optional", status: { response: "accepted" } }), von("raum-1@kerbler-vermessung.example", { type: "resource" })];
    outlookAendert(h, (g) => void g.attendees.push(...structuredClone(fremd)));
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    await abarbeiten(h);
    expect(inOutlook(h).attendees).toEqual(expect.arrayContaining(fremd));
    expect(termin(h).optional).toContain(neu);
  });

  it("denselben haben beide eingeladen, anders geschrieben: einmal in der Liste, keine zweite Einladung", async () => {
    const { h } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU.toUpperCase())));
    await h.change(aendern((e) => void (e.external = [...(e.external ?? []), { name: "Neu", email: neu }])));
    await abarbeiten(h);
    expect(adressen(inOutlook(h)).filter((x) => x === neu)).toHaveLength(1);
    expect(post(h)).toEqual([]);
  });

  it("genau zwischen Lesen und Schreiben (412): neu gelesen, alle bleiben", async () => {
    const { h, a } = await start();
    let einmal = true;
    h.mock.inject({
      method: "PATCH",
      path: EVENT,
      status: 500,
      when: () => {
        if (einmal) outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
        return (einmal = false);
      },
    });
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    await abarbeiten(h);
    expect(einmal).toBe(false);
    expect(adressen(inOutlook(h))).toContain(neu);
    expect(post(h)).toEqual([`invite ${a.email}`]);
  });
});

describe("Outlook liefert kurz nach dem eigenen Schreiben noch die vorige Fassung", () => {
  it("zwei Einladungen hintereinander: beide stehen, je eine Einladung, keine Absage", async () => {
    const { h, a } = await start();
    h.mock.lieferAlteFassung(EVENT, 0);
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    h.mock.lieferAlteFassung(/\/events\/[^/]+\?\$select=attendees/, 2);
    await h.change(aendern((e) => void (e.external = [...(e.external ?? []), { name: "Neu", email: neu }])));
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(post(h)).toEqual([`invite ${a.email}`, `invite ${neu}`].sort());
    expect(termin(h).attendeeIds).toContain(a.id);
  });
  it("eben eingeladen, gleich wieder ausgeladen: genau eine Absage, er ist weg", async () => {
    const { h, a } = await start();
    h.mock.lieferAlteFassung(EVENT, 0);
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    h.mock.lieferAlteFassung(/\/events\/[^/]+\?\$select=attendees/, 1);
    await h.change(aendern((e) => void (e.attendeeIds = e.attendeeIds.filter((id) => id !== a.id))));
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).not.toContain(a.email);
    expect(post(h)).toEqual([`cancel ${a.email}`, `invite ${a.email}`]);
  });
});

describe("was hinausgeht", () => {
  it("nur Titel und Raum geändert: ohne Teilnehmerliste, ohne zusätzliches Lesen, keine Absage", async () => {
    const { h } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU), von("raum-1@kerbler-vermessung.example", { type: "resource" })));
    const vorher = adressen(inOutlook(h));
    const koerper = mitlesen(h);
    h.mock.requests.length = 0;
    h.store.mutate("Test", aendern((e) => {
      e.title = "Neuer Titel";
      e.room = "Raum 2";
    }));
    await h.sync.flush();
    await abarbeiten(h);
    expect(koerper.length).toBeGreaterThan(0);
    for (const b of koerper) expect(Object.keys(b)).not.toContain("attendees");
    expect(h.mock.requests.filter((r) => r.method === "GET" && r.path.includes("$select=attendees"))).toEqual([]);
    expect(adressen(inOutlook(h))).toEqual(vorher);
    expect(post(h).filter((x) => x.startsWith("cancel"))).toEqual([]);
  });

  it("nur auf optional gestellt: die Art wechselt, keine Einladung, keine Absage", async () => {
    const { h } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    await h.change(aendern((e) => void (e.optional = [KUNDE])));
    await abarbeiten(h);
    expect(inOutlook(h).attendees.find((x) => x.emailAddress.address === KUNDE)!.type).toBe("optional");
    expect(adressen(inOutlook(h))).toContain(neu);
    expect(post(h).filter((x) => !x.startsWith("update"))).toEqual([]);
  });

  it("Lesen scheitert: nichts geschrieben, der Auftrag bleibt und geht später einmal hinaus", async () => {
    const { h, a } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    const koerper = mitlesen(h);
    h.mock.inject({ method: "GET", path: EVENT, status: 0, times: 50 });
    h.store.mutate("Test", aendern((e) => void e.attendeeIds.push(a.id)));
    await h.sync.flush();
    expect(koerper).toEqual([]);
    expect(post(h)).toEqual([]);
    expect(h.sync.queue.ops.some((o) => o.kind === "event.patch")).toBe(true);
    h.mock.clearInjections();
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(post(h)).toEqual([`invite ${a.email}`]);
  });

  it("Kennung veraltet (404): über die berg:work-ID gefunden, dort zusammengeführt", async () => {
    const { h, a } = await start();
    const alt = termin(h).graph!.id;
    const g = kasten(h).get(alt)!;
    const umgezogen = "AAMkAD-evt-umgezogen";
    kasten(h).delete(alt);
    kasten(h).set(umgezogen, { ...g, id: umgezogen, attendees: [...g.attendees, von(NEU)] });
    h.store.mutate("Test", aendern((e) => void e.attendeeIds.push(a.id)));
    await h.sync.flush();
    await abarbeiten(h);
    expect(adressen(kasten(h).get(umgezogen)!)).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(post(h)).toEqual([`invite ${a.email}`]);
  });

  it("Auftrag aus einer früheren Fassung ohne Stand von vorher: lädt niemanden aus", async () => {
    const { h, a } = await start();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    // Lesen und Schreiben scheitern, bis der Auftrag wie ein alter aussieht
    h.mock.inject({ path: EVENT, status: 0, times: 50 });
    h.store.mutate("Test", aendern((e) => {
      delete e.external;
      e.attendeeIds.push(a.id);
    }));
    await h.sync.flush();
    delete h.sync.queue.ops.find((o) => o.kind === "event.patch")!.base;
    h.mock.clearInjections();
    await abarbeiten(h);
    expect(adressen(inOutlook(h))).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(post(h).filter((x) => x.startsWith("cancel"))).toEqual([]);
  });

  it("„Nicht senden“: niemand bekommt Post, in Outlook bleiben alle", async () => {
    const { h } = await start();
    const h2 = await harness({ mock: h.mock, initial: h.store.getState(), aussen: "skip", kv: dumpableKv({}) });
    outlookAendert(h2, (g) => void g.attendees.push(von(NEU)));
    const vorher = adressen(inOutlook(h2));
    await h2.change((d) => void delete d.events.find((e) => e.id === E)!.external);
    await abarbeiten(h2);
    expect(post(h2)).toEqual([]);
    expect(adressen(inOutlook(h2))).toEqual(vorher);
  });
});

it("einzelnes Vorkommen verschoben: wer in Outlook zur Serie kam, bleibt auch am Vorkommen, keine Absage", async () => {
  const { h } = await start({ recurrence: { freq: "daily", interval: 1 } });
  outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
  const occ = expandEvent(termin(h), new Date(), new Date(Date.now() + 10 * 86_400_000))[2]!;
  let einzeln = "";
  await h.change((d) => {
    const plus = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toISOString();
    einzeln = detachOccurrence(d, occ.id, { start: plus(occ.start), end: plus(occ.end) })!;
    aussenFreigeben(E);
    aussenFreigeben(einzeln);
  });
  await abarbeiten(h);
  const e = h.store.getState().events.find((x) => x.id === einzeln)!;
  expect(e.graph?.id, "Vorkommen in Outlook geändert").toBeTruthy();
  const ausnahme = [...kasten(h).values()].find((g) => g.type === "exception" && g.seriesMasterId === termin(h).graph!.id)!;
  expect(adressen(ausnahme)).toEqual(expect.arrayContaining([KUNDE, neu]));
  expect(e.external?.map((x) => x.email.toLowerCase())).toContain(neu);
  expect(post(h).filter((x) => !x.startsWith("update"))).toEqual([]);
});

describe("der Dienst lehnt die gelesene Fassung ab (412)", () => {
  const MIN = 60_000;
  let abmelden = () => {};
  afterEach(() => abmelden());
  /** A eingeladen, die erste Runde ist gescheitert; die Uhr steht, bis `uhr.um` sie stellt */
  async function abgelehnt(vorher: (h: Harness) => Promise<void> | void) {
    const uhr = { jetzt: Date.now(), um: (ms: number) => void (uhr.jetzt += ms) };
    const x = await start({}, "send", () => uhr.jetzt);
    const { h, a } = x;
    await vorher(h);
    h.mock.clearPost();
    const seit = h.mock.requests.length;
    const zeilen: string[] = [];
    abmelden = onAppLog((_level, text) => void zeilen.push(text));
    const geschrieben = () => h.mock.requests.slice(seit).filter((r) => r.method === "PATCH" && EVENT.test(r.path) && r.status < 300).length;
    const ohneKennung = () => zeilen.filter((z) => z.includes("ohne If-Match"));
    await h.change(aendern((e) => void e.attendeeIds.push(a.id)));
    expect(post(h), "Post nach der ersten Runde").toEqual([]);
    expect(geschrieben()).toBe(0);
    expect(h.sync.queue.ops.map((o) => o.kind)).toEqual(["event.patch"]);
    return { ...x, uhr, geschrieben, ohneKennung };
  }
  const immer = (h: Harness) => {
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    h.mock.inject({ method: "PATCH", path: EVENT, header: "if-match", status: 412, times: 500 });
  };

  it("das Lesen liefert eine Runde lang einen alten Stand: niemand ausgeladen, danach genau einmal hinaus", async () => {
    const { h, a, geschrieben, ohneKennung } = await abgelehnt(async (h) => {
      h.mock.lieferAlteFassung(EVENT, 0);
      // Kollege lädt jemanden ein; gelesen wird noch der Stand davor
      const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0/me/events/${termin(h).graph!.id}`, { method: "PATCH", headers: { authorization: bearer(h), "content-type": "application/json" }, body: JSON.stringify({ attendees: [...inOutlook(h).attendees, von(NEU)] }) });
      expect(res.status).toBe(200);
      h.mock.lieferAlteFassung(/\/events\/[^/]+\?\$select=attendees/, 5);
    });
    await abarbeiten(h);
    expect(geschrieben()).toBe(1);
    expect(post(h)).toEqual([`invite ${a.email}`]);
    expect(adressen(inOutlook(h))).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(ohneKennung()).toEqual([]);
  });

  it("dauerhaft dieselbe Fassung: erst nach 10 Minuten einmal ohne If-Match, ohne neue Rückfrage", async () => {
    const { h, a, asked, uhr, geschrieben, ohneKennung } = await abgelehnt(immer);
    uhr.um(10 * MIN - 1);
    await abarbeiten(h);
    expect(geschrieben()).toBe(0);
    uhr.um(1);
    await abarbeiten(h);
    expect(geschrieben()).toBe(1);
    expect(post(h)).toEqual([`invite ${a.email}`]);
    expect(adressen(inOutlook(h))).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(asked).toEqual([]);
    expect(h.sync.queue.size).toBe(0);
    expect(ohneKennung()).toHaveLength(1);
    expect(ohneKennung()[0]).not.toMatch(/@|Ortstermin/);
  });

  it("Neustart dazwischen: Zeitpunkt bleibt, nach neuer Freigabe und 10 Minuten genau einmal hinaus", async () => {
    const { h, kv, a, uhr, geschrieben } = await abgelehnt(immer);
    uhr.um(6 * MIN);
    vergissAussenFreigaben();
    const asked: { an: { email: string; art: string }[] }[] = [];
    const h2 = await harness({ mock: h.mock, initial: structuredClone(h.store.getState()), kv: dumpableKv(structuredClone(kv.dump())), aussen: "send", asked, now: () => uhr.jetzt });
    await abarbeiten(h2);
    expect(geschrieben()).toBe(0);
    uhr.um(4 * MIN);
    await abarbeiten(h2);
    expect(geschrieben()).toBe(1);
    expect(post(h2)).toEqual([`invite ${a.email}`]);
    expect(adressen(inOutlook(h2))).toEqual(expect.arrayContaining([a.email, neu, KUNDE]));
    expect(asked.map((q) => q.an.map((x) => `${x.art} ${x.email.toLowerCase()}`))).toEqual([[`invite ${a.email}`]]);
  });

  it("inzwischen eine andere Fassung: die 10 Minuten beginnen von vorn", async () => {
    const { h, a, uhr, geschrieben } = await abgelehnt(immer);
    uhr.um(9 * MIN);
    outlookAendert(h, () => undefined);
    await abarbeiten(h);
    uhr.um(9 * MIN);
    await abarbeiten(h);
    expect(geschrieben()).toBe(0);
    uhr.um(MIN);
    await abarbeiten(h);
    expect(geschrieben()).toBe(1);
    expect(post(h)).toEqual([`invite ${a.email}`]);
  });
});

describe("Vorkommen gelöst, vor dem Übertragen ändert sich etwas", () => {
  const plus = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toISOString();
  const gefragt = (asked: { an: { email: string; art: string }[] }[]) => asked.flatMap((q) => q.an.map((x) => `${x.art} ${x.email.toLowerCase()}`)).sort();
  /** Löst das dritte Vorkommen; der Auftrag wartet (Dienst gestört), `fn` ändert es im selben Zug. Ohne `frei` kommt die Rückfrage */
  async function loesen(aussen: "send" | "skip" = "send", fn: (e: CalendarEvent, d: State) => void = () => {}, frei = true) {
    const x = await start({ recurrence: { freq: "daily", interval: 1 } }, aussen);
    const { h } = x;
    const occ = expandEvent(termin(h), new Date(), new Date(Date.now() + 10 * 86_400_000))[2]!;
    h.mock.inject({ method: "GET", path: /\/instances/, status: 503, times: 50 });
    let id = "";
    await h.change((d) => {
      id = detachOccurrence(d, occ.id, { start: plus(occ.start), end: plus(occ.end) })!;
      fn(d.events.find((e) => e.id === id)!, d);
      if (frei) aussenFreigeben(id);
    });
    await h.sync.flush();
    const auftrag = () => h.sync.queue.ops.find((o) => o.kind === "event.detach");
    expect(auftrag(), "Auftrag wartet").toBeTruthy();
    expect(post(h)).toEqual([]);
    const einzeln = () => h.store.getState().events.find((e) => e.id === id);
    const ausnahme = () => [...kasten(h).values()].find((g) => g.type === "exception" && g.seriesMasterId === termin(h).graph!.id);
    const weiter = async () => {
      h.mock.clearInjections();
      const koerper = mitlesen(h);
      await abarbeiten(h);
      await h.sync.flush();
      await abarbeiten(h);
      return koerper;
    };
    return { ...x, auftrag, einzeln, ausnahme, weiter };
  }
  const extern = (e: CalendarEvent | undefined) => (e?.external ?? []).map((x) => x.email.toLowerCase()).sort();

  it("Kollege nimmt B aus der Serie: B wird für das Vorkommen nicht neu eingeladen, es geht keine Liste mit", async () => {
    const { h, b, einzeln, ausnahme, weiter } = await loesen();
    outlookAendert(h, (g) => void (g.attendees = g.attendees.filter((x) => x.emailAddress.address.toLowerCase() !== b.email)));
    await h.pull();
    expect(termin(h).attendeeIds, "Serie abgeglichen").not.toContain(b.id);
    const koerper = await weiter();
    expect(einzeln()?.graph?.id).toBeTruthy();
    expect(koerper.some((k) => "attendees" in k)).toBe(false);
    expect(adressen(ausnahme()!)).not.toContain(b.email);
    expect(post(h)).toEqual([`update ${KUNDE}`]);
    expect(einzeln()!.attendeeIds).not.toContain(b.id);
  });

  it("Kollege lädt jemanden in die Serie ein: keine Absage für das Vorkommen, auch mein Stand kennt ihn", async () => {
    const { h, b, einzeln, ausnahme, weiter } = await loesen();
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    await h.pull();
    expect(extern(termin(h)), "Serie abgeglichen").toContain(neu);
    const koerper = await weiter();
    expect(koerper.some((k) => "attendees" in k)).toBe(false);
    expect(adressen(ausnahme()!)).toContain(neu);
    expect(post(h)).toEqual([`update ${b.email}`, `update ${KUNDE}`, `update ${neu}`].sort());
    expect(extern(einzeln())).toContain(neu);
  });

  it("beim Lösen A ergänzt und Kunde entfernt: die Rückfrage nennt Einladung, Absage und Aktualisierung, genau die gehen hinaus", async () => {
    let aId = "";
    const { h, a, b, asked, weiter } = await loesen("send", (e, d) => {
      aId = kollegen(d)[0]!.id;
      e.attendeeIds.push(aId);
      e.external = [];
    }, false);
    const soll = [`invite ${a.email}`, `cancel ${KUNDE}`, `update ${b.email}`].sort();
    expect(gefragt(asked)).toEqual(soll);
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    await h.pull();
    await weiter();
    expect(gefragt(asked), "nur die zusätzliche Aktualisierung neu erfragt").toEqual([...soll, `update ${neu}`].sort());
    expect(gefragt(asked.slice(1))).toEqual([`update ${neu}`]);
    expect(post(h)).toEqual([...soll, `update ${neu}`].sort());
  });

  it("danach selbst A ergänzt: erst nach eigener Rückfrage eingeladen", async () => {
    const { h, a, b, asked, einzeln, weiter } = await loesen();
    await h.change((d) => void d.events.find((e) => e.id === einzeln()!.id)!.attendeeIds.push(a.id));
    expect(asked).toEqual([]);
    await weiter();
    expect(gefragt(asked)).toEqual([`invite ${a.email}`]);
    expect(post(h)).toEqual([`invite ${a.email}`, `update ${b.email}`, `update ${KUNDE}`].sort());
  });

  it("danach selbst den Kunden entfernt: die Rückfrage nennt die Absage", async () => {
    const { h, b, asked, einzeln, ausnahme, weiter } = await loesen();
    await h.change((d) => void (d.events.find((e) => e.id === einzeln()!.id)!.external = []));
    await weiter();
    expect(gefragt(asked)).toEqual([`cancel ${KUNDE}`]);
    expect(post(h)).toEqual([`cancel ${KUNDE}`, `update ${b.email}`].sort());
    expect(adressen(ausnahme()!)).not.toContain(KUNDE);
  });

  it("danach A ergänzt und Kunde entfernt, „Nicht senden“: beides zurückgenommen, die Verschiebung geht hinaus", async () => {
    const { h, a, b, asked, einzeln, ausnahme, weiter } = await loesen("skip");
    await h.change((d) => {
      const e = d.events.find((x) => x.id === einzeln()!.id)!;
      e.attendeeIds.push(a.id);
      e.external = [];
    });
    await weiter();
    expect(gefragt(asked)).toEqual([`cancel ${KUNDE}`, `invite ${a.email}`].sort());
    expect(post(h)).toEqual([`update ${b.email}`, `update ${KUNDE}`].sort());
    expect(einzeln()!.graph?.id).toBeTruthy();
    expect(ausnahme()).toBeTruthy();
    expect(einzeln()!.attendeeIds).not.toContain(a.id);
    expect(extern(einzeln())).toEqual([KUNDE]);
    expect(h.sync.queue.size).toBe(0);
  });

  it("Auftrag aus einer früheren Fassung ohne Teilnehmer der Serie: niemand wird ausgeladen", async () => {
    const { h, asked, auftrag, einzeln, ausnahme, weiter } = await loesen();
    delete auftrag()!.data!.leute;
    outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
    await h.pull();
    await h.change((d) => void (d.events.find((e) => e.id === einzeln()!.id)!.external = []));
    await weiter();
    expect(post(h).filter((x) => !x.startsWith("update"))).toEqual([]);
    // P1: die Aktualisierung an den inzwischen in Outlook Eingeladenen ist nicht freigegeben, nur sie wird erfragt
    expect(gefragt(asked)).toEqual([`update ${neu}`]);
    expect(adressen(ausnahme()!)).toEqual(expect.arrayContaining([KUNDE, neu]));
    expect(extern(einzeln())).toEqual([KUNDE, neu].sort());
  });

  it("in der Warteschlange zusammengelegt: der älteste Stand der Serie gilt", () => {
    const op = (leute: string[]): GraphOp => ({ key: "event.detach:e", kind: "event.detach", ref: "e", data: { masterId: "m", day: "2030-01-14", leute: { attendeeIds: leute } } });
    const [q, ...rest] = mergeOp([op(["p-1"])], op(["p-2"]), (o) => o);
    expect(rest).toEqual([]);
    expect(q!.data!.leute).toEqual({ attendeeIds: ["p-1"] });
  });
});

it("Neustart mit älterem Stand (#401), Einladung war schon ausgeführt, in Outlook kam einer dazu: keine zweite Post, er bleibt", async () => {
  const { h, kv, a } = await start();
  const schlangen: { kind: string; started?: boolean }[][] = [];
  const set = kv.set.bind(kv);
  kv.set = async (k, v) => {
    if (k === "queue") schlangen.push(structuredClone(v) as (typeof schlangen)[number]);
    return set(k, v);
  };
  h.store.mutate("Test", aendern((e) => void e.attendeeIds.push(a.id)));
  const alt = structuredClone(h.store.getState());
  await h.sync.flush();
  await abarbeiten(h);
  expect(post(h)).toEqual([`invite ${a.email}`]);
  outlookAendert(h, (g) => void g.attendees.push(von(NEU)));
  const schlange = schlangen.find((s) => s.some((o) => o.kind === "event.patch" && !o.started))!;
  expect(schlange).toBeTruthy();
  vergissAussenFreigaben();
  const { queueErledigt: _weg, ...rest } = kv.dump() as Record<string, unknown>;
  void _weg;
  const h2 = await harness({ mock: h.mock, initial: alt, kv: dumpableKv({ ...rest, queue: schlange }), aussen: "send" });
  await abarbeiten(h2);
  expect(post(h2)).toEqual([`invite ${a.email}`]);
  expect(adressen(inOutlook(h2))).toContain(neu);
});

it("Baustein: Unterschied, Anwenden, Übernehmen", () => {
  const k = (x: string) => x.toLowerCase();
  expect(unterschied(["a", "b"], ["B", "c", "C"], k)).toEqual({ dazu: ["c"], weg: new Set(["a"]) });
  expect(unterschied(undefined, ["a"], k)).toEqual({ dazu: ["a"], weg: new Set() });
  const auf = (frisch: string[], vorher: string[] | undefined, nachher: string[]) => anwenden(frisch, unterschied(vorher, nachher, k), { mein: k, frisch: k }, (x) => x);
  expect(auf(["A", "x"], ["a"], ["a", "b"])).toEqual(["A", "x", "b"]);
  expect(auf(["A", "x"], ["a"], [])).toEqual(["x"]);
  expect(auf(["A", "x"], ["a"], ["a"])).toBeNull();
  expect(auf(["A", "B"], ["a"], ["a", "b"])).toBeNull();
  expect(uebernehmen(["a", "spaeter"], ["a"], ["a", "fremd"], k)).toEqual(["a", "spaeter", "fremd"]);
  expect(uebernehmen(["a", "b"], ["a", "b"], ["b"], k)).toEqual(["b"]);
});
