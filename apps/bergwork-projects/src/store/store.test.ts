// Zustand: Änderungen ohne Vollkopie (geteilte Struktur) und Rückgängig als Gegenänderung auf den aktuellen Zustand.

import { describe, expect, it } from "vitest";
import type { MailMessage } from "../domain/types";
import { diffToOps } from "../graph/ops";
import { applyPatches, diff, produce } from "./patches";
import { applyExternal, getState, mutate, redo, startDemo, undo, onStateChange } from "./store";

const mail = (id: string): MailMessage => ({ ...getState().mails[0]!, id, subject: id, graph: { id: `g-${id}` } });

describe("mutate", () => {
  it("kopiert nur den geänderten Pfad, der Rest wird geteilt", () => {
    startDemo();
    const before = getState();
    const target = before.mails[1]!;
    mutate("Gelesen", (d) => void (d.mails.find((m) => m.id === target.id)!.read = !target.read));
    const after = getState();
    expect(after).not.toBe(before);
    expect(after.mails).not.toBe(before.mails);
    expect(after.mails[0]).toBe(before.mails[0]);
    expect(after.tasks).toBe(before.tasks);
    expect(after.files).toBe(before.files);
    expect(before.mails[1]!.read).toBe(target.read);
  });

  it("Domänenfunktionen dürfen Teile des Entwurfs mit structuredClone kopieren", () => {
    startDemo();
    const id = getState().tasks[0]!.id;
    mutate("Duplizieren", (d) => {
      const t = d.tasks.find((x) => x.id === id)!;
      d.tasks.push({ ...structuredClone(t), id: "t-kopie" });
    });
    expect(getState().tasks.find((t) => t.id === "t-kopie")?.title).toBe(getState().tasks.find((t) => t.id === id)?.title);
  });

  it("ohne Änderung kein Undo-Schritt und keine Meldung", () => {
    startDemo();
    let calls = 0;
    const off = onStateChange(() => (calls += 1));
    mutate("Nichts", () => undefined);
    off();
    expect(calls).toBe(0);
    expect(undo()).toBeUndefined();
  });
});

describe("Rückgängig", () => {
  it("nimmt nur die eigene Änderung zurück – externe Änderungen dazwischen bleiben (und gehen nicht als Löschung nach M365)", () => {
    startDemo();
    applyExternal((d) => {
      d.mails = [mail("a"), mail("b"), mail("c")];
      for (const m of d.mails) m.read = false;
    });
    mutate("Gelesen", (d) => void (d.mails.find((m) => m.id === "b")!.read = true));
    // aus Microsoft 365: neue Mail vorn, andere Mail geändert, eine gelöscht
    applyExternal((d) => {
      d.mails.unshift(mail("neu"));
      d.mails.find((m) => m.id === "a")!.subject = "Betreff aus Outlook";
      d.mails = d.mails.filter((m) => m.id !== "c");
    });
    const prev = getState();
    expect(undo()).toBe("Gelesen");
    const next = getState();
    expect(next.mails.map((m) => [m.id, m.read, m.subject])).toEqual([
      ["neu", false, "neu"],
      ["a", false, "Betreff aus Outlook"],
      ["b", false, "b"],
    ]);
    // Graph sieht genau die Gegenoperation
    const ops = diffToOps(prev, next);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: "mail.patch", ref: "b" });
    expect(redo()).toBe("Gelesen");
    expect(getState().mails.find((m) => m.id === "b")!.read).toBe(true);
    expect(getState().mails).toHaveLength(3);
  });

  it("Anlegen/Löschen rückgängig trifft den Eintrag per ID, auch wenn sich die Liste verschoben hat", () => {
    startDemo();
    applyExternal((d) => void (d.mails = [mail("a"), mail("b"), mail("c")]));
    mutate("Löschen", (d) => void (d.mails = d.mails.filter((m) => m.id !== "b")));
    applyExternal((d) => void d.mails.unshift(mail("x"), mail("y")));
    undo();
    expect(getState().mails.map((m) => m.id)).toEqual(["x", "y", "a", "b", "c"]);
    mutate("Anlegen", (d) => void d.mails.push(mail("eigen")));
    applyExternal((d) => void d.mails.splice(1, 0, mail("z")));
    undo();
    expect(getState().mails.map((m) => m.id)).toEqual(["x", "z", "y", "a", "b", "c"]);
    // Ein von außen gelöschter Eintrag wird durch Rückgängig nicht wiederbelebt
    mutate("Betreff", (d) => void (d.mails.find((m) => m.id === "a")!.subject = "neu"));
    applyExternal((d) => void (d.mails = d.mails.filter((m) => m.id !== "a")));
    undo();
    expect(getState().mails.some((m) => m.id === "a")).toBe(false);
  });
});

describe("Patches", () => {
  it("Reihenfolge, Felder entfernen, Listen ohne IDs als Wert", () => {
    const a = { list: [{ id: "1" }, { id: "2" }, { id: "3" }], tags: ["x"], opt: 1 as number | undefined };
    const b = { list: [{ id: "3" }, { id: "1" }, { id: "2" }], tags: ["x", "y"], opt: undefined };
    const forward = diff(a, b);
    const { next } = produce(a, (d) => applyPatches(d, forward));
    expect(next.list.map((x) => x.id)).toEqual(["3", "1", "2"]);
    expect(next.tags).toEqual(["x", "y"]);
    expect("opt" in next).toBe(false);
    const { next: back } = produce(next, (d) => applyPatches(d, diff(b, a)));
    expect(back).toEqual(a);
  });
});
