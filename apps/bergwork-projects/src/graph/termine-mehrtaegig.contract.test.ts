// Mehrtägige Termine im Rundweg mit Outlook (Mock-Graph): ganztägig mit exklusivem Ende in der Zeitzone des Nutzers,
// über Mitternacht und zwei Tage mit Uhrzeit als Zeitpunkte, Serien in Ortszeit (bleiben über die Zeitumstellung auf
// ihrer Uhrzeit), ganztägige Outlook-Termine auch dann am richtigen Tag, wenn Graph sie in UTC umgerechnet liefert.

import { afterAll, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";
import { addEvent } from "../domain/calendar";
import { eventTimesFromGraph } from "./convert";
import { eventTimesToGraph } from "./event-times";

// Ortszeit mit Sommerzeit, auch auf Rechnern in UTC (vor dem Einsammeln der Fälle)
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const tzBefore = env.TZ;
env.TZ = "Europe/Berlin";
afterAll(() => {
  dumpRequests();
  if (tzBefore === undefined) delete env.TZ;
  else env.TZ = tzBefore;
});

type H = Awaited<ReturnType<typeof harness>>;
const sent = (h: H, method: string, pattern: RegExp) => h.mock.requests.filter((r) => r.method === method && pattern.test(r.path));
/** Ortszeit in n Tagen (Monat-unabhängig, damit der Termin im gelesenen Zeitraum liegt) */
const inDays = (n: number, h = 0, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(h, m, 0, 0);
  return d;
};
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

describe("Umwandlung", () => {
  it("ganztägig 3 Tage: Mitternacht bis Mitternacht nach dem letzten Tag, Zeitzone des Nutzers", () => {
    const g = eventTimesToGraph({ start: new Date(2026, 10, 25).toISOString(), end: new Date(2026, 10, 27, 23, 59).toISOString(), allDay: true });
    expect(g).toEqual({ start: { dateTime: "2026-11-25T00:00:00", timeZone: "W. Europe Standard Time" }, end: { dateTime: "2026-11-28T00:00:00", timeZone: "W. Europe Standard Time" } });
  });

  it("Serie in Ortszeit, einzelner Termin als UTC-Zeitpunkt", () => {
    const start = new Date(2026, 9, 19, 9).toISOString();
    const end = new Date(2026, 9, 19, 10).toISOString();
    expect(eventTimesToGraph({ start, end, recurrence: { freq: "weekly", interval: 1 } }).start).toEqual({ dateTime: "2026-10-19T09:00:00", timeZone: "W. Europe Standard Time" });
    expect(eventTimesToGraph({ start, end }).start).toEqual({ dateTime: "2026-10-19T07:00:00.000", timeZone: "UTC" });
  });

  it("ganztägig aus Outlook: Datumsgrenzen, auch in UTC umgerechnet (23:00 am Vortag) bzw. mit falschem Ende", () => {
    const local = (y: number, m: number, d: number) => new Date(y, m - 1, d).toISOString();
    expect(eventTimesFromGraph({ isAllDay: true, start: { dateTime: "2026-11-25T00:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2026-11-28T00:00:00.0000000", timeZone: "UTC" } })).toEqual({ start: local(2026, 11, 25), end: local(2026, 11, 28) });
    expect(eventTimesFromGraph({ isAllDay: true, start: { dateTime: "2026-11-24T23:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2026-11-27T23:00:00.0000000", timeZone: "UTC" } })).toEqual({ start: local(2026, 11, 25), end: local(2026, 11, 28) });
    // Sommerzeit: 22:00 UTC am Vortag
    expect(eventTimesFromGraph({ isAllDay: true, start: { dateTime: "2026-06-30T22:00:00", timeZone: "UTC" }, end: { dateTime: "2026-07-01T22:00:00", timeZone: "UTC" } })).toEqual({ start: local(2026, 7, 1), end: local(2026, 7, 2) });
    expect(eventTimesFromGraph({ isAllDay: true, start: { dateTime: "2026-11-25T00:00:00" }, end: { dateTime: "2026-11-25T00:00:00" } }).end).toBe(local(2026, 11, 26));
  });
});

describe("Rundweg mit Outlook", () => {
  it("3 Tage ganztägig: Outlook bekommt das exklusive Ende, der Abruf liefert dieselben Tage", async () => {
    const h = await harness();
    h.mock.clearRequests();
    let id = "";
    await h.change((d) => void (id = addEvent(d, { title: "Messe", start: inDays(3).toISOString(), end: inDays(5, 23, 59).toISOString(), allDay: true })));
    const [post] = sent(h, "POST", /^\/me\/events$/);
    expect(post!.status).toBe(201);
    expect((post!.body as Record<string, unknown>)).toMatchObject({
      isAllDay: true,
      start: { dateTime: `${dayKey(inDays(3))}T00:00:00`, timeZone: "W. Europe Standard Time" },
      end: { dateTime: `${dayKey(inDays(6))}T00:00:00`, timeZone: "W. Europe Standard Time" },
    });
    await h.pull();
    const ev = h.store.getState().events.find((e) => e.id === id)!;
    expect([ev.start, ev.end, ev.allDay]).toEqual([inDays(3).toISOString(), inDays(6).toISOString(), true]);
    expect(h.mock.violations).toEqual([]);
  });

  it("über Mitternacht und zwei Tage mit Uhrzeit: Zeitpunkte bleiben gleich", async () => {
    const h = await harness();
    let night = "";
    let two = "";
    await h.change((d) => {
      night = addEvent(d, { title: "Nachtbaustelle", start: inDays(2, 22).toISOString(), end: inDays(3, 2).toISOString() });
      two = addEvent(d, { title: "Klausur", start: inDays(4, 9).toISOString(), end: inDays(5, 16, 30).toISOString() });
    });
    await h.pull();
    const st = h.store.getState();
    const a = st.events.find((e) => e.id === night)!;
    const b = st.events.find((e) => e.id === two)!;
    expect([a.start, a.end]).toEqual([inDays(2, 22).toISOString(), inDays(3, 2).toISOString()]);
    expect([b.start, b.end]).toEqual([inDays(4, 9).toISOString(), inDays(5, 16, 30).toISOString()]);
    // in Outlook verlängert: kommt als neues Ende zurück
    const g = h.mock.mailbox(h.sync.status().account!.email).events.get(b.graph!.id)!;
    g.end = { dateTime: inDays(6, 12).toISOString().replace(/Z$/, ""), timeZone: "UTC" };
    g.changeKey = "geändert";
    await h.pull();
    expect(h.store.getState().events.find((e) => e.id === two)!.end).toBe(inDays(6, 12).toISOString());
  });

  it("ganztägig aus Outlook über mehrere Tage (Kollege, UTC umgerechnet): lokal dieselben Tage", async () => {
    const h = await harness();
    const box = h.mock.mailbox(h.sync.status().account!.email);
    const utcMidnightBefore = (d: Date) => new Date(d.getTime()).toISOString().replace(/Z$/, "");
    box.events.set("AAMkAD-evt-urlaub", {
      id: "AAMkAD-evt-urlaub", iCalUId: "040000008200E00074C5B7101A82E008-urlaub", subject: "Urlaub", isAllDay: true, type: "singleInstance", isOrganizer: true, changeKey: "x", isCancelled: false, attendees: [], showAs: "oof",
      // wie Graph mit Prefer UTC für einen Berliner Termin: Mitternacht Ortszeit = 23:00 bzw. 22:00 UTC am Vortag
      start: { dateTime: utcMidnightBefore(inDays(7)), timeZone: "UTC" },
      end: { dateTime: utcMidnightBefore(inDays(10)), timeZone: "UTC" },
    });
    await h.pull();
    const ev = h.store.getState().events.find((e) => e.title === "Urlaub")!;
    expect([ev.start, ev.end, ev.allDay]).toEqual([inDays(7).toISOString(), inDays(10).toISOString(), true]);
  });

  it("Serie: geht in Ortszeit nach Outlook; Exchange-Regel ganztägig = Mitternacht wird eingehalten", async () => {
    const h = await harness();
    h.mock.clearRequests();
    await h.change((d) => void addEvent(d, { title: "Jour fixe", start: inDays(1, 9).toISOString(), end: inDays(1, 10).toISOString(), recurrence: { freq: "weekly", interval: 1 } }));
    const [post] = sent(h, "POST", /^\/me\/events$/);
    expect(post!.status).toBe(201);
    expect((post!.body as { start: unknown }).start).toEqual({ dateTime: `${dayKey(inDays(1))}T09:00:00`, timeZone: "W. Europe Standard Time" });
    const stored = [...h.mock.mailbox(h.sync.status().account!.email).events.values()].find((e) => e.subject === "Jour fixe")!;
    expect(stored.start).toEqual({ dateTime: inDays(1, 9).toISOString().replace(/Z$/, ""), timeZone: "UTC" });
    expect(h.mock.violations).toEqual([]);
  });
});
