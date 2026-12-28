import { describe, expect, it } from "vitest";
import { actOn, clickSelect, keySelect, modsOf, moveSelect, NONE, only, prune, selectAll, toggleCursor, typeAhead } from "./selection";
import { starte, tempoIt } from "../testing/tempo";

const order = ["a", "b", "c", "d", "e", "f"];
const plain = { toggle: false, range: false };
const ctrl = { toggle: true, range: false };
const shift = { toggle: false, range: true };
const both = { toggle: true, range: true };

describe("Auswahl wie Explorer/Outlook", () => {
  it("Klick wählt einzeln, Strg-Klick schaltet um, setzt den Anker", () => {
    let s = clickSelect(NONE, "b", order, plain);
    expect(s).toEqual({ ids: ["b"], anchor: "b", cursor: "b" });
    s = clickSelect(s, "d", order, ctrl);
    expect(s.ids).toEqual(["b", "d"]);
    expect(s.anchor).toBe("d");
    s = clickSelect(s, "b", order, ctrl);
    expect(s.ids).toEqual(["d"]);
  });

  it("Umschalt-Klick ersetzt durch den Bereich vom Anker; der Anker bleibt", () => {
    let s = clickSelect(NONE, "b", order, plain);
    s = clickSelect(s, "e", order, shift);
    expect(s.ids).toEqual(["b", "c", "d", "e"]);
    expect(s.anchor).toBe("b");
    s = clickSelect(s, "a", order, shift);
    expect(s.ids).toEqual(["a", "b"]);
  });

  it("Strg+Umschalt-Klick fügt den Bereich zur Auswahl hinzu", () => {
    let s = clickSelect(NONE, "a", order, plain);
    s = clickSelect(s, "d", order, ctrl); // a, d – Anker d
    s = clickSelect(s, "f", order, both);
    expect(s.ids).toEqual(["a", "d", "e", "f"]);
    expect(s.anchor).toBe("d");
  });

  it("Umschalt-Klick ohne Anker wählt nur die Zeile", () => {
    expect(clickSelect(NONE, "c", order, shift)).toEqual(only("c"));
    // Anker nicht mehr in der Liste: Fokuszeile zählt
    expect(clickSelect({ ids: ["x"], anchor: "x", cursor: "b" }, "d", order, shift).ids).toEqual(["b", "c", "d"]);
  });

  it("Pfeile: Umschalt erweitert, Strg bewegt nur den Fokus, Strg+Leertaste schaltet um", () => {
    let s = only("b");
    s = moveSelect(s, order, 1, shift);
    s = moveSelect(s, order, 1, shift);
    expect(s.ids).toEqual(["b", "c", "d"]);
    s = moveSelect(s, order, -2, shift);
    expect(s.ids).toEqual(["b"]);
    s = moveSelect(only("a"), order, 2, ctrl);
    expect(s).toEqual({ ids: ["a"], anchor: "a", cursor: "c" });
    s = toggleCursor(s);
    expect(s.ids).toEqual(["a", "c"]);
    expect(moveSelect(only("c"), order, Infinity, shift).ids).toEqual(["c", "d", "e", "f"]);
    expect(moveSelect(only("c"), order, -Infinity, plain).ids).toEqual(["a"]);
  });

  it("Tasten: Strg A, Esc, Leertaste, Kacheln", () => {
    expect(keySelect(only("a"), order, { key: "a", ctrlKey: true })!.ids).toEqual(order);
    expect(keySelect(only("a"), order, { key: "Escape" })!.ids).toEqual([]);
    expect(keySelect(NONE, order, { key: "Escape" })).toBeNull();
    expect(keySelect(only("a"), order, { key: "r" })).toBeNull();
    expect(keySelect(only("a"), order, { key: "ArrowRight" })).toBeNull();
    expect(keySelect(only("a"), order, { key: "ArrowDown" }, { cols: 3 })!.cursor).toBe("d");
    expect(keySelect(only("a"), order, { key: "ArrowRight", shiftKey: true }, { cols: 3 })!.ids).toEqual(["a", "b"]);
    expect(keySelect(only("a"), order, { key: " ", ctrlKey: true })!.ids).toEqual([]);
    expect(keySelect(only("a"), order, { key: "ArrowDown", altKey: true })).toBeNull();
  });

  it("macOS: ⌘ schaltet um, Strg nicht (Strg-Klick ist dort Rechtsklick)", () => {
    expect(modsOf({ metaKey: true }, true).toggle).toBe(true);
    expect(modsOf({ ctrlKey: true }, true).toggle).toBe(false);
    expect(modsOf({ ctrlKey: true }, false).toggle).toBe(true);
    expect(modsOf({ shiftKey: true }, false)).toEqual({ toggle: false, range: true });
  });

  it("Rechtsklick/Ziehen auf eine ausgewählte Zeile wirkt auf alle, sonst nur auf sie", () => {
    const s = { ids: ["d", "b"], anchor: "b", cursor: "b" };
    expect(actOn(s, "b", order)).toEqual({ ids: ["b", "d"], next: null });
    expect(actOn(s, "e", order)).toEqual({ ids: ["e"], next: only("e") });
  });

  it("prune und selectAll", () => {
    expect(prune({ ids: ["a", "z"], anchor: "z", cursor: "a" }, order)).toEqual({ ids: ["a"], anchor: null, cursor: "a" });
    const s = only("c");
    expect(prune(s, order)).toBe(s);
    expect(selectAll(NONE, order)).toEqual({ ids: order, anchor: "a", cursor: "a" });
  });

  tempoIt("5000 Einträge: Bereich und Strg A bleiben schnell", (t) => {
    const big = Array.from({ length: 5000 }, (_, i) => `n${i}`);
    const ende = starte();
    let s = clickSelect(NONE, "n10", big, plain);
    s = clickSelect(s, "n4990", big, shift);
    s = clickSelect(s, "n4995", big, both);
    s = selectAll(s, big);
    for (let i = 0; i < 50; i += 1) s = moveSelect(s, big, -1, shift);
    t.unter("Auswahl", ende(), 200);
    expect(s.ids.length).toBeGreaterThan(4000);
  });
});

describe("Tippen springt zum Namen", () => {
  it("Buchstaben kurz hintereinander ergeben ein Wort, nach einer Pause beginnt es neu", () => {
    const names = ["Anna Berg", "Bernd Huber", "Berta Lenz", "Clara Lenz"];
    let now = 1000;
    const real = Date.now;
    Date.now = () => now;
    try {
      const find = typeAhead<string>((x) => x);
      expect(find({ key: "b" }, names)).toBe("Bernd Huber");
      now += 200;
      expect(find({ key: "e" }, names)).toBe("Bernd Huber");
      now += 200;
      expect(find({ key: "r" }, names)).toBe("Bernd Huber");
      now += 200;
      expect(find({ key: "t" }, names)).toBe("Berta Lenz");
      now += 2000;
      expect(find({ key: "c" }, names)).toBe("Clara Lenz");
      expect(find({ key: "a", ctrlKey: true }, names)).toBeNull();
      expect(find({ key: "Enter" }, names)).toBeNull();
    } finally {
      Date.now = real;
    }
  });
});
