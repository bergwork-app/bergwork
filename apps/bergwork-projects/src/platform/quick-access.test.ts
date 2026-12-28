// Offene Projekte im Explorer-Schnellzugriff (#192): welche Ordner berg:work an Rust schickt und wann.

import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { Platform, QuickAccessStatus } from "./types";

const calls: { enabled: boolean | undefined; paths: string[] }[] = [];
let enabled = false;
const fake: Platform = {
  kind: "tauri",
  caps: { localFiles: true, windowControls: false, reveal: true, mobile: false },
  info: { deviceId: "dev-qa", hostName: "Testrechner", userName: "t", platform: "win32", version: "0", sep: "\\", mobile: false },
  async init() {},
  async loadState() {
    return null;
  },
  async saveState() {},
  async openUrl() {},
  quickAccess: {
    async sync(on, paths): Promise<QuickAccessStatus> {
      calls.push({ enabled: on, paths });
      if (on !== undefined) enabled = on;
      return { available: true, enabled, pinned: enabled ? paths.length : 0, failed: 0 };
    },
  },
};

vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));

const store = await import("../store/store");
const qa = await import("./quick-access");
const { personalGroup } = await import("../domain/selectors");
const { chooseLocalPath } = await import("../domain/workspace");
const { projectRootId } = await import("../domain/files");
const { ensureDevice } = await import("./localfs");
const { sidebarOrder } = await import("../shell/projectGroups");
/** Ordner wie beim Abgleich: Reihenfolge der Leiste unter „Meine“ */
const folders = (device: string) => {
  const s = store.getState();
  return qa.openProjectFolders(s, device, sidebarOrder(s, "personal"));
};

describe("Schnellzugriff (#192)", () => {
  store.startDemo();
  const s0 = store.getState();
  const isOpen = (id: string) => ["active", "planned", "waiting"].includes(personalGroup(s0, id));
  const open = s0.projects.filter((p) => !p.archived && !p.manualDone?.on && isOpen(p.id) && s0.fileRoots.some((r) => r.id === projectRootId(p.id)));
  const closed = s0.projects.find((p) => !open.includes(p) && s0.fileRoots.some((r) => r.id === projectRootId(p.id)));
  const [a, b] = open;

  it("nur offene Projekte (wie „Meine“) mit Ordner auf diesem Gerät", () => {
    expect(a && b && closed).toBeTruthy();
    store.mutate("Ordner", (d) => {
      ensureDevice(d, fake.info, []);
      chooseLocalPath(d, projectRootId(a!.id), "dev-qa", "C:\\P\\A");
      chooseLocalPath(d, projectRootId(b!.id), "dev-qa", "C:\\P\\B");
      chooseLocalPath(d, projectRootId(closed!.id), "dev-qa", "C:\\P\\Zu");
    });
    expect(folders("dev-qa")).toEqual(["C:\\P\\A", "C:\\P\\B"]);
    // anderes Gerät: keine Ordner
    expect(folders("anderes")).toEqual([]);
    // von Hand erledigt bzw. archiviert: fällt heraus
    store.mutate("erledigt", (d) => void (d.projects.find((p) => p.id === a!.id)!.manualDone = { on: true, at: new Date().toISOString(), by: d.me } as never));
    expect(folders("dev-qa")).toEqual(["C:\\P\\B"]);
    store.mutate("archiviert", (d) => void (d.projects.find((p) => p.id === b!.id)!.archived = true));
    expect(folders("dev-qa")).toEqual([]);
  });

  it("Schalter setzt die Einstellung dieses Geräts; ausgeschaltet ohne eigene Anheftungen kein weiterer Abgleich", async () => {
    store.mutate("wieder offen", (d) => {
      const pa = d.projects.find((p) => p.id === a!.id)!;
      delete pa.manualDone;
      d.projects.find((p) => p.id === b!.id)!.archived = false;
    });
    calls.length = 0;
    const on = await qa.setQuickAccess(true);
    expect(on).toMatchObject({ enabled: true, pinned: 2 });
    expect(calls).toEqual([{ enabled: true, paths: ["C:\\P\\A", "C:\\P\\B"] }]);
    // unverändert: kein erneuter Aufruf
    await qa.refreshQuickAccess();
    expect(calls).toHaveLength(1);
    await qa.setQuickAccess(false);
    expect(qa.quickAccessStatus()).toMatchObject({ enabled: false, pinned: 0 });
    store.mutate("archiviert", (d) => void (d.projects.find((p) => p.id === b!.id)!.archived = true));
    await qa.refreshQuickAccess();
    expect(calls).toHaveLength(2);
  });
});

describe("Schnellzugriff: Reihenfolge wie die Projektleiste (#192 Nachtrag)", async () => {
  const { setPinned } = await import("../domain/pins");
  const { compareProjects } = await import("../domain/selectors");
  const rank: Record<string, number> = { active: 1, planned: 2, waiting: 3 };

  /** offene Projekte mit Ordner auf dem Testgerät, jedes mit eigenem Pfad (Pfad = C:\P\<id>) */
  function withFolders() {
    const s = store.getState();
    const open = s.projects.filter((p) => !p.archived && !p.manualDone?.on && rank[personalGroup(s, p.id)] && s.fileRoots.some((r) => r.id === projectRootId(p.id)));
    store.mutate("Ordner", (d) => {
      ensureDevice(d, fake.info, []);
      for (const p of open) chooseLocalPath(d, projectRootId(p.id), "dev-qa", `C:\\P\\${p.id}`);
    });
    return open;
  }
  const ids = () => folders("dev-qa").map((x) => x.slice(5));

  it("angeheftete oben in ihrer Reihenfolge, dann aktiv, geplant, wartet – nicht nach Pfad", () => {
    store.startDemo();
    const open = withFolders();
    expect(open.length).toBeGreaterThanOrEqual(3);
    const s = store.getState();
    // ohne Angeheftete: Gruppen der Leiste, darin wie die Leiste (aktiv nach Titel, geplant nach Termin)
    const got = ids();
    expect(got).toHaveLength(open.length);
    const groups = got.map((id) => rank[personalGroup(s, id)]!);
    expect([...groups].sort()).toEqual(groups);
    const active = got.filter((id) => personalGroup(s, id) === "active");
    const byTitle = [...active].sort((x, y) => compareProjects(s)(s.projects.find((p) => p.id === x)!, s.projects.find((p) => p.id === y)!));
    expect(active).toEqual(byTitle);
    expect(got).toEqual(sidebarOrder(s, "personal").filter((id) => got.includes(id)));
    // in der Leiste angeheftet (letzter zuerst, dann zweiter): stehen vorn in dieser Reihenfolge
    const last = got[got.length - 1]!;
    const first = got[1]!;
    store.mutate("anheften", (d) => {
      setPinned(d, last, true);
      setPinned(d, first, true);
    });
    const pinned = ids();
    expect(pinned.slice(0, 2)).toEqual([last, first]);
    expect(pinned.slice(2)).toEqual(got.filter((id) => id !== last && id !== first));
    // Pfade nicht alphabetisch, sondern in Leistenreihenfolge
    expect(folders("dev-qa")).not.toEqual([...folders("dev-qa")].sort());
  });

  it("Ordnerbaum der Leiste: aktive in Baumreihenfolge (Zwischenebenen zuerst)", () => {
    store.startDemo();
    withFolders();
    const s0 = store.getState();
    const active = ids().filter((id) => personalGroup(s0, id) === "active");
    expect(active.length).toBeGreaterThanOrEqual(2);
    // letzter aktiver in eine Zwischenebene: rückt im Baum vor die übrigen
    const moved = active[active.length - 1]!;
    store.mutate("Zwischenebene", (d) => {
      const base = d.projects.find((p) => p.id === moved)!;
      d.projectGroups = [...(d.projectGroups ?? []), { id: "grp-qa", name: "2026", parentId: null, order: 0, ...(base.baseId ? { baseId: base.baseId } : {}) } as never];
      base.groupId = "grp-qa";
    });
    const after = ids().filter((id) => personalGroup(store.getState(), id) === "active");
    expect(after[0]).toBe(moved);
    expect(after.slice(1)).toEqual(active.slice(0, -1));
  });

  it("nur umgestellt: erst nach ORDER_QUIET_MS Ruhe geschickt; neue Ordner sofort", async () => {
    store.startDemo();
    qa.resetQuickAccess();
    const open = withFolders();
    calls.length = 0;
    await qa.setQuickAccess(true);
    expect(calls).toHaveLength(1);
    const t0 = 1_000_000;
    const ids0 = calls[0]!.paths;
    // Reihenfolge ändert sich (in der Leiste angeheftet): nicht sofort
    const last = open.find((p) => `C:\\P\\${p.id}` === ids0[ids0.length - 1])!;
    store.mutate("anheften", (d) => setPinned(d, last.id, true));
    await qa.syncAtForTest(t0);
    await qa.syncAtForTest(t0 + qa.ORDER_QUIET_MS / 2);
    expect(calls).toHaveLength(1);
    // hin und her: Ruhe beginnt neu
    store.mutate("lösen", (d) => setPinned(d, last.id, false));
    await qa.syncAtForTest(t0 + qa.ORDER_QUIET_MS - 1000);
    expect(calls).toHaveLength(1);
    store.mutate("anheften", (d) => setPinned(d, last.id, true));
    await qa.syncAtForTest(t0 + qa.ORDER_QUIET_MS);
    await qa.syncAtForTest(t0 + qa.ORDER_QUIET_MS + 1000);
    expect(calls).toHaveLength(1);
    await qa.syncAtForTest(t0 + 2 * qa.ORDER_QUIET_MS);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.paths[0]).toBe(`C:\\P\\${last.id}`);
    // danach unverändert: nichts
    await qa.syncAtForTest(t0 + 3 * qa.ORDER_QUIET_MS);
    expect(calls).toHaveLength(2);
    // Ordner fällt weg (archiviert): sofort
    store.mutate("archiviert", (d) => void (d.projects.find((p) => p.id === last.id)!.archived = true));
    await qa.syncAtForTest(t0 + 3 * qa.ORDER_QUIET_MS + 1);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.paths).not.toContain(`C:\\P\\${last.id}`);
  });
});
