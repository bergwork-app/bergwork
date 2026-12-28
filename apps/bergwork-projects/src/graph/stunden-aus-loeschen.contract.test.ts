// Vertragstest #218: „Stunden im Projekt“ wieder auf „Nicht teilen“ – jedes Gerät entfernt einmal seine eigene
// Stundendatei `.bergwork/zeiten/<Entra-ID>.json` aus den Projektordnern, nur mit if-match auf den bekannten ETag.
// Nie, wenn die Einstellung fehlt, die Einrichtung nicht gelesen ist oder vorher wieder eingeschaltet wurde.

import { afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { setInsightsPolicy } from "../domain/insights";
import type { State } from "../domain/types";
import { harness } from "./testing";
import { HOURS_OFF_PAUSE_MS, hoursLeft, hoursOffAt, hoursOffOps } from "./hours-share";
import { ALL_WORK, type Capabilities } from "./capabilities";
import { resetThrottle } from "./throttle";
import { retryProjectHoursOff } from "../domain/insights";
import type { MockDriveItem } from "./mock/store";

const P = "p-uferbogen";
const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const TOBIAS = mail("u-tobias"); // Verwaltung
const JANA = mail("u-jana");
const LUKAS = mail("u-lukas");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const aadOf = (h: H) => h.store.getState().graph!.account!.userId!;
const hourFiles = (h: H): MockDriveItem[] => [...h.mock.tenant.drives.values()].flatMap((d) => [...d.items.values()].filter((x) => !x.folder && x.parentId && d.items.get(x.parentId)?.name === "zeiten"));
const hourDeletes = (h: H, from = 0) => h.mock.allRequests().slice(from).filter((r) => r.method === "DELETE");
const setPolicy = async (admin: H, projectHours: "leads" | "all" | undefined) => {
  await admin.change((d) => setInsightsPolicy(d, { projectHours }));
  await flushAll(admin);
};

/** Verwaltung (Tobias) teilt „Stunden im Projekt“, Jana und Lukas haben je eine Stundendatei in P */
async function office(opts: { wrapJana?: (f: typeof fetch) => typeof fetch; janaCaps?: Capabilities } = {}) {
  const tobias = await harness({ user: TOBIAS });
  await tobias.change((d) => {
    const me = d.people.find((p) => p.id === d.me)!;
    const who = { id: d.me, name: me.name, email: me.email };
    d.setup!.origin = { ...who, at: "2026-11-01T08:00:00.000Z" };
    d.setup!.steward = { ...who, since: "2026-11-01T08:00:00.000Z", via: "takeover", role: "global-admin" };
    setInsightsPolicy(d, { others: "off", projectHours: "leads" });
  });
  await flushAll(tobias);
  const jana = await harness({ mock: tobias.mock, user: JANA, ...(opts.wrapJana ? { wrapFetch: opts.wrapJana } : {}), ...(opts.janaCaps ? { capabilities: opts.janaCaps } : {}) });
  const lukas = await harness({ mock: tobias.mock, user: LUKAS });
  for (const [h, id] of [
    [jana, "seg-j1"],
    [lukas, "seg-l1"],
  ] as const) {
    await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await h.change((d) => {
      d.work.push({ id: `w-${id}`, userId: d.me, start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T12:00:00.000Z", closedBy: "pause" });
      d.activities.push({ id, userId: d.me, workIntervalId: `w-${id}`, projectId: P, start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T10:00:00.000Z", title: "Absteckung", source: "timer" });
    });
    await flushAll(h);
    // Pull liest den ETag der eigenen Datei (graph/hours-share.ts)
    await h.pull();
    await flushAll(h);
  }
  expect(hourFiles(tobias).map((x) => x.name).sort()).toEqual([`${aadOf(jana)}.json`, `${aadOf(lukas)}.json`].sort());
  return { tobias, jana, lukas };
}

describe("Stunden im Projekt ausgeschaltet: eigene Stundendateien entfernen (#218)", () => {
  // 429/503 drosseln den Dienst für alle Geräte im Test (graph/throttle.ts)
  afterEach(() => resetThrottle());
  it("Einstellung fehlt bzw. Einrichtung nicht gelesen: nichts gelöscht", async () => {
    const s = seed() as State;
    s.graph = { pending: 0, account: { userId: "aad-x" } } as State["graph"];
    // Einrichtung nicht aus Microsoft 365 gelesen (kein docs.setup), auch mit Zeitstempel
    s.setup!.insights = { ...(s.setup!.insights ?? { others: "off", viewers: "owners", viewerIds: [] }), projectHours: undefined, projectHoursOffAt: "2026-11-26T18:00:00.000Z" };
    expect(hoursOffAt(s)).toBeNull();
    expect(hoursOffOps(s, "aad-x")).toEqual([]);
    // gelesen, aber Einstellung fehlt
    s.graph!.docs = { setup: { id: "x", etag: "e" } } as NonNullable<State["graph"]>["docs"];
    delete s.setup!.insights;
    expect(hoursOffOps(s, "aad-x")).toEqual([]);
    // gelesen, „Nicht teilen“ ohne vorherigen Wechsel (Standard): kein Zeitstempel → nichts
    s.setup!.insights = { others: "off", viewers: "owners", viewerIds: [] };
    expect(hoursOffOps(s, "aad-x")).toEqual([]);

    // im Abgleich: Standard „Nicht teilen“ nie umgeschaltet → Dateien bleiben
    const { tobias, jana, lukas } = await office();
    await tobias.change((d) => void delete d.setup!.insights!.projectHoursOffAt);
    await flushAll(tobias);
    const from = jana.mock.allRequests().length;
    for (const h of [jana, lukas]) {
      await h.pull();
      await flushAll(h);
    }
    expect(hourDeletes(jana, from)).toEqual([]);
    expect(hourFiles(jana)).toHaveLength(2);
  });

  it("Wechsel auf „Nicht teilen“: jedes Gerät löscht nur seine eigene Datei, mit if-match, einmal je Wechsel", async () => {
    const { tobias, jana, lukas } = await office();
    const a = aadOf(jana);
    const own = hourFiles(jana).find((x) => x.name === `${a}.json`)!;
    const known = Object.values(jana.store.getState().projectHours![P]!).find((f) => f.aad === a)!.etag;
    expect(known).toBeTruthy();
    await setPolicy(tobias, undefined);
    expect(tobias.store.getState().setup!.insights!.projectHoursOffAt).toBeTruthy();

    const from = jana.mock.allRequests().length;
    await jana.pull();
    await flushAll(jana);
    const dels = hourDeletes(jana, from);
    expect(dels).toHaveLength(1);
    expect(dels[0]!.path).toContain(own.id);
    expect(dels[0]!.headers["if-match"]).toBe(known);
    // Lukas' Datei bleibt, bis sein Gerät abgleicht
    expect(hourFiles(jana).map((x) => x.name)).toEqual([`${aadOf(lukas)}.json`]);
    expect(jana.store.getState().graph!.hoursOffDone).toBe(tobias.store.getState().setup!.insights!.projectHoursOffAt);

    // einmal je Wechsel: weitere Abgleiche löschen nichts mehr
    const again = jana.mock.allRequests().length;
    await jana.pull();
    await flushAll(jana);
    expect(hourDeletes(jana, again)).toEqual([]);

    // Lukas' Gerät räumt seine eigene ab
    await lukas.pull();
    await flushAll(lukas);
    expect(hourFiles(lukas)).toEqual([]);
    // die Verwaltung selbst hatte keine Datei: nichts zu löschen
    const tFrom = tobias.mock.allRequests().length;
    await tobias.pull();
    await flushAll(tobias);
    expect(hourDeletes(tobias, tFrom)).toEqual([]);
  });

  it("ETag inzwischen geändert (412): nicht gelöscht, der nächste Abgleich versucht es erneut", async () => {
    let target: H | null = null;
    let armed = "";
    // genau vor dem DELETE ändert ein zweites eigenes Gerät die Datei (ETag neu)
    const wrapJana = (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (armed && (init?.method ?? "GET") === "DELETE" && url.includes(armed) && target) {
        for (const d of target.mock.tenant.drives.values()) {
          const it = d.items.get(armed);
          if (it) it.version += 1;
        }
        armed = "";
      }
      return f(input, init);
    };
    const { tobias, jana } = await office({ wrapJana });
    target = jana;
    const a = aadOf(jana);
    armed = hourFiles(jana).find((x) => x.name === `${a}.json`)!.id;
    await setPolicy(tobias, undefined);

    const from = jana.mock.allRequests().length;
    await jana.pull();
    await flushAll(jana);
    expect(hourDeletes(jana, from).map((r) => r.status)).toEqual([412]);
    expect(hourFiles(jana).some((x) => x.name === `${a}.json`)).toBe(true);
    expect(jana.store.getState().graph!.hoursOffDone).toBeUndefined();

    // nächster Abgleich: frischer ETag aus dem Pull, jetzt gelöscht
    const next = jana.mock.allRequests().length;
    await jana.pull();
    await flushAll(jana);
    expect(hourDeletes(jana, next).map((r) => r.status)).toEqual([204]);
    expect(hourFiles(jana).some((x) => x.name === `${a}.json`)).toBe(false);
  });

  it("#224: lehnt SharePoint jedes DELETE ab (immer 412), hört das Gerät nach 3 Läufen auf statt bei jedem Abgleich", async () => {
    let target: H | null = null;
    let file = "";
    // vor jedem DELETE ändert sich die Datei (wie ein Mandant, der if-match nie gelten lässt)
    const wrapJana = (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (file && (init?.method ?? "GET") === "DELETE" && url.includes(file) && target)
        for (const d of target.mock.tenant.drives.values()) {
          const it = d.items.get(file);
          if (it) it.version += 1;
        }
      return f(input, init);
    };
    const { tobias, jana } = await office({ wrapJana });
    target = jana;
    const a = aadOf(jana);
    file = hourFiles(jana).find((x) => x.name === `${a}.json`)!.id;
    await setPolicy(tobias, undefined);
    const from = jana.mock.allRequests().length;
    for (let i = 0; i < 5; i += 1) {
      await jana.pull();
      await flushAll(jana);
    }
    expect(hourDeletes(jana, from).map((r) => r.status)).toEqual([412, 412, 412]);
    expect(jana.store.getState().graph!.hoursOffDone).toBeTruthy();
    expect(hourFiles(jana).some((x) => x.name === `${a}.json`)).toBe(true);
  });

  it("vor dem Löschen wieder eingeschaltet: nichts gelöscht", async () => {
    const { tobias, jana, lukas } = await office();
    await setPolicy(tobias, undefined);
    await setPolicy(tobias, "all");
    expect(tobias.store.getState().setup!.insights!.projectHoursOffAt).toBeUndefined();
    const from = jana.mock.allRequests().length;
    for (const h of [jana, lukas]) {
      await h.pull();
      await flushAll(h);
    }
    expect(hourDeletes(jana, from)).toEqual([]);
    expect(hourFiles(jana)).toHaveLength(2);
  });

  it("Auftrag eingereiht, dann wieder eingeschaltet, bevor er läuft: nichts gelöscht", async () => {
    const { jana } = await office();
    // „Nicht teilen“ ist eben angekommen (Einrichtung gelesen), der Auftrag wird eingereiht …
    jana.store.applyExternal((d) => void (d.setup!.insights = { ...d.setup!.insights!, projectHours: undefined, projectHoursOffAt: "2026-11-26T18:00:00.000Z" }));
    const ops = hoursOffOps(jana.store.getState(), aadOf(jana));
    expect(ops).toHaveLength(1);
    jana.sync.queue.enqueue(ops, Date.now());
    // … und bevor er läuft, ist wieder eingeschaltet
    jana.store.applyExternal((d) => void (d.setup!.insights = { ...d.setup!.insights!, projectHours: "leads", projectHoursOffAt: undefined }));
    const from = jana.mock.allRequests().length;
    await flushAll(jana);
    expect(hourDeletes(jana, from)).toEqual([]);
    expect(hourFiles(jana)).toHaveLength(2);
  });

  it("#227: ohne OneDrive-Recht kein DELETE, der Wechsel bleibt offen; mit Recht wieder entfernt", async () => {
    // dasselbe Objekt nutzt der Abgleich (graph/sync.ts `caps`): Recht nach dem Einrichten entziehen
    const caps: Capabilities = { ...ALL_WORK };
    const { tobias, jana } = await office({ janaCaps: caps });
    const a = aadOf(jana);
    await setPolicy(tobias, undefined);
    caps.onedrive = false;
    const from = jana.mock.allRequests().length;
    for (let i = 0; i < 4; i += 1) {
      await jana.pull();
      await flushAll(jana);
    }
    expect(hourDeletes(jana, from)).toEqual([]);
    expect(hourFiles(jana).some((x) => x.name === `${a}.json`)).toBe(true);
    expect(jana.store.getState().graph!.hoursOffDone).toBeUndefined();
    // ohne Recht liest das Gerät die Einrichtung nicht: Wechsel von Hand ankommen lassen, Auftrag eingereiht – die
    // Prüfung im Auftrag selbst (graph/exec.ts project.hoursOff) muss das DELETE verhindern
    const off = tobias.store.getState().setup!.insights!.projectHoursOffAt!;
    jana.store.applyExternal((d) => void (d.setup!.insights = { ...d.setup!.insights!, projectHours: undefined, projectHoursOffAt: off }));
    jana.sync.queue.enqueue(hoursOffOps(jana.store.getState(), a), Date.now());
    const queued = jana.mock.allRequests().length;
    await flushAll(jana);
    expect(hourDeletes(jana, queued)).toEqual([]);
    expect(jana.store.getState().graph!.hoursOffDone).toBeUndefined();
    // Recht wieder da: der offene Wechsel läuft
    caps.onedrive = true;
    const next = jana.mock.allRequests().length;
    await jana.pull();
    await flushAll(jana);
    expect(hourDeletes(jana, next).map((r) => r.status)).toEqual([204]);
  });

  /** Janas DELETE auf die eigene Stundendatei bekommt immer `status` (Graph-Fehlerkörper, gedrosselt mit Retry-After 60 s), solange `on` */
  const refuse = (status: number, on = { v: true }) => ({
    on,
    wrap: (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (on.v && (init?.method ?? "GET") === "DELETE" && url.includes("/drives/"))
        return new Response(JSON.stringify({ error: { code: `c${status}`, message: "x" } }), { status, headers: { "content-type": "application/json", ...(status === 429 || status === 503 ? { "retry-after": "60" } : {}) } });
      return f(input, init);
    },
  });
  const hoursOffQueued = (h: H) => h.sync.queue.ops.some((o) => o.kind === "project.hoursOff");
  // Janas DELETEs zählt der Mock nicht (die Antwort kommt vom Netz davor): Versuche selbst zählen
  const counting = (wrap: (f: typeof fetch) => typeof fetch) => {
    const n = { v: 0 };
    return {
      n,
      wrap: (f: typeof fetch): typeof fetch => {
        const w = wrap(f);
        return async (input, init) => {
          if ((init?.method ?? "GET") === "DELETE") n.v += 1;
          return w(input, init);
        };
      },
    };
  };

  for (const status of [400, 403]) {
    it(`#226: DELETE endgültig abgelehnt (${status}): nach 3 Läufen Schluss, nie in der Warteschlange`, async () => {
      const r = counting(refuse(status).wrap);
      const { tobias, jana } = await office({ wrapJana: r.wrap });
      const a = aadOf(jana);
      await setPolicy(tobias, undefined);
      r.n.v = 0;
      for (let i = 0; i < 6; i += 1) {
        await jana.pull();
        await flushAll(jana);
        expect(hoursOffQueued(jana)).toBe(false);
      }
      expect(r.n.v).toBe(3);
      expect(jana.store.getState().graph!.hoursOffDone).toBeTruthy();
      expect(jana.store.getState().graph!.hoursOffTries).toBeUndefined();
      expect(hourFiles(jana).some((x) => x.name === `${a}.json`)).toBe(true);
    });
  }

  for (const status of [423, 429, 503]) {
    it(`#226: DELETE vorübergehend abgelehnt (${status}): Pause 5, 10, 20 … min, nach 6 Läufen Schluss`, async () => {
      const r = counting(refuse(status).wrap);
      const { tobias, jana } = await office({ wrapJana: r.wrap });
      await setPolicy(tobias, undefined);
      r.n.v = 0;
      const pauses: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        const before = Date.now();
        await jana.pull();
        await flushAll(jana);
        expect(hoursOffQueued(jana)).toBe(false);
        const tries = jana.store.getState().graph!.hoursOffTries;
        if (!tries) break;
        pauses.push(Math.round((tries.next! - before) / HOURS_OFF_PAUSE_MS));
        // während der Pause: kein Versuch
        const n = r.n.v;
        await jana.pull();
        await flushAll(jana);
        expect(r.n.v).toBe(n);
        // Pause vorbei (auch die Drosselung des Dienstes)
        resetThrottle();
        jana.store.applyExternal((d) => void (d.graph!.hoursOffTries!.next = Date.now() - 1));
      }
      expect(pauses).toEqual([1, 2, 4, 8, 16]);
      expect(r.n.v).toBe(6);
      expect(jana.store.getState().graph!.hoursOffDone).toBeTruthy();
    });
  }

  it("#225: liegen gebliebene Dateien sieht die Verwaltung (Team) und das eigene Gerät; erneut versuchen entfernt sie", async () => {
    const r = refuse(403);
    const { tobias, jana, lukas } = await office({ wrapJana: r.wrap });
    const a = aadOf(jana);
    // eingeschaltet: kein Hinweis
    expect(hoursLeft(tobias.store.getState())).toBeNull();
    await setPolicy(tobias, undefined);
    for (const h of [jana, lukas, jana, jana]) {
      await h.pull();
      await flushAll(h);
    }
    expect(jana.store.getState().graph!.hoursOffDone).toBeTruthy();
    // Jana: die eigene liegt noch, das Gerät hat aufgehört
    expect(hoursLeft(jana.store.getState())).toEqual({ own: 1, team: 1, stopped: true });
    // Verwaltung: liest den Projektordner und sieht Janas Datei (Lukas' ist weg); selbst ohne eigene
    await tobias.pull();
    await flushAll(tobias);
    expect(hoursLeft(tobias.store.getState())).toMatchObject({ own: 0, team: 1 });
    // Verwaltung stößt neu an (neuer Zeitstempel), Janas Gerät darf jetzt löschen
    r.on.v = false;
    await tobias.change((d) => retryProjectHoursOff(d, new Date(Date.now() + 1000)));
    await flushAll(tobias);
    await jana.pull();
    await flushAll(jana);
    expect(hourFiles(jana).some((x) => x.name === `${a}.json`)).toBe(false);
    expect(hoursLeft(jana.store.getState())).toBeNull();
    await tobias.pull();
    await flushAll(tobias);
    expect(hoursLeft(tobias.store.getState())).toBeNull();
  });

  it("#225: eigenes Gerät setzt nur sich zurück und versucht es noch einmal", async () => {
    const r = refuse(400);
    const { tobias, jana } = await office({ wrapJana: r.wrap });
    await setPolicy(tobias, undefined);
    for (let i = 0; i < 3; i += 1) {
      await jana.pull();
      await flushAll(jana);
    }
    expect(hoursLeft(jana.store.getState())?.stopped).toBe(true);
    r.on.v = false;
    jana.store.applyExternal((d) => {
      delete d.graph!.hoursOffDone;
      delete d.graph!.hoursOffTries;
    });
    await jana.pull();
    await flushAll(jana);
    // Lukas' Gerät hat noch nicht abgeglichen: Jana zählt nur die eigene
    expect(hoursLeft(jana.store.getState())).toMatchObject({ own: 0, team: 1 });
    // eingeschaltet bzw. nie umgeschaltet: retryProjectHoursOff tut nichts
    const before = tobias.store.getState().setup!.insights!.projectHoursOffAt;
    await setPolicy(tobias, "all");
    await tobias.change((d) => retryProjectHoursOff(d));
    expect(tobias.store.getState().setup!.insights!.projectHoursOffAt).toBeUndefined();
    expect(before).toBeTruthy();
  });
});
