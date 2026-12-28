// Rückmeldung 24.11.2026 zu Rückmeldung: der Play-Knopf verschiebt die Aufgabe nach „Erledigt“: Kette über die Warteschlange.
// Erste Aufgabe in einem unberührten Ordner-Projekt weckt es (Plan, Buckets, Aufgabe, projekt.json). Florian drückt
// 1–3 s danach Play, während die Übertragung noch läuft; bis 0.1.19 setzte Play „Letzte Aktivität“ und erzeugte damit
// ein zweites `project.doc`. Belegt wird: projekt.json kommt mit dem Plan an, die Aufgabe bleibt, das Projekt bleibt
// aktiv – allein, mit Florians zweitem Gerät und mit Martin, mit und ohne Play, bei Antwortzeiten wie in Microsoft 365.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { ID, State } from "../domain/types";
import { addTask, setAssignees } from "../domain/tasks";
import { startActivity } from "../domain/time";
import { personalGroup } from "../domain/selectors";
import { markStateCommitted } from "../domain/indexes";
import { createValidator } from "./mock/openapi";
import { createMockGraph, type MockGraph } from "./mock/server";
import { harness, type Harness } from "./testing";

const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Mock mit einstellbarer Antwortzeit je Anfrage (Einrichtung schnell, danach wie Microsoft 365) */
function withLatency(mock: MockGraph) {
  let ms = 0;
  const slow: MockGraph = {
    ...mock,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (ms) await sleep(ms);
      return mock.fetch(input, init);
    }) as typeof fetch,
  };
  return { mock: slow, set: (v: number) => void (ms = v) };
}

/** Wie der echte Store: jeder Stand gilt als übernommen (Indexe und gemerkte Kennzahlen aktiv) */
function committedStore(h: Harness) {
  markStateCommitted(h.store.getState());
  h.store.onStateChange((_p, next) => markStateCommitted(next));
}

const drain = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

function projectDocs(base: MockGraph, folderId: string): Record<string, unknown>[] {
  return base.requests
    .filter((r) => r.method === "PUT" && r.path.includes(folderId) && /projekt\.json/.test(r.path))
    .map((r) => (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as Record<string, unknown>);
}

const taskOf = (s: State, title: string) => s.tasks.find((t) => t.title === title);

describe("Erste Aufgabe im unberührten Ordner-Projekt, Play während der Übertragung", () => {
  for (const who of ["allein", "zweites Gerät", "Martin"] as const)
    for (const playAfterMs of [1000, 3000, null])
      it(`${who}, ${playAfterMs === null ? "ohne Play" : `Play nach ${playAfterMs / 1000} s`}`, async () => {
        const base = createMockGraph({ validate: createValidator() });
        const net = withLatency(base);
        const florian = await harness({ mock: net.mock, user: FLORIAN });
        committedStore(florian);
        const other = who === "allein" ? null : await harness({ mock: base, user: who === "Martin" ? MARTIN : FLORIAN });
        if (other) committedStore(other);
        const p = florian.store.getState().projects.find((x) => x.folderOnly && !florian.store.getState().tasks.some((t) => t.projectId === x.id))!;
        expect(p, "unberührtes Ordner-Projekt").toBeTruthy();
        const folderId = p.graph!.extra!.folderId!;
        expect(projectDocs(base, folderId), "vorher keine projekt.json").toEqual([]);
        net.set(300);

        // Board „Neue Aufgabe“ (ohne Zuständige), dann sich selbst zuweisen; die App überträgt 400 ms nach der Änderung
        let id: ID = "";
        const t0 = Date.now();
        florian.store.mutate("Neue Aufgabe", (d) => void (id = addTask(d, { projectId: p.id, title: "Aufmaß" })));
        await sleep(300);
        florian.store.mutate("Zuweisen", (d) => setAssignees(d, id, [d.me]));
        await sleep(400);
        const sending = florian.sync.flush();
        let played: Promise<unknown> = Promise.resolve();
        if (playAfterMs !== null) {
          await sleep(Math.max(0, playAfterMs - (Date.now() - t0)));
          // Übertragung läuft noch (Plan, Buckets, Aufgabe, projekt.json nacheinander)
          expect(florian.sync.queue.size, "Play kommt während der Übertragung").toBeGreaterThan(0);
          florian.store.mutate("Play", (d) => startActivity(d, p.id, id), { undoable: false });
          expect(personalGroup(florian.store.getState(), p.id), "gleich nach Play").toBe("active");
          played = florian.sync.flush();
        }
        await Promise.all([sending, played]);
        await drain(florian);
        net.set(0);

        const s = florian.store.getState();
        const planId = s.projects.find((x) => x.id === p.id)!.graph?.extra?.planId;
        expect(planId, "Plan angelegt").toBeTruthy();
        const docs = projectDocs(base, folderId);
        expect(docs.length, "projekt.json geschrieben").toBeGreaterThan(0);
        expect((docs.at(-1)!.m365 as { planId?: string }).planId, "projekt.json verweist auf den Plan").toBe(planId);
        expect(personalGroup(s, p.id)).toBe("active");

        if (other) {
          await other.pull();
          await drain(other);
          const t = taskOf(other.store.getState(), "Aufmaß");
          expect(t && !t.deleted, `${who} sieht die Aufgabe`).toBe(true);
          expect(other.store.getState().projects.find((x) => x.id === p.id)?.graph?.extra?.planId, `${who}: derselbe Plan`).toBe(planId);
          if (who === "zweites Gerät") expect(personalGroup(other.store.getState(), p.id), "zweites Gerät").toBe("active");
        }
        for (let i = 0; i < 2; i += 1) {
          await florian.pull();
          await drain(florian);
          const t = taskOf(florian.store.getState(), "Aufmaß");
          expect(t && !t.deleted, `Abgleich ${i + 1}: Aufgabe bleibt`).toBe(true);
          expect(personalGroup(florian.store.getState(), p.id), `Abgleich ${i + 1}`).toBe("active");
        }
        expect(base.violations ?? []).toEqual([]);
      }, 60_000);
});
