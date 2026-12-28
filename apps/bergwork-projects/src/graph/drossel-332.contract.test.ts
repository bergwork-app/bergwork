// #332: Drosselung nach Microsofts Regel (Fehlerkatalog #328, Lücke 1 und 8). Rückmeldung 17.12.2026: berg:work hatte SharePoint
// mit Anfragen überlastet (429 `activityLimitReached`), die OneDrive-Synchronisierung kam durcheinander. Microsoft zählt
// gedrosselte und wiederholte Anfragen mit; Retry-After ist ganz abzuwarten, gedrosselte Teile eines `$batch` gesammelt
// einmal zu wiederholen, ein dauerhaft gedrosselter Dienst ganz zu pausieren.
//
// Rotproben (vor #332 rot): Retry-After 300 → keine Anfrage vor Ablauf; 10 gedrosselte Teile → höchstens eine
// Wiederholungsrunde; Dauerdrosselung → wachsende Pause; Nutzeraktion bei Drosselung → schneller Fehler.

import { afterEach, describe, expect, it } from "vitest";
import { createGraphHttp, USER_MAX_WAIT_MS } from "./http";
import { BLOCK_MS, resetThrottle, setThrottleClock, STORM_LIMIT, throttledFor } from "./throttle";
import { showThrottle } from "./throttle-show";
import { batchGet } from "./util";
import { classify } from "./exec";
import { readingTransport, SYNC_MAX_WAIT_MS } from "./pull";
import { harness } from "./testing";
import { serviceOf } from "./throttle";
import { recentLog } from "../platform/applog";
import { getHinweise } from "../platform/hinweise";
import { letzteAnfragen, resetAnfragen } from "./anfragen";
import type { GraphRequest } from "./types";

afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

const DRIVE = "/drives/b!abc/items/01XYZ";
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Transport mit erfundenem fetch, eigener Uhr und gezähltem Warten */
function setup(answer: (path: string, init: RequestInit) => Response) {
  let clock = Date.now();
  setThrottleClock(() => clock);
  const sent: { method: string; path: string; body?: unknown }[] = [];
  let slept = 0;
  const t = createGraphHttp({
    baseUrl: "https://graph.example/v1.0",
    getToken: async () => "t",
    fetch: (async (u: string, init: RequestInit) => {
      const path = String(u).replace("https://graph.example/v1.0", "");
      sent.push({ method: init.method ?? "GET", path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return answer(path, init);
    }) as unknown as typeof fetch,
    sleep: async (ms) => {
      slept += ms;
      clock += ms;
    },
  });
  return { t, sent, slept: () => slept, advance: (ms: number) => (clock += ms), now: () => clock };
}

describe("Retry-After ganz einhalten (#332)", () => {
  it("Retry-After 300 s: vor Ablauf keine Anfrage an den Dienst – weder Abgleich noch Nutzeraktion", async () => {
    let throttle = true;
    const s = setup(() => (throttle ? json(429, { error: { code: "activityLimitReached" } }, { "retry-after": "300" }) : json(200, { id: "x" })));
    const reading = readingTransport(s.t);
    const first = await reading.request({ method: "GET", path: `${DRIVE}/children` });
    expect(first.status).toBe(429);
    expect(s.sent).toHaveLength(1);
    throttle = false;

    // vorher: Sperre auf 120 s gekappt, ab dann fragte der nächste Takt wieder
    s.advance(130_000);
    expect(throttledFor(DRIVE), "Sperre bis zum echten Retry-After").toBeGreaterThan(160_000);
    const sync = await reading.request({ method: "GET", path: `${DRIVE}/children` });
    const user = await s.t.request({ method: "GET", path: `${DRIVE}/content`, responseType: "base64" });
    expect(sync).toMatchObject({ status: 429, notSent: true });
    expect(user).toMatchObject({ status: 429, notSent: true });
    expect(s.sent, "keine Anfrage an drive vor Ablauf").toHaveLength(1);
    expect(recentLog().some((l) => /\[drossel\] GET drive 429, Retry-After 300 s/.test(l))).toBe(true);

    s.advance(171_000);
    const after = await reading.request({ method: "GET", path: `${DRIVE}/children` });
    expect(after.status).toBe(200);
    expect(s.sent).toHaveLength(2);
  });

  it("ausgelassene Anfragen zählt der Rekorder (#329) als „skip“, nicht als gesendet", async () => {
    resetAnfragen();
    const s = setup(() => json(429, { error: { code: "activityLimitReached" } }, { "retry-after": "300" }));
    await readingTransport(s.t).request({ method: "GET", path: `${DRIVE}/children` });
    s.advance(10_000);
    await s.t.request({ method: "PATCH", path: DRIVE, body: { name: "neu" } });
    await batchGet(readingTransport(s.t), [`${DRIVE}/children`, `${DRIVE}/children?x=1`]);
    const list = letzteAnfragen();
    expect(list.filter((a) => a.skip)).toHaveLength(3);
    expect(list.filter((a) => !a.skip && a.thr)).toHaveLength(1);
    expect(s.sent).toHaveLength(1);
  });

  it("Abgleich: gedrosselter Dienst pausiert seine Bereiche (areaPauses) bis zum Ende der Sperre, nicht nur 120 s", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ now: () => clock });
    const mail = (from: number) => h.mock.requests.slice(from).filter((r) => r.path !== "/$batch" && serviceOf(r.path) === "mail").length;
    let n = h.mock.requests.length;
    await h.pull();
    expect(mail(n), "Mock liest Mail im Abgleich").toBeGreaterThan(0);
    h.mock.inject({ method: "GET", path: /\/messages/, status: 429, retryAfter: 300, times: 1000 });
    await h.pull();
    h.mock.clearInjections();

    clock += 130_000;
    n = h.mock.requests.length;
    await h.pull();
    expect(mail(n), "während Retry-After keine Mail-Anfrage").toBe(0);
    expect(h.sync.areaPauses?.().find((p) => p.name === "mail")).toMatchObject({ status: 429 });
    expect(recentLog().some((l) => /\[abgleich\] mail: ausgelassen für \d+ s \(mail gedrosselt\)/.test(l)), recentLog().slice(-30).join("\n")).toBe(true);

    clock += 171_000;
    n = h.mock.requests.length;
    await h.pull();
    expect(mail(n), "nach der Sperre liest der Abgleich wieder").toBeGreaterThan(0);
  });
});

describe("$batch: gedrosselte Teile einmal gesammelt (#332)", () => {
  it("10 gedrosselte Teile: höchstens eine Wiederholungsrunde als neuer $batch, keine Einzelabrufe", async () => {
    const s = setup((path, init) => {
      if (path === "/$batch") {
        const reqs = (JSON.parse(String(init.body)) as { requests: { id: string }[] }).requests;
        return json(200, { responses: reqs.map((r) => ({ id: r.id, status: 429, headers: { "Retry-After": "1" }, body: { error: { code: "activityLimitReached" } } })) });
      }
      return json(429, { error: { code: "activityLimitReached" } }, { "retry-after": "1" });
    });
    const paths = Array.from({ length: 10 }, (_, i) => `${DRIVE}${i}/children`);
    const failed: { index: number; status: number }[] = [];
    const out = await batchGet(readingTransport(s.t), paths, undefined, failed);
    expect(out.every((x) => x === null)).toBe(true);
    const batches = s.sent.filter((r) => r.path === "/$batch");
    const parts = batches.reduce((k, b) => k + ((b.body as { requests: unknown[] }).requests.length ?? 0), 0) + s.sent.filter((r) => r.path !== "/$batch").length;
    // vorher: 1 $batch, dann jeder Teil einzeln mit bis zu 4 Wiederholungen = 10 + 50 Anfragen
    expect(s.sent.filter((r) => r.path !== "/$batch"), "keine Einzelabrufe").toHaveLength(0);
    expect(batches.length, "höchstens eine Wiederholungsrunde").toBeLessThanOrEqual(2);
    expect(parts).toBeLessThanOrEqual(20);
    expect(failed.map((f) => f.index).sort((a, b) => a - b)).toEqual(paths.map((_, i) => i));
    expect(recentLog().some((l) => /\$batch: 10 von 10 Teilen gedrosselt bzw\. gestört, einmal gesammelt nach 1 s/.test(l))).toBe(true);
  });

  it("die Hülle eines $batch wiederholt der Transport nicht selbst", async () => {
    const s = setup(() => json(429, { error: { code: "TooManyRequests" } }, { "retry-after": "1" }));
    const res = await s.t.request({ method: "POST", path: "/$batch", body: { requests: [{ id: "1", method: "GET", url: `${DRIVE}/children` }] } });
    expect(res.status).toBe(429);
    expect(s.sent).toHaveLength(1);
  });
});

describe("Dauerdrosselung (#332)", () => {
  it(`mehr als ${STORM_LIMIT} gedrosselte Antworten in 5 min: der Dienst pausiert, jedes weitere Mal länger`, async () => {
    const s = setup(() => json(429, { error: { code: "activityLimitReached" } }));
    const reading = readingTransport(s.t, 0);
    const burst = async () => {
      for (let i = 0; i <= STORM_LIMIT; i += 1) await reading.request({ method: "GET", path: `${DRIVE}/children?i=${i}` });
    };
    await burst();
    expect(recentLog().some((l) => /\[drossel\] drive pausiert für 60 s \(21 gedrosselt in 5 min\)/.test(l)), recentLog().slice(-5).join("\n")).toBe(true);
    // vorher: 429 ohne Retry-After setzte keine Sperre, jeder Takt fragte weiter
    const pause1 = throttledFor(DRIVE);
    expect(pause1).toBe(60_000);
    let n = s.sent.length;
    await reading.request({ method: "GET", path: `${DRIVE}/children` });
    expect(s.sent.length, "während der Pause nichts gesendet").toBe(n);

    s.advance(61_000);
    await burst();
    const pause2 = throttledFor(DRIVE);
    expect(pause2, "zweite Pause länger").toBe(120_000);
    expect(recentLog().some((l) => /\[drossel\] drive pausiert für 120 s \(21 gedrosselt in 5 min\)/.test(l))).toBe(true);
    s.advance(121_000);
    await burst();
    expect(throttledFor(DRIVE)).toBe(240_000);
    // andere Dienste laufen weiter
    n = s.sent.length;
    await reading.request({ method: "GET", path: "/me/messages" });
    expect(s.sent.length).toBe(n + 1);
  });

  it("über 30 min nur 503 (möglicher Block): eine Warnzeile und ein Hinweis, weg mit der ersten Antwort", async () => {
    let status = 503;
    const s = setup(() => json(status, { error: { code: "serviceNotAvailable" } }));
    const off = showThrottle();
    try {
      const reading = readingTransport(s.t, 0);
      for (let i = 0; i < 4; i += 1) {
        await reading.request({ method: "GET", path: `${DRIVE}/children` });
        s.advance(BLOCK_MS / 3 + 1000);
      }
      const warn = recentLog().filter((l) => /warn \[drossel\] drive seit \d+ min ohne erfolgreiche Antwort \(\d+× 503, 0× 429\) – möglicher Block/.test(l));
      expect(warn, recentLog().slice(-10).join("\n")).toHaveLength(1);
      const hint = getHinweise().find((h) => h.key === "drossel:block:drive");
      expect(hint?.was).toMatch(/OneDrive\/SharePoint (seit \d+ min gesperrt|blocked for \d+ min)/);
      status = 200;
      await reading.request({ method: "GET", path: `${DRIVE}/children` });
      expect(getHinweise().find((h) => h.key === "drossel:block:drive")).toBeUndefined();
      expect(recentLog().some((l) => /\[drossel\] drive antwortet wieder/.test(l))).toBe(true);
    } finally {
      off();
    }
  });
});

describe("Nutzeraktion bei Drosselung (#332)", () => {
  it("Speichern bei Retry-After 120 s: gleich 429 zurück (Warteschlange versucht später), nicht minutenlang warten", async () => {
    const s = setup(() => json(429, { error: { code: "activityLimitReached" } }, { "retry-after": "120" }));
    const req: GraphRequest = { method: "PATCH", path: DRIVE, body: { name: "neu" } };
    const res = await s.t.request(req);
    // vorher: 4 × 120 s gewartet und fünfmal gesendet
    expect(s.slept(), "nicht gewartet").toBeLessThanOrEqual(USER_MAX_WAIT_MS);
    expect(s.sent).toHaveLength(1);
    expect(res.status).toBe(429);
    expect(classify(res, req)).toMatchObject({ status: "retry", unknown: false, afterMs: 120_000 });
    // Öffnen gleich danach: nicht gesendet, sofort Antwort
    const open = await s.t.request({ method: "GET", path: `${DRIVE}/content`, responseType: "base64" });
    expect(open).toMatchObject({ status: 429, notSent: true });
    expect(s.sent).toHaveLength(1);
    expect(classify(open, { method: "GET", path: `${DRIVE}/content` }).status).toBe("retry");
  });

  it("kurze Drosselung (Retry-After 5 s): die Nutzeraktion wartet und kommt durch", async () => {
    let n = 0;
    const s = setup(() => (n++ === 0 ? json(429, {}, { "retry-after": "5" }) : json(200, { id: "x" })));
    const res = await s.t.request({ method: "PATCH", path: DRIVE, body: { name: "neu" } });
    expect(res.status).toBe(200);
    expect(s.slept()).toBe(5000);
    expect(s.sent).toHaveLength(2);
  });

  it("Senden (`once`) bei Retry-After über der Grenze: einmal gesendet, sofort zurück, sicher nicht ausgeführt", async () => {
    const s = setup(() => json(429, {}, { "retry-after": "60" }));
    const req: GraphRequest = { method: "POST", path: "/me/messages/m1/send", once: true };
    const res = await s.t.request(req);
    expect(s.sent).toHaveLength(1);
    expect(s.slept()).toBe(0);
    expect(classify(res, req)).toMatchObject({ status: "retry", unknown: false });
    expect(SYNC_MAX_WAIT_MS).toBeLessThan(USER_MAX_WAIT_MS);
  });
});
