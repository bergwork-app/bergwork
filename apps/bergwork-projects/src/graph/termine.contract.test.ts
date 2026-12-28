// Termine im echten Modus (Mock-Graph): Kontakte/Adressen als Teilnehmer mit echter Einladung und Antwortstatus,
// Teilnehmer ohne Mailadresse („Auto“), Teams-Besprechung mit Link, optionale Teilnehmer bleiben optional,
// Kollegen-Kalender mit Freigabe-Status (nicht freigegeben / nur lesen).

import { afterAll, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";
import { addContact, attendeeEntries } from "../domain/attendees";
import { createContact } from "../domain/contacts";
import { toggleCalendar } from "../domain/onboarding-setup";
import { PROP_EXTRA_ATTENDEES } from "./util";
import { getSchedule } from "./schedule";

afterAll(() => dumpRequests());

const sent = (h: Awaited<ReturnType<typeof harness>>, method: string, pattern: RegExp) => h.mock.requests.filter((r) => r.method === method && pattern.test(r.path));
const tomorrow = (h: number) => {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(h, 0, 0, 0);
  return d.toISOString();
};

describe("Termine: Teilnehmer und Einladungen", () => {
  it("Kolleg:in, Adresse und Kontakt ohne Mailadresse; Teams-Link; Antworten kommen zurück", async () => {
    // Nutzer hat ausdrücklich gesendet (Rückfrage „Senden“, domain/aussen.ts)
    const h = await harness({ aussen: "send" });
    const s0 = h.store.getState();
    const colleague = s0.people.find((p) => p.id !== s0.me && p.email)!;
    h.mock.clearRequests();
    await h.change((d) => {
      const auto = createContact(d, { name: "Auto" });
      d.events.push({ id: "ev-team", ownerId: d.me, title: "Baustellentermin", start: tomorrow(9), end: tomorrow(10), attendeeIds: [colleague.id], external: [{ name: "Bauherr Meier", email: "meier@example.org" }], optional: ["meier@example.org"], online: true, description: "Treffpunkt Tor 2" });
      const ev = d.events.find((x) => x.id === "ev-team")!;
      Object.assign(ev, addContact(d, ev, d.contacts.find((c) => c.id === auto)!));
    });
    const post = sent(h, "POST", /^\/me\/events$/);
    expect(post).toHaveLength(1);
    const body = post[0]!.body as Record<string, any>;
    // echte Einladung: Adressen als Teilnehmer, optional bleibt optional, Teams über teamsForBusiness
    expect(body.attendees).toEqual([
      { emailAddress: { name: colleague.name, address: colleague.email }, type: "required" },
      { emailAddress: { name: "Bauherr Meier", address: "meier@example.org" }, type: "optional" },
    ]);
    expect(body).toMatchObject({ isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" });
    // „Auto“ ohne Adresse: keine Einladung, aber sichtbar – Eigenschaft für Bergwork, Zeile für Outlook
    expect(body.body.content).toBe("Treffpunkt Tor 2\n\nMit dabei (ohne Einladung): Auto");
    expect(body.singleValueExtendedProperties).toEqual(expect.arrayContaining([expect.objectContaining({ id: PROP_EXTRA_ATTENDEES })]));

    // Outlook: Meier sagt zu, Kollegin sagt ab
    const gid = h.store.getState().events.find((e) => e.id === "ev-team")!.graph!.id;
    const g = h.mock.mailbox(s0.people.find((p) => p.id === s0.me)!.email).events.get(gid)!;
    g.attendees = g.attendees.map((a: any) => ({ ...a, status: { response: a.emailAddress.address === "meier@example.org" ? "accepted" : "declined" } }));
    await h.pull();
    const ev = h.store.getState().events.find((e) => e.id === "ev-team")!;
    expect(ev.joinUrl).toMatch(/^https:\/\/teams\.microsoft\.com\//);
    expect(ev.description).toBe("Treffpunkt Tor 2");
    expect(ev.extraAttendees?.map((x) => x.name)).toEqual(["Auto"]);
    expect(ev.extraAttendees?.[0]?.contactId).toBeTruthy();
    expect(ev.optional).toEqual(["meier@example.org"]);
    const entries = attendeeEntries(h.store.getState(), ev);
    expect(entries.map((e) => [e.name, e.kind, e.response ?? null])).toEqual([
      [colleague.name, "person", "declined"],
      ["Bauherr Meier", "address", "accepted"],
      ["Auto", "extra", null],
    ]);

    // Teilnehmer ohne Adresse entfernen: Beschreibung ohne Zeile, Eigenschaft leer. Bei einem Teams-Termin nähme ein
    // Klartext-Body die Beitrittsdaten mit (#417 P4): nichts senden, Hinweis „in Outlook bearbeiten“
    h.mock.clearRequests();
    const bodyVorher = structuredClone(g.body);
    await h.change((d) => void delete d.events.find((e) => e.id === "ev-team")!.extraAttendees);
    expect(sent(h, "PATCH", /^\/me\/events\//)).toHaveLength(0);
    expect(g.body).toEqual(bodyVorher);
    expect(h.store.getState().events.find((e) => e.id === "ev-team")!.graph?.conflict?.text).toMatch(/Outlook/);
  });

  it("Kopie einer Eingeladenen ohne Bergwork-Eigenschaft: Namen aus der Beschreibung, Beschreibung ohne Zeile", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const me = s0.people.find((p) => p.id === s0.me)!;
    const mb = h.mock.mailbox(me.email);
    mb.events.set("AAMkAD-evt-gast", {
      id: "AAMkAD-evt-gast", subject: "Vermessung Nord", start: { dateTime: tomorrow(13).replace(/Z$/, ""), timeZone: "UTC" }, end: { dateTime: tomorrow(14).replace(/Z$/, ""), timeZone: "UTC" },
      isAllDay: false, type: "singleInstance", isOrganizer: false, responseStatus: { response: "notResponded" }, changeKey: "x", isCancelled: false,
      organizer: { emailAddress: { address: "chef@example.org" } }, attendees: [{ emailAddress: { name: me.name, address: me.email }, type: "required", status: { response: "none" } }],
      body: { contentType: "text", content: "Bitte Stativ mitnehmen\n\nMit dabei (ohne Einladung): Auto, Tachymeter" },
    });
    await h.pull();
    const ev = h.store.getState().events.find((e) => e.graph?.id === "AAMkAD-evt-gast")!;
    expect(ev.description).toBe("Bitte Stativ mitnehmen");
    expect(ev.extraAttendees).toEqual([{ name: "Auto" }, { name: "Tachymeter" }]);
    expect(ev.isOrganizer).toBe(false);
  });
});

describe("Kollegen-Kalender mit Freigabe-Status", () => {
  it("nicht freigegeben → „denied“ statt still leer; nur lesen → Termine schreibgeschützt", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const [a, b] = s0.people.filter((p) => p.id !== s0.me && p.email);
    h.mock.mailbox(a!.email).calendarAccess = "denied";
    h.mock.mailbox(b!.email).calendarAccess = "read";
    const mbB = h.mock.mailbox(b!.email);
    mbB.events.set("AAMkAD-evt-b", { id: "AAMkAD-evt-b", subject: "Außendienst", start: { dateTime: tomorrow(8).replace(/Z$/, ""), timeZone: "UTC" }, end: { dateTime: tomorrow(12).replace(/Z$/, ""), timeZone: "UTC" }, isAllDay: false, type: "singleInstance", isOrganizer: true, changeKey: "x", isCancelled: false, attendees: [] });
    await h.change((d) => {
      toggleCalendar(d, a!.id, true);
      toggleCalendar(d, b!.id, true);
    });
    await h.pull();
    const s = h.store.getState();
    expect(s.graph?.calendarAccess).toMatchObject({ [a!.id]: "denied", [b!.id]: "read" });
    const ev = s.events.find((e) => e.graph?.id === "AAMkAD-evt-b")!;
    expect(ev.ownerId).toBe(b!.id);
    expect(ev.readOnly).toBe(true);
    // freigeben → beim nächsten Abruf bearbeitbar
    h.mock.mailbox(b!.email).calendarAccess = "edit";
    await h.pull();
    expect(h.store.getState().events.find((e) => e.graph?.id === "AAMkAD-evt-b")!.readOnly).toBeUndefined();
    expect(h.store.getState().graph?.calendarAccess?.[b!.id]).toBe("edit");
  });
});

describe("Frei/Gebucht ohne Kalenderfreigabe (getSchedule)", () => {
  it("liefert belegte Zeiten auch ohne Freigabe; unbekannte Adressen ehrlich als Fehler", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const a = s0.people.find((p) => p.id !== s0.me && p.email)!;
    const mb = h.mock.mailbox(a.email);
    mb.calendarAccess = "denied";
    mb.events.set("AAMkAD-evt-s", { id: "AAMkAD-evt-s", subject: "Privat", start: { dateTime: tomorrow(10).replace(/Z$/, ""), timeZone: "UTC" }, end: { dateTime: tomorrow(11).replace(/Z$/, ""), timeZone: "UTC" }, isAllDay: false, type: "singleInstance", showAs: "oof", changeKey: "x", isCancelled: false, attendees: [] });
    const from = new Date(tomorrow(0));
    const r = await getSchedule(h.sync.transport, [a.email, "fremd@example.org"], from, new Date(from.getTime() + 86_400_000));
    expect(r[0]!.email).toBe(a.email);
    expect(r[0]!.busy).toContainEqual({ start: new Date(tomorrow(10)).getTime(), end: new Date(tomorrow(11)).getTime(), showAs: "oof" });
    expect(r[1]).toMatchObject({ email: "fremd@example.org", error: "ErrorMailRecipientNotFound" });
    expect(h.mock.violations).toEqual([]);
  });
});

describe("f{} im echten Modus (Rückmeldung 20.11.)", () => {
  it("ich.* aus dem Microsoft-365-Konto, Projekt ohne Nummer und Rolle ohne Person ergeben sichtbare Lücken", async () => {
    const { instantiate, describeToken, tokenGaps } = await import("../domain/templates");
    const { filledMarks } = await import("../domain/refill");
    const h = await harness();
    const s0 = h.store.getState();
    const meUser = [...h.mock.tenant.users.values()].find((u) => u.mail === s0.people.find((p) => p.id === s0.me)!.email)!;
    const tpl = s0.templates.find((t) => t.mailDrafts.some((d) => d.subject.includes("f{")))!;
    let id = "";
    await h.change((d) => void (id = instantiate(d, { templateId: tpl.id, name: "Neubau Kita", number: "", ownerId: d.me, noFolder: true })));
    const s = h.store.getState();
    const project = s.projects.find((p) => p.id === id)!;
    expect(project.number).toBe("");
    const ctx = { project, state: s };
    expect(describeToken("ich.name", ctx)).toMatchObject({ status: "ok", value: meUser.displayName });
    expect(describeToken("ich.email", ctx)).toMatchObject({ status: "ok", value: meUser.mail });
    expect(describeToken("ich.telefon", ctx).value).toBe(meUser.businessPhones?.[0] ?? "");
    expect(describeToken("projekt.nummer", ctx)).toMatchObject({ status: "empty", origin: { kind: "project", field: "number" } });
    // Titel ohne Nummer: keine verirrten Trennzeichen
    expect(describeToken("projekt.titel", ctx).value).toBe("Neubau Kita");
    const draft = s.mails.find((m) => m.isDraft && m.templateSource && s.conversations[m.conversationId] === id)!;
    // Lücken bleiben im Entwurf sichtbar (Senden ist gesperrt, bis sie gefüllt sind), Werte sind markiert
    const gaps = tokenGaps(draft.body, ctx).map((g) => g.info.key);
    expect(gaps).toContain("project.number");
    expect(gaps.some((k) => k.startsWith("roles."))).toBe(true);
    const marks = filledMarks(draft.templateSource!.body, draft.templateSource!.filled!.body, draft.body);
    expect(marks.map((m) => m.token)).toEqual(expect.arrayContaining(["ich.name", "unternehmen.name"]));
    expect(draft.body.slice(marks.find((m) => m.token === "ich.name")!.start, marks.find((m) => m.token === "ich.name")!.end)).toBe(meUser.displayName);
  });
});

describe("Kalenderfarbe aus Outlook als Startwert", () => {
  it("Farbe des eigenen und eines eingebundenen Kalenders kommt an der Person an", async () => {
    const { calendarColors } = await import("../domain/calendar-colors");
    const h = await harness();
    const s0 = h.store.getState();
    const me = s0.people.find((p) => p.id === s0.me)!;
    const other = s0.people.find((p) => p.id !== s0.me && p.email)!;
    h.mock.mailbox(me.email).calendarColor = "lightGreen";
    h.mock.mailbox(other.email).calendarColor = "lightPink";
    await h.change((d) => toggleCalendar(d, other.id, true));
    await h.pull();
    const s = h.store.getState();
    expect(s.people.find((p) => p.id === s.me)!.calendarColor).toBe("green");
    expect(calendarColors(s).get(other.id)).toEqual({ color: "pink", source: "outlook" });
    expect(h.mock.violations).toEqual([]);
  });
});

describe("Termin abhaken und Verknüpfung Mail ↔ Termin (Rückmeldung 20.11.)", () => {
  it("abgehakt zählt nicht mehr offen; aus Mail bleibt verknüpft – beides über Outlook auf dem nächsten Gerät", async () => {
    const { addEvent, setEventDone } = await import("../domain/calendar");
    const { eventFromConversation } = await import("../domain/dnd");
    const { openCountOf } = await import("../domain/selectors");
    const h = await harness();
    const s0 = h.store.getState();
    const projectId = s0.projects.find((p) => !p.archived)!.id;
    const conv = Object.keys(s0.conversations).find((c) => s0.conversations[c] === projectId)!;
    const t1 = new Date(Date.now() + 26 * 3_600_000);
    let fromMail = "";
    let plain = "";
    await h.change((d) => {
      fromMail = eventFromConversation(d, conv, t1)!;
      plain = addEvent(d, { title: "Abnahme", start: new Date(t1.getTime() + 7_200_000).toISOString(), end: new Date(t1.getTime() + 10_800_000).toISOString(), projectId });
    });
    expect(h.store.getState().events.find((e) => e.id === fromMail)!.fromConversation).toBe(conv);
    // gezählt an seinem Tag (Variante B): während „Abnahme“ läuft
    const onDay = new Date(t1.getTime() + 7_260_000);
    const open = openCountOf(h.store.getState(), projectId, "personal", onDay).events;
    await h.change((d) => setEventDone(d, plain, true));
    expect(openCountOf(h.store.getState(), projectId, "personal", onDay).events).toBe(open - 1);
    // zweites Gerät desselben Kontos: liest Abgehakt und Herkunft aus Outlook
    const h2 = await harness({ mock: h.mock });
    const s2 = h2.store.getState();
    const gid = (id: string) => h.store.getState().events.find((e) => e.id === id)!.graph!.id;
    expect(s2.events.find((e) => e.graph?.id === gid(plain))!.doneAt).toBeTruthy();
    expect(s2.events.find((e) => e.graph?.id === gid(fromMail))!.fromConversation).toBe(conv);
    // wieder öffnen
    await h.change((d) => setEventDone(d, plain, false));
    expect(openCountOf(h.store.getState(), projectId, "personal", onDay).events).toBe(open);
    expect(h.mock.violations).toEqual([]);
  });

  it("Serie: abgehakt wird nur das Vorkommen – über Outlook auf dem nächsten Gerät (0.1.17)", async () => {
    const { addEvent, setEventDone } = await import("../domain/calendar");
    const { eventById, occurrenceId } = await import("../domain/calendar-series");
    const { currentOccurrence } = await import("../domain/recurrence");
    const { openCountOf } = await import("../domain/selectors");
    const { dayKey } = await import("../domain/dates");
    const h = await harness();
    const projectId = h.store.getState().projects.find((p) => !p.archived)!.id;
    const start = new Date(Date.now() + 26 * 3_600_000);
    let id = "";
    await h.change((d) => void (id = addEvent(d, { title: "Jour fixe", start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), projectId, recurrence: { freq: "weekly", interval: 1 } })));
    const onDay = new Date(start.getTime() + 60_000);
    const open = openCountOf(h.store.getState(), projectId, "personal", onDay).events;
    const first = currentOccurrence(h.store.getState().events.find((e) => e.id === id)!, new Date())!;
    await h.change((d) => setEventDone(d, first.id, true));
    expect(openCountOf(h.store.getState(), projectId, "personal", onDay).events).toBe(open - 1);
    const day = dayKey(first.start);
    const next = dayKey(new Date(new Date(first.start).getTime() + 7 * 86_400_000));
    // zweites Gerät: dieses Vorkommen abgehakt, das nächste offen, die Serie nicht als Ganzes
    const h2 = await harness({ mock: h.mock });
    const s2 = h2.store.getState();
    const master = s2.events.find((e) => e.graph?.id === h.store.getState().events.find((e) => e.id === id)!.graph!.id)!;
    expect(master.doneAt).toBeUndefined();
    expect(Object.keys(master.doneDays ?? {})).toEqual([day]);
    expect(eventById(s2, occurrenceId(master.id, day))!.doneAt).toBeTruthy();
    expect(eventById(s2, occurrenceId(master.id, next))!.doneAt).toBeUndefined();
    await h.change((d) => setEventDone(d, first.id, false));
    expect(openCountOf(h.store.getState(), projectId, "personal", onDay).events).toBe(open);
    expect(h.mock.violations).toEqual([]);
  });
});
