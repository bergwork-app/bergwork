// #344 Datenbibliothek „berg:work-Daten“ (Architektur-Notiz #341, interne Notiz datenbibliothek-344): Der
// geteilte Zustand zieht aus `.bergwork/` (mitten in der vom OneDrive-Client synchronisierten Bibliothek) in eine eigene
// Dokumentbibliothek derselben Site. Phase 1: lesen dort zuerst (Rückgriff `.bergwork/`), schreiben doppelt (neu, dann
// `.bergwork/` für alte Fassungen), Stunden nur neu, eigenes Delta, einmalige Übernahme, Kennzeichen für Phase 2.
//
// Rotproben (vor #344 rot): mit Bibliothek lesen/schreiben dort + Spiegel + Stunden nur neu; altes Gerät sieht alles
// außer neuen Stunden, neue Fassung liest alte Stunden; ohne Bibliothek unverändert; Delta der Bibliothek (Kollege im
// nächsten Takt, CAD-Datei löst kein Doc-Lesen aus); Übernahme idempotent; Gerätebericht über die Bibliothek.

import { afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { setInsightsPolicy } from "../domain/insights";
import { harness, type Harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { createValidator } from "./mock/openapi";
import { b64, drivePath, putFile, type MockDrive } from "./mock/store";
import { DATEN_NAME, NUR_NEU_SCHALTER, datenPfad } from "./datenbibliothek";
import { findeDatenbibliothek, legeDatenbibliothekAn, phase2Stand, uebernehmen, websiteinhalte } from "./datenbibliothek-pflege";
import { getHinweise } from "../platform/hinweise";
import { recentLog } from "../platform/applog";
import { letzteAnfragen, resetAnfragen } from "./anfragen";
import { resetThrottle, setThrottleClock } from "./throttle";
import { memoryKv } from "./auth";
import { adminConsentUrl } from "../domain/access";
import { WORK_SCOPES } from "./scopes";
import { capabilitiesOf } from "./capabilities";
import { deviceStale, setOwnDevice } from "../domain/personen";
import type { PersonenEntry } from "../domain/types";

afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

const P = "p-uferbogen";
const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const TOBIAS = mail("u-tobias"); // Verwaltung
const JANA = mail("u-jana");
const LUKAS = mail("u-lukas");

type H = Harness;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const text = (content: string | undefined) => (content ? new TextDecoder().decode(Uint8Array.from(atob(content), (c) => c.charCodeAt(0))) : "");
const json = <T = Record<string, unknown>>(content: string | undefined) => JSON.parse(text(content)) as T;

/** Hauptablage (Projektablage der Einrichtung) */
const setupDrive = (m: ReturnType<typeof createMockGraph>) => [...m.tenant.drives.values()].find((d) => d.webUrl === m.seed.state.setup!.projectsStorage.url)!;
const dataDrive = (m: ReturnType<typeof createMockGraph>) => [...m.tenant.drives.values()].find((d) => d.name === DATEN_NAME);

/** Projektordner eines Projekts (Mock) */
function folderOf(h: H, projectId: string): { drive: MockDrive; folderId: string } {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  return { drive: h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!, folderId: p.graph!.extra!.folderId! };
}
/** Datei unter `ordner/<Ordner-ID>/…` der Datenbibliothek bzw. unter `.bergwork/` */
const inDaten = (h: H, folderId: string, rel: string) => {
  const d = dataDrive(h.mock);
  return d ? drivePath(d, d.rootId, `ordner/${folderId}/${rel}`) : undefined;
};
const inAlt = (h: H, projectId: string, rel: string) => {
  const { drive, folderId } = folderOf(h, projectId);
  return drivePath(drive, folderId, `.bergwork/${rel}`);
};

/** Büro: Tobias (Verwaltung), Jana (neue Fassung), Lukas (alte Fassung, kennt die Datenbibliothek nicht) */
async function office(opts: { bibliothek: boolean; nurNeu?: boolean }) {
  const mock = createMockGraph({ validate: createValidator() });
  if (opts.bibliothek) mock.bibliothekAnlegen(setupDrive(mock).id, DATEN_NAME);
  const tobias = await harness({ mock, user: TOBIAS, ...(opts.nurNeu ? { datenNurNeu: true } : {}) });
  await tobias.change((d) => {
    const me = d.people.find((p) => p.id === d.me)!;
    const who = { id: d.me, name: me.name, email: me.email };
    d.setup!.origin = { ...who, at: "2026-11-01T08:00:00.000Z" };
    d.setup!.steward = { ...who, since: "2026-11-01T08:00:00.000Z", via: "takeover", role: "global-admin" };
    setInsightsPolicy(d, { others: "off", projectHours: "all" });
  });
  await flushAll(tobias);
  const jana = await harness({ mock, user: JANA, ...(opts.nurNeu ? { datenNurNeu: true } : {}) });
  const lukas = await harness({ mock, user: LUKAS, datenbibliothek: false });
  for (const h of [jana, lukas]) {
    await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(h);
  }
  for (const h of [tobias, jana, lukas]) await h.pull();
  return { mock, tobias, jana, lukas };
}

const setVar = async (h: H, value: string) => {
  await h.change((d) => void (d.projects.find((p) => p.id === P)!.variables[0]!.value = value));
  await flushAll(h);
};
const varOf = (h: H) => h.store.getState().projects.find((p) => p.id === P)!.variables[0]!.value;

describe("Datenbibliothek gefunden (#344)", () => {
  it("Suche auf der Site der Hauptablage: gefunden, Stand „da“", async () => {
    const { tobias, lukas } = await office({ bibliothek: true });
    expect(tobias.sync.datenbibliothek?.()).toMatchObject({ art: "da", driveId: dataDrive(tobias.mock)!.id });
    expect(lukas.sync.datenbibliothek?.()).toMatchObject({ art: "unbekannt" });
    expect(recentLog().some((l) => /Datenbibliothek gefunden/.test(l))).toBe(true);
  });
});

describe("Mit Datenbibliothek: lesen und schreiben dort, Spiegel in .bergwork (#344)", () => {
  it("projekt.json: Übernahme, Schreiben erst Datenbibliothek dann .bergwork; altes und neues Gerät sehen die Änderung", async () => {
    const { tobias, jana, lukas } = await office({ bibliothek: true });
    const { folderId } = folderOf(tobias, P);
    // einmalige Übernahme: projekt.json liegt jetzt auch in der Datenbibliothek
    expect(inDaten(tobias, folderId, "projekt.json")?.content, "übernommen").toBeTruthy();

    const n = tobias.mock.allRequests().length;
    await setVar(tobias, "aus der Datenbibliothek");
    const puts = tobias.mock.allRequests().slice(n).filter((r) => r.method === "PUT" && /projekt\.json:\/content/.test(r.path));
    const dataPut = puts.findIndex((r) => r.path.includes(`/root:/ordner/${folderId}/projekt.json`));
    const oldPut = puts.findIndex((r) => r.path.includes(`/items/${folderId}:/.bergwork/projekt.json`));
    expect(dataPut, "in die Datenbibliothek geschrieben").toBeGreaterThanOrEqual(0);
    expect(oldPut, "Spiegel in .bergwork").toBeGreaterThan(dataPut);
    expect(json<{ variables: { value: string }[] }>(inDaten(tobias, folderId, "projekt.json")!.content).variables[0]!.value).toBe("aus der Datenbibliothek");
    expect(json<{ variables: { value: string }[] }>(inAlt(tobias, P, "projekt.json")!.content).variables[0]!.value).toBe("aus der Datenbibliothek");

    // neue Fassung liest aus der Datenbibliothek, alte aus .bergwork – beide sehen die Änderung
    const m = jana.mock.allRequests().length;
    await jana.pull();
    expect(varOf(jana)).toBe("aus der Datenbibliothek");
    expect(jana.mock.allRequests().slice(m).some((r) => r.method === "GET" && r.path.includes("/root:/ordner/")), "liest die Datenbibliothek").toBe(true);
    await lukas.pull();
    expect(varOf(lukas)).toBe("aus der Datenbibliothek");
  });

  it("Gerät mit alter Fassung schreibt nur .bergwork: neue Fassung zieht es nach und sieht es", async () => {
    const { tobias, lukas } = await office({ bibliothek: true });
    const { folderId } = folderOf(tobias, P);
    await setVar(lukas, "vom alten Gerät");
    expect(json<{ variables: { value: string }[] }>(inAlt(tobias, P, "projekt.json")!.content).variables[0]!.value).toBe("vom alten Gerät");
    await tobias.pull();
    expect(varOf(tobias)).toBe("vom alten Gerät");
    expect(json<{ variables: { value: string }[] }>(inDaten(tobias, folderId, "projekt.json")!.content).variables[0]!.value, "in die Datenbibliothek nachgezogen").toBe("vom alten Gerät");
  });

  it("Stunden nur in der Datenbibliothek; altes Gerät sieht neue Stunden nicht, neue Fassung liest alte Stunden", async () => {
    const { tobias, jana, lukas } = await office({ bibliothek: true });
    const aadJ = jana.store.getState().graph!.account!.userId;
    const aadL = lukas.store.getState().graph!.account!.userId;
    const { folderId } = folderOf(tobias, P);
    const book = async (h: H, id: string, title: string) => {
      await h.change((d) => {
        d.work.push({ id: `w-${id}`, userId: d.me, start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T12:00:00.000Z", closedBy: "pause" });
        d.activities.push({ id, userId: d.me, workIntervalId: `w-${id}`, projectId: P, start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T10:30:00.000Z", title, source: "timer" });
      });
      await flushAll(h);
    };
    const n = jana.mock.allRequests().length;
    await book(jana, "seg-neu", "Neue Fassung");
    const puts = jana.mock.allRequests().slice(n).filter((r) => r.method === "PUT" && /zeiten\/[^/]+\.json:\/content/.test(r.path));
    expect(puts.length).toBeGreaterThan(0);
    expect(puts.every((r) => r.path.includes("/root:/ordner/")), "nur Datenbibliothek").toBe(true);
    expect(inDaten(jana, folderId, `zeiten/${aadJ}.json`)?.content).toBeTruthy();
    expect(inAlt(jana, P, `zeiten/${aadJ}.json`), "nicht in .bergwork").toBeUndefined();

    await book(lukas, "seg-alt", "Alte Fassung");
    expect(inAlt(lukas, P, `zeiten/${aadL}.json`)?.content, "alte Fassung schreibt .bergwork").toBeTruthy();

    await tobias.pull();
    const ids = tobias.store.getState().activities.map((a) => a.id);
    expect(ids, "neue Fassung liest neue Stunden").toContain("seg-neu");
    expect(ids, "neue Fassung liest alte Stunden").toContain("seg-alt");
    await lukas.pull();
    const old = lukas.store.getState().activities.map((a) => a.id);
    expect(old, "alte Fassung sieht neue Stunden nicht").not.toContain("seg-neu");
    expect(old).toContain("seg-alt");
  });
});

describe("Ohne Datenbibliothek: unverändert (#344)", () => {
  it("alles über .bergwork, keine Anfrage an eine Datenbibliothek; Stand „fehlt“ mit Site für „In SharePoint öffnen“, angelegt → „Erneut prüfen“ findet sie", async () => {
    const { mock, tobias, jana, lukas } = await office({ bibliothek: false });
    const stand = tobias.sync.datenbibliothek?.();
    expect(stand).toMatchObject({ art: "fehlt" });
    // Websiteinhalte der Site der Hauptablage (dort „Neu › Dokumentbibliothek“)
    const site = setupDrive(mock).webUrl.split("/").slice(0, 5).join("/");
    expect(stand?.art === "fehlt" && websiteinhalte(stand.siteUrl!)).toBe(`${site}/_layouts/15/viewlsts.aspx`);
    const n = mock.allRequests().length;
    await setVar(jana, "wie bisher");
    await tobias.pull();
    await lukas.pull();
    expect(varOf(tobias)).toBe("wie bisher");
    expect(varOf(lukas)).toBe("wie bisher");
    expect(mock.allRequests().slice(n).some((r) => r.path.includes("/root:/ordner/")), "keine Datenbibliothek").toBe(false);
    expect(json<{ variables: { value: string }[] }>(inAlt(tobias, P, "projekt.json")!.content).variables[0]!.value).toBe("wie bisher");
    // kein Hinweis beim Start (der Schritt steht unter Ablagen › berg:work-Daten)
    expect(getHinweise().some((h) => /datenbibliothek/i.test(h.key))).toBe(false);
    // angelegt → erneut prüfen findet sie
    mock.bibliothekAnlegen(setupDrive(mock).id, DATEN_NAME);
    expect(await tobias.sync.pruefeDatenbibliothek!()).toMatchObject({ art: "da" });
  });
});

describe("Delta der Datenbibliothek (#344)", () => {
  /** zwei Abgleiche hintereinander ohne gezieltes Nachlesen */
  async function quiet(h: H) {
    for (let i = 0, calm = 0; i < 8; i += 1) {
      await h.pull();
      calm = /0 Projektordner nachgelesen/.test(recentLog().filter((l) => /\[abgleich\] Projektordner: /.test(l)).at(-1) ?? "") ? calm + 1 : 0;
      if (calm >= 2) return;
    }
    throw new Error("liest immer noch nach");
  }

  it("Doc-Änderung eines Kollegen kommt im nächsten Takt über das Delta der Datenbibliothek; CAD-Datei in der Projektablage löst kein Doc-Lesen aus", async () => {
    const { tobias, jana } = await office({ bibliothek: true });
    await quiet(tobias);
    await setVar(jana, "vom Kollegen");
    await tobias.pull();
    expect(varOf(tobias)).toBe("vom Kollegen");
    expect(recentLog().filter((l) => /\[abgleich\] Projektordner: /.test(l)).at(-1)).toMatch(/Datenbibliothek \d+, 1 Projektordner nachgelesen/);

    await quiet(tobias);
    const { drive, folderId } = folderOf(tobias, P);
    putFile(drive, drivePath(drive, folderId, "Pläne", true)!.id, "Grundriss EG.dwg", b64("AC1032 Kollege"), "application/acad");
    const n = tobias.mock.allRequests().length;
    await tobias.pull();
    const docReads = tobias.mock.allRequests().slice(n).filter((r) => r.method === "GET" && /projekt\.json|termine\.json|mails\.json|projekt-team\.json/.test(r.path));
    expect(docReads, "keine Zustandsdatei gelesen").toHaveLength(0);
    expect(recentLog().filter((l) => /\[abgleich\] Projektordner: /.test(l)).at(-1)).toMatch(/0 Projektordner nachgelesen/);
  });

  it("Anfragezählung (#329): die Datenbibliothek ist ein eigener Bereich", async () => {
    resetAnfragen();
    const { tobias } = await office({ bibliothek: true });
    await tobias.pull();
    const drive = dataDrive(tobias.mock)!.id;
    const mine = letzteAnfragen().filter((a) => a.tpl.startsWith("/drives/") && a.area === "dataLibrary");
    expect(mine.length, `Anfragen an ${drive}`).toBeGreaterThan(0);
  });
});

describe("Einmal-Übernahme (#344)", () => {
  it("idempotent: zweiter Lauf übernimmt nichts, auch ohne gemerkten Stand nicht doppelt", async () => {
    const { tobias } = await office({ bibliothek: false });
    const mock = tobias.mock;
    const data = mock.bibliothekAnlegen(setupDrive(mock).id, DATEN_NAME);
    const t = tobias.sync.datenbibliothekRoh!()!;
    const { drive, folderId } = folderOf(tobias, P);
    const anchors = [{ driveId: drive.id, itemId: folderId }];
    const kv = memoryKv();
    const first = await uebernehmen(t, data.id, anchors, kv);
    expect(first.kopiert).toBeGreaterThan(0);
    expect(drivePath(data, data.rootId, `ordner/${folderId}/projekt.json`)?.content).toBeTruthy();
    const second = await uebernehmen(t, data.id, anchors, kv);
    expect(second).toMatchObject({ kopiert: 0, ordner: 0, offen: 0 });
    const fresh = await uebernehmen(t, data.id, anchors, memoryKv());
    expect(fresh.kopiert, "ohne Gedächtnis: nichts doppelt").toBe(0);
    expect(fresh.vorhanden).toBe(first.kopiert);
    expect(recentLog().some((l) => /Datenbibliothek: Übernahme aus \.bergwork – 1 Ordner fertig, \d+ Dateien übernommen/.test(l))).toBe(true);
  });
});

describe("Gerätebericht über die Datenbibliothek (#340, #344)", () => {
  it("schreibt und liest geraete/<Geräte-ID>.json; ohne Bibliothek keine Berichte", async () => {
    const { tobias, jana, lukas } = await office({ bibliothek: true });
    expect(await tobias.sync.geraeteBerichte!().schreibeBericht("g-test1", { app: "0.1.79", fehler: 0 })).toBe(true);
    const d = dataDrive(tobias.mock)!;
    expect(json(drivePath(d, d.rootId, "geraete/g-test1.json")!.content)).toMatchObject({ deviceId: "g-test1", app: "0.1.79" });
    const read = await jana.sync.geraeteBerichte!().leseBerichte();
    expect(read).toEqual([expect.objectContaining({ deviceId: "g-test1", bericht: expect.objectContaining({ app: "0.1.79" }) })]);
    // alte Fassung bzw. ohne Bibliothek: nichts
    expect(await lukas.sync.geraeteBerichte!().schreibeBericht("g-alt", {})).toBe(false);
    expect(await lukas.sync.geraeteBerichte!().leseBerichte()).toEqual([]);
  });
});

describe("Phase 2 vorbereitet, nicht eingeschaltet (#344)", () => {
  it("Kennzeichen je Gerät in personen.json; bereit erst, wenn alle aktiven Geräte die Bibliothek kennen", () => {
    expect(NUR_NEU_SCHALTER, "Schalter aus").toBe(false);
    const now = Date.parse("2026-12-18T12:00:00Z");
    const seen = (days: number) => new Date(now - days * 86_400_000).toISOString();
    // eigenes Gerät: neue Fassung setzt das Kennzeichen (und schreibt den Eintrag dafür einmal neu)
    const entry: PersonenEntry = { devices: { g1: { app: "0.1.78", seen: seen(0) } } };
    expect(deviceStale(entry, { id: "g1", app: "0.1.78", daten: true }, now)).toBe(true);
    setOwnDevice(entry, {}, { id: "g1", app: "0.1.78", daten: true }, seen(0));
    expect(entry.devices!.g1!.daten).toBe(true);
    expect(deviceStale(entry, { id: "g1", app: "0.1.78", daten: true }, now)).toBe(false);
    expect(phase2Stand({ people: { a: { devices: { x: { seen: seen(1), daten: true } } }, b: { devices: { y: { seen: seen(2), daten: true } } } } }, now)).toMatchObject({ bereit: true, alte: 0, aktiv: 2 });
    expect(phase2Stand({ people: { a: { devices: { x: { seen: seen(1), daten: true }, z: { seen: seen(3) } } } } }, now)).toMatchObject({ bereit: false, alte: 1 });
    expect(phase2Stand({ people: { a: { devices: { x: { seen: seen(1), daten: true }, z: { seen: seen(40) } } } } }, now), "länger nicht gesehen zählt nicht").toMatchObject({ bereit: true, alte: 0 });
  });

  /** personen.json an der Hauptablage (Mock), alte Fassung in `.bergwork/`, neue in der Datenbibliothek */
  const personen = (h: H, devices: Record<string, { seen: string; daten?: boolean }>) => {
    const { drive, baseId } = (() => {
      const loc = h.mock.seed.state.setup!.projectsStorage;
      const d = [...h.mock.tenant.drives.values()].find((x) => x.webUrl === loc.url)!;
      return { drive: d, baseId: drivePath(d, d.rootId, loc.path, true)!.id };
    })();
    putFile(drive, drivePath(drive, baseId, ".bergwork", true)!.id, "personen.json", b64(JSON.stringify({ format: 1, people: { x: { devices } } })), "application/json");
  };

  it("Schalter aus: auch wenn alle Geräte bereit sind, bleibt der Spiegel; Schalter an (nur Test): kein Spiegel mehr", async () => {
    const recent = new Date().toISOString();
    for (const schalter of [false, true]) {
      const mock = createMockGraph({ validate: createValidator() });
      mock.bibliothekAnlegen(setupDrive(mock).id, DATEN_NAME);
      let clock = Date.now();
      const tobias = await harness({ mock, user: TOBIAS, now: () => clock, ...(schalter ? { datenNurNeu: true } : {}) });
      personen(tobias, { g1: { seen: recent, daten: true }, g2: { seen: recent, daten: true } });
      // Prüfung für Phase 2 alle 30 min
      clock += 31 * 60_000;
      await tobias.pull();
      expect(tobias.sync.datenbibliothek?.()).toMatchObject({ art: "da", nurNeu: schalter });
      expect(recentLog().some((l) => /2 aktive Geräte, 0 ohne Datenbibliothek – Phase 2 bereit/.test(l))).toBe(true);
      const n = mock.allRequests().length;
      await setVar(tobias, `Schalter ${schalter}`);
      const puts = mock.allRequests().slice(n).filter((r) => r.method === "PUT" && /projekt\.json/.test(r.path));
      expect(puts.length).toBeGreaterThan(0);
      expect(puts.some((r) => r.path.includes(":/.bergwork/")), schalter ? "kein Spiegel" : "Spiegel bleibt").toBe(!schalter);
    }
  });

  it("ein aktives Gerät ohne Kennzeichen: Phase 2 nicht bereit, auch mit Schalter", async () => {
    const mock = createMockGraph({ validate: createValidator() });
    mock.bibliothekAnlegen(setupDrive(mock).id, DATEN_NAME);
    let clock = Date.now();
    const tobias = await harness({ mock, user: TOBIAS, now: () => clock, datenNurNeu: true });
    personen(tobias, { g1: { seen: new Date().toISOString(), daten: true }, g2: { seen: new Date().toISOString() } });
    clock += 31 * 60_000;
    await tobias.pull();
    expect(recentLog().some((l) => /2 aktive Geräte, 1 ohne Datenbibliothek – Phase 2 nicht bereit/.test(l))).toBe(true);
    expect(tobias.sync.datenbibliothek?.()).toMatchObject({ art: "da", nurNeu: false });
  });
});

describe("Automatisch anlegen mit Sites.Manage.All (#344)", () => {
  const posts = (m: ReturnType<typeof createMockGraph>) => m.allRequests().filter((r) => r.method === "POST" && /^\/v1\.0\/sites\/[^/]+\/lists$|^\/sites\/[^/]+\/lists$/.test(r.path.split("?")[0]!));

  it("mit Recht: das Verwalter-Gerät legt sie an, versteckt; Kollege findet sie ohne anzulegen; 409 → vorhandene", async () => {
    const mock = createMockGraph({ validate: createValidator(), datenConsent: true });
    const tobias = await harness({ mock, user: TOBIAS });
    const stand = tobias.sync.datenbibliothek?.();
    expect(stand, "angelegt und genutzt").toMatchObject({ art: "da" });
    expect(mock.listeAngelegt, "einmal, versteckt").toEqual([{ name: DATEN_NAME, hidden: true }]);
    expect(posts(mock)).toHaveLength(1);
    expect(recentLog().some((l) => /Datenbibliothek anlegen: HTTP 201/.test(l))).toBe(true);
    // versteckt: nicht unter /drives der Site (niemand synchronisiert sie versehentlich), gefunden über die Listen
    const t = tobias.sync.datenbibliothekRoh!()!;
    const found = await findeDatenbibliothek(t, [setupDrive(mock).id], Date.now());
    expect(found).toMatchObject({ art: "da", driveId: stand!.art === "da" ? stand!.driveId : "" });
    const drives = await t.request<{ value: { name: string }[] }>({ method: "GET", path: `/sites/${found.siteId}/drives?$select=id,name` });
    expect(drives.body.value.map((d) => d.name)).not.toContain(DATEN_NAME);
    // projekt.json landet dort (Übernahme)
    expect(inDaten(tobias, folderOf(tobias, P).folderId, "projekt.json")?.content).toBeTruthy();

    // Kollegin (keine Verwalterin) mit derselben Zustimmung: findet sie, legt nichts an
    const jana = await harness({ mock, user: JANA });
    expect(jana.sync.datenbibliothek?.()).toMatchObject({ art: "da", driveId: found.art === "da" ? found.driveId : "" });
    expect(posts(mock)).toHaveLength(1);

    // Wettlauf: ein zweites Gerät legt gleichzeitig an → 409 → die vorhandene
    const again = await legeDatenbibliothekAn(t, found.siteId!, ["Sites.Manage.All"]);
    expect(again).toMatchObject({ art: "da", driveId: found.art === "da" ? found.driveId : "" });
    expect(recentLog().some((l) => /Datenbibliothek anlegen: HTTP 409 \(gibt es schon – vorhandene genommen\)/.test(l))).toBe(true);
    expect(mock.listeAngelegt).toHaveLength(1);
  });

  it("ohne Recht: nichts angelegt, alles wie bisher über .bergwork; Zustimmungslink mit genau Sites.Manage.All; danach legt berg:work sie an", async () => {
    const { mock, tobias, jana } = await office({ bibliothek: false });
    expect(tobias.sync.status().account?.scopes).not.toContain("Sites.Manage.All");
    expect(tobias.sync.datenbibliothek?.()).toMatchObject({ art: "fehlt" });
    expect(posts(mock), "nichts angelegt").toHaveLength(0);
    // ohne Recht: legeDatenbibliothekAn fragt gar nicht erst an
    const t = tobias.sync.datenbibliothekRoh!()!;
    const n = mock.allRequests().length;
    expect(await legeDatenbibliothekAn(t, "site", ["Files.ReadWrite.All", "Sites.Read.All"])).toBeNull();
    expect(mock.allRequests().length).toBe(n);
    // kein Hinweis beim Start
    expect(getHinweise().some((h) => /datenbibliothek/i.test(h.key))).toBe(false);
    await setVar(jana, "noch alt");
    await tobias.pull();
    expect(varOf(tobias)).toBe("noch alt");
    expect(json<{ variables: { value: string }[] }>(inAlt(tobias, P, "projekt.json")!.content).variables[0]!.value).toBe("noch alt");

    // Verwalter (Büro mit älterer Freigabe): „Anlegen erlauben“ → der eine Zustimmungslink für die ganze Liste
    const link = adminConsentUrl({ clientId: "00000000-0000-0000-0000-00000000b3e6", tenant: tobias.store.getState().graph!.account!.tenantId, authorityHost: "https://graph.microsoft.com" });
    expect(new URL(link).searchParams.get("scope")).toBe("https://graph.microsoft.com/.default");
    expect((await mock.fetch(link)).status).toBe(302);
    // danach prüft berg:work erneut (Berechtigungen still neu lesen, anlegen); die Mock-Anmeldung liest über das
    // globale fetch (der Harness lenkt nur login/token auf den Mock)
    const real = globalThis.fetch;
    globalThis.fetch = mock.fetch;
    try {
      expect(await tobias.sync.pruefeDatenbibliothek!()).toMatchObject({ art: "da" });
    } finally {
      globalThis.fetch = real;
    }
    expect(mock.listeAngelegt).toEqual([{ name: DATEN_NAME, hidden: true }]);
    expect(tobias.sync.status().capabilities?.dataLibraryCreate).toBe(true);
  });

  it("Scope: Sites.Manage.All in der einen Liste (Rust: graph/scopes.test.ts) und in den Fähigkeiten", async () => {
    expect(WORK_SCOPES as readonly string[]).toContain("Sites.Manage.All");
    const account = { name: "x", email: "x@y", tenantId: "t", userId: "u", scopes: ["Files.ReadWrite.All", "Sites.Read.All", "Sites.Manage.All"] };
    expect(capabilitiesOf(account).dataLibraryCreate).toBe(true);
    expect(capabilitiesOf({ ...account, scopes: ["Files.ReadWrite.All", "Sites.Read.All"] }).dataLibraryCreate).toBe(false);
    expect(websiteinhalte("https://x.sharepoint.com/sites/Projekte/")).toBe("https://x.sharepoint.com/sites/Projekte/_layouts/15/viewlsts.aspx");
  });
});

describe("Pfade (#344)", () => {
  it("`.bergwork`-Pfad → Datenbibliothek; Sperre bleibt, Stunden erkannt", () => {
    expect(datenPfad("/drives/b!x/items/01AB:/.bergwork/projekt.json?$select=id,eTag", "b!d")).toMatchObject({ anchor: "01AB", rel: "projekt.json", data: "/drives/b!d/root:/ordner/01AB/projekt.json", query: "?$select=id,eTag" });
    expect(datenPfad("/drives/b!x/items/01AB:/.bergwork/zeiten:/children?$top=999", "b!d")).toMatchObject({ rel: "zeiten", action: ":/children", zeiten: true });
    expect(datenPfad("/drives/b!x/items/01AB:/.bergwork/mails/a b.eml:/content", "b!d")).toMatchObject({ rel: "mails/a b.eml", action: ":/content" });
    expect(datenPfad("/drives/b!x/items/01AB:/.bergwork/ablauf-anlegen.json:/content", "b!d")).toBeNull();
    expect(datenPfad("/drives/b!x/root:/.bergwork/wegweiser.json:/content", "b!d")).toBeNull();
  });
});
