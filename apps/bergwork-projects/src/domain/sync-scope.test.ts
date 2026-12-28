// Rückmeldung 24.11.2026 (0.1.19, Befund gilt bis 0.1.20): bei einem Kollegen heißt derselbe SharePoint-Ordner lokal anders
// (Abkürzung statt „<Firma> - Dokumente“); die Ablage zeigte ihre oberste Ebene, Projektordner darunter waren leer.
// Ursache: jeder Sync-Eintrag galt als ganze Bibliothek. Hier alle Varianten, wie der OneDrive-Client einen Ordner der
// Bibliothek auf die Platte bringt – anonymisiert (Firma „Kerbler“), Platte simuliert.

import { describe, expect, it } from "vitest";
import { localPathIn, namedAfter, resolveScopes, type ScopeProbe } from "./sync-scope";
import { ensureDevice, onlineRootIds, rootLocalPath, storageLocalPath } from "../platform/localfs";
import { storageFromLocalPath } from "./storage-pick";
import { syncState } from "./workspace";
import { localPathOn } from "./einrichtung";
import { suggestCompanyFolder } from "./company-storage";
import type { Device, FileRoot, State, StorageLocation } from "./types";

const LIB = "https://kerbler.sharepoint.com/sites/KerblerVermessung/Freigegebene Dokumente";
const LIB_ENC = "https://kerbler.sharepoint.com/sites/KerblerVermessung/Freigegebene%20Dokumente";
const MAIN: StorageLocation = { kind: "sharepoint", site: "Kerbler Vermessung", library: "Dokumente", path: "Extern/Projekte", url: LIB_ENC, driveId: "d1", itemId: "i-main" };
const PROJECTS = ["26-001 Neubau Uferweg", "26-002 Teilung Bergstraße", "26-003 Lageplan Schule", "26-004 Absteckung Halle"];
const projectStorage = (name: string): StorageLocation => ({ ...MAIN, path: `Extern/Projekte/${name}`, itemId: undefined });

/** Simulierte Platte: Ordner (Windows-Pfade, Groß-/Kleinschreibung egal) mit Inhalt bzw. leer */
function disk(filled: string[], empty: string[] = []) {
  const k = (p: string) => p.replace(/[\\/]+$/, "").normalize("NFC").toLowerCase();
  const full = new Set(filled.map(k));
  const none = new Set(empty.map(k));
  return async (paths: string[]) => paths.map((p) => (full.has(k(p)) ? 2 : none.has(k(p)) ? 1 : 0));
}

const probes: ScopeProbe[] = [{ url: MAIN.url, path: MAIN.path, library: MAIN.library }, ...PROJECTS.map((n) => ({ url: LIB_ENC, path: `Extern/Projekte/${n}`, library: "Dokumente" }))];
const device = (syncs: Device["syncs"]): Device => ({ id: "pc", userId: "u", name: "PC", platform: "windows", lastSeen: "", syncs });

describe("Sync-Eintrag → Ordner der Bibliothek (alle Varianten)", () => {
  it("ganze Bibliothek synchronisiert (bisheriger Normalfall): Bereich leer, Pfade wie bisher", async () => {
    const mount = "C:\\Users\\a\\Kerbler Vermessung GmbH\\Kerbler Vermessung - Dokumente";
    const files = disk([`${mount}\\Extern\\Projekte`, ...PROJECTS.map((n) => `${mount}\\Extern\\Projekte\\${n}`)]);
    const [scope] = await resolveScopes([{ url: `${LIB}/`, path: mount }], probes, files);
    expect(scope).toBe("");
    const d = device([{ url: LIB, localPath: mount, scope }]);
    expect(storageLocalPath(projectStorage(PROJECTS[0]!), d)).toBe(`${mount}\\Extern\\Projekte\\${PROJECTS[0]}`);
  });

  it("nur ein Unterordner synchronisiert („Kerbler Vermessung - Projekte“): Projektordner liegen direkt darin", async () => {
    const mount = "C:\\Users\\b\\Kerbler Vermessung GmbH\\Kerbler Vermessung - Projekte";
    const files = disk(PROJECTS.map((n) => `${mount}\\${n}`));
    const [scope] = await resolveScopes([{ url: LIB, path: mount }], probes, files);
    expect(scope).toBe("Extern/Projekte");
    const d = device([{ url: LIB, localPath: mount, scope }]);
    expect(storageLocalPath(MAIN, d)).toBe(mount);
    expect(storageLocalPath(projectStorage(PROJECTS[1]!), d)).toBe(`${mount}\\${PROJECTS[1]}`);
    // Ordner außerhalb des synchronisierten Unterordners: nicht lokal (online)
    expect(storageLocalPath({ ...MAIN, path: "Intern/Personal" }, d)).toBeNull();
  });

  it("Verknüpfung in „Eigene Dateien“, umbenannt in „KVG“ (kein eigener Bibliotheks-Name): über die Projektordner erkannt", async () => {
    const mount = "C:\\Users\\b\\OneDrive - Kerbler Vermessung GmbH\\KVG";
    const files = disk(PROJECTS.map((n) => `${mount}\\${n}`));
    const [scope] = await resolveScopes([{ url: LIB, path: mount }], probes, files);
    expect(scope).toBe("Extern/Projekte");
  });

  it("dieselbe Verknüpfung mit leeren Projektordnern, die 0.1.19 unter MountPoint\\Extern\\Projekte angelegt hat: die echten gewinnen", async () => {
    const mount = "C:\\Users\\b\\OneDrive - Kerbler Vermessung GmbH\\KVG";
    const ghosts = PROJECTS.map((n) => `${mount}\\Extern\\Projekte\\${n}`);
    const files = disk([...PROJECTS.map((n) => `${mount}\\${n}`), `${mount}\\Extern\\Projekte`], ghosts);
    const [scope] = await resolveScopes([{ url: LIB, path: mount }], probes, files);
    expect(scope).toBe("Extern/Projekte");
  });

  it("Verknüpfung der ganzen Bibliothek, umbenannt: Bereich leer (Hauptablage liegt darin)", async () => {
    const mount = "C:\\Users\\b\\OneDrive - Kerbler Vermessung GmbH\\KVG";
    const files = disk([`${mount}\\Extern\\Projekte`, ...PROJECTS.map((n) => `${mount}\\Extern\\Projekte\\${n}`)]);
    expect(await resolveScopes([{ url: LIB, path: mount }], probes, files)).toEqual([""]);
  });

  it("Unterordner-Sync, noch keiner der Projektordner auf der Platte: der Ordnername entscheidet („<Site> - Projekte“)", async () => {
    const [scope] = await resolveScopes([{ url: LIB, path: "C:\\Users\\a\\Kerbler\\Kerbler Vermessung - Projekte" }], probes, disk([]));
    expect(scope).toBe("Extern/Projekte");
    const [lib] = await resolveScopes([{ url: LIB, path: "C:\\Users\\a\\Kerbler\\Kerbler Vermessung - Dokumente" }], probes, disk([]));
    expect(lib).toBe("");
  });

  it("weder Ordner noch Name passen (MountPoint veraltet, Ordner umbenannt): nicht verwenden statt raten", async () => {
    const [scope] = await resolveScopes([{ url: LIB, path: "C:\\Users\\a\\OneDrive - Kerbler\\KVG" }], probes, disk([]));
    expect(scope).toBeNull();
    const d = device([{ url: LIB, localPath: "C:\\Users\\a\\OneDrive - Kerbler\\KVG", scope }]);
    expect(storageLocalPath(MAIN, d)).toBeNull();
    expect(syncState(d, MAIN)).toBe("missing");
  });

  it("ganze Bibliothek und zusätzlich eine Verknüpfung derselben Bibliothek: beide bleiben, keiner überschreibt den anderen", async () => {
    const whole = "C:\\Users\\a\\Kerbler\\Kerbler Vermessung - Dokumente";
    const link = "C:\\Users\\a\\OneDrive - Kerbler\\KVG";
    const files = disk([`${whole}\\Extern\\Projekte`, ...PROJECTS.map((n) => `${whole}\\Extern\\Projekte\\${n}`), ...PROJECTS.map((n) => `${link}\\${n}`)]);
    const raw = [
      { url: LIB, path: whole },
      { url: `${LIB}/`, path: link },
    ];
    const scopes = await resolveScopes(raw, probes, files);
    expect(scopes).toEqual(["", "Extern/Projekte"]);
    const s = { me: "u", devices: [], fileRoots: [], projects: [] } as unknown as State;
    ensureDevice(s, { deviceId: "pc", hostName: "PC", platform: "win32" }, raw.map((r, i) => ({ ...r, scope: scopes[i] })));
    expect(s.devices![0]!.syncs).toHaveLength(2);
    // der engste Eintrag gewinnt – beide zeigen auf denselben Ordner in Microsoft 365
    expect(storageLocalPath(projectStorage(PROJECTS[2]!), s.devices![0]!)).toBe(`${link}\\${PROJECTS[2]}`);
  });

  it("zwei Konten: Einträge einer anderen Bibliothek bleiben unberührt (kein Beleg, Verhalten wie bisher)", async () => {
    const other = { url: "https://andere.sharepoint.com/sites/Privat/Shared Documents", path: "C:\\Users\\a\\Andere\\Privat - Dokumente" };
    expect(await resolveScopes([other], probes, disk([]))).toEqual([undefined]);
  });

  it("Umlaute in zwei Unicode-Formen (ü als ein bzw. zwei Zeichen) und %-Kodierung sind gleich", async () => {
    const nfd = "Vermessungsbu\u0308ro";
    const nfc = "Vermessungsbüro";
    const p: ScopeProbe[] = [{ url: `${LIB_ENC}`, path: `${nfc}/Projekte`, library: "Dokumente" }, { url: LIB_ENC, path: `${nfc}/Projekte/26-001`, library: "Dokumente" }];
    const mount = `C:\\Users\\a\\Kerbler\\${nfd}`;
    const [scope] = await resolveScopes([{ url: LIB, path: mount }], p, disk([`${mount}\\Projekte\\26-001`]));
    expect(scope?.normalize("NFC")).toBe(nfc);
    const d = device([{ url: LIB, localPath: mount, scope }]);
    expect(storageLocalPath({ ...MAIN, path: `${nfd}/Projekte/26-001` }, d)).toBe(`${mount}\\Projekte\\26-001`);
  });

  it("Namensformen des OneDrive-Clients", () => {
    expect(namedAfter("Kerbler Vermessung - Projekte", "Projekte")).toBe(true);
    expect(namedAfter("Projekte - Kerbler Vermessung", "Projekte")).toBe(true);
    expect(namedAfter("Projekte", "projekte")).toBe(true);
    expect(namedAfter("KVG", "Projekte")).toBe(false);
  });
});

describe("Zuordnung je Gerät, nach dem Update ohne Zutun korrigiert", () => {
  const info = { deviceId: "pc", hostName: "PC", platform: "win32" };
  const mount = "C:\\Users\\b\\OneDrive - Kerbler\\KVG";

  it("falsche alte Einträge (bis 0.1.20) werden ersetzt, nicht übernommen", () => {
    const s = { me: "u", devices: [device([{ url: LIB_ENC, localPath: `${mount}\\Extern\\Projekte` }, { url: LIB, localPath: mount }])], fileRoots: [], projects: [] } as unknown as State;
    expect(ensureDevice(s, info, [{ url: LIB, path: mount, scope: "Extern/Projekte" }])).toBe(true);
    expect(s.devices![0]!.syncs).toEqual([{ url: LIB, localPath: mount, scope: "Extern/Projekte" }]);
    expect(storageLocalPath(projectStorage(PROJECTS[0]!), s.devices![0]!)).toBe(`${mount}\\${PROJECTS[0]}`);
  });

  it("selbst gewählter Ordner bleibt beim Neu-Erkennen und gewinnt bei gleicher Tiefe", () => {
    const chosen = "D:\\Eigene Wahl\\Projekte";
    const s = { me: "u", devices: [device([{ url: LIB_ENC, localPath: chosen, scope: "Extern/Projekte", manual: true }])], fileRoots: [], projects: [] } as unknown as State;
    ensureDevice(s, info, [{ url: LIB, path: mount, scope: "Extern/Projekte" }]);
    expect(s.devices![0]!.syncs).toHaveLength(2);
    expect(storageLocalPath(projectStorage(PROJECTS[0]!), s.devices![0]!)).toBe(`${chosen}\\${PROJECTS[0]}`);
  });

  it("nicht zuzuordnen: die Ablagen laufen online (wie ohne Sync), lokale Ablagen nicht", () => {
    const roots: FileRoot[] = [
      { id: "root:p1", kind: "project", projectId: "p1", label: "P1", storage: projectStorage(PROJECTS[0]!) },
      { id: "root:net", kind: "project", projectId: "p2", label: "NAS", storage: { kind: "network", site: "nas", library: "p", path: "", url: "\\\\nas\\p" } },
      { id: "root:dl", kind: "personal", ownerId: "u", label: "Downloads", localPaths: { pc: "C:\\Users\\a\\Downloads" } },
    ];
    const s = { me: "u", fileRoots: roots, projects: [] } as unknown as State;
    const d = device([{ url: LIB, localPath: mount, scope: null }]);
    expect([...onlineRootIds(s, d)]).toEqual(["root:p1"]);
    expect(rootLocalPath(roots[0]!, d)).toBeNull();
    expect([...onlineRootIds(s, device([{ url: LIB, localPath: mount, scope: "Extern/Projekte" }]))]).toEqual([]);
  });

  it("gewählter Explorer-Ordner in einer Verknüpfung → Ort mit dem vollen Pfad in der Bibliothek", () => {
    const loc = storageFromLocalPath(`${mount}\\${PROJECTS[0]}`, [{ kind: "sharepoint", label: "KVG", path: mount, url: LIB, scope: "Extern/Projekte" }]);
    expect(loc).toMatchObject({ kind: "sharepoint", path: `Extern/Projekte/${PROJECTS[0]}`, url: LIB });
  });

  it("Einrichtung „Dieser PC“ findet die Hauptablage über die Verknüpfung; Firmenordner-Vorschlag nur aus ganzen Bibliotheken", () => {
    expect(localPathOn(MAIN, [{ kind: "sharepoint", label: "KVG", path: mount, url: LIB, scope: "Extern/Projekte" }], true)).toBe(mount);
    expect(localPathOn(MAIN, [{ kind: "sharepoint", label: "KVG", path: mount, url: LIB, scope: null }], true)).toBeNull();
    const s = { setup: { projectsStorage: MAIN } } as unknown as State;
    expect(suggestCompanyFolder(s, device([{ url: LIB, localPath: mount, scope: "Extern/Projekte" }]))).toBeNull();
    expect(suggestCompanyFolder(s, device([{ url: LIB, localPath: "C:\\K - Dokumente" }]))).toBe("C:\\K - Dokumente");
  });

  it("localPathIn: der Pfad ab dem Bereich, Schreibweise der Ablage bleibt", () => {
    expect(localPathIn([{ url: LIB, localPath: "C:\\X\\", scope: "extern/projekte" }], { url: LIB_ENC, path: "Extern/Projekte/A b/C" }, "\\")).toBe("C:\\X\\A b\\C");
    expect(localPathIn([{ url: `${LIB}/Extern`, localPath: "/home/a/Extern" }], { url: LIB, path: "Extern/Projekte" }, "/")).toBe("/home/a/Extern/Projekte");
  });
});
