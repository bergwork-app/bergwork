// Vertragstest Projektstunden fürs Team (Rückmeldung 26.11.2026: Stunden eines Projekts sollen für das Team sichtbar
// sein, wenn man sie sehen will; interne Notiz project-hours-visible).
// A (Mitarbeiter) bucht Zeit → eigene Datei `.bergwork/zeiten/<Entra-ID>.json` im Projektordner. B (Verwaltung) sieht
// sie nach Einschalten, C (Mitarbeiter) nicht – mit der Unternehmenseinstellung „alle“ doch. B kann sie nicht ändern;
// A löscht → weg bei B. Unveränderte Dateien werden nicht neu geladen.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { canShowProjectHours, projectReach, segments, setInsightsPolicy } from "../domain/insights";
import { trackedTime } from "../domain/time";
import type { State } from "../domain/types";
import { harness } from "./testing";
import type { HoursDoc } from "./hours-share";

const P = "p-uferbogen";
const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const TOBIAS = mail("u-tobias"); // Verwaltung (Globaler Admin, Team-Besitzer)
const JANA = mail("u-jana"); // Mitarbeiterin
const LUKAS = mail("u-lukas"); // Mitarbeiter

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const aadOf = (h: H) => h.store.getState().graph!.account!.userId!;
/** Verwaltung übernimmt die Einrichtung und schaltet „Stunden im Projekt“ ein (Standard seit 0.1.39: nicht teilen) */
const shareOn = async (admin: H, mode: "leads" | "all" = "leads") => {
  await admin.change((d) => {
    const me = d.people.find((p) => p.id === d.me)!;
    const who = { id: d.me, name: me.name, email: me.email };
    d.setup!.origin ??= { ...who, at: "2026-11-01T08:00:00.000Z" };
    d.setup!.steward ??= { ...who, since: "2026-11-01T08:00:00.000Z", via: "takeover", role: "global-admin" };
    setInsightsPolicy(d, { projectHours: mode });
  });
  await flushAll(admin);
};
const hourPuts = (h: H, aad?: string) => h.mock.allRequests().filter((r) => r.method === "PUT" && /\.bergwork\/zeiten\/[^/]+\.json:\/content/.test(r.path) && (!aad || r.path.includes(`${aad}.json`)));
const lastDoc = (h: H, aad: string): HoursDoc => {
  const body = hourPuts(h, aad).at(-1)!.body;
  return (typeof body === "string" ? JSON.parse(body) : body) as HoursDoc;
};
const range = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2027-01-01T00:00:00Z") };
const visible = (s: State, all: boolean) => segments(s, { ...range, projectIds: [P] }, { reach: projectReach(s, P, all), now: new Date("2026-11-26T12:00:00Z") }).filter((x) => !x.hidden).map((x) => x.a.id);

async function office() {
  const tobias = await harness({ user: TOBIAS });
  // Einrichtung übernommen (Verwalter mit Chef-Rolle): Verwaltung = Team-Besitzer/Globale Admins (domain/onboarding.ts)
  await tobias.change((d) => {
    const me = d.people.find((p) => p.id === d.me)!;
    const who = { id: d.me, name: me.name, email: me.email };
    d.setup!.origin = { ...who, at: "2026-11-01T08:00:00.000Z" };
    d.setup!.steward = { ...who, since: "2026-11-01T08:00:00.000Z", via: "takeover", role: "global-admin" };
    // ohne Freigabe der Zeiten anderer (Standard; die Beispieldaten haben eine Betriebsvereinbarung)
    setInsightsPolicy(d, { others: "off", projectHours: "leads" });
  });
  await flushAll(tobias);
  const jana = await harness({ mock: tobias.mock, user: JANA });
  const lukas = await harness({ mock: tobias.mock, user: LUKAS });
  // projekt.json des Mocks stammt aus den Beispieldaten (Personen-IDs „u-…“) – im Team sind die Konten per Entra-ID
  for (const h of [jana, lukas]) {
    await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(h);
  }
  await tobias.pull();
  return { tobias, jana, lukas };
}

describe("Projektstunden fürs Team (.bergwork/zeiten/<Entra-ID>.json)", () => {
  it("A bucht → B (Verwaltung) sieht nach Einschalten, C nicht, mit „alle“ doch; B ändert nichts; A löscht → weg", async () => {
    const { tobias, jana, lukas } = await office();
    const a = aadOf(jana);

    // ------------------------------------------------ A bucht ein Segment (Stempeluhr, abgeschlossen)
    await jana.change((d) => {
      d.work.push({ id: "w-j1", userId: d.me, start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T12:00:00.000Z", closedBy: "pause" });
      d.activities.push({ id: "seg-j1", userId: d.me, workIntervalId: "w-j1", projectId: P, start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T10:30:00.000Z", title: "Absteckung", source: "timer" });
    });
    await flushAll(jana);
    // eigene Datei je Person, nur dieses Projekts, nur die nötigen Felder; neu nur, wenn es sie noch nicht gibt
    const put = hourPuts(jana, a);
    expect(put).toHaveLength(1);
    expect(put[0]!.path).toContain("conflictBehavior=fail");
    const doc = lastDoc(jana, a);
    expect(doc).toEqual({ format: 1, person: a, segments: { "seg-j1": { start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T10:30:00.000Z", title: "Absteckung" } } });
    // nie eine fremde Datei: jede Stundendatei hat zuletzt die Person geschrieben, deren Entra-ID sie trägt
    const hourFiles = () => [...jana.mock.tenant.drives.values()].flatMap((d) => [...d.items.values()].filter((x) => !x.folder && x.parentId && d.items.get(x.parentId)?.name === "zeiten"));
    expect(hourFiles().map((x) => x.name)).toEqual([`${a}.json`]);
    for (const f of hourFiles()) expect(f.name).toBe(`${f.lastModifiedBy}.json`);

    // ------------------------------------------------ B (Verwaltung): nach dem Abgleich da, schreibgeschützt
    await tobias.pull();
    const sb = tobias.store.getState();
    const seg = sb.activities.find((x) => x.id === "seg-j1")!;
    expect(seg).toMatchObject({ userId: jana.store.getState().me, projectId: P, title: "Absteckung", end: "2026-11-25T10:30:00.000Z" });
    expect(seg.sharedFile).toBeTruthy();
    expect(canShowProjectHours(sb, sb.me, P)).toBe(true);
    // Standard aus: nur eigene; eingeschaltet: alle
    expect(visible(sb, false)).not.toContain("seg-j1");
    expect(visible(sb, true)).toContain("seg-j1");
    // Projektzeiten in Listen/Aufgaben zählen fremde Stunden nicht (nur die Auswertung nach Regel)
    expect(trackedTime(sb, { projectId: P })).toBe(trackedTime({ ...sb, activities: sb.activities.filter((x) => !x.sharedFile) }, { projectId: P }));

    // ------------------------------------------------ C (Mitarbeiter): sieht sie nicht, auch eingeschaltet nicht
    await lukas.pull();
    const sc = lukas.store.getState();
    expect(sc.activities.some((x) => x.id === "seg-j1")).toBe(true);
    expect(canShowProjectHours(sc, sc.me, P)).toBe(false);
    expect(visible(sc, true)).not.toContain("seg-j1");

    // ------------------------------------------------ Unternehmenseinstellung „alle sehen alle Stunden in ihren Projekten“
    await tobias.change((d) => setInsightsPolicy(d, { projectHours: "all" }));
    await flushAll(tobias);
    await lukas.pull();
    const sc2 = lukas.store.getState();
    expect(canShowProjectHours(sc2, sc2.me, P)).toBe(true);
    expect(visible(sc2, false)).not.toContain("seg-j1");
    expect(visible(sc2, true)).toContain("seg-j1");

    // ------------------------------------------------ B ändert das fremde Segment: nichts geht zurück
    const before = tobias.mock.allRequests().length;
    await tobias.change((d) => void (d.activities.find((x) => x.id === "seg-j1")!.title = "geändert"));
    await flushAll(tobias);
    const writes = tobias.mock.allRequests().slice(before).filter((r) => r.method !== "GET" && r.path !== "/$batch");
    expect(writes.filter((r) => /zeiten/.test(r.path))).toEqual([]);
    expect(lastDoc(jana, a).segments["seg-j1"]!.title).toBe("Absteckung");
    for (const f of hourFiles()) expect(f.name).toBe(`${f.lastModifiedBy}.json`);

    // ------------------------------------------------ A löscht → aus der Datei, weg bei B
    await jana.change((d) => void (d.activities = d.activities.filter((x) => x.id !== "seg-j1")));
    await flushAll(jana);
    expect(lastDoc(jana, a).segments).toEqual({});
    await tobias.pull();
    expect(tobias.store.getState().activities.some((x) => x.id === "seg-j1")).toBe(false);
    // nie in der eigenen zeiten.json
    const ownTime = tobias.mock.allRequests().filter((r) => r.method === "PUT" && /zeiten\.json:\/content/.test(r.path) && !/\.bergwork\/zeiten\//.test(r.path));
    for (const r of ownTime) expect(String(r.body)).not.toContain("seg-j1");
    expect(tobias.mock.violations ?? []).toEqual([]);
  });

  it("nur bei Änderung schreiben; unveränderte Dateien nicht neu laden, geänderte schon; Umbenennen nimmt die Datei mit", async () => {
    let clock = Date.now();
    const tobias = await harness({ user: TOBIAS, now: () => clock });
    await shareOn(tobias);
    const jana = await harness({ mock: tobias.mock, user: JANA, now: () => clock });
    await jana.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(jana);
    const a = aadOf(jana);
    await jana.change((d) => {
      d.work.push({ id: "w-j2", userId: d.me, start: "2026-11-24T08:00:00.000Z", end: "2026-11-24T12:00:00.000Z" });
      d.activities.push({ id: "seg-j2", userId: d.me, workIntervalId: "w-j2", projectId: P, start: "2026-11-24T08:00:00.000Z", end: "2026-11-24T09:00:00.000Z" });
    });
    await flushAll(jana);
    expect(hourPuts(jana, a)).toHaveLength(1);
    // Abgleiche ohne Änderung schreiben nichts
    await jana.pull();
    await flushAll(jana);
    clock += 11 * 60_000;
    await jana.pull();
    await flushAll(jana);
    expect(hourPuts(jana, a)).toHaveLength(1);
    // laufendes Segment: erst nach dem Ende in der Datei
    await jana.change((d) => void d.activities.push({ id: "seg-j3", userId: d.me, workIntervalId: "w-j2", projectId: P, start: "2026-11-24T09:00:00.000Z" }));
    await flushAll(jana);
    expect(hourPuts(jana, a)).toHaveLength(1);
    await jana.change((d) => void (d.activities.find((x) => x.id === "seg-j3")!.end = "2026-11-24T09:45:00.000Z"));
    await flushAll(jana);
    expect(hourPuts(jana, a)).toHaveLength(2);
    // If-Match beim Ändern der vorhandenen Datei
    expect(hourPuts(jana, a)[1]!.headers["if-match"]).toBeTruthy();

    await tobias.pull();
    expect(tobias.store.getState().activities.filter((x) => x.sharedFile).map((x) => x.id).sort()).toEqual(["seg-j2", "seg-j3"]);
    // voller Durchgang ohne Änderung: Stundendatei nicht neu geladen
    const contentReads = () => tobias.mock.allRequests().filter((r) => r.method === "GET" && /\/items\/[^/:]+\/content$/.test(r.path)).length;
    const n = contentReads();
    clock += 11 * 60_000;
    await tobias.pull();
    expect(contentReads()).toBe(n);
    // Projektordner umbenannt (Explorer): die Datei liegt im Ordner und geht mit
    const folderId = tobias.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.folderId!;
    const drive = [...tobias.mock.tenant.drives.values()].find((d) => d.items.has(folderId))!;
    drive.items.get(folderId)!.name = `${drive.items.get(folderId)!.name} (neu)`;
    // A ändert ein Segment: kommt bei B an (geänderter ETag → gelesen)
    await jana.change((d) => void (d.activities.find((x) => x.id === "seg-j2")!.title = "Grenzpunkte"));
    await flushAll(jana);
    clock += 11 * 60_000;
    await tobias.pull();
    expect(contentReads()).toBeGreaterThan(n);
    expect(tobias.store.getState().activities.find((x) => x.id === "seg-j2")?.title).toBe("Grenzpunkte");
  });

  it("Segmente von vor dieser Fassung: fehlende eigene Datei wird einmal nachgetragen", async () => {
    const tobias = await harness({ user: TOBIAS });
    await shareOn(tobias);
    const jana = await harness({ mock: tobias.mock, user: JANA });
    await jana.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(jana);
    const a = aadOf(jana);
    // wie ein älterer Stand: Segment nur in zeiten.json, nie im Projektordner (an diffToOps vorbei)
    jana.store.applyExternal((d) => {
      d.work.push({ id: "w-j4", userId: d.me, start: "2026-11-20T08:00:00.000Z", end: "2026-11-20T12:00:00.000Z" });
      d.activities.push({ id: "seg-j4", userId: d.me, workIntervalId: "w-j4", projectId: P, start: "2026-11-20T08:00:00.000Z", end: "2026-11-20T11:00:00.000Z" });
    });
    expect(hourPuts(jana, a)).toHaveLength(0);
    await jana.pull();
    await flushAll(jana);
    expect(Object.keys(lastDoc(jana, a).segments)).toEqual(["seg-j4"]);
    await jana.pull();
    await flushAll(jana);
    expect(hourPuts(jana, a)).toHaveLength(1);
    await tobias.pull();
    expect(tobias.store.getState().activities.find((x) => x.id === "seg-j4")?.sharedFile).toBeTruthy();
  });

  it("Standard „Nicht teilen“: keine Stundendatei im Projektordner, auch nicht nachgetragen (Wache 26.11.)", async () => {
    const tobias = await harness({ user: TOBIAS });
    const jana = await harness({ mock: tobias.mock, user: JANA });
    await jana.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(jana);
    await jana.change((d) => {
      d.work.push({ id: "w-j9", userId: d.me, start: "2026-11-24T08:00:00.000Z", end: "2026-11-24T12:00:00.000Z" });
      d.activities.push({ id: "seg-j9", userId: d.me, workIntervalId: "w-j9", projectId: P, start: "2026-11-24T08:00:00.000Z", end: "2026-11-24T09:00:00.000Z" });
    });
    await flushAll(jana);
    await jana.pull();
    await flushAll(jana);
    expect(hourPuts(jana)).toEqual([]);
    expect(canShowProjectHours(jana.store.getState(), jana.store.getState().me, P)).toBe(false);
  });
});
