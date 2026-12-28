// Prüfstelle Microsoft 365 (domain/ms-pruefung.ts, graph/ms-pruefen.ts) gegen den Mock-Mandanten. Rückmeldung
// 24.11.2026: in der App steht „nicht freigegeben“, in Outlook ist der Kalender freigegeben – je Voraussetzung:
// fehlt (mit Grund in Büro-Sprache und Microsoft-Code), wird erteilt, „Neu prüfen“ → grün; der Abgleich prüft
// eingebundene Kalender bei jedem Lauf neu, ein gemerkter Fehlschlag läuft ab.

import { afterAll, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";
import { gedrosselt, pruefe, resetDrossel, type MsHost } from "./ms-pruefen";
import { faellig, msGrund, msId, msPruefung, MS_RECHECK_MS } from "../domain/ms-pruefung";
import { toggleCalendar } from "../domain/onboarding-setup";
import { prerequisites } from "../domain/voraussetzungen";

afterAll(() => dumpRequests());

type H = Awaited<ReturnType<typeof harness>>;
const host = (h: H, extra: Partial<MsHost> = {}): MsHost & { synced: number } => {
  const out = {
    t: h.sync.transport,
    getState: h.store.getState,
    apply: (fn: (d: ReturnType<H["store"]["getState"]>) => void) => h.store.applyExternal(fn),
    account: () => h.sync.status().account,
    synced: 0,
    ...extra,
  };
  out.syncNow = () => void (out.synced += 1);
  return out;
};
const colleague = (h: H) => {
  const s = h.store.getState();
  return s.people.find((p) => p.id !== s.me && p.email)!;
};

describe("Kalender eines Kollegen", () => {
  it("nur Frei/Gebucht: Grund statt „nicht freigegeben“; Kollege gibt frei → „Neu prüfen“ → grün, sofort sichtbar", async () => {
    const h = await harness();
    const p = colleague(h);
    h.mock.mailbox(p.email).calendarAccess = "denied";
    await h.change((d) => toggleCalendar(d, p.id, true));
    await h.pull();
    const id = msId("kalender", p.email);
    // der Abgleich merkt das Ergebnis mit Code
    expect(msPruefung(h.store.getState(), id)).toMatchObject({ ok: false, status: 403, code: "ErrorAccessDenied" });
    expect(prerequisites(h.store.getState()).some((x) => x.kind === "calendarDenied")).toBe(true);

    const x = host(h);
    const r1 = await pruefe(x, id);
    expect(r1).toMatchObject({ ok: false, status: 403, teil: "freeBusy" });
    expect(msGrund("kalender", r1)).toBe("nurFreiGebucht");
    // ein späterer Abgleich (nur „403“) behält die genauere Ursache
    await h.pull();
    expect(msPruefung(h.store.getState(), id)?.teil).toBe("freeBusy");

    // Martin gibt in Outlook „Kann alle Details anzeigen“ frei
    h.mock.mailbox(p.email).calendarAccess = "read";
    const r2 = await pruefe(x, id);
    expect(r2.ok).toBe(true);
    const s = h.store.getState();
    expect(s.graph?.calendarAccess?.[p.id]).not.toBe("denied");
    expect(prerequisites(s).some((y) => y.kind === "calendarDenied"), "Hinweis weg ohne Abgleich").toBe(false);
    expect(x.synced, "danach gleich abgleichen").toBe(1);
  });

  it("nur Titel und Orte: eigener Grund", async () => {
    const h = await harness();
    const p = colleague(h);
    const mb = h.mock.mailbox(p.email);
    mb.calendarAccess = "limited";
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    mb.events.set("AAMkAD-evt-lim", { id: "AAMkAD-evt-lim", subject: "Baustelle", start: { dateTime: `${day}T08:00:00`, timeZone: "UTC" }, end: { dateTime: `${day}T09:00:00`, timeZone: "UTC" }, isAllDay: false, type: "singleInstance", showAs: "busy", changeKey: "x", isCancelled: false, attendees: [] });
    const r = await pruefe(host(h), msId("kalender", p.email));
    expect(msGrund("kalender", r)).toBe("nurTitel");
  });

  it("ohne Berechtigung für freigegebene Kalender: liegt an mir, nicht am Kollegen (keine Anfrage an Microsoft)", async () => {
    const h = await harness();
    const p = colleague(h);
    const account = h.sync.status().account!;
    const r = await pruefe(host(h, { account: () => ({ ...account, scopes: account.scopes.filter((x) => !/\.Shared$/i.test(x)) }) }), msId("kalender", p.email));
    expect(r).toMatchObject({ ok: false, code: "scope" });
    expect(msGrund("kalender", r)).toBe("berechtigung");
  });

  it("kein ewiges „nicht freigegeben“: nach 403 spätestens nach 15 min neu gelesen, „Neu prüfen“ sofort (#163, #219)", async () => {
    let now = Date.now();
    const h = await harness({ now: () => now });
    const p = colleague(h);
    h.mock.mailbox(p.email).calendarAccess = "denied";
    await h.change((d) => toggleCalendar(d, p.id, true));
    await h.pull();
    expect(msPruefung(h.store.getState(), msId("kalender", p.email))?.ok).toBe(false);
    h.mock.mailbox(p.email).calendarAccess = "read";
    // innerhalb der Pause: Abgleich liest calendarView des Kollegen nicht (#219)
    await h.pull();
    expect(msPruefung(h.store.getState(), msId("kalender", p.email))?.ok).toBe(false);
    // nach 15 min wieder gelesen
    now += 15 * 60_000 + 1;
    await h.pull();
    expect(msPruefung(h.store.getState(), msId("kalender", p.email))?.ok).toBe(true);
    expect(h.store.getState().graph?.calendarAccess?.[p.id]).toBe("read");
  });

  it("„Neu prüfen“ am Kollegenkalender hebt die Pause nach 403 auf, der nächste Abgleich liest ihn (#219)", async () => {
    const h = await harness();
    const p = colleague(h);
    h.mock.mailbox(p.email).calendarAccess = "denied";
    await h.change((d) => toggleCalendar(d, p.id, true));
    await h.pull();
    h.mock.mailbox(p.email).calendarAccess = "read";
    const r = await pruefe(host(h, { resumeArea: (name) => h.sync.resumeArea?.(name) }), msId("kalender", p.email));
    expect(r.ok).toBe(true);
    await h.pull();
    expect(h.store.getState().graph?.calendarAccess?.[p.id]).toBe("read");
    expect(h.store.getState().events.some((e) => e.ownerId === p.id)).toBe(true);
  });

  it("Drosselung (Mock 503): keine Aussage, überschreibt kein Urteil", async () => {
    const h = await harness();
    const p = colleague(h);
    const id = msId("kalender", p.email);
    const x = host(h);
    expect((await pruefe(x, id)).ok).toBe(true);
    h.mock.inject({ method: "GET", path: /calendarView/, status: 503, times: 5 });
    const r = await pruefe(x, id);
    expect(r.temp).toBe(true);
    expect(msPruefung(h.store.getState(), id)?.ok, "Urteil bleibt").toBe(true);
  });
});

describe("Firmenpostfach, Firmenteam, Hauptablage", () => {
  it("Postfach: kein Vollzugriff → erteilt → grün", async () => {
    const h = await harness();
    const info = h.store.getState().mailboxes.find((m) => m.kind === "shared")!.address;
    const id = msId("postfach", info);
    h.mock.tenant.noAccess = new Set([info.toLowerCase()]);
    const r1 = await pruefe(host(h), id);
    expect(msGrund("postfach", r1)).toBe("keinVollzugriff");
    h.mock.tenant.noAccess = new Set();
    expect((await pruefe(host(h), id)).ok).toBe(true);
  });

  it("Firmenteam: nicht Mitglied → aufgenommen → grün", async () => {
    const h = await harness();
    const team = h.mock.tenant.team!;
    await h.change((d) => void (d.setup = { ...d.setup!, teamId: team.id as string, teamSource: undefined }));
    const me = h.sync.status().account!.userId;
    const all = [...team.members];
    team.members = team.members.filter((m) => m.userId !== me);
    const r1 = await pruefe(host(h), "firmenteam");
    expect(msGrund("firmenteam", r1)).toBe("keinMitglied");
    team.members = all;
    expect((await pruefe(host(h), "firmenteam")).ok).toBe(true);
  });

  it("Hauptablage: 403 → Zugriff erteilt → grün, „Kein Zugriff“ sofort weg", async () => {
    const h = await harness();
    const x = host(h);
    h.mock.inject({ method: "GET", path: /\/(drives|shares)\//, status: 403, times: 1 });
    await h.change((d) => void (d.graph = { ...d.graph!, storageDenied: new Date().toISOString() }));
    const r1 = await pruefe(x, "ablage");
    expect(msGrund("ablage", r1)).toBe("keinZugriff");
    const r2 = await pruefe(x, "ablage");
    expect(r2.ok).toBe(true);
    expect(h.store.getState().graph?.storageDenied).toBeUndefined();
  });
});

describe("Ablauf und Drosselung", () => {
  it("ein Fehlschlag gilt 10 min, ein Erfolg bleibt; je Kennung höchstens eine stille Prüfung je Minute", () => {
    const now = Date.parse("2026-11-24T12:00:00Z");
    const at = new Date(now).toISOString();
    expect(faellig(undefined, now)).toBe(true);
    expect(faellig({ ok: false, at, status: 403 }, now + MS_RECHECK_MS - 1)).toBe(false);
    expect(faellig({ ok: false, at, status: 403 }, now + MS_RECHECK_MS)).toBe(true);
    expect(faellig({ ok: true, at }, now + 10 * MS_RECHECK_MS)).toBe(false);
    resetDrossel();
    expect(gedrosselt("kalender:a@b", now)).toBe(false);
    expect(gedrosselt("kalender:a@b", now + 1000)).toBe(true);
    expect(gedrosselt("kalender:a@b", now + 61_000)).toBe(false);
  });

  it("abgelaufene Anmeldung (401) heißt nie „nicht freigegeben“", () => {
    expect(msGrund("kalender", { ok: false, at: "", status: 401, code: "InvalidAuthenticationToken" })).toBe("anmeldung");
    expect(msGrund("kalender", { ok: false, at: "", status: 404, code: "ErrorInvalidUser" })).toBe("kontoFehlt");
    expect(msGrund("kalender", { ok: false, at: "", status: 403, code: "ErrorAccessDenied" })).toBe("nichtFreigegeben");
  });
});
