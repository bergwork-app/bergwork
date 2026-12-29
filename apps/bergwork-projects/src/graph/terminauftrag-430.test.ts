import { expect, it } from "vitest";
import { localStorageKv } from "./auth";
import { OpQueue } from "./queue";

it("Nach JSON und weiterem Bearbeiten bleiben gelöschte Werte und die vorher leere Basis erhalten", async () => {
  const kv = localStorageKv("terminauftrag-430-" + Math.random() + ":");
  const op = { kind: "event.patch", key: "event.patch:e", ref: "e" } as const;
  const alt = new OpQueue(kv);
  alt.enqueue([{ ...op, fields: { description: undefined, location: "Tor" }, base: { description: "Alt", location: undefined } }]);
  const neu = new OpQueue(kv);
  await neu.load();
  expect(neu.ops[0]?.fields).toHaveProperty("description", undefined);
  expect(neu.ops[0]?.base).toHaveProperty("location", undefined);
  neu.enqueue([{ ...op, fields: { location: undefined }, base: { location: "Tor" } }]);
  expect(neu.ops[0]?.fields).toStrictEqual({ description: undefined });
  expect(neu.ops[0]?.base).toStrictEqual({ description: "Alt" });
});

it("Die gleiche Adresse gibt einen zweiten, unbestätigten Inhalt beim Zusammenlegen nicht frei", () => {
  const q = new OpQueue(localStorageKv("terminauftrag-430-" + Math.random() + ":"));
  const op = { kind: "event.patch", key: "event.patch:e", ref: "e" } as const;
  const an = [{ art: "update", email: "gast@extern.example", name: "Gast" }];
  q.enqueue([
    { ...op, fields: { title: "Neu" }, base: { title: "Alt" }, data: { aussen: { an, ok: true } } },
    { ...op, fields: { description: "Privat" }, base: { description: undefined }, data: { aussen: { an } } },
  ]);
  const frei = q.ops[0]?.data?.aussen;
  expect(frei?.ok && frei.an.length > 0).toBeFalsy();
});
