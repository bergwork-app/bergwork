// Abgleich im Büro (Protokolle 0.1.19 von Florian und Martin, 24.11.2026): jeder volle Abgleich 35–430 s, die Hälfte
// davon Warten auf gedrosseltes Planner (Retry-After, bis 120 s am Stück, alle 5 Minuten); Hänger bis 20 h beim Token.
// Gedrosselte Teile werden ausgelassen und im nächsten Abgleich nachgeholt, ohne dass etwas als gelöscht gilt;
// Planner-Details nur für Geändertes (Rest reihum), Projektordner nur nach einer Delta-Meldung neu.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";
import { batchGet } from "./util";
import { createGraphHttp } from "./http";
import { resetThrottle, setThrottleClock, throttleState, throttledFor } from "./throttle";
import { getActivities } from "../platform/activity";
import { recentLog } from "../platform/applog";
import { drivePath } from "./mock/store";
import type { GraphTransport } from "./types";

afterAll(() => dumpRequests());
afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

type H = Awaited<ReturnType<typeof harness>>;
const since = (h: H, n: number) => h.mock.requests.slice(n);

describe("Drosselung blockiert den Abgleich nicht", () => {
  it("gedrosselter Plan: Abgleich wartet nicht, Aufgaben bleiben, Anzeige und Protokoll; nach der Sperre nachgeholt", async () => {
    const h = await harness();
    const planId = [...h.mock.tenant.plans.keys()][0]!;
    const tasksOf = () => h.store.getState().tasks.filter((x) => x.graph?.extra?.planId === planId && !x.deleted).length;
    const before = tasksOf();
    expect(before).toBeGreaterThan(0);
    h.mock.inject({ method: "GET", path: new RegExp(`^/planner/plans/${planId}/tasks`), status: 429, retryAfter: 120 });
    const t0 = Date.now();
    await h.pull();
    // vorher: 120 s Warten auf Retry-After
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(tasksOf(), "ausgelassener Plan gilt nicht als leer").toBe(before);
    expect(h.store.getState().graph?.tasksAccess?.missingPlans ?? []).toEqual([]);
    expect(throttleState().planner).toBeGreaterThan(100_000);
    expect(recentLog().some((l) => /\[drossel\] GET planner 429, Retry-After 120 s, ausgelassen/.test(l)), recentLog().slice(-20).join("\n")).toBe(true);
    const shown = getActivities().find((a) => a.key === "throttle:planner" && a.state === "running");
    expect(shown?.waiting).toMatch(/Microsoft 365 (bremst, weiter in|is throttling, continuing in) \d+ s/);

    // während der Sperre geht keine Anfrage an Planner (jede weitere verlängert die Drosselung)
    let n = h.mock.requests.length;
    await h.pull();
    expect(since(h, n).filter((r) => r.path.includes("/planner/")).map((r) => r.path)).toEqual([]);
    expect(tasksOf()).toBe(before);

    // Sperre vorbei: der nächste Abgleich liest den Plan wieder
    setThrottleClock(() => Date.now() + 130_000);
    n = h.mock.requests.length;
    await h.pull();
    expect(since(h, n).some((r) => r.path.startsWith(`/planner/plans/${planId}/tasks`))).toBe(true);
    expect(tasksOf()).toBe(before);
  });

  it("batchGet: länger gedrosselte Teilanfrage ausgelassen (nicht abgewartet), danach gar nicht mehr gesendet", async () => {
    const sent: string[] = [];
    const t: GraphTransport = {
      maxWaitMs: 5000,
      request: async (req) => {
        const reqs = (req.body as { requests: { id: string; url: string }[] }).requests;
        sent.push(...reqs.map((r) => r.url));
        return { status: 200, headers: {}, body: { responses: reqs.map((r) => (r.url.includes("/planner/") ? { id: r.id, status: 429, headers: { "Retry-After": "120" }, body: {} } : { id: r.id, status: 200, body: { ok: 1 } })) } } as never;
      },
    };
    const failed: { index: number; status: number }[] = [];
    const t0 = Date.now();
    const out = await batchGet(t, ["/planner/plans/a/tasks", "/drives/d/root"], undefined, failed);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out).toEqual([null, { ok: 1 }]);
    expect(failed).toEqual([{ index: 0, status: 429 }]);
    expect(throttledFor("/planner/plans/b/buckets")).toBeGreaterThan(100_000);
    sent.length = 0;
    const statuses: number[] = [];
    await batchGet(t, ["/planner/plans/b/tasks", "/drives/d/root"], undefined, undefined, statuses);
    expect(sent).toEqual(["/drives/d/root"]);
    expect(statuses).toEqual([429, 200]);
  });

  it("Token hängt (Anmeldedienst): Anfrage gibt nach der Zeitgrenze auf statt stundenlang zu warten", async () => {
    const http = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: () => new Promise<string>(() => undefined), tokenTimeoutMs: 50, fetch: (async () => new Response("{}")) as typeof fetch });
    const t0 = Date.now();
    const res = await http.request({ method: "GET", path: "/me" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(res.status).toBe(0);
  });
});

describe("weniger Anfragen", () => {
  it("Planner-Details: nur neue/geänderte Aufgaben, die übrigen reihum – auch reine Textänderungen kommen an", async () => {
    const h = await harness();
    const detailGets = (n: number) => since(h, n).filter((r) => r.method === "GET" && /^\/planner\/tasks\/[^/]+\/details/.test(r.path)).length;
    const total = h.mock.tenant.tasks.size;
    expect(total).toBeGreaterThan(5);
    let n = h.mock.requests.length;
    await h.pull();
    expect(detailGets(n)).toBeLessThanOrEqual(Math.ceil(total / 5));

    // Aufgabe in Planner geändert (neuer ETag): ihre Details sofort
    const [tid, task] = [...h.mock.tenant.tasks.entries()][0]!;
    task.title = "Geändert von Martin";
    task._v = Number(task._v ?? 1) + 1;
    n = h.mock.requests.length;
    await h.pull();
    expect(since(h, n).some((r) => r.path.startsWith(`/planner/tasks/${tid}/details`))).toBe(true);
    expect(h.store.getState().tasks.find((x) => x.graph?.id === tid)?.title).toBe("Geändert von Martin");

    // nur der Text der Beschreibung (Aufgabe selbst unverändert): spätestens nach 5 Abgleichen
    const [tid2] = [...h.mock.tenant.tasks.keys()].slice(-1);
    const d = h.mock.tenant.details.get(tid2!)!;
    d.description = "Neuer Text aus Planner";
    d._v = Number(d._v ?? 1) + 1;
    for (let i = 0; i < 5; i += 1) await h.pull();
    expect(h.store.getState().tasks.find((x) => x.graph?.id === tid2)?.notes).toBe("Neuer Text aus Planner");
  });

  it("Projektordner: unverändert eine Delta-Anfrage statt aller projekt.json; neuer Ordner eines Kollegen gleich im nächsten Abgleich", async () => {
    const h = await harness();
    const probes = (n: number) => since(h, n).filter((r) => r.method === "GET" && /\.bergwork\/projekt\.json\?\$select/.test(r.path)).length;
    const deltas = (n: number) => since(h, n).filter((r) => r.method === "GET" && /\/root\/delta/.test(r.path)).length;
    // eigene Schreibvorgänge nach dem ersten Abgleich (Heilungen) dürfen einen weiteren vollen Durchgang auslösen
    let quiet = -1;
    for (let i = 0; i < 4 && quiet < 0; i += 1) {
      const n = h.mock.requests.length;
      await h.pull();
      if (!probes(n)) quiet = n;
    }
    expect(quiet, "nach höchstens 4 Abgleichen ohne Änderung kein voller Durchgang mehr").toBeGreaterThanOrEqual(0);
    expect(deltas(quiet)).toBe(1);

    const count = h.store.getState().projects.filter((p) => !p.archived).length;
    const loc = h.mock.seed.state.setup!.projectsStorage;
    const drive = [...h.mock.tenant.drives.values()].find((x) => x.webUrl === loc.url)!;
    const base = drivePath(drive, drive.rootId, loc.path, true)!;
    drivePath(drive, base.id, "Neubau Kollege", true);
    const n = h.mock.requests.length;
    await h.pull();
    expect(probes(n)).toBeGreaterThan(0);
    expect(h.store.getState().projects.filter((p) => !p.archived).length).toBe(count + 1);
  });
});
