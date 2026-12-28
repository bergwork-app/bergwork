// #368 (Windows-Abnahme 0.1.90, AL): Rechner ohne lokal synchronisierte Hauptablage, „Später einrichten“, Hauptablage
// gewählt. Der Hinweis „Hauptablage auf diesem PC nicht gefunden“ (Dateiabgleich, `ablage:lokal`) steht, der Nutzer
// blendet ihn aus – mit dem nächsten Abgleich kam „Hauptablage auf diesem Gerät nicht synchronisiert“ (Voraussetzung
// `selfNotSynced` aus `.bergwork/personen.json`, `vor:selfNotSynced`). Dieselbe Lage aus zwei Quellen; der
// Aktivitäten-Knopf blieb dadurch stehen.
//
// Vertrag: eine Ursache, ein Hinweis (stabiler Schlüssel `ablage:lokal`). Ausgeblendet bleibt er aus, solange die Lage
// gleich ist, auch wenn er erneut gemeldet wird. Ändert sich die Lage wirklich (OneDrive führt die Bibliothek jetzt,
// der Ordner der Hauptablage fehlt aber), darf ein neuer Hinweis kommen, mit anderem Text und anderem ersten Ausweg. Der
// Überblick bleibt davon unberührt. Namen erfunden.
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Platform } from "./types";
import type { State } from "../domain/types";

const DEV = "pc-368";
const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
  info: { deviceId: DEV, hostName: "PC-ABNAHME", userName: "m", platform: "win32", version: "0", sep: "\\", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  files: {} as Platform["files"],
};

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

const { emptyState } = await import("../graph/map");
const { defaultSetup } = await import("../domain/workspace");
const { getHinweise, ausblenden, resetHinweise } = await import("./hinweise");
const scopes = await import("./sync-scopes");
const { meldePrereqs } = await import("../features/voraussetzungen/melden");
const quelle = await import("../features/ablagen/quelle");
const modell = await import("../features/ablagen/modell");
const { kopf } = await import("../features/ueberblick/modell");
const { merkeSyncOrte, resetFruehereOrte } = await import("./fruehere-orte");
const { onAppLog } = await import("./applog");

const LIB = "https://beispiel.sharepoint.com/sites/Projekte/Freigegebene Dokumente";
const MOUNT = "C:\\Users\\m\\Beispiel GmbH\\Projekte - Dokumente";
const ways = { open: () => undefined, choose: () => undefined };

const log: string[] = [];
onAppLog((level, text) => void log.push(`${level} ${text}`));

afterEach(() => {
  resetHinweise();
  scopes.resetScopeCache();
  resetFruehereOrte();
  log.length = 0;
});

/** Abnahme-Rechner: angemeldet, Hauptablage gewählt (Item-ID), dieses Gerät ohne Sync-Eintrag der Hauptablage */
function rechner(over: (s: State) => void = () => undefined): State {
  const s = emptyState();
  s.signedIn = true;
  s.me = "p-al";
  s.people = [{ id: "p-al", name: "Abnahme", initials: "AB", email: "abnahme@beispiel.de", title: "", graph: { id: "aad-al" } }];
  s.setup = { ...defaultSetup(s), projectsStorage: { kind: "sharepoint", site: "Projekte", library: "Dokumente", path: "Projekte", url: LIB, driveId: "d1", itemId: "i1" } };
  s.graph = { pending: 0, account: { name: "Abnahme", email: "abnahme@beispiel.de", tenantId: "t", userId: "aad-al" }, joinedTeams: [] };
  s.devices = [{ id: DEV, userId: "p-al", name: "PC-ABNAHME", platform: "windows", syncs: [], lastSeen: "" }];
  over(s);
  return s;
}

/** nächster Abgleich: personen.json hat `synced: false` eingetragen, Voraussetzungen und Dateiabgleich melden */
function abgleich(s: State) {
  meldePrereqs(s);
  scopes.reportMainFolder(s, DEV, ways);
}

const sichtbar = () => getHinweise().map((h) => ({ key: h.key, was: h.was }));

/** Hauptablage im Überblick: Lage und Zeile unter „Zu beheben“ */
function ueberblick(s: State) {
  const main = quelle.ablagen(s, getHinweise(), Date.now(), true).main!;
  const x = modell.aktionen(main, { lokal: true });
  const k = kopf({ now: Date.now(), ablagen: [{ ablage: main, aktionen: x }], dienste: [], team: null });
  return { lage: x.lage, zeile: k.zuBeheben.find((p) => p.id === "ablage:main")?.titel ?? null };
}

describe("Hauptablage hier ohne lokalen Ordner: eine Ursache, ein Hinweis (#368)", () => {
  it("AL: Hinweis ausblenden, nächster Abgleich – kein zweiter Hinweis, Überblick unverändert", () => {
    // erster Durchgang: personen.json noch nicht abgeglichen (`thisDevice` fehlt), der Dateiabgleich meldet
    const vorher = rechner();
    abgleich(vorher);
    expect(sichtbar()).toEqual([{ key: "ablage:lokal", was: "Hauptablage auf diesem PC nicht synchronisiert" }]);
    expect(getHinweise()[0]!.aktionen!.map((a) => a.label ?? a.id)).toEqual(["Synchronisieren", "Ordner selbst wählen", "ablagen"]);
    const blick = ueberblick(vorher);
    ausblenden(getHinweise()[0]!.id);
    expect(getHinweise()).toEqual([]);

    // nächster Abgleich: personen.json trägt „hier nicht synchronisiert“ ein – dieselbe Lage, kein neuer Hinweis
    const danach = rechner((s) => (s.graph!.thisDevice = { synced: false }));
    abgleich(danach);
    abgleich(danach);
    expect(sichtbar()).toEqual([]);
    // auch nicht, wenn der Dateiabgleich dieselbe Lage erneut meldet (Neuzuordnung, neues Modul nach Update)
    scopes.resetScopeCache();
    scopes.reportMainFolder(danach, DEV, ways);
    expect(sichtbar()).toEqual([]);
    expect(log.some((z) => z.includes("ablage:lokal: ausgeblendet, Lage unverändert"))).toBe(true);
    // Protokoll ohne Adressen
    expect(log.join("\n")).not.toContain("sharepoint.com");
    // der Überblick zeigt die Lage weiter, unabhängig vom Hinweis
    expect(ueberblick(danach)).toEqual(blick);
  });

  it("früher hier synchronisiert, OneDrive führt die Bibliothek nicht mehr: Zeile unter „Zu beheben“ bleibt nach dem Ausblenden", () => {
    merkeSyncOrte([{ kind: "sharepoint", label: "Projekte - Dokumente", path: MOUNT, url: LIB }], 1_700_000_000_000);
    merkeSyncOrte([{ kind: "onedrive", label: "OneDrive", path: "C:\\Users\\m\\OneDrive", url: "https://beispiel-my.sharepoint.com/personal/m" }], 1_700_000_100_000);
    const s = rechner((x) => (x.graph!.thisDevice = { synced: false }));
    abgleich(s);
    expect(sichtbar()).toEqual([{ key: "ablage:lokal", was: "Hauptablage auf diesem PC nicht synchronisiert" }]);
    expect(ueberblick(s)).toEqual({ lage: "ordnerFehlt", zeile: "Ordner fehlt auf diesem PC" });
    ausblenden(getHinweise()[0]!.id);
    abgleich(s);
    expect(sichtbar()).toEqual([]);
    expect(ueberblick(s)).toEqual({ lage: "ordnerFehlt", zeile: "Ordner fehlt auf diesem PC" });
  });

  it("Gegenfall: Lage ändert sich wirklich (OneDrive führt die Bibliothek, Ordner der Hauptablage fehlt) – neuer Hinweis", () => {
    abgleich(rechner((s) => (s.graph!.thisDevice = { synced: false })));
    ausblenden(getHinweise()[0]!.id);
    // jetzt synchronisiert, aber nur ein anderer Ordner der Bibliothek: OneDrive führt sie, die Hauptablage fehlt hier
    const anders = rechner((s) => {
      s.graph!.thisDevice = { synced: true };
      s.devices![0]!.syncs = [{ url: LIB, localPath: `${MOUNT} - Angebote`, scope: "Angebote" }];
    });
    abgleich(anders);
    expect(sichtbar()).toEqual([{ key: "ablage:lokal", was: "Hauptablage auf diesem PC nicht gefunden" }]);
    // anderer erster Ausweg: synchronisiert ist schon, also den Ordner wählen
    expect(getHinweise()[0]!.aktionen!.map((a) => a.label ?? a.id)).toEqual(["Ordner selbst wählen", "Synchronisieren", "ablagen"]);
  });

  it("Gegenfall: behoben (Ordner gewählt), später wieder ohne Ordner – neue Lage, neuer Hinweis", () => {
    abgleich(rechner((s) => (s.graph!.thisDevice = { synced: false })));
    ausblenden(getHinweise()[0]!.id);
    // selbst gewählter Ordner: es fehlt nichts, auch wenn OneDrive die Bibliothek nicht führt (kein `vor:selfNotSynced`)
    abgleich(rechner((s) => {
      s.graph!.thisDevice = { synced: false };
      s.devices![0]!.syncs = [{ url: LIB, localPath: "D:\\Projekte", scope: "Projekte", manual: true }];
    }));
    expect(sichtbar()).toEqual([]);
    abgleich(rechner((s) => (s.graph!.thisDevice = { synced: false })));
    expect(sichtbar()).toEqual([{ key: "ablage:lokal", was: "Hauptablage auf diesem PC nicht synchronisiert" }]);
  });
});
