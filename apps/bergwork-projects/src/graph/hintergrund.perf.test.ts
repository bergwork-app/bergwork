// Messlauf (nur ausdrücklich: PERF_HINTERGRUND=1 npx vitest run src/graph/hintergrund.perf.test.ts, mit heavy --exclusive):
// Abgleich mit 2000 Projektordnern in der Hauptablage (Mock-Graph) und Einlesen von 2000 Ordnern eines Netzlaufwerks.
// Nutzt nur öffentliche Schnittstellen (harness, syncNow, readLocalTree, applyLocalTree) – läuft unverändert gegen den
// Stand vor dem Aktivitäten-Register (Messung vorher/nachher, interne Notiz background-work-visible).

import { describe, expect, it, vi } from "vitest";
import { createMockGraph } from "./mock/server";
import { createValidator } from "./mock/openapi";
import { drivePath } from "./mock/store";
import { harness } from "./testing";
import { applyLocalTree } from "../domain/storage-pick";
import { emptyState } from "./map";

const N = 2000;
const RUNS = 3;
const on = !!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PERF_HINTERGRUND;

vi.mock("../platform/session", async (orig) => ({
  ...(await orig<object>()),
  nativeCommand: async (_cmd: string, args: { path: string }) => (args.path === "N:/Projekte" ? Array.from({ length: N }, (_, i) => ({ name: `Projekt ${String(i).padStart(4, "0")}`, mtimeMs: 1 })) : []),
}));

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

describe.skipIf(!on)("Messung Hintergrund: 2000 Projekte", () => {
  it("Abgleich (erster und folgender) mit 2000 Projektordnern", async () => {
    const first: number[] = [];
    const again: number[] = [];
    for (let r = 0; r < RUNS; r += 1) {
      const mock = createMockGraph({ validate: r === 0 ? createValidator() : undefined });
      const t = mock.tenant;
      const loc = mock.seed.state.setup!.projectsStorage;
      const drive = [...t.drives.values()].find((d) => d.webUrl === loc.url)!;
      const base = drivePath(drive, drive.rootId, loc.path, true)!;
      for (let i = 0; i < N; i += 1) drivePath(drive, base.id, `Projekt ${String(i).padStart(4, "0")}`, true);
      const t0 = performance.now();
      const h = await harness({ mock });
      first.push(performance.now() - t0);
      expect(h.store.getState().projects.length).toBeGreaterThanOrEqual(N);
      const t1 = performance.now();
      await h.sync.syncNow();
      again.push(performance.now() - t1);
      h.sync.stop();
    }
    console.log(`PERF erster Abgleich (Anmeldung + Lesen + Übernehmen) Median ${median(first).toFixed(0)} ms [${first.map((x) => x.toFixed(0)).join(", ")}]`);
    console.log(`PERF folgender Abgleich Median ${median(again).toFixed(0)} ms [${again.map((x) => x.toFixed(0)).join(", ")}]`);
  }, 600_000);

  it("Netzlaufwerk: 2000 Ordner lesen und als Projekte übernehmen", async () => {
    const { readLocalTree } = await import("../features/projects/localCandidates");
    const times: number[] = [];
    for (let r = 0; r < RUNS * 4; r += 1) {
      const s = emptyState();
      const t0 = performance.now();
      const nodes = await readLocalTree("N:/Projekte", 0);
      applyLocalTree(s, { kind: "network", site: "", library: "", path: "", url: "N:/Projekte" }, nodes, 0);
      times.push(performance.now() - t0);
      expect(s.projects.length).toBe(N);
    }
    console.log(`PERF Netzlaufwerk 2000 Ordner einlesen + übernehmen Median ${median(times).toFixed(1)} ms`);
  }, 600_000);
});
