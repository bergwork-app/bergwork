// 0.1.17: vier Fehler der Terminzählung (Konzept projects-konzepte/zaehlgewicht.md, Befund 1–4), Zählregel unverändert
// (ein Termin zählt, bis er vorbei oder abgehakt ist). Uhr gestellt, Ortszeit; Mittwoch 18.11.2026 = Wochenmitte.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { produce as storeProduce } from "../store/patches";
import type { CalendarEvent, State } from "./types";
import { seed } from "./seed";
import { setEventDone } from "./calendar";
import { detachOccurrence, eventById, occurrenceId } from "./calendar-series";
import { currentOccurrence, eventDone } from "./recurrence";
import { myEventsState, nextEventCountChange, nextEventOf, openCountOf, openEventsOf, personalGroup, type EventCountMode } from "./selectors";
import { updatePersonalSetup } from "./onboarding";
import { computeDigest } from "./digest-compute";
import { digestKey, fromDigest, setBootDigest } from "./digest";

const P = "p-zaehltest";
/** Ortszeit (Monat 1–12) */
const at = (y: number, m: number, d: number, h = 0, min = 0, sec = 0) => new Date(y, m - 1, d, h, min, sec);
const iso = (d: Date) => d.toISOString();
/** Änderung wie im Store (neue Objekte für Geändertes, gemerkte Werte bleiben je Objekt gültig) */
const produce = (st: State, fn: (d: State) => void): State => storeProduce(st, fn).next;

let s: State;

function clock(d: Date) {
  vi.setSystemTime(d);
  return d;
}

/**
 * Leeres eigenes Projekt (keine Aufgaben, keine Mails) mit den gegebenen Terminen. Befund 1–4 prüfen die Regel „zählt,
 * bis er vorbei ist“ – seit Variante B die Einstellung „sofort“; Variante B selbst prüft unten „am Tag“.
 */
function withEvents(events: Partial<CalendarEvent>[], mode: EventCountMode = "now"): State {
  const base = structuredClone(s.projects[0]!);
  return produce(s, (d) => {
    updatePersonalSetup(d, { eventCount: mode === "day" ? undefined : mode });
    d.projects.push({ ...base, id: P, name: "Zähltest", archived: false });
    for (const [i, e] of events.entries()) d.events.push({ id: `zt-${i}`, ownerId: d.me, title: `T${i}`, start: "", end: "", attendeeIds: [], response: "accepted", projectId: P, ...e } as CalendarEvent);
  });
}

/** Jour fixe: jeden Montag 09:00–10:00 seit dem 26.10.2026, ohne Ende */
const jourFixe = (extra: Partial<CalendarEvent> = {}): Partial<CalendarEvent> => ({ id: "jf", title: "Jour fixe", start: iso(at(2026, 10, 26, 9)), end: iso(at(2026, 10, 26, 10)), recurrence: { freq: "weekly", interval: 1 }, ...extra });

const count = (st: State, now: Date, scope: "personal" | "company" = "personal") => openCountOf(st, P, scope, now).events;
const done = (st: State, id: string, v: boolean, now: Date) => produce(st, (d) => setEventDone(d, id, v, now));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock(at(2026, 11, 18, 12));
  s = seed();
});
afterEach(() => {
  setBootDigest({}, null, () => false);
  vi.useRealTimers();
});

describe("Befund 1: Serie ohne Ende zählt nicht mehr für immer", () => {
  it("zählt mit ihrem aktuellen Vorkommen – abgehakt bis zu dessen Ende 0, danach das nächste", () => {
    let st = withEvents([jourFixe()]);
    const wed = at(2026, 11, 18, 12);
    expect(count(st, wed)).toBe(1);
    expect(currentOccurrence(st.events.find((e) => e.id === "jf")!, wed)!.id).toBe(occurrenceId("jf", "2026-11-23"));
    // Abhaken über die Serie selbst meint ihr aktuelles Vorkommen (Mo 23.11.)
    st = done(st, "jf", true, wed);
    expect(count(st, wed)).toBe(0);
    expect(myEventsState(st, P, wed)).toBe("planned"); // das nächste offene (30.11.) steht als Datum da
    expect(count(st, at(2026, 11, 23, 9, 30))).toBe(0); // läuft gerade, ist abgehakt
    // nach dem Ende vertritt das nächste Vorkommen (Mo 30.11.) die Serie
    expect(count(st, at(2026, 11, 23, 10, 0, 1))).toBe(1);
    expect(myEventsState(st, P, at(2026, 11, 23, 10, 0, 1))).toBe("ahead");
  });

  it("zählt eine Serie nie mehrfach: laufendes Vorkommen, gelöstes Vorkommen und Stammtermin sind eine Einheit", () => {
    let st = withEvents([jourFixe()]);
    // diese Woche auf Dienstag verschoben (gelöst): zählt als die Serie, nicht zusätzlich
    st = produce(st, (d) => void detachOccurrence(d, occurrenceId("jf", "2026-11-23"), { start: iso(at(2026, 11, 24, 9)), end: iso(at(2026, 11, 24, 10)) }));
    expect(count(st, at(2026, 11, 18, 12))).toBe(1);
    const cur = openEventsOf(st, P, "personal", at(2026, 11, 18, 12))[0]!;
    expect(cur.start).toBe(iso(at(2026, 11, 24, 9))); // das gelöste ist das nächste
    expect(count(st, at(2026, 11, 18, 12), "company")).toBe(1);
  });

  it("Serie mit Ende: nach ihrem letzten Vorkommen sofort 0 (nicht erst um Mitternacht)", () => {
    const st = withEvents([jourFixe({ recurrence: { freq: "weekly", interval: 1, until: "2026-11-23" } })]);
    expect(count(st, at(2026, 11, 23, 9, 59))).toBe(1);
    expect(count(st, at(2026, 11, 23, 10, 30))).toBe(0);
    expect(myEventsState(st, P, at(2026, 11, 23, 10, 30))).toBe("past");
  });

  it("Outlook-Muster, das Bergwork nicht abbilden kann: Stammtermin zählt nicht für immer, Vorkommen nur einmal", () => {
    const occ = (day: number): Partial<CalendarEvent> => ({ id: `fo-${day}`, title: "Baustellenrunde", start: iso(at(2026, 11, day, 7)), end: iso(at(2026, 11, day, 8)), seriesId: "fm" });
    const st = withEvents([{ id: "fm", title: "Baustellenrunde", start: iso(at(2026, 1, 5, 7)), end: iso(at(2026, 1, 5, 8)), recurrence: { freq: "monthly", interval: 1, foreign: true } }, occ(19), occ(26), occ(30)]);
    expect(count(st, at(2026, 11, 18, 12))).toBe(1);
    expect(count(st, at(2026, 12, 1, 12))).toBe(0); // alle gelieferten Vorkommen vorbei
  });

  it("Einzeltermine zählen wie bisher, bis sie vorbei oder abgehakt sind", () => {
    let st = withEvents([{ id: "e1", start: iso(at(2026, 11, 20, 9)), end: iso(at(2026, 11, 20, 10)) }, { id: "e2", start: iso(at(2026, 12, 3, 9)), end: iso(at(2026, 12, 3, 10)) }]);
    expect(count(st, at(2026, 11, 18, 12))).toBe(2);
    expect(count(st, at(2026, 11, 20, 10, 1))).toBe(1);
    st = done(st, "e2", true, at(2026, 11, 18, 12));
    expect(st.events.find((e) => e.id === "e2")!.doneAt).toBeTruthy();
    expect(count(st, at(2026, 11, 18, 12))).toBe(1);
  });
});

describe("Befund 2: Abhaken gilt nur für dieses Vorkommen (wie Outlook)", () => {
  it("ein Vorkommen abhaken lässt die übrigen offen, wieder öffnen nimmt nur dieses zurück", () => {
    const now = at(2026, 11, 18, 12);
    let st = withEvents([jourFixe()]);
    st = done(st, occurrenceId("jf", "2026-11-30"), true, now);
    const master = st.events.find((e) => e.id === "jf")!;
    expect(master.doneAt).toBeUndefined();
    expect(Object.keys(master.doneDays ?? {})).toEqual(["2026-11-30"]);
    expect(eventById(st, occurrenceId("jf", "2026-11-30"))!.doneAt).toBeTruthy();
    expect(eventDone(eventById(st, occurrenceId("jf", "2026-11-30"))!)).toBe(true);
    expect(eventById(st, occurrenceId("jf", "2026-11-23"))!.doneAt).toBeUndefined();
    expect(eventById(st, occurrenceId("jf", "2026-12-07"))!.doneAt).toBeUndefined();
    // aktuelles Vorkommen (23.11.) ist offen → Serie zählt; die Serie selbst gilt nicht als abgehakt
    expect(count(st, now)).toBe(1);
    expect(eventDone(master, now)).toBe(false);
    // am 30.11. (23.11. vorbei) vertritt das abgehakte Vorkommen die Serie → 0
    expect(count(st, at(2026, 11, 24, 8))).toBe(0);
    expect(count(st, at(2026, 11, 30, 10, 1))).toBe(1); // 07.12. ist offen
    st = done(st, occurrenceId("jf", "2026-11-30"), false, now);
    expect(st.events.find((e) => e.id === "jf")!.doneDays).toBeUndefined();
    expect(count(st, at(2026, 11, 24, 8))).toBe(1);
  });

  it("Stand bis 0.1.16 (`doneAt` am Stammtermin = ganze Serie) gilt für kein Vorkommen und fällt beim nächsten Abhaken weg", () => {
    const now = at(2026, 11, 18, 12);
    let st = withEvents([jourFixe({ doneAt: iso(at(2026, 11, 2, 12)) })]);
    expect(count(st, now)).toBe(1);
    expect(eventById(st, occurrenceId("jf", "2026-11-23"))!.doneAt).toBeUndefined();
    st = done(st, occurrenceId("jf", "2026-11-23"), true, now);
    expect(st.events.find((e) => e.id === "jf")!.doneAt).toBeUndefined();
    expect(count(st, now)).toBe(0);
  });

  it("alte Haken werden nach zwei Monaten aufgeräumt", () => {
    let st = withEvents([jourFixe({ doneDays: { "2026-08-03": iso(at(2026, 8, 3, 12)), "2026-11-02": iso(at(2026, 11, 2, 12)) } })]);
    st = done(st, occurrenceId("jf", "2026-11-23"), true, at(2026, 11, 18, 12));
    expect(Object.keys(st.events.find((e) => e.id === "jf")!.doneDays!).sort()).toEqual(["2026-11-02", "2026-11-23"]);
  });

  it("gelöstes Vorkommen hakt sich für sich ab, kopiert keine Serien-Haken", () => {
    const now = at(2026, 11, 18, 12);
    let st = withEvents([jourFixe({ doneDays: { "2026-11-30": iso(now) } })]);
    let single = "";
    st = produce(st, (d) => void (single = detachOccurrence(d, occurrenceId("jf", "2026-11-30"), { start: iso(at(2026, 12, 1, 9)), end: iso(at(2026, 12, 1, 10)) })!));
    const ev = st.events.find((e) => e.id === single)!;
    expect(ev.doneDays).toBeUndefined();
    expect(ev.doneAt).toBeTruthy(); // war abgehakt, bleibt es
    st = done(st, single, false, now);
    expect(st.events.find((e) => e.id === single)!.doneAt).toBeUndefined();
    expect(st.events.find((e) => e.id === "jf")!.doneDays?.["2026-12-01"]).toBeUndefined();
  });
});

describe("Befund 3: Zeitpunkt zum Neurechnen (Termin vorbei, Mitternacht, Wochenende)", () => {
  it("nächste Änderung = Ende des aktuellen Vorkommens, sonst Mitternacht", () => {
    const st = withEvents([{ id: "e1", start: iso(at(2026, 11, 18, 13, 30)), end: iso(at(2026, 11, 18, 14, 15)) }, jourFixe()]);
    expect(nextEventCountChange(st, at(2026, 11, 18, 12))).toBe(at(2026, 11, 18, 14, 15).getTime());
    expect(count(st, at(2026, 11, 18, 14, 14))).toBe(2);
    expect(nextEventCountChange(st, at(2026, 11, 18, 14, 15))).toBe(at(2026, 11, 19).getTime());
    expect(count(st, at(2026, 11, 18, 14, 15))).toBe(1);
  });

  it("über Mitternacht: Termin 23:00–00:30 zählt bis 00:30, neu gerechnet um 00:00 und um 00:30", () => {
    const st = withEvents([{ id: "n", start: iso(at(2026, 11, 18, 23)), end: iso(at(2026, 11, 19, 0, 30)) }]);
    expect(nextEventCountChange(st, at(2026, 11, 18, 23, 59, 59))).toBe(at(2026, 11, 19).getTime());
    expect(nextEventCountChange(st, at(2026, 11, 19, 0, 0))).toBe(at(2026, 11, 19, 0, 30).getTime());
    expect(count(st, at(2026, 11, 19, 0, 29))).toBe(1);
    expect(count(st, at(2026, 11, 19, 0, 30))).toBe(0);
  });

  it("Wochenende: Werktags-Serie springt Freitag nach dem Termin auf Montag, Zeitgeber je Mitternacht", () => {
    const daily = { id: "wt", title: "Morgenrunde", start: iso(at(2026, 11, 2, 8)), end: iso(at(2026, 11, 2, 8, 30)), recurrence: { freq: "weekdays" as const, interval: 1 } };
    const st = withEvents([daily]);
    const fri = at(2026, 11, 20, 8, 15);
    expect(nextEventCountChange(st, fri)).toBe(at(2026, 11, 20, 8, 30).getTime());
    const after = at(2026, 11, 20, 8, 31);
    expect(currentOccurrence(st.events.find((e) => e.id === "wt")!, after)!.id).toBe(occurrenceId("wt", "2026-11-23"));
    expect(count(st, after)).toBe(1);
    expect(nextEventCountChange(st, at(2026, 11, 20, 23, 59))).toBe(at(2026, 11, 21).getTime()); // Sa 00:00
    expect(nextEventCountChange(st, at(2026, 11, 21, 12))).toBe(at(2026, 11, 22).getTime()); // So 00:00
    expect(nextEventCountChange(st, at(2026, 11, 22, 12))).toBe(at(2026, 11, 23).getTime()); // Mo 00:00
    expect(nextEventCountChange(st, at(2026, 11, 23, 0, 1))).toBe(at(2026, 11, 23, 8, 30).getTime());
  });

  it("die Zahl der Projektleiste folgt der Uhr ohne Zustandsänderung (gleicher Zustand, andere Zeit)", () => {
    const st = withEvents([{ id: "e1", start: iso(at(2026, 11, 18, 13, 30)), end: iso(at(2026, 11, 18, 14, 15)) }]);
    expect(openCountOf(st, P, "personal", at(2026, 11, 18, 14)).total).toBe(1);
    expect(openCountOf(st, P, "personal", at(2026, 11, 18, 14, 16)).total).toBe(0);
  });
});

describe("Befund 4: Startauszug kennt Tag und Uhrzeit seiner Terminzahlen", () => {
  /** Start: Termine und Mails noch nicht geparst */
  const pendingEvents = (key: string) => key === "events" || key === "mails";

  it("gilt bis zum nächsten Termin-Ende bzw. Mitternacht, danach rechnen die Selektoren selbst", () => {
    const st = withEvents([{ id: "e1", start: iso(at(2026, 11, 18, 13, 30)), end: iso(at(2026, 11, 18, 14, 15)) }]);
    clock(at(2026, 11, 18, 12));
    const digest = computeDigest(st);
    expect(digest[digestKey.eventsUntil]).toBe(at(2026, 11, 18, 14, 15).getTime());
    expect(digest[digestKey.openEvents(P, "personal")]).toBe(1);
    // gespeicherten Wert absichtlich verfälschen: so sieht man, ob der Auszug oder die Rechnung antwortet
    setBootDigest(st, { ...digest, [digestKey.openEvents(P, "personal")]: 7 }, pendingEvents);
    expect(fromDigest(st, digestKey.openEvents(P, "personal"), "events")).toBe(7);
    expect(openCountOf(st, P, "personal").events).toBe(7);
    // nach dem Ende des Termins (gleicher Tag) gilt der Auszug nicht mehr
    clock(at(2026, 11, 18, 14, 15));
    expect(fromDigest(st, digestKey.openEvents(P, "personal"), "events")).toBeUndefined();
    expect(openCountOf(st, P, "personal").events).toBe(0);
    // Werte ohne Uhrbezug (Aufgaben/Mails) bleiben gültig
    expect(fromDigest(st, digestKey.openCount(P, "personal"))).toEqual({ tasks: 0, waiting: 0, mails: 0 });
  });

  it("Neustart am nächsten Tag: Termin-Werte vom Vortag fallen weg (Mitternacht)", () => {
    const st = withEvents([jourFixe()]);
    clock(at(2026, 11, 20, 18)); // Fr abends, nächstes Vorkommen Mo
    const digest = computeDigest(st);
    expect(digest[digestKey.eventsUntil]).toBe(at(2026, 11, 21).getTime());
    setBootDigest(st, { ...digest, [digestKey.myEvents(P)]: "past" }, pendingEvents);
    expect(myEventsState(st, P)).toBe("past");
    clock(at(2026, 11, 23, 7)); // Neustart Mo früh
    expect(myEventsState(st, P)).toBe("ahead");
  });

  it("Auszug von 0.1.16 (ohne Ablauf): Termin-Werte gelten nicht, die übrigen schon", () => {
    const st = withEvents([jourFixe()]);
    const digest = computeDigest(st);
    delete digest[digestKey.eventsUntil];
    setBootDigest(st, digest, pendingEvents);
    expect(fromDigest(st, digestKey.openEvents(P, "personal"), "events")).toBeUndefined();
    expect(fromDigest(st, digestKey.openCount(P, "personal"))).toBeDefined();
  });
});

describe("Variante B: Termine zählen an ihrem Tag (Rückmeldung 21.11.)", () => {
  const thu = (h: number, m = 0) => at(2026, 11, 19, h, m);
  const single = (day: number, h: number, extra: Partial<CalendarEvent> = {}): Partial<CalendarEvent> => ({ id: `s-${day}-${h}`, title: "Absteckung vor Ort", start: iso(at(2026, 11, day, h)), end: iso(at(2026, 11, day, h + 1)), ...extra });

  it("vorher geplant (Datum, Gruppe „Geplant“), ab 0:00 seines Tags in der Zahl, nach dem Ende weg", () => {
    const st = withEvents([single(19, 8)], "day");
    const tue = at(2026, 11, 17, 12);
    expect(count(st, tue)).toBe(0);
    expect(nextEventOf(st, P, tue)!.id).toBe("s-19-8");
    expect(myEventsState(st, P, tue)).toBe("planned");
    expect(personalGroup(st, P, tue)).toBe("planned");
    expect(count(st, at(2026, 11, 18, 23, 59))).toBe(0);
    expect(count(st, thu(0, 0))).toBe(1); // Mitternacht: rückt nach oben
    expect(personalGroup(st, P, thu(0, 0))).toBe("active");
    expect(nextEventOf(st, P, thu(0, 0))).toBeNull(); // steht in der Zahl, nicht noch einmal als Datum
    expect(count(st, thu(9, 1))).toBe(0);
    expect(personalGroup(st, P, thu(9, 1))).toBe("done");
  });

  it("„ab Vortag“ zählt einen Tag früher, „sofort“ wie bisher ab dem Anlegen", () => {
    expect(count(withEvents([single(19, 8)], "eve"), at(2026, 11, 17, 23, 59))).toBe(0);
    expect(count(withEvents([single(19, 8)], "eve"), at(2026, 11, 18, 0, 0))).toBe(1);
    expect(count(withEvents([single(19, 8)], "now"), at(2026, 11, 2, 12))).toBe(1);
    expect(personalGroup(withEvents([single(19, 8)], "now"), P, at(2026, 11, 2, 12))).toBe("active");
  });

  it("Wochenende: Freitag nichts, Montag-Termin zählt ab Mo 0:00 (ab Vortag: ab So 0:00)", () => {
    const day = withEvents([single(23, 9)], "day");
    expect(count(day, at(2026, 11, 20, 18))).toBe(0);
    expect(count(day, at(2026, 11, 22, 23, 59))).toBe(0);
    expect(count(day, at(2026, 11, 23, 0, 0))).toBe(1);
    const eve = withEvents([single(23, 9)], "eve");
    expect(count(eve, at(2026, 11, 21, 23, 59))).toBe(0);
    expect(count(eve, at(2026, 11, 22, 0, 0))).toBe(1);
  });

  it("Serie zählt je Vorkommen an dessen Tag; abgehakt zeigt das Datum des nächsten offenen", () => {
    let st = withEvents([jourFixe()], "day");
    const wed = at(2026, 11, 18, 12);
    expect(count(st, wed)).toBe(0);
    expect(nextEventOf(st, P, wed)!.id).toBe(occurrenceId("jf", "2026-11-23"));
    expect(count(st, at(2026, 11, 23, 8))).toBe(1);
    st = done(st, occurrenceId("jf", "2026-11-23"), true, wed);
    expect(count(st, at(2026, 11, 23, 8))).toBe(0);
    expect(nextEventOf(st, P, at(2026, 11, 23, 8))!.id).toBe(occurrenceId("jf", "2026-11-30"));
    expect(personalGroup(st, P, at(2026, 11, 23, 8))).toBe("planned");
  });

  it("mehrtägig und ganztägig: zählt an jedem Tag, an dem er läuft", () => {
    const st = withEvents([{ id: "m", title: "Messe", start: iso(at(2026, 11, 18)), end: iso(at(2026, 11, 21)), allDay: true }], "day");
    expect(count(st, at(2026, 11, 17, 23))).toBe(0);
    for (const d of [18, 19, 20]) expect(count(st, at(2026, 11, d, 12))).toBe(1);
    expect(count(st, at(2026, 11, 21, 0, 0))).toBe(0);
  });

  it("Unternehmen: dieselbe Tagesregel; Kalender-Reiter = heute", () => {
    const st = withEvents([single(18, 14), single(19, 8)], "day");
    expect(count(st, at(2026, 11, 18, 12), "company")).toBe(1);
    expect(openEventsOf(st, P, "personal", at(2026, 11, 18, 12)).map((e) => e.id)).toEqual(["s-18-14"]);
  });

  it("Startauszug: „Geplant“ gilt bis Mitternacht, danach rechnen die Selektoren (Termin heute → aktiv)", () => {
    const st = withEvents([single(19, 8)], "day");
    clock(at(2026, 11, 18, 20));
    const digest = computeDigest(st);
    expect(digest[digestKey.myEvents(P)]).toBe("planned");
    expect(digest[digestKey.eventsUntil]).toBe(at(2026, 11, 19).getTime());
    setBootDigest(st, digest, (k) => k === "events" || k === "mails");
    expect(personalGroup(st, P)).toBe("planned");
    clock(at(2026, 11, 19, 7));
    expect(personalGroup(st, P)).toBe("active");
  });
});
