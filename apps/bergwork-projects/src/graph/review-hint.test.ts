import { afterEach, expect, it, vi } from "vitest";
import { zweiKonten } from "./test-konten";
import { deleteEvent } from "../domain/calendar";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { resetAuftragHinweise } from "./auftrag-hinweis";
afterEach(() => {
  resetAuftragHinweise();
  resetHinweise();
  vi.unstubAllGlobals();
});

it("Keine unerledigte Arbeit von Alex mit Jana ausführen", async () => {
  const { store, mock, sync, zuB, zuA } = await zweiKonten();
  const id = "neu";
  const proj = store.getState().projects.find((p) => p.id === "p-sonnenhain")!;
  expect(proj).toBeDefined();
  store.mutate(
    "Termin anlegen",
    (d) =>
      void d.events.push({
        id,
        title: "Angebot",
        projectId: proj.id,
        start: "2026-12-29T08:00:00.000Z",
        end: "2026-12-29T09:00:00.000Z",
        ownerId: d.me,
        attendeeIds: [],
      }),
  );
  await sync.flush();
  await sync.flush();
  const key = store.getState().events.find((e) => e.id === id)!.linkKey!;
  const writes = () =>
    mock.requests
      .filter((r) => r.method === "PUT" && r.path.includes("termine.json"))
      .map((r) => [r.path, r.status, JSON.stringify(r.body).slice(-265)]);

  expect(key).toBeTruthy();
  mock.clearRequests();
  mock.inject({ method: "PUT", path: /\/termine\.json/, status: 400, times: 1 });
  store.mutate("Termin löschen", (d) => deleteEvent(d, id));
  await sync.flush();
  await sync.flush();

  const vorher = getHinweise().find((h) => h.erneut && h.detail?.includes("eventLink.set failed:"));
  expect(vorher?.erneut).toBeDefined();
  await zuB();

  const h = getHinweise().find((h) => h.erneut && h.detail?.includes("eventLink.set"));
  expect(h).toBeUndefined();
  mock.clearRequests();
  if (h) await h.erneut!();
  await sync.flush();

  expect(writes()).toHaveLength(0);
  await vorher!.erneut!();
  await sync.flush();
  expect(writes()).toHaveLength(0);
  await zuA();
  mock.clearRequests();
  const wieder = getHinweise().find((h) => h.key === vorher!.key);
  expect(wieder?.erneut).toBeDefined();
  await wieder!.erneut!();
  await sync.flush();
  expect(writes().length).toBeGreaterThan(0);
});

it("Keine fehlgeschlagene Planer-Änderung von Alex bei Jana", async () => {
  const { store, mock, sync, zuB, zuA } = await zweiKonten();
  const t = store.getState().tasks.find((t) => t.projectId === "p-sonnenhain" && t.graph?.id && !t.completedAt)!;
  expect(t).toBeDefined();
  mock.clearRequests();
  mock.inject({ method: "PATCH", path: /\/planner\/tasks\/[^/]+$/, status: 400, times: 1 });
  store.mutate("Aufgabe ändern", (d) => void (d.tasks.find((task) => task.id === t.id)!.title = "Geändertes Projektziel"));
  await sync.flush();
  const writes = () =>
    mock.requests
      .filter((r) => r.method === "PATCH" && r.path.includes("/planner/tasks/"))
      .map((r) => [r.status, JSON.stringify(r.body).slice(0, 200)]);

  const vorher = getHinweise().find((h) => h.erneut && h.detail?.includes("task.patch failed:"));
  expect(vorher?.erneut).toBeDefined();
  await zuB();

  const h = getHinweise().find((h) => h.erneut && h.detail?.includes("task.patch"));
  expect(h).toBeUndefined();
  mock.clearRequests();
  if (h) await h.erneut!();
  await sync.flush();

  expect(writes()).toHaveLength(0);
  await vorher!.erneut!();
  await sync.flush();
  expect(writes()).toHaveLength(0);
  await zuA();
  mock.clearRequests();
  const wieder = getHinweise().find((h) => h.key === vorher!.key);
  expect(wieder?.erneut).toBeDefined();
  await wieder!.erneut!();
  await sync.flush();
  expect(writes().length).toBeGreaterThan(0);
  expect(JSON.stringify(writes())).toContain("Geändertes Projektziel");
});
