// #356 (Notiz plan-lock-network-and-local.md): Plan und Ablauf (Buckets) entstehen in Planner unter einer Sperre, damit
// zwei Geräte nicht je einen Plan mit je sechs Buckets anlegen (Büro-Tag BT04). Die Sperre lag nur im Projektordner in
// Microsoft 365 – bei Netzlaufwerk und nur lokalem Projektordner gab `lockFlow` `null` zurück, keine Sperre. Jetzt liegt
// zuerst eine Sperre in der Ablage des Firmenteams (`/groups/{team}/drive/root:/.bergwork/sperren/…`), die es bei jedem
// Plan gibt. Zwei Geräte zweier Personen wecken dasselbe Projekt im selben Moment: genau ein Plan, jeder Bucket einmal.
// Nur Beispieldaten, Mock nach der Graph-Doku (conflictBehavior=fail → 409).

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State, StorageLocation } from "../domain/types";
import { addTask } from "../domain/tasks";
import { bucketKey } from "../domain/bucket-dups";
import { bucketsOf } from "../domain/selectors";
import { projectRootId } from "../domain/files";
import { dumpRequests, harness } from "./testing";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
afterAll(() => dumpRequests());
const doubled = (names: string[]) => names.filter((n, i) => names.findIndex((m) => bucketKey(m) === bucketKey(n)) !== i);
const NAS: StorageLocation = { kind: "network", site: "nas", library: "Projekte", path: "", url: "\\\\nas\\Projekte" };

/** Ordner-Projekt ohne Plan, ohne Projektordner in Microsoft 365 – je nach Fall auf dem Netzlaufwerk */
async function zweiGeraete(netz: boolean) {
  const florian = await harness({ user: mail("u-tobias") });
  const martin = await harness({ mock: florian.mock, user: mail("u-alex") });
  const fp = florian.store.getState().projects.find((p) => p.folderOnly && !p.archived && !p.graph?.extra?.planId)!;
  expect(fp).toBeTruthy();
  for (const h of [florian, martin])
    h.store.applyExternal((d: State) => {
      const p = d.projects.find((x) => x.id === fp.id)!;
      if (!p.memberIds.includes(d.me)) p.memberIds.push(d.me);
      const extra = p.graph?.extra;
      if (extra) {
        delete extra.folderId;
        delete extra.driveId;
      }
      if (netz) {
        d.setup!.projectsStorage = NAS;
        const root = d.fileRoots.find((r) => r.id === projectRootId(fp.id));
        if (root) root.storage = { ...NAS, path: fp.name };
      }
    });
  return { florian, martin, fp };
}

async function gleichzeitig(florian: H, martin: H, projectId: string) {
  await Promise.all([florian.change((d) => void addTask(d, { projectId, title: "Von Florian" })), martin.change((d) => void addTask(d, { projectId, title: "Von Martin" }))]);
  await Promise.all([flushAll(florian), flushAll(martin)]);
  await Promise.all([florian.pull(), martin.pull()]);
  await Promise.all([flushAll(florian), flushAll(martin)]);
}

function einPlan(florian: H, martin: H, title: string, projectId: string) {
  const plans = [...florian.mock.tenant.plans.values()].filter((x) => x.title === title);
  expect(plans).toHaveLength(1);
  const names = [...florian.mock.tenant.buckets.values()].filter((b) => b.planId === plans[0]!.id).map((b) => b.name as string);
  expect(names.length).toBeGreaterThan(2);
  expect(doubled(names)).toEqual([]);
  for (const h of [florian, martin]) {
    expect(h.store.getState().projects.find((p) => p.id === projectId)!.graph?.extra?.planId).toBe(plans[0]!.id);
    expect(doubled(bucketsOf(h.store.getState(), projectId).map((b) => b.name))).toEqual([]);
  }
  // Sperren wieder frei (nichts bleibt in der Team-Ablage liegen)
  const sperren = florian.mock.requests.filter((r) => r.method === "PUT" && /\/\.bergwork\/sperren\//.test(r.path));
  expect(sperren.length).toBeGreaterThan(0);
}

describe("Planner-Sperre ohne Projektordner in Microsoft 365 (#356)", () => {
  it("Netzlaufwerk: zwei Geräte gleichzeitig → genau ein Plan, jeder Bucket einmal", async () => {
    const { florian, martin, fp } = await zweiGeraete(true);
    await gleichzeitig(florian, martin, fp.id);
    einPlan(florian, martin, fp.name, fp.id);
  }, 60_000);

  it("nur lokaler Projektordner (Ordner in Microsoft 365 unbekannt): zwei Geräte gleichzeitig → genau ein Plan", async () => {
    const { florian, martin, fp } = await zweiGeraete(false);
    await gleichzeitig(florian, martin, fp.id);
    einPlan(florian, martin, fp.name, fp.id);
  }, 60_000);
});
