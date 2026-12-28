// Store im Projektfenster (Abbild, `setReplica`) und im Hauptfenster (`applyFromWindow`). Eigene Datei: der Store ist
// je Testdatei ein eigenes Modul, das Umschalten auf Abbild betrifft so keine anderen Tests.

import { describe, expect, it } from "vitest";
import type { Patch } from "./patches";
import { applyPatches, produce } from "./patches";
import { adoptLeaderState, applyExternal, applyFromWindow, canUndo, getState, mutate, onStateChange, redo, setReplica, startDemo, undo, undoLabel, type ChangeSource } from "./store";

describe("Hauptfenster übernimmt Änderungen aus Projektfenstern", () => {
  it("wie mutate: Rückgängig-Eintrag mit dem Namen aus dem Fenster, Adapter sehen „mutate“", () => {
    startDemo();
    const id = getState().tasks[0]!.id;
    const { next } = produce(getState(), (d) => void (d.tasks.find((t) => t.id === id)!.title = "Aus dem Fenster"));
    const sources: ChangeSource[] = [];
    const off = onStateChange((_p, _n, source) => sources.push(source));
    const patches: Patch[] = [{ op: "set", path: ["tasks", { id }, "title"], value: next.tasks.find((t) => t.id === id)!.title }];
    applyFromWindow("mutate", "Titel geändert", patches, true);
    off();
    expect(getState().tasks.find((t) => t.id === id)!.title).toBe("Aus dem Fenster");
    expect(sources).toEqual(["mutate"]);
    expect(undoLabel()).toBe("Titel geändert");
    undo();
    expect(getState().tasks.find((t) => t.id === id)!.title).not.toBe("Aus dem Fenster");
  });

  it("von außen (z. B. Mailinhalt geladen): kein Rückgängig-Eintrag, Adapter sehen „external“", () => {
    startDemo();
    const id = getState().tasks[0]!.id;
    const sources: ChangeSource[] = [];
    const off = onStateChange((_p, _n, source) => sources.push(source));
    applyFromWindow("external", "", [{ op: "set", path: ["tasks", { id }, "title"], value: "Geladen" }], false);
    off();
    expect(sources).toEqual(["external"]);
    expect(canUndo()).toBe(false);
  });
});

describe("Projektfenster als Abbild", () => {
  it("zeigt eigene Änderungen sofort, schickt sie als Patches, Rückgängig geht ans Hauptfenster", () => {
    startDemo();
    const sent: { kind: string; label: string; patches: Patch[]; undoable: boolean }[] = [];
    const history: string[] = [];
    setReplica({
      forward: (kind, label, patches, undoable) => sent.push({ kind, label, patches, undoable }),
      undo: () => history.push("undo"),
      redo: () => history.push("redo"),
      history: () => ({ canUndo: true, canRedo: false, undoLabel: "im Hauptfenster" }),
    });
    const before = getState();
    const id = before.tasks[0]!.id;
    mutate("Umbenannt", (d) => void (d.tasks.find((t) => t.id === id)!.title = "Sofort"));
    expect(getState().tasks.find((t) => t.id === id)!.title).toBe("Sofort");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.kind).toBe("mutate");
    expect(sent[0]!.label).toBe("Umbenannt");
    expect(sent[0]!.undoable).toBe(true);
    // Patches führen den vorigen Stand genau in den gezeigten über (so wendet sie das Hauptfenster an)
    expect(produce(before, (d) => applyPatches(d, sent[0]!.patches)).next.tasks.find((t) => t.id === id)!.title).toBe("Sofort");

    applyExternal((d) => void (d.tasks.find((t) => t.id === id)!.title = "Extern"));
    expect(sent[1]!.kind).toBe("external");
    expect(sent[1]!.undoable).toBe(false);

    // Rückgängig/Wiederholen: gemeinsamer Verlauf im Hauptfenster
    expect(undo()).toBeUndefined();
    redo();
    expect(history).toEqual(["undo", "redo"]);
    expect(canUndo()).toBe(true);
    expect(undoLabel()).toBe("im Hauptfenster");
  });

  it("Stand aus dem Hauptfenster: ohne Verlauf, Quelle „remote“ (Adapter und Hinweise reagieren nicht)", () => {
    const sources: ChangeSource[] = [];
    const off = onStateChange((_p, _n, source) => sources.push(source));
    const next = produce(getState(), (d) => void (d.tasks[0]!.title = "Vom Hauptfenster")).next;
    adoptLeaderState(next);
    off();
    expect(getState()).toBe(next);
    expect(sources).toEqual(["remote"]);
  });
});
