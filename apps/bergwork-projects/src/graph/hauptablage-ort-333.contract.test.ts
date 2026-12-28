// Hauptablage bzw. ein Ordner darüber in Microsoft 365 umbenannt oder verschoben (#333, Fehlerkatalog #328 Lücke 4).
// Rückmeldung 17.12.2026, 12:12: 202 Ablage-Ordner fehlten auf einmal, das Delta meldete gleichzeitig „Projektordner
// unverändert“. Der Ordner behält seine ID, das Delta kennt die Hauptablage nur ohne Signatur und Ordner darüber gar
// nicht. Den Pfad der Hauptablage zog bisher nur der Fundort der Einrichtung nach (graph/setup-home.ts) – die Bereiche der
// Sync-Einträge (Unterordner-Sync, Verknüpfung, „Ordner selbst wählen“) blieben auf dem alten Pfad: Hauptablage und alle
// Projektordner hatten auf dem Gerät keinen lokalen Ordner mehr. Jetzt liest jeder Abgleich Name und Elternpfad der
// Hauptablage mit (`mainAt`) und hängt alle Orte darunter um. Mock-Mandant, Namen und Pfade erfunden.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { recentLog } from "../platform/applog";
import { b64, drivePath, putFile, unb64, type MockDrive, type MockDriveItem } from "./mock/store";
import { rootLocalPath } from "../platform/localfs";
import type { Device, FileRoot } from "../domain/types";

type H = Awaited<ReturnType<typeof harness>>;

const SUB = "C:\\Users\\m\\Firma\\Firma - Projekte";
const WHOLE = "C:\\Users\\m\\Firma\\Firma - Dokumente";
const CHOSEN = "D:\\Projekte";

/** Büro: Hauptablage `Extern/Projekte` mit fester ID und 30 Projektordnern; drei Geräte mit je einer Art Sync-Eintrag */
async function office(): Promise<{ h: H; drive: MockDrive; extern: MockDriveItem; projects: MockDriveItem }> {
  const h = await harness();
  const loc = h.mock.seed.state.setup!.projectsStorage;
  const drive = [...h.mock.tenant.drives.values()].find((d) => d.webUrl === loc.url)!;
  const extern = drivePath(drive, drive.rootId, "Extern", true)!;
  const projects = drivePath(drive, drive.rootId, "Extern/Projekte", true)!;
  for (let i = 1; i <= 30; i += 1) drivePath(drive, projects.id, `26-${String(i).padStart(3, "0")} Projekt ${i}`, true);
  const setupItem = drivePath(drive, drive.rootId, ".bergwork/einrichtung.json")!;
  const doc = JSON.parse(unb64(setupItem.content!)) as { setup: Record<string, unknown> };
  doc.setup.projectsStorage = { ...loc, path: "Extern/Projekte", driveId: drive.id, itemId: projects.id };
  putFile(drive, drive.items.get(setupItem.parentId!)!.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json");
  for (let i = 0; i < 4; i += 1) {
    await h.pull();
    for (let j = 0; j < 8 && h.sync.queue.size; j += 1) await h.sync.flush();
  }
  const url = loc.url;
  const device = (id: string, sync: Device["syncs"][number]): Device => ({ id, userId: h.store.getState().me, name: id, platform: "windows", syncs: [sync], lastSeen: "" });
  h.store.applyExternal((d) => {
    d.devices = [
      ...(d.devices ?? []),
      // Unterordner-Sync bzw. Verknüpfung: der lokale Ordner bildet `Extern/Projekte` ab (platform/sync-scopes.ts)
      device("pc-sub", { url, localPath: SUB, scope: "Extern/Projekte" }),
      device("pc-ganz", { url, localPath: WHOLE }),
      device("pc-gewaehlt", { url, localPath: CHOSEN, scope: "Extern/Projekte", manual: true }),
    ];
  });
  return { h, drive, extern, projects };
}

const projectRoots = (h: H): FileRoot[] => h.store.getState().fileRoots.filter((r) => r.kind === "project" && /^26-0\d\d Projekt/.test(r.storage?.path.split("/").pop() ?? ""));
const projectPaths = (h: H) => projectRoots(h).map((r) => r.storage!.path);
const devicesOf = (h: H) => new Map((h.store.getState().devices ?? []).map((d) => [d.id, d] as const));
/** Lokaler Ordner von Projekt 7 je Gerät (null = auf dem Gerät nicht lokal, Dateien-Reiter zeigt online, Ordner „fehlt“) */
const local7 = (h: H) => {
  const root = projectRoots(h).find((r) => r.storage!.path.endsWith("/26-007 Projekt 7"))!;
  const devices = devicesOf(h);
  return { sub: rootLocalPath(root, devices.get("pc-sub")), whole: rootLocalPath(root, devices.get("pc-ganz")), chosen: rootLocalPath(root, devices.get("pc-gewaehlt")) };
};

describe("Hauptablage in Microsoft 365 umbenannt bzw. verschoben (#333)", () => {
  it("Ordner über der Hauptablage umbenannt, Delta „unverändert“: Pfade neu zugeordnet, lokale Ordner bleiben gültig, Projekte bleiben", async () => {
    const { h, extern } = await office();
    const s0 = h.store.getState();
    expect(s0.setup!.projectsStorage.path).toBe("Extern/Projekte");
    expect(projectPaths(h)).toHaveLength(30);
    expect(local7(h)).toEqual({ sub: `${SUB}\\26-007 Projekt 7`, whole: `${WHOLE}\\Extern\\Projekte\\26-007 Projekt 7`, chosen: `${CHOSEN}\\26-007 Projekt 7` });
    const projects = s0.projects.filter((p) => !p.archived).length;

    extern.name = "Archiv";
    const n = recentLog().length;
    await h.pull();
    const lines = recentLog().slice(n);
    // das Delta sagt weiterhin: an den Projektordnern hat sich nichts geändert
    expect(lines.some((l) => /Projektordner: Delta \d+ Änderungen, 0 Projektordner nachgelesen/.test(l)), lines.join("\n")).toBe(true);
    const s = h.store.getState();
    expect(s.setup!.projectsStorage.path).toBe("Archiv/Projekte");
    expect(projectPaths(h)).toHaveLength(30);
    expect(projectPaths(h).every((p) => p.startsWith("Archiv/Projekte/"))).toBe(true);
    expect(s.projects.filter((p) => !p.archived).length).toBe(projects);
    // OneDrive benennt bei ganzer Bibliothek lokal um, ein synchronisierter Unterordner bzw. ein gewählter Ordner bleibt
    // stehen. Vorher: Bereich blieb `Extern/Projekte` – auf diesen Geräten hatte kein Projektordner mehr einen lokalen Ordner
    expect(local7(h)).toEqual({ sub: `${SUB}\\26-007 Projekt 7`, whole: `${WHOLE}\\Archiv\\Projekte\\26-007 Projekt 7`, chosen: `${CHOSEN}\\26-007 Projekt 7` });
    expect(devicesOf(h).get("pc-gewaehlt")!.syncs[0]).toMatchObject({ scope: "Archiv/Projekte", manual: true });
    expect(lines.filter((l) => /^.*info \[ablage\] Hauptablage umbenannt bzw\. verschoben – Pfade neu zugeordnet \(\d+ Ablagen\)$/.test(l))).toHaveLength(1);
    // ohne Pfade und Namen im Protokoll
    expect(lines.some((l) => l.includes("Archiv") || l.includes("Projekt 7"))).toBe(false);

    // nächster Abgleich: nichts mehr zu tun, keine zweite Zeile
    const m = recentLog().length;
    await h.pull();
    expect(recentLog().slice(m).some((l) => l.includes("Hauptablage umbenannt"))).toBe(false);
    expect(local7(h).sub).toBe(`${SUB}\\26-007 Projekt 7`);
  });

  it("Hauptablage selbst umbenannt: ebenso", async () => {
    const { h, projects } = await office();
    projects.name = "Projekte 2027";
    await h.pull();
    expect(h.store.getState().setup!.projectsStorage.path).toBe("Extern/Projekte 2027");
    expect(projectPaths(h).every((p) => p.startsWith("Extern/Projekte 2027/"))).toBe(true);
    expect(local7(h)).toEqual({ sub: `${SUB}\\26-007 Projekt 7`, whole: `${WHOLE}\\Extern\\Projekte 2027\\26-007 Projekt 7`, chosen: `${CHOSEN}\\26-007 Projekt 7` });
  });

  it("Hauptablage verschoben (anderer Elternordner): ebenso", async () => {
    const { h, drive, projects } = await office();
    projects.parentId = drivePath(drive, drive.rootId, "Laufend", true)!.id;
    await h.pull();
    expect(h.store.getState().setup!.projectsStorage.path).toBe("Laufend/Projekte");
    expect(projectPaths(h)).toHaveLength(30);
    expect(projectPaths(h).every((p) => p.startsWith("Laufend/Projekte/"))).toBe(true);
    expect(local7(h).sub).toBe(`${SUB}\\26-007 Projekt 7`);
  });
});
