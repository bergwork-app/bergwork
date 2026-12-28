// #354 Fehler 5: Sperrdateien im eigenen App-Ordner (`approot:/automationen/sperren`) wurden nie aufgeräumt. Hier: welche
// abgelaufen sind (nie eine, die ein Gerät noch anfragen kann) und dass das Aufräumen die Zahl der Anfragen begrenzt
// (jeder Teil eines `$batch` zählt bei Microsoft einzeln), bei Drosselung aufhört und mit eTag löscht.
import { describe, expect, it } from "vitest";
import type { GraphRequest, GraphResponse, GraphTransport } from "../../graph/types";
import { BATCH, EVENT_KEEP_MS, expiredLocks, MAX_DELETES, OWN_LOCKS, SCAN_MAX_MS, SLOT_KEEP_MS, slotOf, sweepLocks, type LockItem } from "./sperren";

const NOW = new Date("2026-12-18T12:00:00Z");
const DAY = 86_400_000;
const slotName = (key: string, at: Date) => `${key}-${at.toISOString().replace(/[:.]/g, "-")}.json`;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("abgelaufene Sperren", () => {
  it("Termin-Namen wie takeLock (auch mit Projekt im Schlüssel)", () => {
    expect(slotOf(slotName("auto.x.p-1", ago(DAY)))).toEqual({ key: "auto.x.p-1", at: ago(DAY).getTime() });
    expect(slotOf("ereignis-abc.json")).toBeNull();
  });

  it("Zeitplan: alte Termine weg, wenn ein jüngerer da ist; der jüngste bleibt immer (auch ein seltener Monatstermin)", () => {
    const items: LockItem[] = [
      { id: "1", name: slotName("a", ago(30 * DAY)) },
      { id: "2", name: slotName("a", ago(20 * DAY)) },
      { id: "3", name: slotName("a", ago(10 * DAY)) }, // jünger als SLOT_KEEP_MS: bleibt
      { id: "4", name: slotName("a", ago(1 * DAY)) },
      { id: "5", name: slotName("monat", ago(200 * DAY)) }, // einziger, also jüngster: bleibt
      { id: "6", name: slotName("a.p-1", ago(40 * DAY)) }, // anderes Projekt, einziger: bleibt
    ];
    expect(expiredLocks(items, NOW).map((x) => x.id)).toEqual(["1", "2"]);
  });

  it("Ereignis/Datei: erst nach EVENT_KEEP_MS (länger, als nachgeholt wird); Unbekanntes bleibt", () => {
    expect(SCAN_MAX_MS).toBeLessThan(EVENT_KEEP_MS);
    const items: LockItem[] = [
      { id: "e1", name: "ereignis-1a2b.json", createdDateTime: ago(EVENT_KEEP_MS + DAY).toISOString() },
      { id: "e2", name: "ereignis-3c4d.json", createdDateTime: ago(EVENT_KEEP_MS - DAY).toISOString() },
      { id: "d1", name: "datei-5e6f.json", createdDateTime: ago(EVENT_KEEP_MS + 2 * DAY).toISOString() },
      { id: "x", name: "fremd.json", createdDateTime: ago(999 * DAY).toISOString() },
      { id: "n", name: "ereignis-ohne-datum.json" },
      { id: "s1", name: slotName("aufraeumen", ago(SLOT_KEEP_MS + DAY)) },
      { id: "s2", name: slotName("aufraeumen", ago(DAY)) },
    ];
    expect(expiredLocks(items, NOW).map((x) => x.id)).toEqual(["d1", "e1", "s1"]);
  });
});

/** Mock: Seiten der Liste, $batch-Löschen mit Antwort je Teil; zählt Anfragen und Teile */
function mockGraph(items: LockItem[], opts: { pageSize?: number; throttleAfterParts?: number; folderMissing?: boolean; recreated?: Set<string> } = {}) {
  const store = new Map(items.map((i) => [i.id, { ...i, eTag: i.eTag ?? `"${i.id}-1"` }]));
  const log = { requests: 0, parts: 0, deletes: [] as string[], ifMatch: [] as string[] };
  const pageSize = opts.pageSize ?? 999;
  const t: GraphTransport = {
    async request<T>(req: GraphRequest): Promise<GraphResponse<T>> {
      log.requests += 1;
      const res = (status: number, body: unknown) => ({ status, headers: {}, body }) as GraphResponse<T>;
      if (req.method === "GET") {
        if (opts.folderMissing) return res(404, null);
        expect(req.path.startsWith(OWN_LOCKS)).toBe(true);
        const skip = Number(/skip=(\d+)/.exec(req.path)?.[1] ?? 0);
        const all = [...store.values()];
        const page = all.slice(skip, skip + pageSize);
        return res(200, { value: page, ...(skip + pageSize < all.length ? { "@odata.nextLink": `${OWN_LOCKS}:/children?skip=${skip + pageSize}` } : {}) });
      }
      expect(req.method).toBe("POST");
      expect(req.path).toBe("/$batch");
      const parts = (req.body as { requests: { id: string; method: string; url: string; headers?: Record<string, string> }[] }).requests;
      expect(parts.length).toBeLessThanOrEqual(20);
      const responses = parts.map((p) => {
        log.parts += 1;
        expect(p.method).toBe("DELETE");
        if (opts.throttleAfterParts !== undefined && log.parts > opts.throttleAfterParts) return { id: p.id, status: 429, headers: { "Retry-After": "30" } };
        const id = decodeURIComponent(p.url.split("/").pop()!);
        if (p.headers?.["If-Match"]) log.ifMatch.push(id);
        if (opts.recreated?.has(id)) return { id: p.id, status: 412 };
        if (!store.has(id)) return { id: p.id, status: 404 };
        store.delete(id);
        log.deletes.push(id);
        return { id: p.id, status: 204 };
      });
      return res(200, { responses });
    },
  };
  return { t, log, store };
}

const many = (n: number, prefix = "ereignis", age = EVENT_KEEP_MS + DAY): LockItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}-${i.toString(36)}x.json`, createdDateTime: ago(age + i * 1000).toISOString() }));

describe("Aufräumen ohne Anfragesturm", () => {
  it("2 500 abgelaufene: höchstens MAX_DELETES je Durchgang, je $batch 20 Teile, Pause dazwischen, Rest beim nächsten Mal", async () => {
    const { t, log, store } = mockGraph([...many(2500), ...many(50, "datei", DAY)], { pageSize: 999 });
    const pauses: number[] = [];
    const r = await sweepLocks(t, NOW, { pause: async (ms) => void pauses.push(ms) });
    expect(r).toMatchObject({ listed: 2550, deleted: MAX_DELETES, stopped: false, more: true });
    expect(log.parts).toBe(MAX_DELETES);
    // 3 Seiten lesen + MAX_DELETES/20 Pakete
    expect(log.requests).toBe(3 + MAX_DELETES / BATCH);
    expect(pauses).toHaveLength(MAX_DELETES / BATCH - 1);
    expect(log.ifMatch).toHaveLength(MAX_DELETES);
    // die jungen bleiben
    expect([...store.keys()].filter((k) => k.startsWith("datei"))).toHaveLength(50);
    // die ältesten zuerst
    expect(log.deletes[0]).toBe("ereignis2499");
  });

  it("gedrosselt (429 in einem Teil): hört nach diesem Paket auf, keine Wiederholung", async () => {
    const { t, log } = mockGraph(many(200), { throttleAfterParts: 30 });
    const r = await sweepLocks(t, NOW, { pause: async () => undefined });
    expect(r.stopped).toBe(true);
    expect(r.deleted).toBe(30);
    expect(log.requests).toBe(1 + 2);
  });

  it("zwei Geräte: schon gelöscht (404) zählt als erledigt, inzwischen neu geschrieben (412) bleibt", async () => {
    const items = many(5);
    const { t, store } = mockGraph(items, { recreated: new Set(["ereignis1"]) });
    store.delete("ereignis2");
    // Liste wie vor dem Löschen des anderen Geräts
    const listed = mockGraph(items).t;
    const t2: GraphTransport = { request: (req) => (req.method === "GET" ? listed.request(req) : t.request(req)) };
    const r = await sweepLocks(t2, NOW, { pause: async () => undefined });
    expect(r.deleted).toBe(4);
    expect(store.has("ereignis1")).toBe(true);
  });

  it("ohne Sperrordner: eine Anfrage, nichts angelegt", async () => {
    const { t, log } = mockGraph([], { folderMissing: true });
    expect(await sweepLocks(t, NOW)).toMatchObject({ deleted: 0, more: false });
    expect(log.requests).toBe(1);
  });

  it("nichts abgelaufen: nur lesen", async () => {
    const { t, log } = mockGraph(many(30, "ereignis", DAY));
    expect(await sweepLocks(t, NOW)).toMatchObject({ deleted: 0, more: false, listed: 30 });
    expect(log.requests).toBe(1);
  });
});
