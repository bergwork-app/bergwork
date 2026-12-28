// Inhaltssuche und Datei-Index melden sich als Arbeit an und ab (auch bei Fehler und beim Beenden)

import { afterEach, describe, expect, it, vi } from "vitest";
import { startActivityWatch } from "./activity-watch";
import { getActivities, openErrors, resetActivities } from "./activity";
import type { FileIndexApi, FulltextStatus, IndexRootStatus } from "./types";

afterEach(() => {
  vi.useRealTimers();
  resetActivities();
});

function fakeIndex() {
  const st: { ft: FulltextStatus; roots: IndexRootStatus[] } = { ft: { enabled: true, documents: 0, running: true, pending: 40 }, roots: [{ rootId: "r1", path: "C:/Projekte/A", ready: false, building: true, files: 10, folders: 1, generation: 1 }] };
  const api = { fulltextStatus: async () => st.ft, status: async () => st.roots, onChange: async () => () => undefined, onFulltext: async () => () => undefined } as unknown as FileIndexApi;
  return { st, api };
}
const running = () => getActivities().filter((a) => a.state === "running");

describe("Inhaltssuche und Index als Arbeit", () => {
  it("läuft → n von m, pausiert → wartet, fertig → abgemeldet", async () => {
    vi.useFakeTimers();
    const { st, api } = fakeIndex();
    const stop = startActivityWatch(api);
    await vi.advanceTimersByTimeAsync(1600);
    expect(running().map((a) => a.key).sort()).toEqual(["fulltext", "index:r1"]);
    st.ft = { ...st.ft, pending: 10, paused: "battery" };
    await vi.advanceTimersByTimeAsync(3100);
    expect(running().find((a) => a.key === "fulltext")).toMatchObject({ done: 30, total: 40, waiting: "pausiert im Akkubetrieb" });
    st.ft = { ...st.ft, pending: 0, running: false, paused: undefined };
    st.roots = [{ ...st.roots[0]!, building: false, ready: true }];
    await vi.advanceTimersByTimeAsync(3100);
    expect(running()).toEqual([]);
    stop();
  });

  it("Bibliothek als Unternehmensablage: eine Zeile für den Ort, nicht je Projekt darin; Dateien zählen hoch", async () => {
    vi.useFakeTimers();
    const { st, api } = fakeIndex();
    st.ft = { enabled: false, documents: 0, running: false, pending: 0 };
    const lib = "C:\\Users\\a\\Firma - Dokumente";
    const row = (rootId: string, path: string, files: number): IndexRootStatus => ({ rootId, path, ready: false, building: true, files, folders: 0, generation: 1 });
    st.roots = [row("root:company", lib, 1200), row("root:p1", `${lib}\\Extern\\Projekte\\26-014`, 1200), row("root:p2", `${lib}\\Extern\\Projekte\\26-015`, 1200), row("root:other", "D:\\Andere", 5)];
    const stop = startActivityWatch(api);
    await vi.advanceTimersByTimeAsync(1600);
    expect(running().map((a) => a.key).sort()).toEqual(["index:root:company", "index:root:other"]);
    expect(running().find((a) => a.key === "index:root:company")).toMatchObject({ scope: "Firma - Dokumente", done: 1200 });
    st.roots = st.roots.map((r) => ({ ...r, files: r.files * 2 }));
    await vi.advanceTimersByTimeAsync(3100);
    expect(running().find((a) => a.key === "index:root:company")?.done).toBe(2400);
    st.roots = st.roots.map((r) => ({ ...r, building: false, ready: true }));
    await vi.advanceTimersByTimeAsync(3100);
    expect(running()).toEqual([]);
    stop();
  });

  it("Fehler der Inhaltssuche bleibt sichtbar; Beenden lässt nichts laufen", async () => {
    vi.useFakeTimers();
    const { st, api } = fakeIndex();
    const stop = startActivityWatch(api);
    await vi.advanceTimersByTimeAsync(1600);
    stop();
    expect(running()).toEqual([]);
    const again = startActivityWatch(api);
    st.roots = [];
    await vi.advanceTimersByTimeAsync(1600);
    // ein laufender Lauf, der mit Fehler endet, bleibt offen
    st.ft = { enabled: true, documents: 0, running: false, pending: 0, error: "Index beschädigt" };
    await vi.advanceTimersByTimeAsync(3100);
    expect(openErrors(getActivities())).toMatchObject([{ key: "fulltext", error: "Index beschädigt" }]);
    again();
  });
});
