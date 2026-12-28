// Anfrage-Rekorder (#329): jede Graph-Anfrage einmal, `$batch`-Teile einzeln, Schablonen ohne IDs und Namen,
// Ringpuffer mit fester Grenze, Export fürs Protokoll-ZIP ohne Pfade und IDs. Transport mit erfundenem fetch.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGraphHttp } from "./http";
import { anfragenExport, bereichOf, fehlerQuellen, kennung, letzteAnfragen, noteAnfrage, RING, resetAnfragen, schablone, setProjectsDrive, zaehler, zielOf } from "./anfragen";
import { mitQuelle } from "./quelle";
import { resetThrottle } from "./throttle";
import { batchGet } from "./util";

const DRIVE = "b!Xy7kQ2mZ-lL0aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1wX2yZ3";
const ITEM = "01ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const MAIL = "AAMkADQ5ZjE2YTQ0LWE3ZjUtNGQ5Ny1iNjIxLTJkYzFhNjA0ZmVhMwBGAAAAAAC";

function transport(answer: (url: string, init: RequestInit) => Response) {
  return createGraphHttp({ baseUrl: "https://graph.example/v1.0", getToken: async () => "t", fetch: (async (u: string, i: RequestInit) => answer(String(u), i)) as unknown as typeof fetch, sleep: async () => undefined });
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  resetAnfragen();
  resetThrottle();
  setProjectsDrive(() => undefined);
});
afterEach(() => setProjectsDrive(() => undefined));

describe("Schablonen", () => {
  it("ohne IDs, Namen, Adressen und Abfrage", () => {
    expect(schablone(`/drives/${DRIVE}/items/${ITEM}/children?$select=id,name&$top=200`)).toBe("/drives/{drive}/items/{item}/children");
    expect(schablone(`/users/anna.beispiel@firma.example/mailFolders/inbox/messages/${MAIL}`)).toBe("/users/{user}/mailFolders/inbox/messages/{message}");
    expect(schablone(`/users/anna.beispiel@firma.example/mailFolders/${MAIL}/messages/delta?$deltatoken=abc`)).toBe("/users/{user}/mailFolders/{folder}/messages/delta");
    expect(schablone(`/drives/${DRIVE}/root:/Projekte/Kunde Huber/Pläne:/children`)).toBe("/drives/{drive}/root:{path}:/children");
    expect(schablone("/me/drive/special/approot:/einstellungen.json:/content")).toBe("/me/drive/special/approot:{path}:/content");
    expect(schablone(`https://graph.example/v1.0/drives/${DRIVE}/root/delta?token=xyz`)).toBe("/drives/{drive}/root/delta");
    expect(schablone("/planner/plans/Abc123xYz456/tasks")).toBe("/planner/plans/{plan}/tasks");
    expect(schablone("/teams/9f1c2e1a-1111-4b2b-9c9c-0d0d0d0d0d0d/channels/19:abc@thread.tacv2/messages/delta")).toBe("/teams/{team}/channels/{channel}/messages/delta");
    expect(schablone("/sites/firma.sharepoint.com:/sites/Projekte:/drive")).toBe("/sites/{site}:{path}:/drive");
    expect(schablone("/me/calendarView?startDateTime=2026-12-01")).toBe("/me/calendarView");
    for (const tpl of [schablone(`/drives/${DRIVE}/root:/Projekte/Kunde Huber:/children`), schablone("/users/anna.beispiel@firma.example/messages")]) {
      expect(tpl).not.toMatch(/Huber|anna|firma|b!Xy/);
    }
  });

  it("Bereich und Ziel", () => {
    expect(bereichOf(`/drives/${DRIVE}/root/delta`)).toBe("files");
    expect(bereichOf("/me/messages")).toBe("mail");
    expect(bereichOf("/users/a@b.example/calendarView")).toBe("calendar");
    expect(bereichOf("/planner/plans/x/tasks")).toBe("planner");
    expect(bereichOf("/teams/x/channels/y/messages")).toBe("teams");
    expect(bereichOf("/me/onenote/notebooks")).toBe("onenote");
    expect(bereichOf("/me")).toBe("account");
    expect(zielOf(`/drives/${DRIVE}/root/delta`)).toBe(`d:${kennung(DRIVE)}`);
    expect(zielOf("/users/Anna.Beispiel@firma.example/messages")).toBe(`u:${kennung("anna.beispiel@firma.example")}`);
    expect(zielOf("/me/drive/root/children")).toBe("d:me");
    expect(zielOf("/me/messages")).toBe("me");
    expect(kennung(DRIVE)).toMatch(/^[0-9a-z]{6}$/);
  });
});

describe("Transport", () => {
  it("$batch: jeder Teil einzeln, mit eigenem Status und Retry-After; die Hülle selbst zählt nicht", async () => {
    const t = transport(() =>
      json(200, {
        responses: [
          { id: "0", status: 200, body: {} },
          { id: "1", status: 429, headers: { "Retry-After": "30" }, body: {} },
          { id: "2", status: 404, body: {} },
        ],
      }),
    );
    await t.request({ method: "POST", path: "/$batch", body: { requests: [0, 1, 2].map((i) => ({ id: String(i), method: "GET", url: `/drives/${DRIVE}/items/${ITEM}${i}/children` })) } });
    const list = letzteAnfragen();
    expect(list).toHaveLength(3);
    expect(list.every((a) => a.b && a.m === "GET" && a.tpl === "/drives/{drive}/items/{item}/children" && !a.w)).toBe(true);
    expect(list.map((a) => a.s).sort()).toEqual([200, 404, 429]);
    const thr = list.find((a) => a.s === 429)!;
    expect(thr.thr).toBe(true);
    expect(thr.ra).toBe(30);
    const z = zaehler().filter((x) => x.what === "files");
    expect(Object.fromEntries(z.map((x) => [x.klasse, x.n]))).toEqual({ ok: 1, "429": 1, fehlt: 1 });
  });

  it("$batch abgelehnt (429): jeder Teil als gedrosselt, jeder Versuch zählt", async () => {
    let n = 0;
    const t = transport(() => (n++ === 0 ? json(429, { error: { code: "TooManyRequests" } }, { "retry-after": "1" }) : json(200, { responses: [{ id: "0", status: 200, body: {} }, { id: "1", status: 200, body: {} }] })));
    // seit #332 wiederholt nicht der Transport die Hülle, sondern `batchGet` einmal gesammelt
    await batchGet(t, ["/me/messages", "/me/events"]);
    const list = letzteAnfragen();
    expect(list).toHaveLength(4);
    expect(list.filter((a) => a.thr)).toHaveLength(2);
    expect(list.filter((a) => a.s === 200).map((a) => a.area).sort()).toEqual(["calendar", "mail"]);
  });

  it("einzelne Anfrage: Wiederholung nach 503 zählt doppelt, Schreiben ist schreibend, Hauptablage eigener Bereich", async () => {
    setProjectsDrive(() => DRIVE);
    let n = 0;
    const t = transport((_u, init) => (init.method === "GET" && n++ === 0 ? json(503, {}, { "retry-after": "2" }) : json(200, { id: "x" })));
    await t.request({ method: "GET", path: `/drives/${DRIVE}/root/delta` });
    await t.request({ method: "PATCH", path: `/drives/${DRIVE}/items/${ITEM}`, body: { name: "neu" } });
    const [patch, ok, thr] = letzteAnfragen();
    expect(thr).toMatchObject({ s: 503, thr: true, ra: 2, area: "projectsDrive", w: false });
    expect(ok).toMatchObject({ s: 200, thr: false, area: "projectsDrive", tpl: "/drives/{drive}/root/delta" });
    expect(patch).toMatchObject({ m: "PATCH", w: true, tpl: "/drives/{drive}/items/{item}", key: `d:${kennung(DRIVE)}` });
  });

  it("keine Antwort zählt mit Status 0", async () => {
    const t = createGraphHttp({ baseUrl: "https://graph.example/v1.0", getToken: async () => "t", fetch: (async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch, sleep: async () => undefined, maxRetries: 1 });
    await t.request({ method: "GET", path: "/me/messages" });
    expect(letzteAnfragen().map((a) => a.s)).toEqual([0, 0]);
  });
});

describe("Speicher", () => {
  it("Ringpuffer hält höchstens RING Anfragen, neueste zuerst; Zähler zählen alle", () => {
    const t0 = Date.UTC(2026, 11, 17, 10, 0, 0);
    for (let i = 0; i < RING + 250; i += 1) noteAnfrage("GET", `/me/messages/${MAIL}${i}`, 200, t0 + i, { now: t0 + i });
    const list = letzteAnfragen();
    expect(list).toHaveLength(RING);
    expect(list[0]!.at).toBe(t0 + RING + 249);
    expect(list.at(-1)!.at).toBe(t0 + 250);
    expect(zaehler(t0 + RING + 300).find((x) => x.what === "mail" && x.klasse === "ok")!.n).toBe(RING + 250);
  });

  it("Zähler älter als 24 h fallen weg", () => {
    const t0 = Date.UTC(2026, 11, 17, 10, 0, 0);
    noteAnfrage("GET", "/me/messages", 200, t0, { now: t0 });
    noteAnfrage("GET", "/me/messages", 429, t0, { now: t0 + 3 * 3_600_000 });
    expect(zaehler(t0 + 3 * 3_600_000).filter((x) => x.what === "mail")).toHaveLength(2);
    expect(zaehler(t0 + 25 * 3_600_000).filter((x) => x.what === "mail").map((x) => x.klasse)).toEqual(["429"]);
  });

  it("Export fürs Protokoll-ZIP: keine Pfade, IDs, Adressen oder Namen", () => {
    const t0 = Date.UTC(2026, 11, 17, 10, 0, 0);
    noteAnfrage("GET", `/drives/${DRIVE}/root:/Projekte/Kunde Huber/Bauantrag Müller.pdf:/content`, 200, t0, { now: t0 + 40 });
    noteAnfrage("GET", `/users/anna.beispiel@firma.example/mailFolders/${MAIL}/messages?$filter=subject eq 'Angebot Huber'`, 429, t0, { now: t0 + 50, retryAfterS: 12 });
    noteAnfrage("GET", `https://graph.example/v1.0/drives/${DRIVE}/root/delta?token=geheimertoken123`, 200, t0, { now: t0 + 60 });
    const out = JSON.stringify(anfragenExport(500, t0 + 100));
    for (const leak of [DRIVE, ITEM, MAIL, "Huber", "Müller", "Bauantrag", "anna", "firma.example", "geheimertoken", "graph.example", "Projekte"]) expect(out).not.toContain(leak);
    expect(out).toContain("/drives/{drive}/root:{path}:/content");
    expect(out).toContain('"thr":true');
    expect(out).toContain('"ra":12');
    const e = anfragenExport(500, t0 + 100);
    expect(e.jeBereich24h.files).toEqual({ ok: 2 });
    expect(e.jeBereich24h.mail).toEqual({ "429": 1 });
  });

  // #348: welche Automation stellt die Anfragen, die fehlschlagen? (Überblick nennt sie statt nur „Mail“)
  it("Auslöser: Anfragen einer Automation tragen ihre ID, Fehler zählen je Stunde, Bereich und Automation; Export ohne ID", async () => {
    const auto = "auto-7Hq2Lr9xKe";
    const t = mitQuelle(
      transport((u) => (u.includes("/sentitems/") ? json(400, { error: { code: "BadRequest" } }) : u.includes("/drafts") ? json(404, { error: { code: "ErrorItemNotFound" } }) : json(200, { value: [] }))),
      auto,
    );
    await t.request({ method: "GET", path: "/users/info%40firma.example/mailFolders/sentitems/messages?$top=50" });
    await t.request({ method: "GET", path: "/users/info%40firma.example/mailFolders/sentitems/messages?$top=50" });
    await t.request({ method: "GET", path: "/users/info%40firma.example/mailFolders/drafts?$select=id" });
    await t.request({ method: "GET", path: "/users/info%40firma.example/mailFolders/inbox/messages" });
    // ohne Auslöser (Abgleich): zählt als Fehler, aber keiner Automation zu
    await transport(() => json(403, {})).request({ method: "GET", path: "/me/mailFolders/inbox/messages/delta" });
    expect(letzteAnfragen(4).map((a) => [a.s, a.q])).toEqual([
      [403, undefined],
      [200, auto],
      [404, auto],
      [400, auto],
    ]);
    // nur Fehler (4xx, 5xx, keine Antwort), nicht 404 („fehlt“) und nicht 2xx
    expect(fehlerQuellen().map(({ area, quelle, n }) => ({ area, quelle, n }))).toEqual([{ area: "mail", quelle: auto, n: 2 }]);
    expect(JSON.stringify(anfragenExport())).not.toContain(auto);
    expect(anfragenExport().letzte.find((a) => a.s === 400)).toMatchObject({ auto: kennung(auto) });
    // nach 24 h vergessen
    expect(fehlerQuellen(Date.now() + 25 * 3_600_000)).toEqual([]);
  });

  it("404/410 sind „fehlt“ (erwartete Antwort beim Nachschlagen), kein Fehler; 400/403 bleiben Fehler", async () => {
    const { klasseOf } = await import("./anfragen");
    expect(klasseOf({ s: 404, thr: false })).toBe("fehlt");
    expect(klasseOf({ s: 410, thr: false })).toBe("fehlt");
    expect(klasseOf({ s: 403, thr: false })).toBe("4xx");
    expect(klasseOf({ s: 400, thr: false })).toBe("4xx");
    expect(klasseOf({ s: 503, thr: false })).toBe("429");
  });
});
