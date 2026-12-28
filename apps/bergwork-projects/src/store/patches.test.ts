// Patches über große Listen: diff → applyPatches ergibt genau den Zielstand – auf gewöhnlichen Objekten
// (Journal beim Start) und auf Immer-Entwürfen (Rückgängig), auch bei vielen Einfügungen, Verschiebungen und Löschungen.

import { describe, expect, it } from "vitest";
import { applyPatches, diff, produce } from "./patches";
import { starte, tempoIt } from "../testing/tempo";

interface Item {
  id: string;
  n: number;
  tags?: { id: string; t: string }[];
}

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a * 1103515245 + 12345) % 2147483648;
    return a / 2147483648;
  };
}

function mutateRandomly(list: Item[], r: () => number, steps: number, next: { id: number }): Item[] {
  const out = list.map((x) => x);
  for (let k = 0; k < steps; k += 1) {
    const roll = r();
    const i = Math.floor(r() * out.length);
    if (roll < 0.3) out.splice(i, 0, { id: `new-${(next.id += 1)}`, n: k });
    else if (roll < 0.5 && out.length) out.splice(i, 1);
    else if (roll < 0.8 && out[i]) out[i] = { ...out[i], n: out[i].n + 1 };
    else if (out[i]) out[i] = { ...out[i], tags: [...(out[i].tags ?? []), { id: `t${k}`, t: "x" }] };
  }
  return out;
}

describe("Patches über große Listen", () => {
  for (const seed of [1, 7, 42]) {
    tempoIt(`ergeben den Zielstand (Lauf ${seed})`, (t) => {
      const r = rng(seed);
      const next = { id: 0 };
      const a = { items: Array.from({ length: 3000 }, (_, i) => ({ id: `i${i}`, n: i })) as Item[], other: { x: 1 } };
      // viele Einfügungen am Stück (wie neue Dateien eines Ordners) und verstreute Änderungen
      const items = mutateRandomly(a.items, r, 600, next);
      items.splice(10, 0, ...Array.from({ length: 400 }, () => ({ id: `bulk-${(next.id += 1)}`, n: -1 })));
      const b = { items, other: { x: 2 } };
      const patches = diff(a, b);

      const plain = structuredClone(a);
      const ende = starte();
      applyPatches(plain, patches);
      t.unter("applyPatches", ende(), 500);
      expect(plain).toEqual(b);

      const { next: viaDraft } = produce(a, (d) => applyPatches(d, patches));
      expect(viaDraft).toEqual(b);
      // Gegenrichtung (Rückgängig) auf dem Entwurf
      const { next: back } = produce(viaDraft, (d) => applyPatches(d, diff(b, a)));
      expect(back).toEqual(a);
    });
  }
});

describe("Listenkopien beim Rückgängig", () => {
  it("entfernter Eintrag: neue Liste ist flach eingefroren, spätere Änderungen über Immer gehen weiter", () => {
    const base = { items: Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, n: i })) };
    const next = produce(base, (d) => void d.items.push({ id: "neu", n: 99 })).next;
    const back = diff(next, base);
    const undone = produce(next, (d) => applyPatches(d, back)).next;
    expect(undone.items.map((x) => x.id)).toEqual(base.items.map((x) => x.id));
    expect(Object.isFrozen(undone.items)).toBe(true);
    const again = produce(undone, (d) => {
      d.items.push({ id: "z", n: 1 });
      d.items[0]!.n = 7;
    }).next;
    expect(again.items.length).toBe(51);
    expect(again.items[0]!.n).toBe(7);
    expect(undone.items[0]!.n).toBe(0);
  });
});

describe("Schnellweg gleich angeordneter Listen über viele Versionen", () => {
  it("leitet die ID-Mengen ab und erkennt doppelte IDs am Ende", () => {
    // wie im Store: jede Version wird gegen die vorige gediffed (Rückgängig) und muss sich zurückspielen lassen
    let prev: Item[] = Array.from({ length: 300 }, (_, i) => ({ id: `i${i}`, n: 0 }));
    diff(prev.slice(), prev);
    const r = rng(11);
    for (let step = 0; step < 400; step += 1) {
      const next = prev.slice();
      const roll = r();
      if (roll < 0.35) next.push({ id: `a${step}`, n: step });
      else if (roll < 0.55 && next.length > 40) next.pop();
      else if (roll < 0.6) next.push({ id: next[Math.floor(r() * next.length)]!.id, n: -1 }); // doppelte ID
      else {
        const i = Math.floor(r() * next.length);
        next[i] = { ...next[i]!, n: next[i]!.n + 1 };
      }
      const back = diff(next, prev);
      const { next: restored } = produce({ list: next }, (d) => applyPatches(d, back.map((p) => ({ ...p, path: ["list", ...p.path] }))));
      expect(restored.list).toEqual(prev);
      // doppelte IDs bleiben nicht im Bestand (sonst wäre jede weitere Liste keine ID-Liste mehr)
      prev = new Set(next.map((x) => x.id)).size === next.length ? next : prev;
    }
  });
});
