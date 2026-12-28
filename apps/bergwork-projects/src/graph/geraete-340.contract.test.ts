// Vertragstest Gerätebericht fürs Team (#340, Rückmeldung 18.12.2026: sehen, wie die Ordner bei den anderen
// synchronisiert sind). Zwei Kollegen am selben Mandanten (Mock-Graph):
//  - Gerät A ist richtig synchronisiert, Gerät B hat die Hauptablage an einem Ordner, der nicht zur Bibliothek passt,
//    und legt deshalb online statt lokal ab.
//  - Bei A erscheint im Überblick (Team) das Problem bei B – ohne dass B etwas tut.
//  - Die Berichte enthalten keine lokalen Pfade und keine Ordner- bzw. Dateinamen.
//  - Geschrieben wird nur bei Änderung, höchstens alle 30 min, sonst einmal am Tag; gelesen höchstens alle 15 min,
//    Inhalte nur bei neuem ETag (Anfragen an die Bibliothek „berg:work-Daten“ aus #344 gezählt).
//  - Ohne Bibliothek: kein Bericht, keine Anfrage, kein Team.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { BERICHT_LEBENSZEICHEN_MS, BERICHT_MIN_ABSTAND_MS, parseBericht, type BerichtInhalt } from "../domain/geraete-bericht";
import { berichtAus } from "../features/ablagen/bericht";
import type { Ablagen } from "../features/ablagen/quelle";
import type { AblageZustand } from "../features/ablagen/schnittstelle";
import { teamZeilen } from "../features/ueberblick/team";
import { speicherImSpeicher } from "./geraete-speicher";
import { LESEN_ABSTAND_MS } from "./geraete-sync";
import { createMockGraph } from "./mock/server";
import { createValidator } from "./mock/openapi";
import { drivePath } from "./mock/store";
import { DATEN_NAME } from "./datenbibliothek";
import { resetThrottle, setThrottleClock } from "./throttle";
import { dumpRequests, harness } from "./testing";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const A_USER = mail("u-tobias");
const B_USER = mail("u-alex");
afterAll(() => dumpRequests());
afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

type H = Awaited<ReturnType<typeof harness>>;

const PFAD_A = "C:\\Users\\anna\\Firma GmbH\\Projekte - Dokumente\\Projekte";
const PFAD_B = "D:\\Daten\\OneDrive - Firma GmbH\\Falscher Ordner";

/** Ablagen eines Geräts wie die Ansicht sie sieht (mit Pfaden und Namen – der Bericht darf sie nicht übernehmen) */
function ablagenVon(s: State, wie: "richtig" | "falsch"): Ablagen {
  const main: AblageZustand = {
    id: "main",
    art: "main",
    name: "Projekte › Projekte",
    m365: null,
    lokal: wie === "richtig" ? { zustand: "synced", pfad: PFAD_A } : { zustand: "mismatch", pfad: PFAD_B, bildetAb: "Andere Bibliothek" },
    liest: { weg: wie === "richtig" ? "local" : "online", fix: true },
  };
  const projekte = s.fileRoots
    .filter((r) => r.kind === "project" && !r.linked)
    .slice(0, 4)
    .map((r): AblageZustand => {
      const name = s.projects.find((p) => p.id === r.projectId)?.name ?? r.label;
      const pfad = `${wie === "richtig" ? PFAD_A : PFAD_B}\\${name}`;
      return { id: r.id, art: "project", name, m365: null, lokal: wie === "richtig" ? { zustand: "synced", pfad } : { zustand: "mismatch", pfad }, liest: { weg: wie === "richtig" ? "local" : "online" }, vergleich: { lokal: 12, online: wie === "richtig" ? 12 : 19, gross: wie !== "richtig", at: 0 } };
    });
  return { main, weitere: [], projekte, verknuepft: [] };
}

/** Gerät mit Uhr, Gerätekennung und eigenem Bericht; ohne `speicher` die Bibliothek „berg:work-Daten“ (#344) */
async function geraet(opts: { user: string; mock?: H["mock"]; speicher?: ReturnType<typeof speicherImSpeicher>; id: string; name: string; app: string; wie: "richtig" | "falsch"; clock: { now: number }; ausweich: () => number }) {
  // zuletzt angelegt: fest (sonst änderte sich der Bericht mit jeder Minute)
  const angelegtAt = opts.clock.now - 3_600_000;
  let ready: (() => State) | null = null;
  const bericht = async (g: string): Promise<BerichtInhalt | null> => {
    if (!ready) return null;
    const s = ready();
    const n = opts.ausweich();
    const b = berichtAus(s, ablagenVon(s, opts.wie), { name: opts.name, app: opts.app, plattform: "win32", drossel: false, ausweich: new Map(n ? [["main", n]] : []), angelegt: [angelegtAt], now: opts.clock.now });
    return b && { ...b, geraet: g };
  };
  const h = await harness({ user: opts.user, ...(opts.mock ? { mock: opts.mock } : {}), now: () => opts.clock.now, device: () => ({ id: opts.id, name: opts.name, version: opts.app }), geraeteBericht: bericht, ...(opts.speicher ? { geraeteSpeicher: opts.speicher } : {}) });
  ready = h.store.getState;
  return h;
}

/** Team im Überblick (features/ueberblick/team.ts), wie team-quelle.ts es liest; dieses Gerät mit seiner Fassung */
function team(h: H, now: number, app = "0.1.79") {
  const s = h.store.getState();
  const g = s.graph?.geraete;
  const berichte = Object.values(g?.berichte ?? {}).filter((b) => b.geraet !== g?.selbst);
  return teamZeilen({ s, berichte, now, ich: { geraet: "dieses", name: "", app, seen: now, ablagen: [] } });
}

describe("Gerätebericht fürs Team (#340)", () => {
  it("A sieht B mit „passt nicht“ und Online-Ausweichen; Berichte ohne Pfade und Namen; nur bei Änderung geschrieben, höchstens alle 15 min gelesen", async () => {
    const clock = { now: Date.parse("2026-12-18T08:00:00Z") };
    setThrottleClock(() => clock.now);
    const speicher = speicherImSpeicher();
    let ausweichB = 7;
    const a = await geraet({ user: A_USER, speicher, id: "g-pc-anna", name: "PC-ANNA", app: "0.1.79", wie: "richtig", clock, ausweich: () => 0 });
    const b = await geraet({ user: B_USER, mock: a.mock, speicher, id: "g-lap-ben", name: "LAPTOP-BEN", app: "0.1.77", wie: "falsch", clock, ausweich: () => ausweichB });
    await a.pull();
    await b.pull();
    expect([...speicher.eintraege.keys()].sort()).toEqual(["g-lap-ben", "g-pc-anna"]);

    // keine Pfade, keine Ordner- oder Projektnamen in den gespeicherten Berichten
    const names = a.store.getState().projects.map((p) => p.name).filter((n) => n.length > 3);
    for (const x of speicher.eintraege.values()) {
      const body = JSON.stringify(x);
      expect(body).not.toMatch(/[A-Z]:\\\\|OneDrive - |Dokumente|Falscher Ordner|Andere Bibliothek|pfad/i);
      for (const n of names) expect(body).not.toContain(n);
    }
    const bDoc = parseBericht(speicher.eintraege.get("g-lap-ben"))!;
    expect(bDoc.ablagen.find((x) => x.id === "main")).toMatchObject({ lokal: "passt nicht", liest: "online" });
    expect(bDoc.ausweich24h).toBe(7);

    // A liest B (nach höchstens 15 min) und zeigt das Problem bei B im Team
    clock.now += LESEN_ABSTAND_MS;
    await a.pull();
    const ben = team(a, clock.now).find((p) => p.geraete.some((g) => g.geraet === "g-lap-ben"))!;
    expect(ben.problem).toMatchObject({ lage: "falscherOrt", art: "main" });
    expect(ben.geraete[0]).toMatchObject({ alt: true, ausweich: 7, name: "LAPTOP-BEN" });
    // B sieht A ohne Problem
    await b.pull();
    const anna = team(b, clock.now, "0.1.77").find((p) => p.geraete.some((g) => g.geraet === "g-pc-anna"))!;
    expect(anna.problem).toBeNull();

    // unverändert: nicht geschrieben; gelesen höchstens alle 15 min
    const vorher = speicher.geschrieben;
    const gelesenVorher = speicher.gelesen;
    clock.now += 5 * 60_000;
    await a.pull();
    await b.pull();
    expect(speicher.geschrieben).toBe(vorher);
    expect(speicher.gelesen).toBe(gelesenVorher);

    // B ändert sich nach 10 min: noch nicht geschrieben (höchstens alle 30 min) …
    ausweichB = 9;
    clock.now += 5 * 60_000;
    await b.pull();
    expect(speicher.geschrieben).toBe(vorher);
    // … nach 30 min schon (einmal), A zeigt den neuen Stand beim nächsten Lesen
    clock.now += BERICHT_MIN_ABSTAND_MS;
    await b.pull();
    expect(speicher.geschrieben).toBe(vorher + 1);
    await a.pull();
    expect(team(a, clock.now).flatMap((p) => p.geraete).find((g) => g.geraet === "g-lap-ben")!.ausweich).toBe(9);

    // ohne Änderung erst nach einem Tag wieder (Lebenszeichen)
    const vorTag = speicher.geschrieben;
    clock.now += 2 * 3_600_000;
    await b.pull();
    expect(speicher.geschrieben).toBe(vorTag);
    clock.now += BERICHT_LEBENSZEICHEN_MS;
    await b.pull();
    expect(speicher.geschrieben).toBe(vorTag + 1);
  });

  it("viel online ausgewichen allein ist ein Problem im Team (Verdacht auf falsche Sync-Einrichtung)", async () => {
    const clock = { now: Date.parse("2026-12-18T08:00:00Z") };
    setThrottleClock(() => clock.now);
    const speicher = speicherImSpeicher();
    const a = await geraet({ user: A_USER, speicher, id: "g-pc-anna", name: "PC-ANNA", app: "0.1.79", wie: "richtig", clock, ausweich: () => 0 });
    const b = await geraet({ user: B_USER, mock: a.mock, speicher, id: "g-lap-ben", name: "LAPTOP-BEN", app: "0.1.79", wie: "richtig", clock, ausweich: () => 6 });
    await b.pull();
    clock.now += LESEN_ABSTAND_MS;
    await a.pull();
    const ben = team(a, clock.now).find((p) => p.geraete.some((g) => g.geraet === "g-lap-ben"))!;
    expect(ben.problem?.lage).toBe("ausweich");
  });

  it("kaputter, fremder oder uralter Bericht stört nichts; niemand löscht fremde Berichte", async () => {
    const clock = { now: Date.parse("2026-12-18T08:00:00Z") };
    setThrottleClock(() => clock.now);
    const speicher = speicherImSpeicher();
    speicher.eintraege.set("g-kaputt", { format: 1, deviceId: "g-kaputt", geraet: 5 });
    speicher.eintraege.set("g-alt", { format: 1, geraet: "g-alt", person: { aad: "x" }, seen: "2026-10-01T08:00:00Z", drossel: false, ausweich24h: 0, angelegt: { n24h: 0 }, ablagen: [{ id: "main", art: "main", lokal: "fehlt", liest: "online" }] });
    speicher.eintraege.set("g-neuer", { format: 2, geraet: "g-neuer" });
    const a = await geraet({ user: A_USER, speicher, id: "g-pc-anna", name: "PC-ANNA", app: "0.1.79", wie: "richtig", clock, ausweich: () => 0 });
    await a.pull();
    expect(team(a, clock.now)).toEqual([]);
    expect([...speicher.eintraege.keys()].sort()).toEqual(["g-alt", "g-kaputt", "g-neuer", "g-pc-anna"]);
  });

  it("über die Bibliothek „berg:work-Daten“ (#344): geraete/<Gerät>.json, Anfragen gezählt; ohne Bibliothek nichts", async () => {
    const clock = { now: Date.parse("2026-12-18T08:00:00Z") };
    setThrottleClock(() => clock.now);
    const mock = createMockGraph({ validate: createValidator() });
    const haupt = [...mock.tenant.drives.values()].find((d) => d.webUrl === mock.seed.state.setup!.projectsStorage.url)!;
    mock.bibliothekAnlegen(haupt.id, DATEN_NAME);
    const a = await geraet({ user: A_USER, mock, id: "g-pc-anna", name: "PC-ANNA", app: "0.1.79", wie: "richtig", clock, ausweich: () => 0 });
    const b = await geraet({ user: B_USER, mock, id: "g-lap-ben", name: "LAPTOP-BEN", app: "0.1.77", wie: "falsch", clock, ausweich: () => 7 });
    await a.pull();
    await b.pull();
    const daten = [...mock.tenant.drives.values()].find((d) => d.name === DATEN_NAME)!;
    const dateien = [...daten.items.values()].filter((x) => !x.folder && x.parentId === drivePath(daten, daten.rootId, "geraete")?.id).map((x) => x.name);
    expect(dateien).toHaveLength(2);
    // nichts unter .bergwork der Hauptablage
    expect(mock.requests.filter((r) => /\.bergwork\/geraete/.test(r.path))).toEqual([]);
    clock.now += LESEN_ABSTAND_MS;
    await a.pull();
    const ben = team(a, clock.now).find((p) => p.geraete.some((g) => g.geraet.length > 0 && g.name === "LAPTOP-BEN"));
    expect(ben?.problem?.lage).toBe("falscherOrt");

    // ein Tag, Abgleich jede Minute, nichts ändert sich: Anfragen an geraete/ zählen
    const vor = a.mock.requests.length;
    for (let i = 0; i < 60; i += 1) {
      clock.now += 60_000;
      await a.pull();
    }
    const stunde = a.mock.requests.slice(vor).filter((r) => r.path.includes("/geraete"));
    // höchstens alle 15 min eine Liste, keine Inhalte (ETags unverändert), nichts geschrieben
    expect(stunde.filter((r) => r.method === "GET" && r.path.includes("children")).length).toBeLessThanOrEqual(4);
    expect(stunde.filter((r) => r.method === "GET" && r.path.includes("/content")).length).toBe(0);
    expect(stunde.filter((r) => r.method === "PUT").length).toBe(0);

    // ohne Bibliothek: kein Bericht, keine Anfrage
    const ohne = await harness({
      user: A_USER,
      geraeteBericht: async () => {
        throw new Error("ohne Bibliothek nicht gebaut");
      },
    });
    await ohne.pull();
    expect(ohne.store.getState().graph?.geraete).toBeUndefined();
    expect(ohne.mock.requests.filter((r) => /geraete/i.test(r.path))).toEqual([]);
  });
});
