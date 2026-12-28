// Vertragstest „Ablage je Gerät“ (Rückmeldung 24.11.2026): Zwei Kollegen am selben Mandanten bringen dieselbe Bibliothek
// verschieden auf die Platte – der eine synchronisiert die ganze Bibliothek, der andere hat nur den Projekte-Ordner als
// Verknüpfung in „Eigene Dateien“ unter einem eigenen Namen. Geprüft gegen den Mock-Graph:
//  - Ordner werden geräteübergreifend nur über Microsoft 365 identifiziert; in geteilten Dateien (`.bergwork/*.json`,
//    projekt.json, einrichtung.json) steht kein lokaler Pfad und kein lokaler Ordnername.
//  - Jedes Gerät löst seine Projektordner selbst auf, auch über die Verknüpfung.
//  - Ein Gerät, das die Ablage lokal nicht findet, liest die Projektdateien direkt aus Microsoft 365 (wie ohne Sync).

import { describe, expect, it } from "vitest";
import type { Device, State } from "../domain/types";
import { resolveScopes } from "../domain/sync-scope";
import { probesOf } from "../platform/sync-scopes";
import { ensureDevice, localRoots, onlineRootIds, storageLocalPath } from "../platform/localfs";
import { harness } from "./testing";

const flush = async (h: Awaited<ReturnType<typeof harness>>) => {
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
};

/** Dieses Gerät mit den Sync-Einträgen eintragen (wie platform/filesync beim Start), Platte simuliert */
async function placeDevice(s: State, id: string, entries: { url: string; path: string }[], onDisk: (path: string) => number): Promise<Device> {
  const scopes = await resolveScopes(entries, probesOf(s), async (paths) => paths.map(onDisk));
  ensureDevice(s, { deviceId: id, hostName: id, platform: "win32" }, entries.map((e, i) => ({ ...e, scope: scopes[i] })));
  return s.devices!.find((d) => d.id === id)!;
}

describe("Ablage je Gerät", () => {
  it("gleicher Ordner, lokal verschieden benannt: jedes Gerät findet die Projektordner; geteilte Dateien ohne lokale Pfade", async () => {
    const a = await harness();
    await a.pull();
    const s = a.store.getState();
    const main = s.setup!.projectsStorage;
    expect(main.url).toBeTruthy();
    const projectRoots = s.fileRoots.filter((r) => r.kind === "project" && !r.linked && r.storage && r.graph);
    expect(projectRoots.length).toBeGreaterThan(0);
    const mainParts = main.path.split("/").filter(Boolean);
    const inMain = (r: (typeof projectRoots)[number]) => r.storage!.path.split("/").filter(Boolean).slice(mainParts.length);

    // Gerät A: ganze Bibliothek
    const wholeMount = "C:\\Users\\a\\Kerbler\\Kerbler - Dokumente";
    const wholeDisk = new Set([[wholeMount, ...mainParts].join("\\"), ...projectRoots.map((r) => [wholeMount, ...r.storage!.path.split("/").filter(Boolean)].join("\\"))].map((p) => p.toLowerCase()));
    // Gerät B: nur die Hauptablage, als Verknüpfung „KVG“ in „Eigene Dateien“
    const linkMount = "C:\\Users\\b\\OneDrive - Kerbler\\KVG";
    const linkDisk = new Set(projectRoots.map((r) => [linkMount, ...inMain(r)].join("\\").toLowerCase()));

    const sA = structuredClone(s);
    const dA = await placeDevice(sA, "pc-a", [{ url: main.url, path: wholeMount }], (p) => (wholeDisk.has(p.toLowerCase()) ? 2 : 0));
    const sB = structuredClone(s);
    const dB = await placeDevice(sB, "pc-b", [{ url: `${decodeURI(main.url)}/`, path: linkMount }], (p) => (linkDisk.has(p.toLowerCase()) ? 2 : 0));

    expect(dB.syncs[0]!.scope).toBe(mainParts.join("/"));
    for (const r of projectRoots) {
      expect(storageLocalPath(r.storage!, dA)).toBe([wholeMount, ...r.storage!.path.split("/").filter(Boolean)].join("\\"));
      expect(storageLocalPath(r.storage!, dB)).toBe([linkMount, ...inMain(r)].join("\\"));
    }
    expect(storageLocalPath(main, dB)).toBe(linkMount);
    expect([...localRoots(sB, "pc-b").values()].every((p) => p.startsWith(linkMount))).toBe(true);
    // Projektordner und Hauptablage lokal; online bleibt nur, was B gar nicht synchronisiert (z. B. das eigene OneDrive)
    const onlineB = [...onlineRootIds(sB, dB)].map((id) => sB.fileRoots.find((r) => r.id === id)!);
    expect(onlineB.filter((r) => r.kind === "project")).toEqual([]);
    for (const r of onlineB) expect(storageLocalPath(r.storage!, dB)).toBeNull();

    // Geräte-Einträge im Zustand von A und B; nach einem Abgleich steht in keiner geteilten Datei ein lokaler Pfad
    a.store.applyExternal((d) => {
      d.devices = sB.devices;
      return true;
    });
    await a.change((d) => {
      d.projects[0]!.lastActivity = new Date().toISOString();
    });
    await flush(a);
    const shared = a.mock.requests.filter((r) => r.method === "PUT" && /\.bergwork\/|projekt\.json|einrichtung\.json/.test(r.path) && !/approot/.test(r.path));
    for (const r of shared) {
      const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? "");
      expect(body).not.toMatch(/C:\\\\|OneDrive - |KVG|localPath/);
    }
  });

  it("Ablage lokal nicht zuzuordnen: Projektdateien kommen direkt aus Microsoft 365", async () => {
    const probe = await harness();
    await probe.pull();
    const s0 = probe.store.getState();
    const s = structuredClone(s0);
    // Verknüpfung mit veraltetem Namen, nichts davon auf der Platte: nicht verwenden statt raten
    const device = await placeDevice(s, "pc-c", [{ url: s.setup!.projectsStorage.url, path: "C:\\Users\\c\\OneDrive - Kerbler\\Alt" }], () => 0);
    expect(device.syncs[0]!.scope).toBeNull();
    const online = onlineRootIds(s, device);
    const someProject = s.fileRoots.find((r) => r.kind === "project" && r.graph && r.storage);
    expect(someProject && online.has(someProject.id)).toBe(true);

    const h = await harness({ mock: probe.mock, onlineRoots: () => online });
    await h.pull();
    const st = h.store.getState();
    const withFiles = [...online].filter((id) => st.files.some((f) => f.rootId === id && f.graph));
    expect(withFiles.length).toBeGreaterThan(0);
    // auch tiefer als eine Ebene (Unterordner mit Inhalt)
    const deep = st.files.some((f) => online.has(f.rootId) && f.parentId && st.files.find((p) => p.id === f.parentId)?.parentId);
    expect(deep).toBe(true);
  });
});
