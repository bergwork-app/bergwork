// Kollege findet die Firmen-Einrichtung (Rückmeldung 23.11.2026: ein Teammitglied sieht nicht dieselben Projekte; auch
// das muss robust sein). Zwei Personen am selben Mock-Mandanten:
// „Florian“ = Alex (hat seit frühen Versionen eingerichtet), „Martin“ = Jana (kommt neu dazu).
// - Alte Einrichtung nur im eigenen App-Ordner, Hauptablage ohne feste IDs: niemand sonst findet sie. Beim nächsten
//   Start bei Florian zieht sie in die Hauptablage (IDs nachgetragen, Ursprung gestempelt, Wegweiser), einmal.
// - Martin findet sie über die synchronisierte Bibliothek – auch wenn nur der Unterordner synchronisiert ist.
// - Wegweiser fehlt (z. B. gelöscht): das Verwalter-Gerät schreibt ihn neu.
// - Ein gestörter Ort bricht die Suche nicht ab; findet sie nichts, steht im Protokoll, was geprüft wurde und warum.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { companyExists } from "../domain/firstrun";
import { notJoined } from "../domain/einrichtung";
import { setupToDoc } from "./docs";
import type { State } from "../domain/types";
import { folderFromLink, forgetDrives, setupAt, type FolderView } from "./ablage";
import { storageUrl } from "../domain/workspace";
import { dumpRequests, harness } from "./testing";
import { drivePath, putFile, b64, unb64 } from "./mock/store";
import { recentLog } from "../platform/applog";
import { COMPANY_ROOT } from "../domain/files";
import { beginFirstRun, reopenAsMember } from "../domain/firstrun";
import { joinReady, takeOver, takeoverOffer } from "../domain/einrichtung";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-alex");
const MARTIN = mail("u-jana");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const puts = (h: H, rx: RegExp) => h.mock.allRequests().filter((r) => r.method === "PUT" && rx.test(r.path));
const bodyOf = <T,>(r: { body: unknown }) => (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as T;

afterAll(() => dumpRequests());

/**
 * Mandant wie in Florians Büro vor 0.1.12: Projekte in `Extern/Projekte` einer SharePoint-Bibliothek, die an kein Team
 * hängt; die Einrichtung liegt nur in Florians App-Ordner, ohne Ursprung/Verwalter/Team, Hauptablage ohne IDs.
 */
async function oldOffice() {
  forgetDrives();
  const florian = await harness({ fresh: true, user: FLORIAN });
  const mock = florian.mock;
  const t = mock.tenant;
  const url = mock.seed.state.setup!.projectsStorage.url;
  const drive = [...t.drives.values()].find((d) => d.webUrl === url)!;
  const projects = drivePath(drive, drive.rootId, "Extern/Projekte", true)!;
  drivePath(drive, projects.id, "26-001 Neubau Meier", true);
  drivePath(drive, projects.id, "26-002 Sanierung Rathaus", true);
  const base: State = { ...seed() };
  const doc = setupToDoc(base)! as unknown as { setup: Record<string, unknown> };
  const { origin: _o, steward: _s, history: _h, teamId: _t, teamSource: _ts, ...legacy } = doc.setup;
  void [_o, _s, _h, _t, _ts];
  doc.setup = { ...legacy, projectsStorage: { kind: "sharepoint", site: "Projekte", library: "Dokumente", url, path: "Extern/Projekte" } };
  const own = t.drives.get(t.userDrives.get([...t.users.values()].find((u) => String(u.mail).toLowerCase() === FLORIAN.toLowerCase())!.id as string)!)!;
  const appFolder = drivePath(own, own.rootId, "Apps/Bergwork Projects", true)!;
  putFile(own, appFolder.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json");
  return { mock, drive, projects, florian };
}

describe("Kollege findet die Einrichtung (Rückmeldung 23.11.2026)", () => {
  it("Ursache: Einrichtung nur in Florians App-Ordner → Martin findet sie nicht, auch nicht über die synchronisierte Bibliothek", async () => {
    const { mock, drive } = await oldOffice();
    // Florians Gerät startet erst nach Martin (alter Stand: niemand hat sie umgezogen)
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    expect(companyExists(martin.store.getState())).toBe(false);
    // nie still: das Protokoll nennt die geprüften Orte
    expect(recentLog().some((l) => /keine Einrichtung gefunden – geprüft: .*synchronisierte Bibliothek 1/.test(l))).toBe(true);
  });

  it("Florians Start bringt sie in die Hauptablage (IDs, Ursprung, Wegweiser, einmal); Martin findet sie über den Unterordner-Sync", async () => {
    const { mock, drive, projects, florian } = await oldOffice();
    // erster Abgleich liest sie aus dem App-Ordner, der nächste die Hauptablage über die Adresse – dann zieht sie um
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    const written = puts(florian, /\.bergwork\/einrichtung\.json/);
    expect(written.at(-1)?.path).toContain(`/drives/${drive.id}/items/${projects.id}:/.bergwork/einrichtung.json`);
    const doc = bodyOf<{ setup: State["setup"] }>(written.at(-1)!);
    expect(doc.setup!.projectsStorage).toMatchObject({ driveId: drive.id, itemId: projects.id, path: "Extern/Projekte" });
    expect(doc.setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(doc.setup!.steward!.via).toBe("setup");
    expect(puts(florian, /wegweiser\.json/).some((r) => r.path.startsWith(`/drives/${drive.id}/root:`))).toBe(true);
    expect(recentLog().some((l) => /Einrichtung lag im eigenen App-Ordner – wird in die Hauptablage gebracht/.test(l))).toBe(true);
    // idempotent: weitere Abgleiche schreiben nichts mehr dorthin
    const count = puts(florian, /einrichtung\.json|wegweiser\.json/).length;
    await florian.pull();
    await flushAll(florian);
    await florian.pull();
    await flushAll(florian);
    expect(puts(florian, /einrichtung\.json|wegweiser\.json/).length).toBe(count);

    // Martin (Chef, nicht im Team der Bibliothek): OneDrive synchronisiert nur `Extern/Projekte`
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [`${drive.webUrl}/Extern/Projekte`] });
    const s = martin.store.getState();
    expect(companyExists(s)).toBe(true);
    expect(s.setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(s.setup!.projectsStorage.itemId).toBe(projects.id);
    expect(s.projects.map((p) => p.name)).toEqual(expect.arrayContaining(["26-001 Neubau Meier", "26-002 Sanierung Rathaus"]));
  });

  it("nur der Unterordner synchronisiert und der Wegweiser fehlt: Einrichtung im synchronisierten Ordner selbst wird gefunden", async () => {
    const { mock, drive, projects, florian } = await oldOffice();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    // Wegweiser weg (z. B. ohne Schreibrecht an der Bibliothekswurzel nie angelegt)
    const signFolder = drivePath(drive, drive.rootId, ".bergwork")!;
    for (const [id, item] of drive.items) if (item.parentId === signFolder.id) drive.items.delete(id);
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [`${drive.webUrl}/Extern/Projekte`] });
    expect(companyExists(martin.store.getState())).toBe(true);
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
  });

  it("Wegweiser fehlt: Florians Gerät schreibt ihn beim nächsten Start neu", async () => {
    const { mock, drive, florian } = await oldOffice();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    const signFolder = drivePath(drive, drive.rootId, ".bergwork")!;
    for (const [id, item] of drive.items) if (item.parentId === signFolder.id) drive.items.delete(id);
    // neuer Start desselben Geräts: gleicher Zustand, neue Sitzung
    forgetDrives();
    const again = await harness({ mock, user: FLORIAN });
    await again.pull();
    await flushAll(again);
    expect(puts(again, /wegweiser\.json/).some((r) => r.path.startsWith(`/drives/${drive.id}/root:`))).toBe(true);
  });

  it("Rückfallweg: der Link für Kollegen (Adresse der Hauptablage) führt ohne Team und ohne Sync zur Einrichtung", async () => {
    const { mock, projects, florian } = await oldOffice();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    const link = storageUrl(florian.store.getState().setup!.projectsStorage);
    // nur der Link: die Suche über SharePoint findet (noch) nichts
    mock.tenant.unindexed = new Set(mock.tenant.drives.keys());
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(companyExists(martin.store.getState())).toBe(false);
    const res = await folderFromLink(martin.sync.transport, link);
    expect(res.ok).toBe(true);
    const view = (res as { view: FolderView }).view;
    expect(view.location.itemId).toBe(projects.id);
    expect((await setupAt(martin.sync.transport, view.location.driveId!, view.location.itemId!))?.company).toBeTruthy();
    // „Beitreten“ übernimmt nur den Ort (Ablage.tsx `join`), der Abgleich liest die Einrichtung dort
    martin.store.applyExternal((d) => void (d.setup = { ...d.setup!, projectsStorage: view.location }));
    await martin.pull();
    expect(martin.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
  });

  it("gestörter Ort (403) bricht die Suche nicht ab; die übrigen Orte werden geprüft und das Problem steht im Protokoll", async () => {
    const { mock, drive, florian } = await oldOffice();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    // erste synchronisierte Bibliothek: Site nicht lesbar (403); zweite führt zur Einrichtung
    mock.inject({ method: "GET", path: /^\/sites\/[^/]+:\/sites\/Gesperrt/, status: 403, times: 5 });
    const host = new URL(drive.webUrl).host;
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [`https://${host}/sites/Gesperrt/Dokumente`, drive.webUrl] });
    expect(companyExists(martin.store.getState())).toBe(true);
    expect(recentLog().some((l) => /Einrichtung gefunden; nicht prüfbar waren: synchronisierte Bibliothek 1: HTTP 403/.test(l))).toBe(true);
  });
});

// ---------------------------------------------------------------- 0.1.20: SharePoint-Seiten des Kontos (Rückmeldung 23.11.)

/** Florian hat eingerichtet (alte Einrichtung umgezogen: Hauptablage + Wegweiser in der Bibliothek der Seite) */
async function officeSetUp() {
  const o = await oldOffice();
  await o.florian.pull();
  await o.florian.pull();
  await flushAll(o.florian);
  const t = o.mock.tenant;
  const site = [...t.sites.values()].find((x) => x.drives.includes(o.drive.id))!;
  const userId = (address: string) => [...t.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
  return { ...o, site, userId };
}

/** Anfragen ab Index `from` (der Mock ist für beide Personen derselbe) */
const reqs = (h: H, method: string, rx: RegExp, from = 0) => h.mock.allRequests().slice(from).filter((r) => r.method === method && rx.test(r.path));
const logHas = (rx: RegExp) => recentLog().some((l) => rx.test(l));

/** Gerät, dessen Netz für passende Pfade abbricht (offline, Verbindung weg) */
const offlineFor = (rx: RegExp, state: { on: boolean }, method?: string) => (f: typeof fetch): typeof fetch => (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (state.on && rx.test(decodeURIComponent(url)) && (!method || (init?.method ?? "GET") === method)) throw new TypeError("Failed to fetch");
  return f(input, init);
}) as typeof fetch;

describe("Kollege findet die Einrichtung über die SharePoint-Seiten seines Kontos (0.1.20)", () => {
  it("gefolgte Seite: Martin (kein Team, kein Sync) folgt der Seite → Bibliothek der Seite → Wegweiser → Einrichtung", async () => {
    const { mock, site, projects, userId } = await officeSetUp();
    mock.tenant.followedSites = new Map([[userId(MARTIN), [site.id]]]);
    mock.tenant.unindexed = new Set(mock.tenant.drives.keys());
    const before = mock.allRequests().length;
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(companyExists(martin.store.getState())).toBe(true);
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
    expect(mock.allRequests().slice(before).filter((r) => r.method === "GET" && /^\/me\/followedSites/.test(r.path)).length).toBe(1);
  });

  it("Microsoft-Suche: Martin folgt keiner Seite → die Suche findet den Wegweiser", async () => {
    const { mock, projects } = await officeSetUp();
    const before = mock.allRequests().length;
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(companyExists(martin.store.getState())).toBe(true);
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
    expect(reqs(martin, "POST", /^\/search\/query/, before).length).toBe(1);
    // gefunden: weitere Abgleiche lesen die Hauptablage direkt, keine Suche mehr
    await martin.pull();
    expect(reqs(martin, "POST", /^\/search\/query/, before).length).toBe(1);
  });

  it("nur die Einrichtung im Index (Wegweiser fehlt): die Suche findet sie im Ordner `.bergwork` der Hauptablage", async () => {
    const { mock, drive, projects } = await officeSetUp();
    const signFolder = drivePath(drive, drive.rootId, ".bergwork")!;
    for (const [id, item] of drive.items) if (item.parentId === signFolder.id) drive.items.delete(id);
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(companyExists(martin.store.getState())).toBe(true);
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
  });

  it("Suchindex hinkt nach: erst nichts, gedrosselt keine Dauersuche, nach 10 min wiederholt im Hintergrund → gefunden", async () => {
    const { mock, projects } = await officeSetUp();
    mock.tenant.unindexed = new Set(mock.tenant.drives.keys());
    let clock = Date.parse("2026-11-23T10:00:00Z");
    const before = mock.allRequests().length;
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, now: () => clock });
    expect(companyExists(martin.store.getState())).toBe(false);
    expect(logHas(/keine Einrichtung gefunden – geprüft: .*Microsoft-Suche/)).toBe(true);
    mock.tenant.unindexed = undefined;
    clock += 60_000;
    await martin.pull();
    expect(reqs(martin, "POST", /^\/search\/query/, before).length).toBe(1);
    clock += 10 * 60_000;
    await martin.pull();
    expect(reqs(martin, "POST", /^\/search\/query/, before).length).toBe(2);
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
  });

  it("403 bei den gefolgten Seiten: die Suche läuft trotzdem, das Problem steht im Protokoll", async () => {
    const { mock, projects } = await officeSetUp();
    mock.inject({ method: "GET", path: /^\/me\/followedSites/, status: 403, times: 3 });
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
    expect(logHas(/nicht prüfbar waren: gefolgte SharePoint-Seiten: HTTP 403/)).toBe(true);
  });

  it("429 bei der Suche (auch nach den Wiederholungen): nichts geraten, Protokoll nennt es; der nächste Versuch findet sie", async () => {
    const { mock, projects } = await officeSetUp();
    mock.inject({ method: "POST", path: /^\/search\/query/, status: 429, retryAfter: 0, times: 5 });
    let clock = Date.parse("2026-11-23T10:00:00Z");
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, now: () => clock });
    expect(companyExists(martin.store.getState())).toBe(false);
    expect(logHas(/nicht prüfbar: .*Microsoft-Suche: HTTP 429/)).toBe(true);
    clock += 11 * 60_000;
    await martin.pull();
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
  });

  it("offline während der Suche: kein Abbruch des Abgleichs, Protokoll nennt das Netz; wieder online → gefunden", async () => {
    const { mock, projects } = await officeSetUp();
    const net = { on: true };
    let clock = Date.parse("2026-11-23T10:00:00Z");
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, now: () => clock, wrapFetch: offlineFor(/followedSites|search\/query/, net) });
    expect(companyExists(martin.store.getState())).toBe(false);
    expect(logHas(/nicht prüfbar: .*Microsoft-Suche: HTTP 0 network/)).toBe(true);
    net.on = false;
    clock += 11 * 60_000;
    await martin.pull();
    expect(martin.store.getState().setup!.projectsStorage.itemId).toBe(projects.id);
  });
});

// ---------------------------------------------------------------- 0.1.20: das andere Konto ist noch nicht verbunden

describe("Beitrittsmarke: Kollegenliste zeigt, wer noch nicht verbunden ist (0.1.20)", () => {
  const person = (h: H, address: string) => h.store.getState().people.find((p) => p.email.toLowerCase() === address.toLowerCase())!;
  const marks = (h: H, address = MARTIN) => reqs(h, "PUT", /\.bergwork\/verbunden\//).filter((r) => r.path.includes(`/verbunden/${[...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id}.json`));

  it("Florian sieht „Martin noch nicht verbunden“; Martin verbindet sich und legt nur seine eigene Marke an (ohne Persönliches)", async () => {
    const { mock, drive, florian, userId } = await officeSetUp();
    await florian.pull();
    const fs = florian.store.getState();
    expect(fs.graph!.joined!.ids).toContain(userId(FLORIAN));
    expect(notJoined(fs, person(florian, MARTIN))).toBe(true);
    expect(notJoined(fs, person(florian, FLORIAN))).toBe(false);
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    const mine = marks(martin);
    expect(mine.length).toBe(1);
    expect(mine[0]!.path).toContain(`/.bergwork/verbunden/${userId(MARTIN)}.json`);
    expect(Object.keys(bodyOf<Record<string, unknown>>(mine[0]!)).sort()).toEqual(["at", "format"]);
    // Kollege sieht keine Markierungen (verwaltet nicht); nichts gelöscht
    expect(notJoined(martin.store.getState(), person(martin, FLORIAN))).toBe(false);
    expect(mock.allRequests().some((r) => r.method === "DELETE")).toBe(false);
    await martin.pull();
    expect(marks(martin).length).toBe(1);
    await florian.pull();
    expect(notJoined(florian.store.getState(), person(florian, MARTIN))).toBe(false);
  });

  it("403 (Martin darf in der Hauptablage nicht schreiben): ehrlich „noch nicht verbunden“, ein Versuch je Start, Protokoll", async () => {
    const { mock, drive, florian } = await officeSetUp();
    mock.inject({ method: "PUT", path: /\.bergwork\/verbunden\//, status: 403, times: 5 });
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl] });
    await martin.pull();
    expect(marks(martin).length).toBe(1);
    expect(logHas(/Beitrittsmarke nicht geschrieben: HTTP 403/)).toBe(true);
    expect(companyExists(martin.store.getState())).toBe(true);
    await florian.pull();
    expect(notJoined(florian.store.getState(), person(florian, MARTIN))).toBe(true);
  });

  it("429 bzw. offline beim Schreiben: der nächste Abgleich holt es nach", async () => {
    const { mock, drive, florian } = await officeSetUp();
    mock.inject({ method: "PUT", path: /\.bergwork\/verbunden\//, status: 429, retryAfter: 0, times: 5 });
    const net = { on: false };
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [drive.webUrl], wrapFetch: offlineFor(/verbunden/, net, "PUT") });
    expect(logHas(/Beitrittsmarke nicht geschrieben: HTTP 429 – nächster Abgleich/)).toBe(true);
    net.on = true;
    await martin.pull();
    expect(logHas(/Beitrittsmarke nicht geschrieben: HTTP 0 – nächster Abgleich/)).toBe(true);
    net.on = false;
    await martin.pull();
    await florian.pull();
    expect(notJoined(florian.store.getState(), person(florian, MARTIN))).toBe(false);
  });

  it("Marken nicht lesbar (403/429): kein falsches „nicht verbunden“, letzter Stand bleibt", async () => {
    const { mock, florian } = await officeSetUp();
    await florian.pull();
    const before = florian.store.getState().graph!.joined;
    mock.inject({ method: "GET", path: /\.bergwork\/verbunden:\/children/, status: 403, times: 1 });
    await florian.pull();
    expect(florian.store.getState().graph!.joined).toEqual(before);
    expect(logHas(/Beitrittsmarken nicht lesbar: HTTP 403/)).toBe(true);
    // frisches Gerät ohne gelesene Marken: gar keine Markierung
    mock.inject({ method: "GET", path: /\.bergwork\/verbunden:\/children/, status: 429, retryAfter: 0, times: 5 });
    forgetDrives();
    const again = await harness({ mock, user: FLORIAN });
    const s = again.store.getState();
    expect(s.graph?.joined).toBeUndefined();
    expect(notJoined(s, person(again, MARTIN))).toBe(false);
  });
});

// ---------------------------------------------------------------- 0.1.20: Einrichtung aus der Team-Ablage umziehen

describe("Einrichtung in der Team-Ablage zieht um, kein Gerät liest danach den alten Stand (0.1.20)", () => {
  /** Mandant mit älterer Einrichtung in der Team-Ablage; Martin' Gerät legt ihn an (zieht nichts um) */
  async function teamTenant() {
    forgetDrives();
    const first = await harness({ user: MARTIN });
    const mock = first.mock;
    const t = mock.tenant;
    const teamDrive = t.drives.get(t.groupDrives.get(t.team!.id as string)!)!;
    const teamFile = () => [...teamDrive.items.values()].find((x) => x.name === "einrichtung.json")!;
    const teamJson = () => JSON.parse(unb64(teamFile().content!)) as { movedTo?: { anchor: string }; setup: State["setup"]; company: Record<string, unknown> };
    return { mock, teamDrive, teamFile, teamJson };
  }

  it("Florian: Umzug mit Weiterleitung; zweites Gerät und Martin lesen danach immer die Hauptablage, auch nach Änderungen", async () => {
    const { mock, teamJson } = await teamTenant();
    expect(teamJson().movedTo).toBeUndefined();
    forgetDrives();
    const florian = await harness({ mock, user: FLORIAN });
    await flushAll(florian);
    const st = florian.store.getState().setup!;
    expect(st.projectsStorage.driveId && st.projectsStorage.itemId).toBeTruthy();
    const anchor = `${st.projectsStorage.driveId}/${st.projectsStorage.itemId}`;
    // alte Datei: Weiterleitung mit dem neuen Stand (nichts gelöscht)
    expect(teamJson().movedTo?.anchor).toBe(anchor);
    expect(teamJson().setup!.projectsStorage.itemId).toBe(st.projectsStorage.itemId);
    expect(logHas(/Einrichtung lag in der Team-Ablage – wird in die Hauptablage gebracht/)).toBe(true);
    // zweites Gerät von Florian (leer): folgt der Weiterleitung
    forgetDrives();
    const laptop = await harness({ mock, user: FLORIAN });
    expect(laptop.store.getState().graph!.docs!.setup!.extra?.anchor).toBe(anchor);
    // Florian ändert etwas: landet in der Hauptablage; Laptop und Martin sehen es, nicht den alten Stand
    await florian.change((d) => void (d.setup!.numberScheme = "VBP-{JJ}-{NNN}"));
    await flushAll(florian);
    expect(teamJson().setup!.numberScheme).not.toBe("VBP-{JJ}-{NNN}");
    await laptop.pull();
    expect(laptop.store.getState().setup!.numberScheme).toBe("VBP-{JJ}-{NNN}");
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(martin.store.getState().setup!.numberScheme).toBe("VBP-{JJ}-{NNN}");
    expect(mock.allRequests().some((r) => r.method === "DELETE" && /einrichtung|wegweiser|verbunden/.test(r.path))).toBe(false);
  });

  it("alter Ort inzwischen von jemand anderem geändert (ohne Ursprung): keine Weiterleitung darüber geschrieben (Protokoll)", async () => {
    const { mock, teamDrive, teamFile, teamJson } = await teamTenant();
    // ältere Einrichtung ohne Ursprung/Verwalter
    const legacy = teamJson();
    const { origin: _o, steward: _s, history: _h, ...rest } = legacy.setup as unknown as Record<string, unknown>;
    void [_o, _s, _h];
    putFile(teamDrive, teamFile().parentId!, "einrichtung.json", b64(JSON.stringify({ ...legacy, setup: rest })), "application/json", [...mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === FLORIAN.toLowerCase())!.id as string);
    // zwischen Lesen und Weiterleiten schreibt ein anderes Gerät die Team-Datei
    let once = true;
    const meddle = (f: typeof fetch): typeof fetch => (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = decodeURIComponent(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (once && init?.method === "PUT" && /\/drives\/.*\.bergwork\/einrichtung\.json/.test(url)) {
        once = false;
        const cur = teamJson();
        putFile(teamDrive, teamFile().parentId!, "einrichtung.json", b64(JSON.stringify({ ...cur, company: { ...cur.company, name: "Geändert GmbH" } })), "application/json");
      }
      return f(input, init);
    }) as typeof fetch;
    forgetDrives();
    const florian = await harness({ mock, user: FLORIAN, wrapFetch: meddle });
    await flushAll(florian);
    expect(once).toBe(false);
    expect(teamJson().movedTo).toBeUndefined();
    expect(teamJson().company.name).toBe("Geändert GmbH");
    expect(logHas(/alter Ort der Einrichtung inzwischen geändert bzw\. fremd – keine Weiterleitung/)).toBe(true);
  });

  it("neuer Ort für Martin nicht lesbar (403): kein Rückfall auf den alten Stand, keine Meldung „Datei fehlt“", async () => {
    const { mock, teamJson } = await teamTenant();
    forgetDrives();
    const florian = await harness({ mock, user: FLORIAN });
    await flushAll(florian);
    const anchor = teamJson().movedTo!.anchor;
    const [, itemId] = anchor.split("/");
    mock.inject({ method: "GET", path: new RegExp(`/items/${itemId}:/\\.bergwork/einrichtung\\.json`), status: 403, times: 50 });
    mock.inject({ method: "GET", path: /wegweiser\.json/, status: 403, times: 50 });
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN });
    expect(martin.store.getState().graph?.docs?.setup).toBeUndefined();
    expect(martin.store.getState().graph?.notices?.some((n) => n.kind === "setupGone")).toBeFalsy();
    expect(logHas(/Einrichtung verlegt – neuer Ort nicht lesbar, alter Stand wird nicht verwendet/)).toBe(true);
  });

  it("429 bzw. offline beim Schreiben der Weiterleitung: der Umzug wird wiederholt, bis die Weiterleitung steht", async () => {
    const { mock, teamJson } = await teamTenant();
    mock.inject({ method: "PUT", path: /^\/groups\/.*einrichtung\.json/, status: 429, retryAfter: 0, times: 5 });
    const net = { on: false };
    let clock = Date.parse("2026-11-23T10:00:00Z");
    forgetDrives();
    const florian = await harness({ mock, user: FLORIAN, now: () => clock, wrapFetch: offlineFor(/\/groups\/.*einrichtung\.json/, net, "PUT") });
    expect(teamJson().movedTo).toBeUndefined();
    expect(florian.sync.queue.size).toBe(1);
    // offline: der nächste Versuch (nach der Wartezeit der Warteschlange) erreicht das Netz nicht
    net.on = true;
    clock += 30 * 60_000;
    await florian.sync.flush();
    expect(teamJson().movedTo).toBeUndefined();
    expect(florian.sync.queue.size).toBe(1);
    // wieder online: Weiterleitung steht, nichts bleibt liegen
    net.on = false;
    clock += 60 * 60_000;
    await flushAll(florian);
    expect(teamJson().movedTo?.anchor).toBeTruthy();
    expect(florian.sync.queue.size).toBe(0);
  });
});

// Release 0.1.19 (Rückmeldung 23.11.): this branch goes in without fix/projects-unternehmensablage-auto, together with the
// delete guard. Checked here with the user's situation (SharePoint, main storage `Extern/Projekte`, setup only in
// `approot`, no stamp).
describe("0.1.19: Umzug der Einrichtung mit Lösch-Bremse und alter Ableitung der Unternehmensablage", () => {
  it("der Umzug löscht nichts: kein DELETE, alle Dateien bleiben, im App-Ordner steht die Einrichtung mit Weiterleitung", async () => {
    const { mock, florian } = await oldOffice();
    const t = mock.tenant;
    const own = t.drives.get(t.userDrives.get([...t.users.values()].find((u) => String(u.mail).toLowerCase() === FLORIAN.toLowerCase())!.id as string)!)!;
    const before = new Map([...t.drives.values()].map((d) => [d.id, new Set(d.items.keys())]));
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    expect(florian.mock.allRequests().filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([]);
    for (const d of t.drives.values()) for (const id of before.get(d.id) ?? []) expect(d.items.has(id), `${d.id}/${id}`).toBe(true);
    const appFolder = drivePath(own, own.rootId, "Apps/Bergwork Projects")!;
    const old = [...own.items.values()].find((i) => i.parentId === appFolder.id && i.name === "einrichtung.json")!;
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(old.content!), (c) => c.charCodeAt(0)))) as { setup?: unknown; movedTo?: { anchor: string } };
    expect(json.movedTo?.anchor).toBeTruthy();
    expect(json.setup).toBeTruthy();
  });

  // 0.1.20 (fix/projects-unternehmensablage-auto): die Unternehmensablage ist die Bibliothek der Hauptablage, die
  // Hauptablage selbst der Rückgriff je PC – nie etwas anderes (kein geratener Ort, keine fremde Bibliothek)
  it("Florian als Einrichter: die Unternehmensablage wird die Bibliothek der Hauptablage (Rückgriff `Extern/Projekte`); danach liest kein Abgleich die Bibliothekswurzel", async () => {
    const { drive, projects, florian } = await oldOffice();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    // ab hier (Einrichtung umgezogen, Unternehmensablage abgeleitet); der allererste Start las einmal die geratene
    // Standard-Bibliothek, bevor die Einrichtung aus dem App-Ordner gelesen war – das ist der alte erste Start
    const from = florian.mock.allRequests().length;
    await florian.pull();
    await florian.pull();
    const s = florian.store.getState();
    expect(s.setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    const company = s.fileRoots.find((r) => r.id === COMPANY_ROOT)!;
    expect(company.storageFrom).toBe("main");
    expect(company.storage).toMatchObject({ kind: "sharepoint", url: drive.webUrl, path: "" });
    expect(company.storage!.itemId).toBeUndefined();
    expect(company.storageFallback).toMatchObject({ kind: "sharepoint", url: drive.webUrl, path: "Extern/Projekte", itemId: projects.id });
    // nichts liest die ganze Bibliothek: kein Delta/children an der Wurzel (nur der Wegweiser in `.bergwork` dort)
    const atRoot = florian.mock
      .allRequests()
      .slice(from)
      .filter((r) => r.method === "GET" && (r.path.includes(`/drives/${drive.id}/root/`) || r.path.includes(`/drives/${drive.id}/items/${drive.rootId}/`)))
      .filter((r) => !/\.bergwork|wegweiser/.test(decodeURIComponent(r.path)))
      // Änderungen seit dem letzten Mal (Delta mit Token, abgleich-buero) liest nicht die Bibliothek, nur was sich änderte
      .filter((r) => !/\/root\/delta\?(.*&)?(\$deltatoken=|token=latest)/.test(r.path));
    expect(atRoot.map((r) => r.path)).toEqual([]);
  });

  it("zwei Personen: Martin hat den ersten Start übersprungen → nach Florians Umzug Banner „Beitreten“ → beigetreten; als Chef „übernehmen“", async () => {
    const { mock, drive, florian } = await oldOffice();
    // Martin startet vor dem Umzug: keine Einrichtung zu finden, ersten Start übersprungen
    forgetDrives();
    const martin = await harness({ mock, user: MARTIN, syncedLibraries: [`${drive.webUrl}/Extern/Projekte`] });
    expect(companyExists(martin.store.getState())).toBe(false);
    martin.store.applyExternal((d) => {
      beginFirstRun(d, "owner");
      d.personalSetup![d.me]!.firstRun!.skippedAt = new Date().toISOString();
    });
    expect(joinReady(martin.store.getState())).toBeNull();
    // Florians Start zieht die Einrichtung um
    forgetDrives();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    // Martin' nächster Abgleich findet sie: Banner mit Florians Namen
    await martin.pull();
    const offer = joinReady(martin.store.getState());
    expect(offer?.by).toBeTruthy();
    expect(martin.store.getState().setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    // „Beitreten“: Mitarbeiter-Pfad, Banner weg, Projekte wie bei Florian
    martin.store.mutate("beitreten", (d) => void reopenAsMember(d));
    // der nächste Abgleich liest die Hauptablage (wie bei Florian: erst Einrichtung, dann Ort)
    await martin.pull();
    expect(joinReady(martin.store.getState())).toBeNull();
    expect(martin.store.getState().projects.map((p) => p.name)).toEqual(expect.arrayContaining(["26-001 Neubau Meier", "26-002 Sanierung Rathaus"]));
    // Martin ist Chef (Rolle aus wids, Weg selbst in anmeldung.test.ts): „übernehmen“ wird angeboten und schreibt
    // ihn als Verwalter in die Einrichtung der Hauptablage
    martin.store.applyExternal((d) => {
      const me = d.people.find((p) => p.id === d.me)!;
      me.msRoles = [...(me.msRoles ?? []), "global-admin"];
    });
    expect(takeoverOffer(martin.store.getState())?.by).toBeTruthy();
    let took = false;
    // wie der Knopf (Einrichtung.tsx): eine Nutzeränderung, die der Abgleich schreibt
    martin.store.mutate("übernehmen", (d) => void (took = takeOver(d)));
    expect(took).toBe(true);
    await martin.sync.syncNow();
    await flushAll(martin);
    const written = puts(martin, /\.bergwork\/einrichtung\.json/);
    expect(written.length).toBeGreaterThan(0);
    const doc = bodyOf<{ setup: State["setup"] }>(written.at(-1)!);
    expect(doc.setup!.steward!.email.toLowerCase()).toBe(MARTIN.toLowerCase());
    expect(doc.setup!.steward!.via).toBe("takeover");
    expect(doc.setup!.origin!.email.toLowerCase()).toBe(FLORIAN.toLowerCase());
    expect(martin.mock.allRequests().filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([]);
  });
});
