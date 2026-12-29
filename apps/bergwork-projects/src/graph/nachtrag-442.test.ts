import { afterEach, expect, it, vi } from "vitest";
import { updateEventScoped } from "../domain/calendar";
import { localStorageKv } from "./auth";
import { harness } from "./testing";
afterEach(() => vi.unstubAllGlobals());

it.each(["send","skip"] as const)("G1 • die zweite Eingabe bleibt auf dem Gerät, nach %s zur ersten", async (antwort) => {
  const kv = localStorageKv("rest-" + Math.random());
  const id = "ortstermin";
  let fragen = 0;
  const h = await harness({ kv, decideAussen: async () => ++fragen <= 2 ? "send" : new Promise<"send">(() => {}) });
  await h.change((d) => void d.events.push({ id, ownerId: d.me, title: "Weidenweg",
    start: "2026-12-29T08:00:00.000Z", end: "2026-12-29T09:00:00.000Z", attendeeIds: [],
    description: "Vorher", external: [{ name: "Gast", email: "gast@extern.example" }] }));
  h.mock.clearPost();
  h.mock.clearRequests();
  vi.stubGlobal("navigator", { onLine: false });
  await h.change((d) => void updateEventScoped(d, id, { description: undefined }, "series"));
  void h.change((d) => void updateEventScoped(d, id, { description: "Zweiter Text" }, "series"));
  await vi.waitFor(() => expect(fragen).toBe(3));
  h.sync.stop();
  vi.unstubAllGlobals();
  const neu = await harness({ mock: h.mock, kv, initial: JSON.parse(JSON.stringify(h.store.getState())), aussen: antwort });
  await neu.sync.flush();
  await neu.pull();
  expect(h.mock.post()).toHaveLength(antwort === "send" ? 1 : 0);
  expect(h.mock.requests.some((r) => r.method === "PATCH" && JSON.stringify(r.body ?? {}).includes("Zweiter Text"))).toBe(false);
  expect(neu.store.getState().graph?.notices?.find((n) => n.kind === "eventHeld")?.detail).toContain("Zweiter Text");
  neu.sync.stop();
});
