// Projekt in eigenem Fenster: Abbild im Projektfenster (store/fenster-abbild.ts) und das Zusammenspiel mit der Führung
// im Hauptfenster (store/fenster-leiter.ts) als reine Rechnung – eigene Änderungen sofort sichtbar, Schübe der Führung
// dazwischen, am Ende überall genau derselbe Stand.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { addPending, applyBatch, mirrorOf } from "./fenster-abbild";
import { applyPatches, deepEqual, diff, produce, type Patch } from "./patches";
import { getState, startDemo } from "./store";

function seed(): State {
  startDemo();
  return getState();
}

const edit = (s: State, fn: (d: State) => void): { next: State; patches: Patch[] } => {
  const { next } = produce(s, fn);
  return { next, patches: diff(s, next) };
};

describe("Abbild im Projektfenster", () => {
  it("übernimmt Schübe der Reihe nach, doppelte werden ignoriert, eine Lücke wird gemeldet", () => {
    const base = seed();
    const m = mirrorOf(base, 3);
    const { patches } = edit(base, (d) => void (d.tasks[0]!.title = "Neu"));
    const shown = applyBatch(m, { rev: 4, patches, ack: 0 });
    expect(shown && shown !== "gap" && shown.tasks[0]!.title).toBe("Neu");
    expect(applyBatch(m, { rev: 4, patches, ack: 0 })).toBeNull();
    expect(applyBatch(m, { rev: 6, patches: [], ack: 0 })).toBe("gap");
  });

  it("eigene Änderung bleibt sichtbar, bis die Führung sie bestätigt – auch wenn dazwischen ein fremder Schub kommt", () => {
    const base = seed();
    const m = mirrorOf(base, 0);
    const [a, b] = [base.tasks[0]!.id, base.tasks[1]!.id];
    // eigene Änderung im Projektfenster (gezeigt ist sie schon, die Führung kennt sie noch nicht)
    const mine = edit(base, (d) => void (d.tasks.find((x) => x.id === a)!.title = "Mein Titel"));
    addPending(m, { id: 1, patches: mine.patches });
    // Schub der Führung ohne die eigene Änderung (Abgleich ändert eine andere Aufgabe)
    const theirs = edit(base, (d) => void (d.tasks.find((x) => x.id === b)!.title = "Von Outlook"));
    const shown = applyBatch(m, { rev: 1, patches: theirs.patches, ack: 0 }) as State;
    expect(shown.tasks.find((x) => x.id === a)!.title).toBe("Mein Titel");
    expect(shown.tasks.find((x) => x.id === b)!.title).toBe("Von Outlook");
    expect(m.pending).toHaveLength(1);
    // Führung hat die eigene Änderung übernommen: Abbild = Stand der Führung (genau dieses Objekt)
    const leader = produce(theirs.next, (d) => applyPatches(d, mine.patches)).next;
    const confirmed = applyBatch(m, { rev: 2, patches: diff(theirs.next, leader), ack: 1 }) as State;
    expect(m.pending).toHaveLength(0);
    expect(confirmed).toBe(m.confirmed);
    expect(deepEqual(confirmed, leader)).toBe(true);
  });

  it("gleiches Feld: die Führung entscheidet, sobald sie bestätigt (kein dauerhafter Unterschied)", () => {
    const base = seed();
    const m = mirrorOf(base, 0);
    const id = base.tasks[0]!.id;
    const mine = edit(base, (d) => void (d.tasks.find((x) => x.id === id)!.title = "Fenster"));
    addPending(m, { id: 1, patches: mine.patches });
    // Führung: erst die eigene Änderung, dann ändert das Hauptfenster dasselbe Feld noch einmal
    const l1 = produce(base, (d) => applyPatches(d, mine.patches)).next;
    const l2 = produce(l1, (d) => void (d.tasks.find((x) => x.id === id)!.title = "Hauptfenster")).next;
    const shown = applyBatch(m, { rev: 1, patches: diff(base, l2), ack: 1 }) as State;
    expect(shown.tasks.find((x) => x.id === id)!.title).toBe("Hauptfenster");
    expect(deepEqual(shown, l2)).toBe(true);
  });
});

describe("Führung und Projektfenster zusammen", () => {
  // Kleine Simulation des Ablaufs aus store/fenster-leiter.ts: Projektfenster ändern sofort und schicken Patches,
  // die Führung wendet sie an (wie `mutate`) und verteilt Schübe (`diff` seit dem letzten Schub) mit Bestätigungen.
  // Nachrichten kommen in zufälliger, aber je Richtung geordneter Reihenfolge an.
  function simulate(seedNo: number) {
    let rnd = seedNo;
    const random = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const base = seed();
    let leader = base;
    let sent = base;
    let rev = 0;
    const labels = ["a", "b"];
    const win = Object.fromEntries(labels.map((l) => [l, { mirror: mirrorOf(base, 0), shown: base, nextId: 0, inbox: [] as { rev: number; patches: Patch[]; acks: Record<string, number> }[] }]));
    const toLeader: { label: string; id: number; patches: Patch[] }[] = [];
    const acks: Record<string, number> = { a: 0, b: 0 };
    const taskIds = base.tasks.slice(0, 4).map((t) => t.id);
    const words = ["Plan", "Mess", "Abst", "Prüf", "Frei"];
    const sendBatch = () => {
      const patches = diff(sent, leader);
      sent = leader;
      rev += 1;
      for (const l of labels) win[l]!.inbox.push({ rev, patches, acks: { ...acks } });
    };
    for (let step = 0; step < 300; step += 1) {
      const r = random();
      const task = taskIds[Math.floor(random() * taskIds.length)]!;
      const word = words[Math.floor(random() * words.length)]!;
      if (r < 0.3) {
        // Projektfenster ändert (sofort sichtbar)
        const l = labels[Math.floor(random() * 2)]!;
        const w = win[l]!;
        const { next, patches } = edit(w.shown, (d) => {
          const t = d.tasks.find((x) => x.id === task);
          if (t) t.title = `${word} ${l}${step}`;
        });
        if (!patches.length) continue;
        w.shown = next;
        w.nextId += 1;
        addPending(w.mirror, { id: w.nextId, patches });
        toLeader.push({ label: l, id: w.nextId, patches });
      } else if (r < 0.45) {
        // Hauptfenster selbst bzw. Abgleich ändert; manchmal kommt eine Aufgabe dazu oder fällt weg
        leader = produce(leader, (d) => {
          if (random() < 0.1) d.tasks = d.tasks.filter((x) => x.id !== taskIds[3]);
          else if (random() < 0.1 && !d.tasks.some((x) => x.id === "t-neu")) d.tasks.push({ ...d.tasks[0]!, id: "t-neu", title: "Neu" });
          else {
            const t = d.tasks.find((x) => x.id === task);
            if (t) t.title = `${word} main${step}`;
          }
        }).next;
      } else if (r < 0.7 && toLeader.length) {
        // Führung übernimmt die älteste Änderung eines Fensters
        const c = toLeader.shift()!;
        leader = produce(leader, (d) => applyPatches(d, c.patches)).next;
        acks[c.label] = c.id;
      } else if (r < 0.85) sendBatch();
      else {
        // ein Fenster verarbeitet seinen ältesten Schub
        const w = win[labels[Math.floor(random() * 2)]!]!;
        const b = w.inbox.shift();
        if (!b) continue;
        const l = labels.find((x) => win[x] === w)!;
        const shown = applyBatch(w.mirror, { rev: b.rev, patches: b.patches, ack: b.acks[l] ?? 0 });
        expect(shown).not.toBe("gap");
        if (shown && shown !== "gap") w.shown = shown;
      }
    }
    // Ruhe: alles zustellen
    while (toLeader.length) {
      const c = toLeader.shift()!;
      leader = produce(leader, (d) => applyPatches(d, c.patches)).next;
      acks[c.label] = c.id;
    }
    sendBatch();
    for (const l of labels) {
      const w = win[l]!;
      for (const b of w.inbox.splice(0)) {
        const shown = applyBatch(w.mirror, { rev: b.rev, patches: b.patches, ack: b.acks[l] ?? 0 });
        if (shown && shown !== "gap") w.shown = shown;
      }
      expect(w.mirror.pending).toHaveLength(0);
      expect(deepEqual(w.shown.tasks, leader.tasks)).toBe(true);
      expect(deepEqual(w.shown, leader)).toBe(true);
    }
  }

  for (const n of [1, 7, 42, 2026]) it(`am Ende überall derselbe Stand (Durchlauf ${n})`, () => simulate(n));
});
