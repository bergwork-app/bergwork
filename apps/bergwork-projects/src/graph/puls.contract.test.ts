// Vertragstest gemeinsamer Puls (#209/#210, Rückmeldung 26.11.2026: ein in Outlook geänderter Termin kam erst spät an /
// ein gemeinsamer Takt von höchstens 3 Sekunden wäre gut, wenn er den Dienst nicht überlastet): je Takt EINE `POST /$batch` mit den
// Deltas von Posteingang, Gesendeten Elementen, eigenem Kalender und Hauptablage. Übernimmt gezielt, entfernt nur bei
// `@removed`, eigene wartende Änderungen gewinnen, 429/503 pausiert nur die betroffene Quelle.

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import { toGraphTime } from "./convert";
import { resetThrottle, setThrottleClock } from "./throttle";
import { dumpRequests, harness, type Harness } from "./testing";
import type { MockGraph } from "./mock/server";
import { onAppLog } from "../platform/applog";

afterAll(() => dumpRequests());
afterEach(() => {
  resetThrottle();
  setThrottleClock(Date.now);
});

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const ME = mail("u-alex");
const KOLLEGE = mail("u-tobias");

const batches = (mock: MockGraph) => mock.requests.filter((r) => r.method === "POST" && r.path === "/$batch");
const deltaBatch = (r: { body?: unknown }) => ((r.body as { requests?: { id: string; url: string }[] })?.requests ?? []);
/** Anfragen, die nur der volle Abgleich stellt (Ordnerliste, Kalenderansicht ohne Delta, Kontakte, Chats) */
const fullSync = (mock: MockGraph) => mock.requests.filter((r) => /^\/me\/mailFolders\?|^\/me\/calendarView\?|\/contacts|\/chats\?|\/joinedTeams/.test(r.path));

/** eigener Einzeltermin im Standardkalender (aus den Beispieldaten) */
function ownEvent(h: Harness) {
  const s = h.store.getState();
  return s.events.find((e) => e.ownerId === s.me && e.graph?.id && !e.recurrence && !e.seriesId && !e.allDay && e.isOrganizer !== false)!;
}

async function ready(options: Parameters<typeof harness>[0] = {}) {
  const h = await harness({ user: ME, ...options });
  // erster Takt: Delta-Zeichen je Quelle (den Stand hat eben der volle Abgleich gelesen)
  await h.sync.pulseNow!();
  return h;
}

describe("Gemeinsamer Puls (#210)", () => {
  it("ein Takt = eine $batch mit vier Deltas; neue Mail im Posteingang samt Anhang nach einem Takt da, ohne vollen Abgleich", async () => {
    const h = await harness({ user: ME });
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    const first = batches(h.mock);
    expect(first).toHaveLength(1);
    expect(deltaBatch(first[0]!).map((r) => r.id).sort()).toEqual(["calendar", "drive", "inbox", "sent"]);
    expect(deltaBatch(first[0]!).every((r) => r.url.includes("/delta"))).toBe(true);
    // nacheinander (dependsOn-Kette): höchstens eine gleichzeitige Outlook-Anfrage je Gerät und Postfach
    const chain = deltaBatch(first[0]!) as { id: string; dependsOn?: string[] }[];
    chain.forEach((r, i) => expect(r.dependsOn).toEqual(i ? [chain[i - 1]!.id] : undefined));
    const m = h.mock.receive(ME, { subject: "Grenzverhandlung Protokoll", from: "amt@extern.example", attachments: [{ name: "protokoll.pdf", content: "%PDF-1.4 test" }] });
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    const got = h.store.getState().mails.find((x) => x.graph?.id === m.id);
    expect(got?.subject).toBe("Grenzverhandlung Protokoll");
    expect(got?.folderId).toMatch(/:inbox$/);
    expect(got?.attachments.map((a) => a.name)).toEqual(["protokoll.pdf"]);
    expect(fullSync(h.mock)).toEqual([]);
    // Delta-Zeichen des vollen Abgleichs unberührt: der nächste volle Abgleich kennt die Mail genau einmal
    await h.pull();
    expect(h.store.getState().mails.filter((x) => x.graph?.id === m.id)).toHaveLength(1);
    expect(h.mock.violations).toEqual([]);
  });

  it("Termin in Outlook geändert → nach einem Takt in der App; gelöscht → weg (nur mit @removed)", async () => {
    const h = await ready();
    const ev = ownEvent(h);
    const gid = ev.graph!.id;
    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setHours(14, 0, 0, 0);
    const end = new Date(start.getTime() + 90 * 60_000);
    h.mock.outlook(ME).edit(gid, { subject: "Abnahme verschoben", start: toGraphTime(start.toISOString()), end: toGraphTime(end.toISOString()) });
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    const after = h.store.getState().events.find((e) => e.graph?.id === gid)!;
    expect(after.title).toBe("Abnahme verschoben");
    expect(new Date(after.start).getTime()).toBe(start.getTime());
    expect(fullSync(h.mock)).toEqual([]);
    // andere Termine bleiben, obwohl der Takt sie nicht gelesen hat
    const others = h.store.getState().events.length;
    h.mock.outlook(ME).remove(gid);
    await h.sync.pulseNow!();
    expect(h.store.getState().events.some((e) => e.graph?.id === gid)).toBe(false);
    expect(h.store.getState().events.length).toBe(others - 1);
    expect(h.mock.violations).toEqual([]);
  });

  it("eigene wartende Änderung gewinnt gegen die Outlook-Änderung im Takt", async () => {
    const h = await ready();
    const ev = ownEvent(h);
    h.mock.inject({ method: "PATCH", path: /^\/me\/events\//, status: 503, times: 50 });
    await h.change((d) => void (d.events.find((e) => e.id === ev.id)!.title = "Meine Änderung"));
    h.mock.outlook(ME).edit(ev.graph!.id, { subject: "Outlook-Änderung" });
    await h.sync.pulseNow!();
    expect(h.store.getState().events.find((e) => e.id === ev.id)!.title).toBe("Meine Änderung");
  });

  it("Gesendete Elemente: in Outlook gesendete Mail nach einem Takt als ausgehend da", async () => {
    const h = await ready();
    const m = h.mock.sent(ME, { subject: "Angebot Vermessung", to: ["kunde@extern.example"] });
    await h.sync.pulseNow!();
    const got = h.store.getState().mails.find((x) => x.graph?.id === m.id);
    expect(got?.direction).toBe("out");
    expect(got?.folderId).toMatch(/:sent$/);
  });

  it("Kollege ändert projekt.json → Takt sieht es im Ablage-Delta und gleicht gleich ab; geänderte Datei festgehalten", async () => {
    const kollege = await harness({ user: KOLLEGE });
    const h = await ready({ mock: kollege.mock });
    const p = h.store.getState().projects.find((x) => x.graph?.extra?.folderId)!;
    await kollege.change((d) => void (d.projects.find((x) => x.id === p.id)!.budget = { hours: 123 }));
    await h.sync.pulseNow!();
    await vi.waitFor(() => expect(h.store.getState().projects.find((x) => x.id === p.id)!.budget?.hours).toBe(123), { timeout: 20_000, interval: 100 });
  });

  it("429 einer Teilantwort pausiert nur diese Quelle (Retry-After), die anderen laufen weiter; Minutenzeile zählt es", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    const h = await ready({ now: () => clock });
    h.mock.inject({ method: "GET", path: /^\/me\/calendarView\/delta/, status: 429, retryAfter: 60 });
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    const m = h.mock.receive(ME, { subject: "Während der Kalender-Pause", from: "amt@extern.example" });
    clock += 3_000;
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    const ids = batches(h.mock).flatMap((r) => deltaBatch(r).map((x) => x.id));
    expect(ids).not.toContain("calendar");
    expect(ids).toContain("inbox");
    expect(h.store.getState().mails.some((x) => x.graph?.id === m.id)).toBe(true);
    // nach der Pause wieder dabei
    clock += 61_000;
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    expect(batches(h.mock).flatMap((r) => deltaBatch(r).map((x) => x.id))).toContain("calendar");
    off();
    expect(lines.some((l) => /Puls: \d+ Takte .*gedrosselt Kalender 429×1/.test(l)), lines.filter((l) => l.includes("Puls")).join("\n")).toBe(true);
  });

  it("solange die Warteschlange Microsoft 365 anfragt: keine Deltas im Takt", async () => {
    // Übertragung hängt: Antwort auf das PATCH erst auf `release`
    let hold = false;
    let release: () => void = () => undefined;
    let hit: () => void = () => undefined;
    const reached = new Promise<void>((r) => (hit = r));
    const wrapFetch = (f: typeof fetch): typeof fetch =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await f(input, init);
        if (hold && init?.method === "PATCH") {
          hit();
          await new Promise<void>((r) => (release = r));
        }
        return res;
      }) as typeof fetch;
    const h = await ready({ wrapFetch });
    const ev = ownEvent(h);
    hold = true;
    const pending = h.change((d) => void (d.events.find((e) => e.id === ev.id)!.title = "Während der Übertragung"));
    await reached;
    hold = false;
    h.mock.clearRequests();
    await h.sync.pulseNow!();
    const sentDuring = h.mock.requests.filter((r) => r.path === "/$batch" && deltaBatch(r).some((x) => x.url.includes("/delta")));
    release();
    await pending;
    expect(sentDuring, "Takt ruht, solange die Warteschlange läuft").toEqual([]);
    // danach wieder
    await h.sync.pulseNow!();
    expect(h.mock.requests.some((r) => r.path === "/$batch" && deltaBatch(r).some((x) => x.url.includes("/delta")))).toBe(true);
  });

  it("verborgenes Fenster: keine Takte, keine Anfragen", async () => {
    let visible = true;
    const h = await ready({ visible: async () => visible });
    visible = false;
    h.mock.receive(ME, { subject: "Unsichtbar", from: "amt@extern.example" });
    h.mock.clearRequests();
    for (let i = 0; i < 3; i += 1) await h.sync.pulseNow!();
    expect(h.mock.requests).toEqual([]);
    expect(h.store.getState().mails.some((x) => x.subject === "Unsichtbar")).toBe(false);
  });
});
