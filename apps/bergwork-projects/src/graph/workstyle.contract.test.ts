// Vertragstest Verallgemeinerung Pakete 5 + 6: Arbeitszeiten kommen aus Outlook (`/me/mailboxSettings`), Abwesenheit
// über „Anzeigen als“ und Termin-Kategorien, Arbeitsweise und Land/Zeit liegen in einrichtung.json / einstellungen.json
// und gelten auf dem zweiten Gerät gleich.

import { describe, expect, it } from "vitest";
import { behaviorOn, HIDE_ASSIGNED_IN_INBOX, MAILS_COUNT_AS_OPEN, setCompanyBehavior, setPersonalBehavior } from "../domain/behavior";
import { breakRules, currencyOf, isAbsence, scheduleOf } from "../domain/regional";
import { workingHoursFromGraph } from "./map";
import type { SetupDoc } from "./docs";
import { harness } from "./testing";

const flushAll = async (h: Awaited<ReturnType<typeof harness>>) => {
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
};

describe("Arbeitszeiten aus Outlook", () => {
  it("liest /me/mailboxSettings → workingHours; Sollzeit folgt Outlook, bis die Person selbst etwas einstellt", async () => {
    const a = await harness();
    expect(a.mock.requests.some((r) => r.method === "GET" && r.path.startsWith("/me/mailboxSettings"))).toBe(true);
    const s = a.store.getState();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    expect(own.workingHours).toEqual({ days: [1, 2, 3, 4, 5], start: "08:00", end: "16:30" });
    expect(scheduleOf(s)).toMatchObject({ weekHours: 40, source: "outlook", start: "08:00", end: "16:30" });
    // In Outlook auf Mo–Do 7:30–17:00 geändert → nach dem Abgleich 4 × (9,5 h − 45 min, DE über 9 h) = 35 h
    const box = [...a.mock.tenant.mailboxes.values()].find((m) => m.address.toLowerCase() === own.address.toLowerCase())!;
    box.workingHours = { daysOfWeek: ["monday", "tuesday", "wednesday", "thursday"], startTime: "07:30:00.0000000", endTime: "17:00:00.0000000", timeZone: { name: "W. Europe Standard Time" } };
    await a.pull();
    expect(scheduleOf(a.store.getState())).toMatchObject({ days: [1, 2, 3, 4], weekHours: 35, source: "outlook" });
  });

  it("Graph-Werte → Tage und Uhrzeiten; Unvollständiges gilt als unbekannt", () => {
    expect(workingHoursFromGraph({ daysOfWeek: ["Monday", "friday"], startTime: "09:00:00.0000000", endTime: "17:30:00.0000000" })).toEqual({ days: [1, 5], start: "09:00", end: "17:30" });
    expect(workingHoursFromGraph({ daysOfWeek: [], startTime: "09:00:00", endTime: "17:00:00" })).toBeUndefined();
    expect(workingHoursFromGraph({ daysOfWeek: ["monday"], startTime: "18:00:00", endTime: "08:00:00" })).toBeUndefined();
  });
});

describe("Abwesenheit über Termin-Kategorien", () => {
  it("Kategorie eines Outlook-Termins kommt an und macht ihn (mit Einstellung) zur Abwesenheit; Titel allein nicht", async () => {
    const a = await harness();
    const s = a.store.getState();
    const ev = s.events.find((e) => e.ownerId === s.me && e.graph && !e.recurrence && !e.allDay)!;
    const box = [...a.mock.tenant.mailboxes.values()].find((m) => m.events.has(ev.graph!.id))!;
    const g = box.events.get(ev.graph!.id)!;
    g.isAllDay = true;
    g.subject = "Urlaub";
    g.categories = ["Elternzeit"];
    await a.pull();
    const pulled = () => a.store.getState().events.find((e) => e.graph?.id === ev.graph!.id)!;
    expect(pulled().categories).toEqual(["Elternzeit"]);
    expect(isAbsence(a.store.getState(), pulled())).toBe(false);
    await a.change((d) => void (d.setup!.absenceCategories = ["Elternzeit"]));
    expect(isAbsence(a.store.getState(), pulled())).toBe(true);
  });

  it("„Als abwesend zählen“ setzt in Outlook „Anzeigen als: Abwesend“", async () => {
    const a = await harness();
    const s = a.store.getState();
    const ev = s.events.find((e) => e.ownerId === s.me && e.graph && !e.recurrence)!;
    await a.change((d) => void (d.events.find((e) => e.id === ev.id)!.showAs = "oof"));
    const patch = a.mock.requests.filter((r) => r.method === "PATCH" && r.path.includes(ev.graph!.id)).at(-1)!;
    expect(patch.body).toMatchObject({ showAs: "oof" });
  });
});

describe("Arbeitsweise, Land und Zeit in der Einrichtung", () => {
  it("einrichtung.json / einstellungen.json tragen Landesprofil, Währung, Kategorien und Mail-Arbeitsweise zum zweiten Gerät", async () => {
    const a = await harness();
    await a.change((d) => {
      d.setup!.region = { country: "CH" };
      d.setup!.currency = "CHF";
      d.setup!.absenceCategories = ["Auszeit"];
      d.setup!.contactSuggestions = { enabled: true, excludeDomains: ["news.example"] };
      setCompanyBehavior(d, HIDE_ASSIGNED_IN_INBOX, false);
      setPersonalBehavior(d, MAILS_COUNT_AS_OPEN, false);
    });
    await flushAll(a);
    const doc = a.mock.requests.filter((r) => r.method === "PUT" && /einrichtung\.json/.test(r.path)).map((r) => (typeof r.body === "string" ? (JSON.parse(r.body) as SetupDoc) : (r.body as SetupDoc))).at(-1)!;
    expect(doc.setup).toMatchObject({ region: { country: "CH" }, currency: "CHF", absenceCategories: ["Auszeit"], contactSuggestions: { enabled: true, excludeDomains: ["news.example"] } });
    const b = await harness({ mock: a.mock });
    const sb = b.store.getState();
    expect(currencyOf(sb)).toBe("CHF");
    expect(breakRules(sb).map((r) => r.minutes)).toEqual([15, 30, 60]);
    expect(behaviorOn(sb, HIDE_ASSIGNED_IN_INBOX)).toBe(false);
    expect(behaviorOn(sb, MAILS_COUNT_AS_OPEN)).toBe(false);
    expect(behaviorOn(sb, MAILS_COUNT_AS_OPEN, "u-nobody")).toBe(true);
  });
});
