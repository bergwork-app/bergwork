// Protokolle 30.11.2026 (#280): Microsoft lehnte Änderungen ab bzw. dieselben Fehler kamen bei jedem Abgleich neu.
// Planner-orderHint mit vertauschten Nachbarn (400), Kollegenkalender ohne Freigabe (404 statt 403), M365-Gruppe als
// Kalender (403 ErrorGroupIsUsedInNonGroupURI), Verwalter-Prüfung jede Minute, Ordner neu mit $expand (400).

import { describe, expect, it } from "vitest";
import { orderHintBetween } from "./convert";
import { harness } from "./testing";
import { toggleCalendar } from "../domain/onboarding-setup";
import { msGrund, ohnePostfach, type MsPruefung } from "../domain/ms-pruefung";

describe("orderHint: Nachbarn in Planners Reihenfolge", () => {
  it("vorher < nachher bleibt, vertauscht → nächstgrößerer bekannter Hinweis bzw. Ende", () => {
    expect(orderHintBetween("5637", "adhg")).toBe("5637 adhg!");
    expect(orderHintBetween(undefined, "adhg")).toBe(" adhg!");
    expect(orderHintBetween("adhg", undefined)).toBe("adhg !");
    expect(orderHintBetween("", "")).toBe(" !");
    // wie im Protokoll: vorher "_'" größer als nachher "8584…"
    expect(orderHintBetween("_'", "8584058189850413980P&", ["8584058189850413980P&", "_'", "a1", "b"])).toBe("_' a1!");
    expect(orderHintBetween("_'", "8584058189850413980P&", ["8584058189850413980P&"])).toBe("_' !");
    expect(orderHintBetween("x", "x", ["x"])).toBe("x !");
  });

  it("Aufgabe verschieben, lokale Reihenfolge widerspricht den Hinweisen aus Planner → kein 400", async () => {
    const h = await harness();
    const s = h.store.getState();
    const byBucket = new Map<string, typeof s.tasks>();
    for (const t of s.tasks) if (t.graph?.extra?.planId && !t.deleted) byBucket.set(t.bucketId, [...(byBucket.get(t.bucketId) ?? []), t]);
    const list = [...byBucket.values()].find((l) => l.length >= 3)!;
    expect(list).toBeDefined();
    const [a, b, moved] = list;
    // Planner: a hinten ("_'"), b vorn ("8584…"); lokal steht a vor b (veraltete Reihenfolge)
    const hints: Record<string, string> = { [a!.id]: "_'", [b!.id]: "8584058189850413980P&" };
    for (const t of [a!, b!]) h.mock.tenant.tasks.get(t.graph!.id)!.orderHint = hints[t.id];
    await h.change((d) => {
      for (const t of d.tasks) if (hints[t.id]) t.graph!.extra = { ...t.graph!.extra, orderHint: hints[t.id] };
      d.tasks.find((t) => t.id === a!.id)!.order = 0;
      d.tasks.find((t) => t.id === b!.id)!.order = 2;
      d.tasks.find((t) => t.id === moved!.id)!.order = 1;
    });
    await h.sync.flush();
    const patches = h.mock.requests.filter((r) => r.method === "PATCH" && r.path === `/planner/tasks/${moved!.graph!.id}`);
    expect(patches.length).toBeGreaterThan(0);
    expect(patches.every((r) => r.status < 400)).toBe(true);
    // hinter a ("_'"), wie lokal gewollt
    expect(h.mock.tenant.tasks.get(moved!.graph!.id)!.orderHint > "_'").toBe(true);
  });
});

describe("Kollegenkalender: Microsofts Antworten still behandeln", () => {
  it("404 ErrorItemNotFound (nicht freigegeben) → 15 min ausgelassen, Frei/Gebucht gelesen", async () => {
    let clock = Date.now();
    const h = await harness({ now: () => clock });
    const me = h.store.getState().me;
    const other = h.store.getState().people.find((p) => p.id !== me && p.email)!;
    await h.change((d) => toggleCalendar(d, other.id, true));
    h.mock.inject({ method: "GET", path: /\/users\/[^/]+\/calendarView/, status: 404, times: 100, body: { error: { code: "ErrorItemNotFound", message: "The specified object was not found in the store." } } });
    const asked = () => h.mock.requests.filter((r) => r.method === "GET" && /^\/users\/[^/]+\/calendarView/.test(r.path)).length;
    await h.sync.syncNow();
    const first = asked();
    expect(first).toBe(1);
    expect(h.mock.requests.some((r) => r.method === "POST" && /getSchedule/.test(r.path))).toBe(true);
    clock += 60_000;
    await h.sync.syncNow();
    expect(asked()).toBe(first);
    clock += 15 * 60_000;
    await h.sync.syncNow();
    expect(asked()).toBe(first + 1);
  });

  it("M365-Gruppe als Kalender: kein Postfach eines Kollegen, auch wenn Frei/Gebucht antwortet", () => {
    const r: MsPruefung = { ok: false, at: new Date().toISOString(), status: 403, code: "ErrorGroupIsUsedInNonGroupURI", teil: "freeBusy" };
    expect(msGrund("kalender", r)).toBe("keinPostfach");
    const s = { graph: { pending: 0, msChecks: { "kalender:gruppe@firma.example": r } } } as never;
    expect(ohnePostfach(s, "gruppe@firma.example")).toBe(true);
  });
});

describe("Mailordner: Delta mit $expand abgelehnt", () => {
  it("Rückfall ohne $expand bleibt für den Ordner gemerkt (Delta-Link), kein neuer 400 im nächsten Abgleich", async () => {
    const h = await harness();
    const expand = /\/mailFolders\/([^/]+)\/messages\/delta\?.*(\$|%24)expand/;
    h.mock.inject({ method: "GET", path: expand, status: 400, times: 1, body: { error: { code: "BadRequest", message: "Parsing OData Select and Expand failed: Value cannot be null." } } });
    h.mock.clearRequests();
    await h.pull();
    const refused = h.mock.requests.find((r) => r.status === 400 && expand.test(r.path));
    expect(refused).toBeDefined();
    const folder = expand.exec(refused!.path)![1]!;
    const forFolder = () => h.mock.requests.filter((r) => r.method === "GET" && r.path.includes(`/mailFolders/${folder}/messages/delta`));
    expect(forFolder().some((r) => r.status === 200)).toBe(true);
    h.mock.clearRequests();
    await h.pull();
    expect(forFolder().length).toBeGreaterThan(0);
    expect(forFolder().every((r) => r.status === 200 && !/(\$|%24)expand/.test(r.path))).toBe(true);
  });
});
