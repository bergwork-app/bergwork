// #178 (Rückmeldung 26.11.2026): der Kalender ist nur mit Frei/Gebucht freigegeben; mindestens das soll auch die App lesen. Kollegenkalender nur „Frei/Gebucht“
// freigegeben (Standard in Microsoft 365): `calendarView` antwortet 403, `getSchedule` liefert Zeiten und Status.
// Geprüft gegen den Mock-Graph: eine getSchedule-Anfrage je Abgleich für alle betroffenen Kollegen, Status wie Outlook,
// Prüfstelle sagt „nur Frei/Gebucht“, nie Termine, keine Schreibanfrage, keine Außenwirkung.

import { afterAll, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";
import { toggleCalendar } from "../domain/onboarding-setup";
import { msGrund, msId, msPruefung, ohnePostfach, MS_RECHECK_MS } from "../domain/ms-pruefung";
import { prerequisites } from "../domain/voraussetzungen";
import { collectBlocks, defaultLayers } from "../features/calendar/model";
import { addDays, startOfDay } from "../domain/dates";
import { freeBusyWindow, getSchedule } from "./schedule";
import type { GraphTransport } from "./types";

afterAll(() => dumpRequests());

type H = Awaited<ReturnType<typeof harness>>;
const tomorrow = (h: number, m = 0) => {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const utc = (iso: string) => ({ dateTime: iso.replace(/Z$/, ""), timeZone: "UTC" });
const colleagues = (h: H) => {
  const s = h.store.getState();
  return s.people.filter((p) => p.id !== s.me && p.email);
};
const scheduleCalls = (h: H) => h.mock.allRequests().filter((r) => r.method === "POST" && /\/calendar\/getSchedule$/.test(r.path.split("?")[0]!));

/** Kalender des Kollegen nur mit diesen Einträgen (die Demo-Termine fliegen raus) */
function addEvents(h: H, email: string) {
  const mb = h.mock.mailbox(email);
  mb.events.clear();
  const ev = (id: string, subject: string, a: string, b: string, showAs: string) => mb.events.set(id, { id, subject, start: utc(a), end: utc(b), isAllDay: false, type: "singleInstance", showAs, isOrganizer: true, changeKey: "x", isCancelled: false, attendees: [], location: { displayName: "Baustelle Nord" } });
  ev("AAMkAD-fb-1", "Vertraulich 1", tomorrow(8), tomorrow(9), "busy");
  ev("AAMkAD-fb-2", "Vertraulich 2", tomorrow(9, 30), tomorrow(10), "tentative");
  ev("AAMkAD-fb-3", "Vertraulich 3", tomorrow(11), tomorrow(12), "oof");
  ev("AAMkAD-fb-4", "Vertraulich 4", tomorrow(13), tomorrow(15), "workingElsewhere");
  ev("AAMkAD-fb-5", "Vertraulich 5", tomorrow(16), tomorrow(17), "free");
}

describe("Kollegenkalender nur Frei/Gebucht (#178)", () => {
  it("403 auf calendarView → Frei/Gebucht über getSchedule: Zeiten und Status, keine Inhalte, keine Termine", async () => {
    const h = await harness();
    const [a] = colleagues(h);
    h.mock.mailbox(a!.email).calendarAccess = "denied";
    addEvents(h, a!.email);
    await h.change((d) => toggleCalendar(d, a!.id, true));
    await h.pull();
    const s = h.store.getState();
    expect(s.graph?.calendarAccess?.[a!.id]).toBe("denied");
    const items = s.graph?.freeBusy?.people[a!.id] ?? [];
    expect(items.map((x) => [x.start, x.end, x.showAs])).toEqual([
      [Date.parse(tomorrow(8)), Date.parse(tomorrow(9)), "busy"],
      [Date.parse(tomorrow(9, 30)), Date.parse(tomorrow(10)), "tentative"],
      [Date.parse(tomorrow(11)), Date.parse(tomorrow(12)), "oof"],
      [Date.parse(tomorrow(13)), Date.parse(tomorrow(15)), "elsewhere"],
    ]);
    // nur Frei/Gebucht: keine Betreffe, keine Orte, nichts als Termin im Zustand
    expect(items.some((x) => x.subject || x.location)).toBe(false);
    expect(s.events.some((e) => e.ownerId === a!.id)).toBe(false);
    expect(JSON.stringify(s)).not.toContain("Vertraulich");
    // Prüfstelle: Grund „nur Frei/Gebucht freigegeben“ statt „nicht freigegeben“
    const id = msId("kalender", a!.email);
    expect(msPruefung(s, id)).toMatchObject({ ok: false, status: 403, teil: "freeBusy" });
    expect(msGrund("kalender", msPruefung(s, id)!)).toBe("nurFreiGebucht");
    // Ansicht: eigene Blöcke „freebusy“, nie Termine
    const from = startOfDay(new Date(tomorrow(0)));
    const layers = { ...defaultLayers(s, "personal"), people: [a!.id] };
    const blocks = collectBlocks(s, "personal", null, layers, from, addDays(from, 1), new Date());
    expect(blocks.filter((b) => b.userId === a!.id).map((b) => b.kind)).toEqual(["freebusy", "freebusy", "freebusy", "freebusy"]);
    expect(blocks.filter((b) => b.kind === "freebusy").every((b) => b.ids.length === 0)).toBe(true);
    // Unternehmenskalender zeigt sie auch; Projektkalender nicht (dort zählen nur Projekttermine)
    expect(collectBlocks(s, "company", null, defaultLayers(s, "company"), from, addDays(from, 1), new Date()).filter((b) => b.kind === "freebusy")).toHaveLength(4);
    // lesend: keine Schreibanfrage an fremde Kalender, nichts an Dritte
    expect(h.mock.allRequests().filter((r) => r.method !== "GET" && r.path.includes(encodeURIComponent(a!.email)))).toEqual([]);
    expect(h.mock.post()).toEqual([]);
    expect(h.mock.violations).toEqual([]);
  });

  it("eine getSchedule-Anfrage je Abgleich für alle betroffenen Kollegen; auch verweigert → bisheriger Hinweis", async () => {
    const h = await harness();
    const [a, b, c] = colleagues(h);
    expect(c).toBeTruthy();
    h.mock.mailbox(b!.email).events.clear();
    h.mock.mailbox(a!.email).calendarAccess = "denied";
    h.mock.mailbox(b!.email).calendarAccess = "denied";
    h.mock.mailbox(c!.email).calendarAccess = "none";
    addEvents(h, a!.email);
    await h.change((d) => {
      for (const p of [a!, b!, c!]) toggleCalendar(d, p.id, true);
    });
    const before = scheduleCalls(h).length;
    await h.pull();
    const calls = scheduleCalls(h).slice(before);
    expect(calls).toHaveLength(1);
    const body = calls[0]!.body as { schedules: string[]; startTime: { dateTime: string }; endTime: { dateTime: string }; availabilityViewInterval: number };
    expect(body.schedules.map((x) => x.toLowerCase()).sort()).toEqual([a!.email, b!.email, c!.email].map((x) => x.toLowerCase()).sort());
    // Zeitraum: acht Wochen ab Montag der Vorwoche (unter der 62-Tage-Grenze)
    const w = freeBusyWindow(Date.now());
    expect(Date.parse(`${body.startTime.dateTime}Z`)).toBe(w.from.getTime());
    expect(Date.parse(`${body.endTime.dateTime}Z`) - Date.parse(`${body.startTime.dateTime}Z`)).toBe(56 * 86_400_000);
    const s = h.store.getState();
    expect(s.graph?.freeBusy?.people[a!.id]).toHaveLength(4);
    // leerer Kalender, aber Frei/Gebucht freigegeben: keine Blöcke, Grund trotzdem „nur Frei/Gebucht“
    expect(s.graph?.freeBusy?.people[b!.id] ?? []).toEqual([]);
    expect(msGrund("kalender", msPruefung(s, msId("kalender", b!.email))!)).toBe("nurFreiGebucht");
    // gar nichts freigegeben: weiter „nicht freigegeben“, keine Blöcke
    expect(s.graph?.freeBusy?.people[c!.id]).toBeUndefined();
    expect(msPruefung(s, msId("kalender", c!.email))?.teil).toBe("none");
    expect(msGrund("kalender", msPruefung(s, msId("kalender", c!.email))!)).toBe("nichtFreigegeben");
    // nächster Abgleich: wieder genau eine Anfrage (nicht je Ansicht)
    await h.pull();
    expect(scheduleCalls(h).length - before).toBe(2);
    expect(h.mock.violations).toEqual([]);
  });

  it("Freigabe zurückgenommen → nicht mehr „nur Frei/Gebucht“; Details freigegeben → Termine statt Frei/Gebucht", async () => {
    let now = Date.now();
    const h = await harness({ now: () => now });
    const [a] = colleagues(h);
    const id = msId("kalender", a!.email);
    h.mock.mailbox(a!.email).calendarAccess = "denied";
    addEvents(h, a!.email);
    await h.change((d) => toggleCalendar(d, a!.id, true));
    await h.pull();
    expect(h.store.getState().graph?.freeBusy?.people[a!.id]).toHaveLength(4);
    h.mock.mailbox(a!.email).calendarAccess = "none";
    await h.pull();
    let s = h.store.getState();
    expect(s.graph?.freeBusy).toBeUndefined();
    expect(msGrund("kalender", msPruefung(s, id)!)).toBe("nichtFreigegeben");
    h.mock.mailbox(a!.email).calendarAccess = "read";
    // #219: nach 403 ruht calendarView des Kollegen 15 min – die neue Freigabe zeigt sich spätestens danach (#163)
    await h.pull();
    expect(h.store.getState().graph?.calendarAccess?.[a!.id]).toBe("denied");
    now += 15 * 60_000 + 1;
    await h.pull();
    s = h.store.getState();
    expect(s.graph?.calendarAccess?.[a!.id]).toBe("read");
    expect(s.graph?.freeBusy).toBeUndefined();
    expect(s.events.filter((e) => e.ownerId === a!.id).length).toBeGreaterThan(0);
    expect(msPruefung(s, id)?.ok).toBe(true);
  });

  it("„Titel und Orte“ freigegeben: Betreff und Ort wie Outlook, weiter kein Termin", async () => {
    const h = await harness();
    const [a] = colleagues(h);
    h.mock.mailbox(a!.email).calendarAccess = "limited";
    addEvents(h, a!.email);
    await h.change((d) => toggleCalendar(d, a!.id, true));
    await h.pull();
    const s = h.store.getState();
    expect(s.graph?.freeBusy?.people[a!.id]?.[0]).toMatchObject({ showAs: "busy", subject: "Vertraulich 1", location: "Baustelle Nord" });
    expect(s.events.some((e) => e.ownerId === a!.id)).toBe(false);
    expect(msGrund("kalender", msPruefung(s, msId("kalender", a!.email))!)).toBe("nurTitel");
  });
});

describe("Konten ohne Exchange-Postfach (#203)", () => {
  it("Kalender 404 MailboxNotEnabledForRESTAPI → als „ohne Postfach“ erkannt, kein Hinweis, nicht bei jedem Abgleich neu gelesen", async () => {
    let now = Date.now();
    const h = await harness({ now: () => now });
    const [a] = colleagues(h);
    h.mock.ohneExchange(a!.email);
    await h.change((d) => toggleCalendar(d, a!.id, true));
    await h.pull();
    let s = h.store.getState();
    expect(msPruefung(s, msId("kalender", a!.email))).toMatchObject({ ok: false, status: 404, code: "MailboxNotEnabledForRESTAPI" });
    expect(msGrund("kalender", msPruefung(s, msId("kalender", a!.email))!)).toBe("keinPostfach");
    expect(ohnePostfach(s, a!.email)).toBe(true);
    // kein „Kalender nicht freigegeben“-Hinweis für ein Konto ohne Kalender, kein Frei/Gebucht-Versuch
    expect(prerequisites(s).some((x) => x.kind === "calendarDenied")).toBe(false);
    expect(scheduleCalls(h)).toHaveLength(0);
    // nächster Abgleich: kein calendarView an dieses Konto, erst nach MS_RECHECK_MS wieder
    const reads = () => h.mock.allRequests().filter((r) => decodeURIComponent(r.path).toLowerCase().includes(`/users/${a!.email.toLowerCase()}/calendarview`)).length;
    const n = reads();
    await h.pull();
    expect(reads()).toBe(n);
    now += MS_RECHECK_MS + 1000;
    await h.pull();
    expect(reads()).toBeGreaterThan(n);
    s = h.store.getState();
    expect(ohnePostfach(s, a!.email)).toBe(true);
    expect(h.mock.violations).toEqual([]);
  });
});

describe("getSchedule: Graph-Grenzen", () => {
  it("höchstens 20 Adressen je Anfrage", async () => {
    const bodies: { schedules: string[] }[] = [];
    const t = {
      request: async (req: { body?: unknown }) => {
        const body = req.body as { schedules: string[] };
        bodies.push(body);
        return { status: 200, headers: {}, body: { value: body.schedules.map((x) => ({ scheduleId: x, availabilityView: "", scheduleItems: [] })) } };
      },
    } as unknown as GraphTransport;
    const emails = Array.from({ length: 25 }, (_, i) => `p${i}@example.org`);
    const r = await getSchedule(t, emails, new Date(), new Date(Date.now() + 86_400_000));
    expect(bodies.map((b) => b.schedules.length)).toEqual([20, 5]);
    expect(r.every((x) => x.busy?.length === 0)).toBe(true);
  });

  it("Mock lehnt wie Graph ab: mehr als 20 Adressen, mehr als 62 Tage", async () => {
    const h = await harness();
    const many = Array.from({ length: 21 }, (_, i) => `p${i}@example.org`);
    const call = (schedules: string[], days: number) =>
      h.sync.transport
        .request({ method: "POST", path: "/me/calendar/getSchedule", body: { schedules, startTime: utc(new Date().toISOString()), endTime: utc(new Date(Date.now() + days * 86_400_000).toISOString()), availabilityViewInterval: 60 } })
        .then((r) => r.status, (e: { status?: number }) => e.status);
    expect(await call(many, 1)).toBe(400);
    expect(await call(["x@example.org"], 63)).toBe(400);
  });

  it("availabilityView: ein Zeichen je Intervall, 0 frei, 1 mit Vorbehalt, 2 gebucht, 3 abwesend, 4 woanders", async () => {
    const h = await harness();
    const [a] = colleagues(h);
    h.mock.mailbox(a!.email).calendarAccess = "denied";
    addEvents(h, a!.email);
    const from = tomorrow(8);
    const res = await h.sync.transport.request<{ value: { availabilityView: string }[] }>({ method: "POST", path: "/me/calendar/getSchedule", body: { schedules: [a!.email], startTime: utc(from), endTime: utc(tomorrow(17)), availabilityViewInterval: 60 } });
    // 8–9 gebucht, 9–10 mit Vorbehalt (ab 9:30), 10–11 frei, 11–12 abwesend, 12–13 frei, 13–15 woanders, 15–17 frei
    expect(res.body.value[0]!.availabilityView).toBe("210304400");
  });

  it("#219: nach 403 liest der nächste Abgleich calendarView des Kollegen nicht erneut, Frei/Gebucht und Prüfstelle bleiben", async () => {
    const h = await harness();
    const [a] = colleagues(h);
    h.mock.mailbox(a!.email).calendarAccess = "denied";
    addEvents(h, a!.email);
    await h.change((d) => toggleCalendar(d, a!.id, true));
    const views = (who: string) => h.mock.allRequests().filter((r) => r.method === "GET" && r.path.includes("/calendarView") && decodeURIComponent(r.path).toLowerCase().includes(who.toLowerCase())).length;
    await h.pull();
    const first = views(`/users/${a!.email}/`);
    expect(first).toBeGreaterThan(0);
    const ownBefore = views("/me/calendarView");
    const schedBefore = scheduleCalls(h).length;
    await h.pull();
    // Kollege ausgelassen (15 min), eigener Kalender wie immer gelesen
    expect(views(`/users/${a!.email}/`)).toBe(first);
    expect(views("/me/calendarView")).toBeGreaterThan(ownBefore);
    // Frei/Gebucht weiter je Abgleich, Zeiten und Grund unverändert
    const calls = scheduleCalls(h).slice(schedBefore);
    expect(calls).toHaveLength(1);
    expect((calls[0]!.body as { schedules: string[] }).schedules.map((x) => x.toLowerCase())).toContain(a!.email.toLowerCase());
    const s = h.store.getState();
    expect(s.graph?.freeBusy?.people[a!.id]).toHaveLength(4);
    expect(msGrund("kalender", msPruefung(s, msId("kalender", a!.email))!)).toBe("nurFreiGebucht");
    expect(s.graph?.calendarAccess?.[a!.id]).toBe("denied");
  });
});
