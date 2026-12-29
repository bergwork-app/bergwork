// #417: Änderungen an einem Termin oder Vorkommen gehen als ein einziger, bedingter PATCH hinaus.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { noticeText } from "../shell/AccountBanner";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import { deleteOccurrence, detachOccurrence, expandEvent } from "../domain/calendar-series";
import { addDays, dayKey, startOfDay } from "../domain/dates";
import type { CalendarEvent } from "../domain/types";
import { outlookZone } from "../domain/zones";
import { toGraphTime } from "./convert";
import { dumpRequests, harness, type Harness } from "./testing";
import { PROP_EVENT_META, PROP_EXTRA_ATTENDEES, PROP_PROJECT, propOf } from "./util";

afterAll(() => dumpRequests());
afterEach(() => {
  vergissAussenFreigaben();
  resetAuftragHinweise();
  resetHinweise();
});

const ID = "ev-felder";
const GAST = { name: "Gast", email: "gast@extern.example" };
const EVENT = /^\/me\/events\/[^/?]+$/;
const tag = (n: number) => addDays(startOfDay(new Date()), n);
function zeit(h: number, n = 2) {
  const d = tag(n);
  d.setHours(h);
  return d.toISOString();
}
const termin = (h: Harness, id = ID) => h.store.getState().events.find((e) => e.id === id)!;
const kalender = (h: Harness) => h.mock.mailbox(h.sync.status().account!.email).events;
const remote = (h: Harness) => kalender(h).get(termin(h).graph!.id)!;
const outlook = (h: Harness, patch: Record<string, unknown>) => h.mock.outlook(h.sync.status().account!.email).edit(remote(h).id, patch);
const patches = (h: Harness) => h.mock.requests.filter((r) => r.method === "PATCH" && EVENT.test(r.path));
const post = (h: Harness) => h.mock.post().map((p) => p.art).sort();
const ausnahmen = (h: Harness) => [...kalender(h).values()].filter((e) => e.seriesMasterId === remote(h).id && e.type === "exception");

async function leeren(h: Harness) {
  for (let i = 0; i < 6 && h.sync.queue.size; i++) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
  expect(h.sync.queue.size).toBe(0);
  expect(h.mock.violations).toEqual([]);
}

async function aufsetzen(felder: Partial<CalendarEvent> = {}, aussen: "send" | "skip" = "send") {
  const asked: { an: { email: string; art: string }[] }[] = [];
  const h = await harness({ aussen, asked });
  await h.change((d) => {
    aussenFreigeben(ID);
    d.events.push({ id: ID, ownerId: d.me, title: "Leseprobe", description: "Erster Text", start: zeit(9), end: zeit(11), attendeeIds: [], external: [GAST], ...felder });
  });
  await leeren(h);
  await h.pull();
  h.mock.clearRequests();
  h.mock.clearPost();
  asked.length = 0;
  const aendern = (patch: Partial<CalendarEvent>, frei = true) => h.change((d) => {
    if (frei) aussenFreigeben(ID);
    Object.assign(d.events.find((e) => e.id === ID)!, patch);
  });
  return { h, aendern, asked };
}

/** Ein anderer schreibt nach unserem Lesen und vor dem ersten PATCH. Der Server selbst muss diesen ablehnen. */
function dazwischen(h: Harness, fn: () => void) {
  let einmal = true;
  h.mock.inject({ method: "PATCH", path: EVENT, status: 500, when: () => {
    if (einmal) fn();
    einmal = false;
    return false;
  } });
}

describe("Beginn, Ende und ganztägig", () => {
  it.each(["start", "end"] as const)("nur %s geändert, die andere Grenze aus Outlook bleibt auch bei mir", async (k) => {
    const { h, aendern } = await aufsetzen();
    const andere = k === "start" ? "end" : "start";
    const version = outlook(h, { [andere]: toGraphTime(zeit(k === "start" ? 14 : 8)) }).changeKey;
    await aendern({ [k]: zeit(k === "start" ? 10 : 12) });
    await leeren(h);
    const start = zeit(k === "start" ? 10 : 8), end = zeit(k === "start" ? 14 : 12);
    expect(patches(h)).toHaveLength(1);
    expect(patches(h)[0]!.body).toMatchObject({ start: toGraphTime(start), end: toGraphTime(end) });
    expect(patches(h)[0]!.headers["if-match"]).toBe('W/"' + version + '"');
    expect(termin(h)).toMatchObject({ start, end });
    expect(post(h)).toEqual(["update"]);
  });

  it("ganzer Termin verschoben, Zusage dazwischen: 412, Dauer und Antwort bleiben, nur eine Aktualisierung", async () => {
    const { h, aendern } = await aufsetzen();
    dazwischen(h, () => outlook(h, { attendees: [{ ...remote(h).attendees[0], status: { response: "accepted" } }] }));
    await aendern({ start: zeit(14), end: zeit(16) });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([412, 200]);
    expect(remote(h)).toMatchObject({ start: toGraphTime(zeit(14)), end: toGraphTime(zeit(16)), attendees: [{ status: { response: "accepted" } }] });
    expect(termin(h).graph?.conflict).toBeUndefined();
    expect(post(h)).toEqual(["update"]);
  });

  it("ganztägig: Mitternacht und exklusives Ende in derselben Zone, auch nach 412", async () => {
    const { h, aendern } = await aufsetzen({ allDay: true, start: zeit(0), end: zeit(0, 5) });
    dazwischen(h, () => outlook(h, { end: toGraphTime(zeit(0, 7)) }));
    await aendern({ start: zeit(0, 3) });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([412, 200]);
    const grenze = (n: number) => ({ dateTime: dayKey(tag(n)) + "T00:00:00", timeZone: outlookZone() });
    expect(patches(h)[1]!.body).toEqual({ start: grenze(3), end: grenze(7), isAllDay: true });
    expect(termin(h).end).toBe(zeit(0, 7));
    expect(post(h)).toEqual(["update"]);
  });

  it.each([
    ["beide am Beginn", { start: toGraphTime(zeit(8)) }, { start: zeit(10) }],
    ["neuer Beginn gleich dem frischen Ende", { end: toGraphTime(zeit(10)) }, { start: zeit(10) }],
    ["neues Ende vor dem frischen Beginn", { start: toGraphTime(zeit(10)) }, { end: new Date(Date.parse(zeit(9)) + 1_800_000).toISOString() }],
    ["beide am Titel", { subject: "Dort" }, { title: "Hier" }],
    ["beide am Ort", { location: { displayName: "Dort" } }, { location: "Hier" }],
    ["beide am Text", { body: { contentType: "text", content: "Dort" } }, { description: "Hier" }],
  ] as const)("%s: Konflikt ohne Schreiben", async (_, dort, hier) => {
    const { h, aendern } = await aufsetzen();
    outlook(h, dort);
    await aendern(hier);
    await leeren(h);
    expect(patches(h)).toEqual([]);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(post(h)).toEqual([]);
  });

  it("gleiches Feld erst nach 412 anders: kein zweiter Schreibversuch", async () => {
    const { h, aendern } = await aufsetzen();
    dazwischen(h, () => outlook(h, { start: toGraphTime(zeit(8)) }));
    await aendern({ start: zeit(10) });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([412]);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(post(h)).toEqual([]);
  });

  it("ohne Netz bleibt der Auftrag, nach verlorener Antwort keine zweite Post", async () => {
    const { h, aendern } = await aufsetzen();
    h.mock.inject({ method: "GET", path: /\/events\//, status: 0, times: 20 });
    await aendern({ start: zeit(10) });
    expect(patches(h)).toEqual([]);
    expect(h.sync.queue.ops.map((o) => o.kind)).toContain("event.patch");
    h.mock.clearInjections();
    outlook(h, { end: toGraphTime(zeit(13)) });
    h.mock.inject({ method: "PATCH", path: EVENT, status: 504, after: true });
    await leeren(h);
    expect(remote(h).end).toEqual(toGraphTime(zeit(13)));
    expect(post(h)).toEqual(["update"]);
    expect(termin(h).graph?.conflict).toBeUndefined();
  });

  it("dreimal 412: wartet mit der abgelehnten Fassung, ohne ungeschützten PATCH", async () => {
    const { h, aendern } = await aufsetzen();
    h.mock.inject({ method: "PATCH", path: EVENT, header: "if-match", status: 412, times: 20 });
    await aendern({ start: zeit(10) });
    expect(patches(h).map((r) => r.status)).toEqual([412, 412, 412]);
    expect(h.sync.queue.ops[0]?.data?.abgewiesen).toMatchObject({ fassung: remote(h).changeKey });
    expect(post(h)).toEqual([]);
    h.mock.clearInjections();
    await leeren(h);
    expect(post(h)).toEqual(["update"]);
  });


  it("503 nach dem Schreiben: die bestätigte Verschiebung geht nicht ein zweites Mal hinaus", async () => {
    const { h, aendern } = await aufsetzen();
    h.mock.inject({ method: "PATCH", path: EVENT, status: 503, after: true });
    await aendern({ start: zeit(12), end: zeit(14) });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([503]);
    expect(remote(h)).toMatchObject({ start: toGraphTime(zeit(12)), end: toGraphTime(zeit(14)) });
    expect(post(h)).toEqual(["update"]);
  });

  it("inzwischen ganztägig: die neue Uhrzeit nicht still auf Mitternacht runden", async () => {
    const { h, aendern } = await aufsetzen({ start: zeit(0), end: zeit(0, 3) });
    outlook(h, { isAllDay: true });
    await aendern({ start: zeit(10) });
    await leeren(h);
    expect(patches(h)).toEqual([]);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(post(h)).toEqual([]);
  });

  it("fehlende Fassung: kein ungeschützter PATCH", async () => {
    const { h, aendern } = await aufsetzen();
    delete remote(h).changeKey;
    await aendern({ title: "Änderung" });
    expect(patches(h)).toEqual([]);
    expect(h.sync.queue.ops.map((o) => o.kind)).toContain("event.patch");
    outlook(h, {});
    await leeren(h);
    expect(post(h)).toEqual(["update"]);
  });
});

describe("zusammen gespeicherte Felder", () => {
  it("nur Ort: frischer Raum samt Adresse und zusätzliche Orte bleiben", async () => {
    const { h, aendern } = await aufsetzen({ location: "Hof", room: "Saal" });
    const raum = { displayName: "Labor", locationType: "conferenceRoom", locationEmailAddress: "labor@raum.example" };
    const tor = { displayName: "Tor" };
    outlook(h, { locations: [{ displayName: "Hof" }, raum, tor] });
    await aendern({ location: "Halle" });
    await leeren(h);
    expect(remote(h).locations).toEqual([{ displayName: "Halle" }, raum, tor]);
    expect(termin(h).room).toBe("Labor");
    expect(post(h)).toEqual(["update"]);
  });

  it("nur Raum: der Ort aus dem zweiten Lesen bleibt", async () => {
    const { h, aendern } = await aufsetzen({ location: "Hof", room: "Saal" });
    dazwischen(h, () => outlook(h, { location: { displayName: "Platz" }, locations: [{ displayName: "Platz" }, { displayName: "Saal", locationType: "conferenceRoom" }] }));
    await aendern({ room: "Labor" });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([412, 200]);
    expect(remote(h).location.displayName).toBe("Platz");
    expect(termin(h).location).toBe("Platz");
    expect(post(h)).toEqual(["update"]);
  });

  it("nur Beschreibung: aktuelle Teilnehmer ohne Adresse bleiben in der letzten Zeile", async () => {
    const { h, aendern } = await aufsetzen();
    outlook(h, { body: { contentType: "text", content: "Erster Text\n\nMit dabei (ohne Einladung): Stativ" } });
    await aendern({ description: "Zweiter Text" });
    await leeren(h);
    expect(remote(h).body.content).toBe("Zweiter Text\n\nMit dabei (ohne Einladung): Stativ");
    expect(termin(h).extraAttendees).toEqual([{ name: "Stativ" }]);
    expect(patches(h)[0]!.body).not.toHaveProperty("singleValueExtendedProperties");
  });

  it("nur Teilnehmer ohne Adresse: frischer Text, Projekt und Herkunft bleiben", async () => {
    const { h, aendern } = await aufsetzen();
    const meta = JSON.stringify({ conversation: "c-neu" });
    outlook(h, { body: { contentType: "text", content: "Später" }, singleValueExtendedProperties: [{ id: PROP_PROJECT, value: "p-neu" }, { id: PROP_EVENT_META, value: meta }] });
    await aendern({ extraAttendees: [{ name: "Stativ" }] });
    await leeren(h);
    expect(remote(h).body.content).toBe("Später\n\nMit dabei (ohne Einladung): Stativ");
    expect(patches(h)[0]!.body).toMatchObject({ singleValueExtendedProperties: [{ id: PROP_EXTRA_ATTENDEES }] });
    expect(propOf(remote(h), PROP_PROJECT)).toBe("p-neu");
    expect(propOf(remote(h), PROP_EVENT_META)).toBe(meta);
    expect(termin(h).description).toBe("Später");
  });

  it("erster Externer: App-Link aus dem frischen Text entfernen, nur die angekündigte Post", async () => {
    const { h, aendern, asked } = await aufsetzen({ external: [], description: "Alt: bergwork://o/task?g=alt" });
    outlook(h, { body: { contentType: "text", content: "Neu: bergwork://o/task?g=neu" } });
    await aendern({ external: [GAST] }, false);
    await leeren(h);
    expect(remote(h).body.content).toBe("Neu");
    expect(termin(h).description).toBe("Neu: bergwork://o/task?g=neu");
    // Der Text wurde in Outlook geändert. Zur ursprünglichen Einladung kommt eine
    // neue Frage mit dem tatsächlich versendeten Inhalt, weiterhin nur eine Mail.
    expect(asked.map((q) => q.an.map((a) => a.art))).toEqual([["invite"], ["invite"]]);
    expect(post(h)).toEqual(["invite"]);
  });

  it("erst der frische Text enthält einen Link: die zusätzliche Aktualisierung vor dem Versand erfragen", async () => {
    const { h, aendern, asked } = await aufsetzen({ external: [] });
    const kollege = h.store.getState().people.find((p) => p.id !== h.store.getState().me && p.graph?.id && p.email)!;
    await aendern({ attendeeIds: [kollege.id] });
    await leeren(h);
    h.mock.clearPost();
    h.mock.clearRequests();
    outlook(h, { body: { contentType: "text", content: "Neu: bergwork://o/task?g=neu" } });
    await aendern({ external: [GAST] });
    await leeren(h);
    expect(asked.flatMap((q) => q.an.map((a) => a.art))).toEqual(["update"]);
    expect(remote(h).body.content).toBe("Neu");
    expect(post(h)).toEqual(["invite", "update"]);
  });

  it("neue Beschreibung mit App-Link und Externen: nach verlorener Antwort kein Konflikt, keine doppelte Post", async () => {
    const { h, aendern } = await aufsetzen();
    h.mock.inject({ method: "PATCH", path: EVENT, status: 504, after: true });
    const description = "Neu: bergwork://o/task?g=neu";
    await aendern({ description });
    await leeren(h);
    expect(termin(h).graph?.conflict).toBeUndefined();
    expect(termin(h).description).toBe(description);
    expect(remote(h).body.content).toBe("Neu");
    expect(post(h)).toEqual(["update"]);
  });

  it("Teilnehmer und Beginn zusammen: nach 412 beide Unterschiede noch einmal anwenden", async () => {
    const { h, aendern } = await aufsetzen();
    dazwischen(h, () => outlook(h, { end: toGraphTime(zeit(13)), attendees: [...remote(h).attendees, { emailAddress: { address: "neu@extern.example" } }] }));
    await aendern({ start: zeit(10), external: [] });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([412, 200]);
    expect(remote(h).end).toEqual(toGraphTime(zeit(13)));
    expect(post(h)).toEqual(["cancel", "update"]);
  });
});

describe("ein Vorkommen lösen", () => {
  async function serie(felder: Partial<CalendarEvent> = {}, aussen: "send" | "skip" = "send") {
    const { h, asked } = await aufsetzen({ recurrence: { freq: "weekly", interval: 1 }, location: "Halle", room: "Labor", ...felder }, aussen);
    const occ = expandEvent(termin(h), tag(1), tag(22))[1]!;
    let id = "";
    async function loesen(patch: Partial<CalendarEvent>, frei = true) {
      await h.change((d) => {
        id = detachOccurrence(d, occ.id, patch)!;
        if (frei) aussenFreigeben(id);
      });
    }
    return { h, asked, occ, loesen, einzeln: () => termin(h, id) };
  }

  it("offline gelöst, Serie danach neu gelesen: nur der eigene Titel, kein alter Ort, Text oder Zeitpunkt", async () => {
    const { h, loesen, einzeln } = await serie();
    h.mock.inject({ method: "GET", path: /\/instances/, status: 0, times: 20 });
    await loesen({ title: "Nur heute" });
    const ort = { displayName: "Platz" };
    outlook(h, { location: ort, locations: [ort], end: toGraphTime(zeit(13)), body: { contentType: "text", content: "Später" } });
    await h.pull();
    expect(termin(h).location).toBe("Platz");
    h.mock.clearInjections();
    await leeren(h);
    expect(patches(h).map((r) => r.body)).toEqual([{ subject: "Nur heute" }]);
    expect(ausnahmen(h)).toHaveLength(1);
    expect(ausnahmen(h)[0]).toMatchObject({ location: ort, body: { content: "Später" }, end: toGraphTime(zeit(13, 9)) });
    expect(einzeln()).toMatchObject({ location: "Platz", description: "Später", graph: { id: ausnahmen(h)[0]!.id } });
    await h.pull();
    expect(einzeln().title).toBe("Nur heute");
    expect(termin(h).title).toBe("Leseprobe");
    expect(post(h)).toEqual(["update"]);
  });

  it("Serie nach dem Lesen verlängert: 412 auch beim virtuellen Vorkommen, keine zweite Ausnahme", async () => {
    const { h, loesen } = await serie();
    dazwischen(h, () => outlook(h, { end: toGraphTime(zeit(13)) }));
    await loesen({ start: zeit(10, 9) });
    await leeren(h);
    expect(patches(h).map((r) => r.status)).toEqual([412, 200]);
    expect(ausnahmen(h)).toHaveLength(1);
    expect(ausnahmen(h)[0]).toMatchObject({ start: toGraphTime(zeit(10, 9)), end: toGraphTime(zeit(13, 9)) });
    expect(post(h)).toEqual(["update"]);
  });

  it("gleicher Titel parallel geändert: Konflikt, keine Ausnahme und keine Einladung", async () => {
    const { h, loesen } = await serie();
    outlook(h, { subject: "Dort" });
    await loesen({ title: "Hier" });
    await leeren(h);
    expect(patches(h)).toEqual([]);
    expect(h.sync.queue.recent[0]?.result).toBe("failed");
    expect(post(h)).toEqual([]);
  });

  it("alter Auftrag ohne Stand des Vorkommens schreibt keine fremden Werte zurück", async () => {
    const { h, loesen } = await serie();
    h.mock.inject({ method: "GET", path: /\/instances/, status: 0, times: 20 });
    await loesen({ title: "Hier" });
    const alt = h.sync.queue.ops.find((o) => o.kind === "event.detach")!;
    delete alt.data!.vorher;
    outlook(h, { subject: "Dort" });
    h.mock.clearInjections();
    await leeren(h);
    expect(ausnahmen(h)).toEqual([]);
    expect(post(h)).toEqual([]);
    expect(h.sync.queue.recent[0]?.result).toBe("failed");
  });

  it("nach verlorenem Ergebnis eines verschobenen Vorkommens kein POST und kein zweiter PATCH", async () => {
    const { h, loesen, einzeln } = await serie();
    h.mock.inject({ method: "PATCH", path: EVENT, status: 504, after: true });
    await loesen({ start: zeit(9, 12), end: zeit(11, 12) });
    await leeren(h);
    expect(ausnahmen(h)).toHaveLength(1);
    expect(einzeln().graph?.id).toBe(ausnahmen(h)[0]!.id);
    expect(h.mock.requests.filter((r) => r.method === "POST" && r.path === "/me/events")).toEqual([]);
    expect(patches(h)).toHaveLength(1);
    expect(patches(h)[0]!.headers["if-match"]).toBeTruthy();
    expect(post(h)).toEqual(["update"]);
  });

  it("in Outlook entfallenes Vorkommen wird nicht als neue Besprechung angelegt", async () => {
    const { h, loesen } = await serie();
    outlook(h, { _cancelled: [dayKey(tag(9))] });
    await loesen({ title: "Nur heute" });
    await leeren(h);
    expect(hinweis("clash")).toBeTruthy();
    expect(h.mock.requests.filter((r) => r.method === "POST" && r.path === "/me/events")).toEqual([]);
    expect(post(h)).toEqual([]);
  });

  it("nur ein Teilnehmer kommt dazu: nur die Einladung erfragen und verschicken", async () => {
    const { h, loesen, asked } = await serie();
    await loesen({ external: [GAST, { name: "Neu", email: "neu@extern.example" }] }, false);
    await leeren(h);
    expect(asked.flatMap((q) => q.an.map((a) => a.art))).toEqual(["invite"]);
    expect(Object.keys(patches(h)[0]!.body as object)).toEqual(["attendees"]);
    expect(post(h)).toEqual(["invite"]);
  });

  const absagen = (h: Harness, id: string) => h.change((d) => {
    aussenFreigeben(ID);
    deleteOccurrence(d, id);
  });
  const geloescht = (h: Harness) => h.mock.requests.filter((r) => r.method === "DELETE" && EVENT.test(r.path));
  const hinweis = (grund: string) => getHinweise().find((n) => n.key === "auftrag:kalender:" + grund);
  // Ein anderes Gerät hat für diesen Tag bereits eine Ausnahme, uns ist erst die Serie bekannt.
  function verschoben(h: Harness, plus = 1) {
    const m = remote(h), id = "verschoben", day = dayKey(tag(9));
    m._exceptions = { [day]: id };
    kalender(h).set(id, { ...structuredClone(m), id, type: "exception", seriesMasterId: m.id, recurrence: null,
      start: toGraphTime(zeit(9, 9 + plus)), end: toGraphTime(zeit(11, 9 + plus)), originalStart: zeit(9, 9) });
    return kalender(h).get(id)!;
  }

  it("verschobene Ausnahme am Ursprungstag gefunden und mit der richtigen ID geändert", async () => {
    const { h, loesen, einzeln } = await serie();
    const dort = verschoben(h);
    await loesen({ title: "Nur heute" });
    await leeren(h);
    expect(patches(h).map((r) => r.path)).toEqual(["/me/events/" + dort.id]);
    expect(einzeln().graph?.id).toBe(dort.id);
    expect(dort.start).toEqual(toGraphTime(zeit(9, 10)));
    expect(post(h)).toEqual(["update"]);
  });

  it("nur eine fremde Ausnahme am Zieltag: beim Ändern Konflikt, nie eine Neuanlage", async () => {
    const { h, loesen } = await serie();
    const dort = verschoben(h, 0);
    dort.originalStart = zeit(9, 8);
    await loesen({ title: "Nur heute" });
    await leeren(h);
    expect(hinweis("clash")).toBeTruthy();
    expect(h.mock.requests.filter((r) => r.method === "POST" || r.method === "PATCH")).toEqual([]);
    expect(post(h)).toEqual([]);
  });

  it("Absage ohne Treffer: Hinweis, kein Löschen und kein Konflikt am Stammtermin", async () => {
    const { h, occ } = await serie();
    outlook(h, { _cancelled: [dayKey(tag(9))] });
    await absagen(h, occ.id);
    await leeren(h);
    expect(hinweis("gone")).toBeTruthy();
    expect(termin(h).graph?.conflict).toBeUndefined();
    expect(geloescht(h)).toEqual([]);
    expect(post(h)).toEqual([]);
  });

  it("verschobene Ausnahme beim Absagen über den ursprünglichen Beginn finden", async () => {
    const { h, occ } = await serie();
    const dort = verschoben(h);
    await absagen(h, occ.id);
    await leeren(h);
    expect(geloescht(h).map((r) => r.path)).toEqual(["/me/events/" + dort.id]);
    expect(post(h)).toEqual(["cancel"]);
  });

  it("503 nach dem Lösen, Abgleich vor der Wiederholung: nur eine Ausnahme in beiden Kalendern", async () => {
    const { h, loesen, einzeln } = await serie();
    h.mock.inject({ method: "PATCH", path: EVENT, status: 503, after: true });
    await loesen({ title: "Neu" });
    await h.pull();
    await leeren(h);
    await h.pull();
    expect(ausnahmen(h)).toHaveLength(1);
    expect(einzeln().graph?.id).toBe(ausnahmen(h)[0]!.id);
    expect(h.store.getState().events.filter((e) => e.seriesId === ID)).toHaveLength(1);
    expect(patches(h)).toHaveLength(1);
    expect(post(h)).toEqual(["update"]);
  });

  it("bei der Absage zählt die Gästeliste der Ausnahme, bei Ablehnung geht keine Absage hinaus", async () => {
    const { h, occ, asked } = await serie({}, "skip");
    const dort = verschoben(h, 0);
    dort.attendees.push({ emailAddress: { address: "neu@extern.example" }, type: "required" });
    await absagen(h, occ.id);
    await leeren(h);
    expect(asked.map((q) => q.an)).toEqual([[expect.objectContaining({ email: "neu@extern.example", art: "cancel" })]]);
    expect(geloescht(h)).toEqual([]);
    expect(post(h)).toEqual([]);
  });

  it("neuer Gast vor dem Löschen: nach 412 nur die zusätzliche Absage erfragen", async () => {
    const { h, occ, asked } = await serie();
    let einmal = true;
    h.mock.inject({ method: "DELETE", path: EVENT, status: 500, when: () => {
      if (einmal) outlook(h, { attendees: [...remote(h).attendees, { emailAddress: { address: "neu@extern.example" } }] });
      einmal = false;
      return false;
    } });
    await absagen(h, occ.id);
    await leeren(h);
    expect(geloescht(h).map((r) => r.status)).toEqual([412, 204]);
    expect(asked.map((q) => q.an)).toEqual([[expect.objectContaining({ email: "neu@extern.example", art: "cancel" })]]);
    expect(post(h)).toEqual(["cancel", "cancel"]);
  });

  it("beim Lösen erst in Outlook eingeladener Gast: vor jeder Aktualisierung fragen", async () => {
    const { h, loesen, asked } = await serie({}, "skip");
    outlook(h, { attendees: [...remote(h).attendees, { emailAddress: { address: "neu@extern.example" } }] });
    await loesen({ title: "Nur heute" });
    await leeren(h);
    expect(asked.map((q) => q.an)).toEqual([[expect.objectContaining({ email: "neu@extern.example", art: "update" })]]);
    expect(patches(h)).toEqual([]);
    expect(post(h)).toEqual([]);
  });

  it("Online-Vorkommen: neuer Titel ohne Body, die Besprechungsdaten bleiben", async () => {
    const { h, loesen } = await serie({ online: true });
    const body = { contentType: "html", content: "<p>Einladung</p><div>Besprechungsdaten</div>" };
    outlook(h, { body });
    await loesen({ title: "Nur heute" });
    await leeren(h);
    expect(patches(h).map((r) => r.body)).toEqual([{ subject: "Nur heute" }]);
    expect(ausnahmen(h)[0]!.body).toEqual(body);
    expect(post(h)).toEqual(["update"]);
  });

  it("Online-Vorkommen: bei geändertem Text Konflikt und eigener Text zum Kopieren", async () => {
    const { h, loesen } = await serie({ online: true });
    await loesen({ description: "Mein neuer Text" });
    await leeren(h);
    expect(hinweis("clash")).toBeTruthy();
    expect(patches(h)).toEqual([]);
    expect(h.store.getState().graph?.notices?.find((n) => n.kind === "event")?.detail).toContain("Mein neuer Text");
    expect(post(h)).toEqual([]);
  });
});

describe("Post an tatsächliche Empfänger", () => {
  it("Titel geändert, erster Gast erst in Outlook hinzugekommen: vor dem Versand fragen, Nein gilt", async () => {
    const { h, aendern, asked } = await aufsetzen({ external: [] }, "skip");
    outlook(h, { attendees: [{ emailAddress: { address: GAST.email } }] });
    await aendern({ title: "Neue Fassung" });
    await leeren(h);
    expect(asked.map((q) => q.an)).toEqual([[expect.objectContaining({ email: GAST.email, art: "update" })]]);
    expect(patches(h)).toEqual([]);
    expect(post(h)).toEqual([]);
    expect(termin(h).title).toBe("Leseprobe");
  });

  it.each([true, false])("Pflicht/optional ändern (optional %s): nur die betroffene Person bekommt ein Update", async (optional) => {
    const { h, aendern, asked } = await aufsetzen({ external: [GAST, { name: "Zweiter", email: "zwei@extern.example" }], optional: optional ? [] : [GAST.email] });
    await aendern({ optional: optional ? [GAST.email] : [] }, false);
    await leeren(h);
    expect(asked.map((q) => q.an)).toEqual([[expect.objectContaining({ email: GAST.email, art: "update" })]]);
    expect(h.mock.post()).toEqual([expect.objectContaining({ an: GAST.email, art: "update" })]);
    expect(Object.keys(patches(h)[0]!.body as object)).toEqual(["attendees"]);
  });
});

describe("Online-Besprechungen", () => {
  it("erst in Outlook zur Online-Besprechung geworden: eigener Text bleibt auch nach dem Abgleich kopierbar", async () => {
    const { h, aendern } = await aufsetzen();
    outlook(h, { isOnlineMeeting: true, onlineMeeting: { joinUrl: "https://teams.example/beitritt" } });
    await aendern({ description: "Mein neuer Text" });
    await leeren(h);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(patches(h)).toEqual([]);
    await h.pull();
    const hinweis = h.store.getState().graph?.notices?.find((n) => n.kind === "event")!;
    expect(hinweis.detail).toContain("Mein neuer Text");
    expect(noticeText(hinweis)).toBe(`Beschreibung nicht gespeichert, in Outlook ändern: ${termin(h).title}`);
    expect(h.store.getState().sync.some((s) => s.text.includes("Mein neuer Text"))).toBe(false);
    expect(post(h)).toEqual([]);
  });

  it("Externer und App-Link: weder Text ersetzen noch Einladung senden", async () => {
    const { h, aendern } = await aufsetzen({ online: true, external: [], description: "Intern: bergwork://o/task?g=alt" });
    await aendern({ external: [GAST] });
    await leeren(h);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(h.store.getState().graph?.notices?.filter((n) => n.kind === "event" || n.kind === "eventHeld").map(noticeText)).toEqual([`Termin nicht gespeichert, in Outlook ändern: ${termin(h).title}`]);
    expect(patches(h)).toEqual([]);
    expect(post(h)).toEqual([]);
  });

  it("ohne Adresse hinzugefügt: die letzte Zeile würde den Online-Body ersetzen", async () => {
    const { h, aendern } = await aufsetzen({ online: true });
    await aendern({ extraAttendees: [{ name: "Stativ" }] });
    await leeren(h);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(patches(h)).toEqual([]);
    expect(h.store.getState().graph?.notices?.find((n) => n.kind === "event")?.detail).toContain("Stativ");
    expect(post(h)).toEqual([]);
  });

  it("erst beim zweiten Lesen online: nach 412 kein erneutes Schreiben des Textes", async () => {
    const { h, aendern } = await aufsetzen();
    dazwischen(h, () => outlook(h, { isOnlineMeeting: true }));
    await aendern({ description: "Mein neuer Text" });
    await leeren(h);
    expect(termin(h).graph?.conflict).toBeTruthy();
    expect(patches(h).map((r) => r.status)).toEqual([412]);
    expect(post(h)).toEqual([]);
  });
});
