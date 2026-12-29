import { expect, it } from "vitest";
import { harness } from "./testing";
import { localStorageKv } from "./auth";

it.each(["ohne Auftrag", "mit Vorgänger"])("Alte erste Frage %s: der Text bleibt lesbar, keine Post", async (fall) => {
  const kv = localStorageKv("alttext-" + Math.random());
  const h = await harness({ kv, aussen: "send" });
  const id = "ortstermin";
  await h.change((d) => void d.events.push({ id, title: "Weidenweg", ownerId: d.me, attendeeIds: [],
    external: [{ name: "Gast", email: "gast@extern.example" }],
    start: "2026-12-29T08:00:00.000Z", end: "2026-12-29T09:00:00.000Z" }));
  const initial = structuredClone(h.store.getState());
  // Vor #439 lag die offene Eingabe nur im Zustand. Im alten Auftrag stand höchstens der Vorgänger.
  initial.events.find((e) => e.id === id)!.title = "Mein Nachtrag";
  if (fall === "mit Vorgänger") await kv.set("queue", [{
    key: "event.patch:" + id, kind: "event.patch", ref: id, fields: { title: "Bauhof" }, base: { title: "Weidenweg" },
    data: { aussen: { an: [{ name: "Gast", email: "gast@extern.example", art: "update" }], ok: true } },
    id: "op-alt", createdAt: Date.now(), attempts: 0, waits: 0, nextAt: Date.now(),
  }]);
  h.sync.stop();
  h.mock.clearPost();
  const neu = await harness({ kv, initial, mock: h.mock, aussen: "skip" });
  await neu.sync.flush();
  expect(neu.store.getState().graph?.notices?.find((n) => n.kind === "eventHeld")?.detail).toContain("Mein Nachtrag");
  expect(h.mock.post()).toEqual([]);
  neu.sync.stop();
});
