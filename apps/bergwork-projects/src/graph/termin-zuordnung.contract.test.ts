// Projektzuordnung von Terminen gilt fürs ganze Team (Rückmeldung 23.11.2026, interne Notiz termin-zuordnung-team):
// zwei Personen am Mock-Mandanten – Alex organisiert (wie Florian), Jana ist eingeladen (wie Martin), keiner hat den
// Kalender freigegeben. Abgelegt wird in `.bergwork/termine.json` des Projektordners, Schlüssel = iCalUId.
// Robustheit je Fall: offline, abgebrochenes Schreiben, Drosselung, keine Schreibrechte, umbenannt/verschoben,
// Serie geändert, neues Projektmitglied, zwei PCs derselben Person, gleichzeitiges Schreiben.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { collectBlocks, defaultLayers } from "../features/calendar/model";
import { addDays, dayKey, startOfDay } from "../domain/dates";
import { updateEvent, updateEventScoped } from "../domain/calendar";
import { occurrenceId } from "../domain/calendar-series";
import type { CalendarEvent, EventLinkEntry, ID, State } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { createValidator } from "./mock/openapi";
import { drivePath, type Json } from "./mock/store";
import { PROP_PROJECT } from "./util";

afterAll(() => dumpRequests());

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const ALEX = mail("u-alex");
const JANA = mail("u-jana");
const LUKAS = mail("u-lukas");
const P1 = "p-sonnenhain";
const P2 = "p-waldterrassen";

type H = Awaited<ReturnType<typeof harness>>;

/** Warteschlange ganz abarbeiten (Wartezeiten nach Wiederholung übersprungen) */
async function settle(h: H) {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
/** Abruf wie im Takt: lesen, dann Nachträge übertragen, dann noch einmal lesen */
async function round(h: H) {
  await h.pull();
  await settle(h);
}

const tomorrow = (h: number, m = 0) => {
  const d = addDays(startOfDay(new Date()), 1);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

/** Mandant ohne Kalenderfreigaben, Einladungen werden zugestellt wie in Exchange */
function tenant() {
  const mock = createMockGraph({ validate: createValidator() });
  mock.tenant.deliverInvites = true;
  for (const p of people) {
    const box = mock.tenant.mailboxes.get(p.email.toLowerCase());
    if (box) box.calendarAccess = "denied";
  }
  return mock;
}

const me = (h: H) => h.store.getState().me;
const idOf = (h: H, email: string) => h.store.getState().people.find((p) => p.email.toLowerCase() === email.toLowerCase())!.id;
const byTitle = (h: H, title: string) => h.store.getState().events.find((e) => e.title === title && !e.linked);
const stubOf = (h: H, title: string) => h.store.getState().events.find((e) => e.title === title && e.linked);

/** termine.json eines Projekts direkt aus dem Mock */
function linkFile(mock: ReturnType<typeof createMockGraph>, s: State, projectId: ID): Record<string, EventLinkEntry> | null {
  const p = s.projects.find((x) => x.id === projectId)!;
  const d = mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  const item = drivePath(d, p.graph!.extra!.folderId!, ".bergwork/termine.json");
  if (!item?.content) return null;
  return (JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0)))) as { events: Record<string, EventLinkEntry> }).events;
}

/** Projekte, in denen alle drei Mitglied sind (Projektdatei wie nach „Mitglieder bearbeiten“) */
async function members(h: H, ...emails: string[]) {
  await h.change((d) => {
    const ids = emails.map((e) => d.people.find((p) => p.email.toLowerCase() === e.toLowerCase())!.id);
    for (const p of d.projects) if (p.id === P1 || p.id === P2) p.memberIds = ids.filter((x) => x !== p.ownerId);
  });
  await settle(h);
}

async function team() {
  const mock = tenant();
  const alex = await harness({ mock, user: ALEX, aussen: "send" });
  await settle(alex);
  await members(alex, ALEX, JANA, LUKAS);
  // Altbestand der Mitgliedsprojekte übernehmen (passiert beim ersten Abruf nach der Mitgliedschaft)
  await round(alex);
  const jana = await harness({ mock, user: JANA, aussen: "send" });
  await settle(jana);
  return { mock, alex, jana };
}

/** Alex legt einen Termin an (optional mit Jana eingeladen und Projekt) und überträgt ihn */
async function meeting(alex: H, title: string, opts: { with?: string[]; projectId?: ID; recurrence?: CalendarEvent["recurrence"]; start?: string; end?: string } = {}) {
  await alex.change((d) => {
    const attendeeIds = (opts.with ?? []).map((e) => d.people.find((p) => p.email.toLowerCase() === e.toLowerCase())!.id);
    d.events.push({ id: `ev-${title.replace(/\W/g, "")}`, ownerId: d.me, title, start: opts.start ?? tomorrow(9), end: opts.end ?? tomorrow(10), attendeeIds, ...(opts.projectId ? { projectId: opts.projectId } : {}), ...(opts.recurrence ? { recurrence: opts.recurrence } : {}) });
  });
  await settle(alex);
}

/** Schreibt etwas in einen fremden Kalender? (Regel: nie) */
const foreignWrites = (h: H, ownEmail: string) => h.mock.requests.filter((r) => r.method !== "GET" && /^\/users\/[^/]+\/(events|calendar)/i.test(r.path) && !r.path.toLowerCase().includes(encodeURIComponent(ownEmail).toLowerCase()));

afterEach(() => {
  Object.defineProperty(globalThis.navigator ?? {}, "onLine", { value: undefined, configurable: true });
});

describe("Terminzuordnung fürs Team: zwei Personen ohne Kalenderfreigabe", () => {
  it("Organisator ordnet zu → Teilnehmerin sieht das Projekt an ihrer eigenen Kopie; nichts in fremde Kalender", async () => {
    const { mock, alex, jana } = await team();
    mock.clearRequests();
    await meeting(alex, "Baubesprechung", { with: [JANA], projectId: P1 });
    const own = byTitle(alex, "Baubesprechung")!;
    expect(own.linkKey).toBeTruthy();
    // eigene Kopie trägt die Markierung wie bisher
    const g = mock.mailbox(ALEX).events.get(own.graph!.id)!;
    expect((g.singleValueExtendedProperties as Json[]).find((p) => p.id === PROP_PROJECT)?.value).toBe(P1);
    // gemeinsame Projektdaten: Eintrag unter der iCalUId
    expect(linkFile(mock, alex.store.getState(), P1)?.[own.linkKey!]).toMatchObject({ by: me(alex), title: "Baubesprechung", organizer: true });

    await round(jana);
    const copy = byTitle(jana, "Baubesprechung")!;
    expect(copy.isOrganizer).toBe(false);
    expect(copy.linkKey).toBe(own.linkKey);
    expect(copy.projectId).toBe(P1);
    expect(copy.projectConflict).toBeUndefined();
    // keine Kopie aus den Projektdaten zusätzlich (es gibt die eigene)
    expect(stubOf(jana, "Baubesprechung")).toBeUndefined();
    // Projektkalender der Teilnehmerin zeigt ihn
    const s = jana.store.getState();
    const blocks = collectBlocks(s, "project", P1, defaultLayers(s, "project"), startOfDay(new Date()), addDays(startOfDay(new Date()), 3), new Date());
    expect(blocks.some((b) => b.id === copy.id)).toBe(true);
    expect(foreignWrites(alex, ALEX)).toEqual([]);
    expect(foreignWrites(jana, JANA)).toEqual([]);
    // Janas Kopie in Outlook bleibt ohne fremde Markierung (ihre App schreibt nur, wenn sie selbst zuordnet)
    const janaCopy = mock.mailbox(JANA).events.get(copy.graph!.id)!;
    expect(janaCopy.singleValueExtendedProperties ?? []).toEqual([]);
  });

  it("eigener Termin ohne Teilnehmer: Mitglieder sehen Titel/Zeit im Projektkalender, private Termine nicht", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Planung allein", { projectId: P1 });
    // privat in Outlook (Bergwork setzt das nicht selbst): kein Titel in den Projektdaten
    await meeting(alex, "Arzttermin", { projectId: P1, start: tomorrow(14), end: tomorrow(15) });
    const priv = byTitle(alex, "Arzttermin")!;
    mock.mailbox(ALEX).events.get(priv.graph!.id)!.sensitivity = "private";
    await round(alex);
    const entry = linkFile(mock, alex.store.getState(), P1)![priv.linkKey!]!;
    expect(entry.title).toBeUndefined();
    expect(entry.start).toBeUndefined();

    await round(jana);
    const stub = stubOf(jana, "Planung allein")!;
    expect(stub).toMatchObject({ projectId: P1, readOnly: true, linked: true, ownerId: idOf(jana, ALEX), start: tomorrow(9), end: tomorrow(10) });
    expect(jana.store.getState().events.some((e) => e.linkKey === priv.linkKey)).toBe(false);
    const s = jana.store.getState();
    const from = startOfDay(new Date());
    const to = addDays(from, 3);
    expect(collectBlocks(s, "project", P1, defaultLayers(s, "project"), from, to, new Date()).some((b) => b.id === stub.id)).toBe(true);
    // nicht im Unternehmens-/eigenen Kalender (dort gälte die Freigabe)
    expect(collectBlocks(s, "company", null, defaultLayers(s, "company"), from, to, new Date()).some((b) => b.id === stub.id)).toBe(false);
    // nie nach Outlook (kein Anlegen beim nächsten Abgleich)
    jana.mock.clearRequests();
    await round(jana);
    expect(jana.mock.requests.filter((r) => r.method === "POST" && /\/events$/.test(r.path))).toEqual([]);
  });

  it("Serie: gilt für alle Vorkommen; ein einzelnes Vorkommen in ein anderes Projekt", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Jour fixe", { with: [JANA], projectId: P1, recurrence: { freq: "weekly", interval: 1 } });
    const master = byTitle(alex, "Jour fixe")!;
    await round(jana);
    const janaMaster = byTitle(jana, "Jour fixe")!;
    expect(janaMaster.recurrence).toBeTruthy();
    expect(janaMaster.projectId).toBe(P1);

    // Alex: nur das Vorkommen in drei Wochen → anderes Projekt
    const day = dayKey(addDays(new Date(master.start), 21));
    let detached = "";
    await alex.change((d) => void (detached = updateEventScoped(d, occurrenceId(master.id, day), { projectId: P2 }, "occurrence")));
    await settle(alex);
    const exc = alex.store.getState().events.find((e) => e.id === detached)!;
    expect(exc.linkKey).toBe(`${master.linkKey}@${exc.linkKey!.split("@").pop()}`);
    const p2 = linkFile(mock, alex.store.getState(), P2)!;
    expect(p2[exc.linkKey!]).toMatchObject({ by: me(alex) });
    // im Projekt der Serie für dieses Vorkommen gelöst, die Serie bleibt
    expect(linkFile(mock, alex.store.getState(), P1)![exc.linkKey!]).toMatchObject({ removed: true });
    expect(linkFile(mock, alex.store.getState(), P1)![master.linkKey!]).not.toHaveProperty("removed");

    await round(jana);
    const s = jana.store.getState();
    const janaExc = s.events.find((e) => e.linkKey === exc.linkKey && !e.linked)!;
    expect(janaExc.seriesId).toBe(byTitle(jana, "Jour fixe")!.id);
    expect(janaExc.projectId).toBe(P2);
    expect(byTitle(jana, "Jour fixe")!.projectId).toBe(P1);
    await round(alex);
    expect(alex.store.getState().events.find((e) => e.id === detached)!.projectId).toBe(P2);
  });

  it("Widerspruch: zwei Projekte → beide sichtbar, gleiche Entscheidung auf beiden Seiten, Auflösen durch Wahl", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Abstimmung", { with: [JANA] });
    await round(jana);
    // gleichzeitig: Alex → P1, Jana (an ihrer Kopie) → P2
    await alex.change((d) => updateEvent(d, d.events.find((e) => e.title === "Abstimmung")!.id, { projectId: P1 }));
    await jana.change((d) => updateEvent(d, d.events.find((e) => e.title === "Abstimmung")!.id, { projectId: P2 }));
    await settle(alex);
    await settle(jana);
    await round(alex);
    await round(jana);
    for (const h of [alex, jana]) {
      const e = byTitle(h, "Abstimmung")!;
      // früheste Zuordnung gilt (auf beiden Geräten gleich), die andere steht sichtbar dabei
      expect(e.projectId).toBe(P1);
      expect(e.projectConflict).toEqual([expect.objectContaining({ projectId: P2, by: idOf(h, JANA) })]);
      const s = h.store.getState();
      const from = startOfDay(new Date());
      expect(collectBlocks(s, "project", P2, defaultLayers(s, "project"), from, addDays(from, 3), new Date()).some((b) => b.id === e.id)).toBe(true);
    }
    // nichts still überschrieben: beide Einträge stehen in den Projektdaten
    const key = byTitle(alex, "Abstimmung")!.linkKey!;
    expect(linkFile(mock, alex.store.getState(), P1)![key]).not.toHaveProperty("removed");
    expect(linkFile(mock, alex.store.getState(), P2)![key]).not.toHaveProperty("removed");

    // Jana entscheidet sich bewusst für P2: aus P1 gelöst, für beide eindeutig
    await jana.change((d) => updateEvent(d, d.events.find((e) => e.title === "Abstimmung")!.id, { projectId: P2 }));
    await settle(jana);
    await round(alex);
    await round(jana);
    for (const h of [alex, jana]) {
      const e = byTitle(h, "Abstimmung")!;
      expect(e.projectId).toBe(P2);
      expect(e.projectConflict).toBeUndefined();
    }
  });

  it("Lösen gilt für alle – auch gegen eine alte Markierung in der Kopie der Teilnehmerin", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Begehung", { with: [JANA], projectId: P1 });
    await round(jana);
    // Jana ordnet ihre Kopie selbst auch P1 zu (Markierung in ihrer Kopie)
    await jana.change((d) => updateEvent(d, d.events.find((e) => e.title === "Begehung")!.id, { projectId: undefined }));
    await jana.change((d) => updateEvent(d, d.events.find((e) => e.title === "Begehung")!.id, { projectId: P1 }));
    await settle(jana);
    const janaGid = byTitle(jana, "Begehung")!.graph!.id;
    expect((mock.mailbox(JANA).events.get(janaGid)!.singleValueExtendedProperties as Json[]).find((p) => p.id === PROP_PROJECT)?.value).toBe(P1);

    await alex.change((d) => updateEvent(d, d.events.find((e) => e.title === "Begehung")!.id, { projectId: undefined }));
    await settle(alex);
    await round(jana);
    await round(jana);
    expect(byTitle(jana, "Begehung")!.projectId).toBeUndefined();
    await round(alex);
    expect(byTitle(alex, "Begehung")!.projectId).toBeUndefined();
    expect(linkFile(mock, alex.store.getState(), P1)![byTitle(alex, "Begehung")!.linkKey!]).toMatchObject({ removed: true, by: me(alex) });
  });

  it("Altbestand: Zuordnungen in Outlook werden beim ersten Abruf einmal übernommen", async () => {
    const mock = tenant();
    // vor der neuen Fassung zugeordnet: Markierung in Alex' Kalender, keine termine.json
    const alex = await harness({ mock, user: ALEX, aussen: "send" });
    await settle(alex);
    // Mitgliedschaft wie im echten Mandanten (die Beispiel-Projektdateien führen die Beispiel-Kennungen)
    await members(alex, ALEX, JANA, LUKAS);
    await round(alex);
    const s = alex.store.getState();
    const legacy = s.events.filter((e) => e.ownerId === s.me && e.graph && e.linkKey && !e.seriesId && (e.ownProject === P1 || e.ownProject === P2));
    expect(legacy.length).toBeGreaterThan(0);
    for (const e of legacy) expect(linkFile(mock, s, e.ownProject!)?.[e.linkKey!], e.title).toMatchObject({ by: s.me });
    // danach nichts mehr zu tun (kein erneutes Schreiben)
    mock.clearRequests();
    await round(alex);
    await round(alex);
    expect(mock.requests.filter((r) => r.method === "PUT" && r.path.includes("termine.json"))).toEqual([]);
    // Jana (Mitglied, ohne Freigabe) sieht sie im Projektkalender
    const jana = await harness({ mock, user: JANA, aussen: "send" });
    await settle(jana);
    for (const e of legacy.filter((x) => !x.private && x.attendeeIds.length === 0)) expect(jana.store.getState().events.some((y) => y.linkKey === e.linkKey && y.projectId === e.ownProject), e.title).toBe(true);
  });
});

describe("Terminzuordnung: robust", () => {
  it("offline zugeordnet: bleibt lokal stehen, ein Abruf dazwischen setzt nichts zurück, danach für alle", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Vermessung Nord", { with: [JANA] });
    Object.defineProperty(globalThis.navigator, "onLine", { value: false, configurable: true });
    await alex.change((d) => updateEvent(d, d.events.find((e) => e.title === "Vermessung Nord")!.id, { projectId: P1 }));
    expect(alex.sync.queue.ops.some((o) => o.kind === "eventLink.set")).toBe(true);
    // Lesen klappt (z. B. kurz Netz), Schreiben wartet noch: der Abruf überschreibt die eigene Änderung nicht
    await alex.pull();
    expect(byTitle(alex, "Vermessung Nord")!.projectId).toBe(P1);
    Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
    await settle(alex);
    await round(jana);
    expect(byTitle(jana, "Vermessung Nord")!.projectId).toBe(P1);
    expect(linkFile(mock, alex.store.getState(), P1)![byTitle(alex, "Vermessung Nord")!.linkKey!]).toBeTruthy();
  });

  it("abgebrochenes Schreiben (Antwort ging verloren) und Drosselung: wiederholt, genau ein Eintrag", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Grenztermin", { with: [JANA] });
    mock.inject({ method: "PUT", path: /termine\.json/, status: 504, after: true });
    mock.inject({ method: "GET", path: /termine\.json\?\$select=id,eTag/, status: 429, retryAfter: 1, times: 1 });
    await alex.change((d) => updateEvent(d, d.events.find((e) => e.title === "Grenztermin")!.id, { projectId: P1 }));
    await settle(alex);
    expect(alex.sync.queue.size).toBe(0);
    const key = byTitle(alex, "Grenztermin")!.linkKey!;
    expect(linkFile(mock, alex.store.getState(), P1)![key]).toMatchObject({ by: me(alex) });
    await round(jana);
    expect(byTitle(jana, "Grenztermin")!.projectId).toBe(P1);
  });

  it("keine Schreibrechte auf die Projektdaten: eigene Kopie behält die Zuordnung, Hinweis am Termin, kein Dauerversuch", async () => {
    const { mock, alex } = await team();
    await meeting(alex, "Abnahme", { with: [JANA] });
    mock.inject({ method: "PUT", path: /termine\.json/, status: 403, times: 50 });
    await alex.change((d) => updateEvent(d, d.events.find((e) => e.title === "Abnahme")!.id, { projectId: P1 }));
    await settle(alex);
    let e = byTitle(alex, "Abnahme")!;
    expect(e.projectId).toBe(P1);
    expect(e.linkError).toMatchObject({ projectId: P1 });
    expect((mock.mailbox(ALEX).events.get(e.graph!.id)!.singleValueExtendedProperties as Json[]).find((p) => p.id === PROP_PROJECT)?.value).toBe(P1);
    expect(alex.store.getState().sync.some((x) => x.text.includes("termine.json"))).toBe(true);
    // weitere Abrufe: Zuordnung bleibt, nicht jede Minute erneut versucht
    mock.clearRequests();
    await round(alex);
    await round(alex);
    e = byTitle(alex, "Abnahme")!;
    expect(e.projectId).toBe(P1);
    expect(mock.requests.filter((r) => r.method === "PUT" && r.path.includes("termine.json"))).toEqual([]);
  });

  it("in Outlook umbenannt und verschoben, Serie geändert: Zuordnung bleibt, Titel/Zeit wandern mit", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Konzept", { projectId: P1 });
    await meeting(alex, "Wochenplanung", { projectId: P1, recurrence: { freq: "weekly", interval: 1 }, start: tomorrow(8), end: tomorrow(8, 30) });
    await round(jana);
    expect(stubOf(jana, "Konzept")).toBeTruthy();
    const single = mock.mailbox(ALEX).events.get(byTitle(alex, "Konzept")!.graph!.id)!;
    single.subject = "Konzept (neu)";
    single.start = { dateTime: tomorrow(11).replace(/Z$/, ""), timeZone: "UTC" };
    single.end = { dateTime: tomorrow(12).replace(/Z$/, ""), timeZone: "UTC" };
    const series = mock.mailbox(ALEX).events.get(byTitle(alex, "Wochenplanung")!.graph!.id)!;
    series.recurrence = { ...series.recurrence, pattern: { ...series.recurrence.pattern, interval: 2 } };
    await round(alex);
    expect(byTitle(alex, "Konzept (neu)")!.projectId).toBe(P1);
    await round(jana);
    const stub = stubOf(jana, "Konzept (neu)")!;
    expect(stub).toMatchObject({ projectId: P1, start: tomorrow(11), end: tomorrow(12) });
    expect(stubOf(jana, "Konzept")).toBeUndefined();
    expect(stubOf(jana, "Wochenplanung")!.recurrence).toMatchObject({ freq: "weekly", interval: 2 });
    // wer wann zugeordnet hat, bleibt beim Auffrischen
    const key = byTitle(alex, "Konzept (neu)")!.linkKey!;
    expect(linkFile(mock, alex.store.getState(), P1)![key]!.by).toBe(me(alex));
  });

  it("neues Projektmitglied sieht sofort alles; Nicht-Mitglieder sehen keine Termine aus den Projektdaten", async () => {
    const { mock, alex } = await team();
    await meeting(alex, "Ortstermin", { projectId: P1 });
    await meeting(alex, "Kick-off", { with: [LUKAS], projectId: P1 });
    // Lukas war schon Mitglied (team()) – neues Gerät/erste Anmeldung
    const lukas = await harness({ mock, user: LUKAS, aussen: "send" });
    await settle(lukas);
    expect(stubOf(lukas, "Ortstermin")?.projectId).toBe(P1);
    expect(byTitle(lukas, "Kick-off")?.projectId).toBe(P1);
    // Mitglieder neu ohne Lukas: keine Termine mehr aus den Projektdaten; wieder aufgenommen: wieder da
    await members(alex, ALEX, JANA);
    await round(lukas);
    expect(stubOf(lukas, "Ortstermin")).toBeUndefined();
    // eigene Kopie behält das Projekt (sie gehört zu seiner Einladung)
    expect(byTitle(lukas, "Kick-off")?.projectId).toBe(P1);
    await members(alex, ALEX, JANA, LUKAS);
    await round(lukas);
    expect(stubOf(lukas, "Ortstermin")?.projectId).toBe(P1);
  });

  it("zwei PCs derselben Person: Zuordnen/Lösen kommt an, Übernahme schreibt nur einmal", async () => {
    const { mock, alex } = await team();
    const pc2 = await harness({ mock, user: ALEX, aussen: "send" });
    mock.clearRequests();
    await settle(pc2);
    // Altbestand hat PC 1 schon übernommen: PC 2 schreibt nichts nach
    expect(mock.requests.filter((r) => r.method === "PUT" && r.path.includes("termine.json"))).toEqual([]);
    await meeting(alex, "Statusrunde", { with: [JANA], projectId: P1 });
    await round(pc2);
    expect(byTitle(pc2, "Statusrunde")!.projectId).toBe(P1);
    await pc2.change((d) => updateEvent(d, d.events.find((e) => e.title === "Statusrunde")!.id, { projectId: undefined }));
    await settle(pc2);
    await round(alex);
    expect(byTitle(alex, "Statusrunde")!.projectId).toBeUndefined();
    await round(pc2);
    expect(byTitle(pc2, "Statusrunde")!.projectId).toBeUndefined();
  });

  it("termine.json gelöscht (z. B. Ordner .bergwork): aus dem bekannten Stand wiederhergestellt", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "Nachbarschaftstermin", { projectId: P1 });
    await round(jana);
    const key = byTitle(alex, "Nachbarschaftstermin")!.linkKey!;
    const p = alex.store.getState().projects.find((x) => x.id === P1)!;
    const d = mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    d.items.delete(drivePath(d, p.graph!.extra!.folderId!, ".bergwork/termine.json")!.id);
    // Jana (ohne eigene Markierung) stellt wieder her
    await round(jana);
    expect(linkFile(mock, alex.store.getState(), P1)?.[key]).toMatchObject({ by: me(alex), title: "Nachbarschaftstermin" });
    expect(stubOf(jana, "Nachbarschaftstermin")?.projectId).toBe(P1);
  });

  it("gleichzeitig geschrieben (412): beide Zuordnungen bleiben erhalten", async () => {
    const { mock, alex, jana } = await team();
    await meeting(alex, "A1", { with: [JANA] });
    await meeting(alex, "A2", { with: [JANA] });
    await round(jana);
    mock.inject({ method: "PUT", path: /termine\.json/, status: 412, times: 1 });
    await alex.change((d) => updateEvent(d, d.events.find((e) => e.title === "A1")!.id, { projectId: P1 }));
    await jana.change((d) => updateEvent(d, d.events.find((e) => e.title === "A2")!.id, { projectId: P1 }));
    await settle(alex);
    await settle(jana);
    const file = linkFile(mock, alex.store.getState(), P1)!;
    expect(file[byTitle(alex, "A1")!.linkKey!]).toMatchObject({ by: me(alex) });
    expect(file[byTitle(alex, "A2")!.linkKey!]).toMatchObject({ by: me(jana) });
  });
});
