// #268 (Rückmeldung 27.11.2026, nachgestellt ohne Bürodaten): Nach dem Standby hingen Anfragen von vor dem Schlaf, bis ihr
// Zeitlimit (60/120 s) ablief – bei erneut angehaltenem Prozess bis zum nächsten Aufwachen, 2 Stunden. Vertrag: Beim
// Aufwachen (Sprung der Uhr) wird jede laufende Anfrage abgebrochen. Lesen geht sofort neu raus. Eine Änderung wird nie
// blind wiederholt: „keine Antwort“ (Status 0, gesendet), die Warteschlange prüft zuerst (exec.ts `classify` → unknown).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGraphHttp } from "./http";
import { noteAlive, resetWake, setWakeClock } from "../platform/wake";
import { recentLog } from "../platform/applog";

/** Falsche Uhr: Wanduhr und monotone Uhr getrennt stellbar (angehaltener Prozess: nur die Wanduhr springt) */
function fakeClock() {
  const c = { wallMs: Date.UTC(2026, 10, 27, 11, 20, 30), monoMs: 1_000 };
  setWakeClock({ wall: () => c.wallMs, mono: () => c.monoMs });
  return c;
}

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Antwort, die nie kommt (tote Verbindung nach dem Standby) – endet nur über das AbortSignal */
const hanging = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

const base = { baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", sleep: async () => undefined };

describe("Aufwachen: laufende Anfragen neu ansetzen (#268)", () => {
  beforeEach(() => resetWake());
  afterEach(() => resetWake());

  it("Lesen von vor dem Schlaf: beim Aufwachen sofort neu gesendet, nicht erst nach dem Zeitlimit", async () => {
    const clock = fakeClock();
    let calls = 0;
    const http = createGraphHttp({
      ...base,
      // Standard-Zeitlimit (60 s): ohne Aufwach-Erkennung liefe dieser Test über die Testgrenze (30 s, vite.config.ts)
      fetch: (async (_u: string, init: RequestInit) => ((calls += 1), calls === 1 ? hanging(init) : new Response('{"value":[1]}', { headers: { "content-type": "application/json" } }))) as unknown as typeof fetch,
    });
    const pending = http.request({ method: "GET", path: "/me/onenote/notebooks" });
    await tick();
    expect(calls).toBe(1);
    // 4,6 Stunden Standby
    clock.wallMs += 16_618_000;
    clock.monoMs += 5_000;
    expect(noteAlive()).toBe(16_618_000);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ value: [1] });
    expect(calls).toBe(2);
    expect(recentLog().some((l) => l.includes("[aufwachen] aufgewacht nach 16618 s, 1 laufende Schritte neu angesetzt (1 Anfragen neu gesendet)"))).toBe(true);
  });

  it("Änderung von vor dem Schlaf: nicht wiederholt, „keine Antwort“ (gesendet) – die Warteschlange prüft zuerst", async () => {
    const clock = fakeClock();
    let calls = 0;
    const http = createGraphHttp({ ...base, fetch: (async (_u: string, init: RequestInit) => ((calls += 1), hanging(init))) as unknown as typeof fetch });
    const pending = http.request({ method: "POST", path: "/me/events", body: { subject: "x" } });
    await tick();
    clock.wallMs += 7_200_000;
    noteAlive();
    const res = await pending;
    expect(calls).toBe(1);
    expect(res.status).toBe(0);
    // gesendet: Ausgang unklar (exec.ts classify → unknown), nicht „nie raus“
    expect(res.notSent).toBeFalsy();
    expect(res.body.error.code).toBe("timeout");
    expect(recentLog().some((l) => l.includes("aufgewacht nach 7200 s, 1 laufende Schritte neu angesetzt (1 Änderungen als unklar an die Suche übergeben)"))).toBe(true);
  });

  it("Download mitten im Lesen: beim Aufwachen neu angesetzt", async () => {
    const clock = fakeClock();
    let calls = 0;
    const http = createGraphHttp({
      ...base,
      fetch: (async (_u: string, init: RequestInit) => {
        calls += 1;
        if (calls > 1) return new Response(new Uint8Array([7, 8]), { status: 200 });
        // erstes Stück kommt, dann nichts mehr
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array([1]));
            init.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          },
        });
        return new Response(body, { status: 200 });
      }) as unknown as typeof fetch,
    });
    const pending = http.request({ method: "GET", path: "/me/drive/items/x/content", responseType: "base64" });
    await tick();
    await tick();
    clock.wallMs += 600_000;
    noteAlive();
    const res = await pending;
    expect(calls).toBe(2);
    expect(res.status).toBe(200);
    expect(res.body).toBe(btoa(String.fromCharCode(7, 8)));
  });

  it("Stück einer Upload-Sitzung: vor der Antwort neu gesendet, mitten im Lesen als unklar gezählt (Frage der Wache)", async () => {
    const clock = fakeClock();
    let calls = 0;
    const http = createGraphHttp({
      ...base,
      fetch: (async (_u: string, init: RequestInit) => {
        calls += 1;
        if (calls === 1) return hanging(init);
        if (calls === 2) return new Response('{"nextExpectedRanges":["100-"]}', { headers: { "content-type": "application/json" } });
        // Antwort kommt, der Körper bleibt stecken
        const body = new ReadableStream<Uint8Array>({ start: (c) => void init.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))) });
        return new Response(body, { status: 202, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    });
    const first = http.uploadChunk!("https://upload.example/s1", new Uint8Array(100), { "content-range": "bytes 0-99/200" });
    await tick();
    clock.wallMs += 3_600_000;
    noteAlive();
    expect((await first).status).toBe(200);
    expect(calls).toBe(2);
    expect(recentLog().at(-1)).toContain("aufgewacht nach 3600 s, 1 laufende Schritte neu angesetzt (1 Anfragen neu gesendet)");
    const second = http.uploadChunk!("https://upload.example/s1", new Uint8Array(100), { "content-range": "bytes 100-199/200" });
    await tick();
    await tick();
    clock.wallMs += 3_600_000;
    noteAlive();
    const res = await second;
    expect(res.status).toBe(0);
    expect(calls).toBe(3);
    expect(recentLog().some((l) => l.includes("aufgewacht nach 3600 s, 1 laufende Schritte neu angesetzt (1 Änderungen als unklar an die Suche übergeben)"))).toBe(true);
  });

  it("verborgenes Fenster (Zeitgeber einmal je Minute) ist kein Aufwachen", async () => {
    const clock = fakeClock();
    let calls = 0;
    const http = createGraphHttp({ ...base, fetch: (async (_u: string, init: RequestInit) => ((calls += 1), calls === 1 ? hanging(init) : new Response("{}"))) as unknown as typeof fetch });
    const pending = http.request({ method: "GET", path: "/me" });
    await tick();
    clock.wallMs += 61_000;
    clock.monoMs += 61_000;
    expect(noteAlive()).toBe(0);
    await tick();
    expect(calls).toBe(1);
    // aufräumen: jetzt wirklich aufwachen
    clock.wallMs += 3_600_000;
    noteAlive();
    expect((await pending).status).toBe(200);
  });
});
