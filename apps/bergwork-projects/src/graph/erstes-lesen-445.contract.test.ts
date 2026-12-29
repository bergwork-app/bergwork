import { expect, it, vi } from "vitest";
import { memoryKv, mockAuth } from "./auth";
import { createMockGraph } from "./mock/server";
import { startGraphSync } from "./sync";
import { testStore } from "./testing";
import { onAppLog } from "../platform/applog";
import { leseAblage } from "../store/lesestand";
import { getLaden } from "../store/laden";

async function ersterStart(delay: number, wechseln = false) {
  const mock = createMockGraph();
  const store = testStore();
  const fetchMock: typeof fetch = async (input, init) => {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return mock.fetch(input, init);
  };
  vi.stubGlobal("fetch", fetchMock);
  const auth = mockAuth("https://graph.microsoft.com");
  const gelesen: string[] = [];
  let ziel: string | undefined;
  const stopLog = onAppLog((_level, line) => {
    const m = /\[abgleich\] files:(\S+): \d+ Einträge/.exec(line);
    if (m) gelesen.push(m[1]!);
  });
  const sync = startGraphSync(store, {
    auth, kv: memoryKv(), fetch: fetchMock, manual: true,
    openProject: () => {
      if (!wechseln || !gelesen.length) return null;
      const offen = store.getState().fileRoots.filter((r) => r.kind === "project" && r.storage && leseAblage(r.id) === "pending");
      // Während die erste Ablage ankommt, zuletzt eingereihtes Projekt öffnen.
      if (!ziel && offen.length > 1) ziel = offen.at(-1)!.id;
      return offen.find((r) => r.id === ziel)?.projectId ?? null;
    },
    onlineRoots: (s) => new Set(s.fileRoots.filter((r) => r.storage).map((r) => r.id)),
  });
  const start = performance.now();
  let firstProjects: number | undefined;
  let firstFiles: number | undefined;
  const before: unknown[] = [];
  const off = store.onStateChange((_prev, s) => {
    const ms = Math.round(performance.now() - start);
    if (!s.projects.length && s.graph?.account) before.push(getLaden());
    if (s.projects.length) firstProjects ??= ms;
    if (s.files.some((f) => f.kind === "file" && f.graph && s.fileRoots.some((r) => r.id === f.rootId && r.kind === "project"))) firstFiles ??= ms;
  });
  try {
    await sync.login();
    await sync.syncNow();
    await sync.nachleseFertig?.();
    if (wechseln) {
      expect(ziel).toBeDefined();
      expect(gelesen[1]).toBe(ziel);
      expect(leseAblage(ziel!)).toBe("gelesen");
    }
    expect(firstProjects).toBeDefined();
    expect(firstFiles).toBeDefined();
    if (!wechseln && import.meta.env.VITE_MESSUNG_445) console.info({ delay, firstProjects, firstFiles, projects: store.getState().projects.length });
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((v) => v === "start")).toBe(true);
    expect(getLaden()).toBeNull();
    if (wechseln) {
      // Erneute Anmeldung desselben Kontos (z. B. MFA): kein erster Durchgang mehr.
      await sync.login();
      await sync.syncNow();
      expect(getLaden()).toBeNull();
    }
  } finally {
    stopLog();
    off();
    sync.stop();
    vi.unstubAllGlobals();
  }
}

it("vom Binden des Kontos bis zum ersten Stand bleibt die Ladeanzeige aktiv", () => ersterStart(0));
it("das während der Nachlese geöffnete Projekt ist als nächstes dran", () => ersterStart(0, true));
it.runIf(!!import.meta.env.VITE_MESSUNG_445)("Ersteinrichtung mit 100 ms je Mock-Anfrage", () => ersterStart(100), 120_000);
