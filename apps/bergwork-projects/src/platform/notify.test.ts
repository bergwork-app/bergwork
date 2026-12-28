// Handy-App: Antippen einer Meldung springt zum Ziel. Das System gibt nur die Kennung zurück, das Ziel merkt sich die
// Seite beim Melden bzw. Planen (notify.ts `rememberTargets`, `openTapped`).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { platform } from ".";
import { openTapped, openTarget, rememberTargets, systemNotify, targetOf, notifyId } from "./notify";
import { onAppLog } from "./applog";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}

describe("Antippen einer Meldung (Handy)", () => {
  let hash = "";
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    hash = "";
    vi.stubGlobal("location", { get hash() { return hash; }, set hash(v: string) { hash = v; } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete platform.notifications;
  });

  it("merkt Ziele je Kennung, neueste gewinnt, höchstens 200", () => {
    rememberTargets([{ id: 1, href: "#/a" }, { id: 2, href: "#/b" }]);
    rememberTargets([{ id: 1, href: "#/a2" }]);
    expect(targetOf(1)).toBe("#/a2");
    expect(targetOf(2)).toBe("#/b");
    expect(targetOf(3)).toBeNull();
    rememberTargets(Array.from({ length: 205 }, (_, i) => ({ id: 1000 + i, href: `#/n${i}` })));
    expect(targetOf(2)).toBeNull();
    expect(targetOf(1004)).toBeNull();
    expect(targetOf(1005)).toBe("#/n5");
    expect(targetOf(1204)).toBe("#/n204");
  });

  it("sofortige Meldung am Handy merkt ihr Ziel; Abholen springt dorthin, einmal", async () => {
    let tapped: number | null = null;
    const shown: number[] = [];
    platform.notifications = {
      permission: async () => "granted",
      show: async (n) => void shown.push(n.id),
      schedule: async (items) => items.length,
      take: async () => {
        const id = tapped;
        tapped = null;
        return id;
      },
    };
    systemNotify({ tag: "bergwork-mail-m1", title: "Neue Mail", body: "Hallo", href: "#/personal/mail?item=m1" });
    expect(shown).toEqual([notifyId("bergwork-mail-m1")]);
    await openTapped();
    expect(hash).toBe("");
    tapped = notifyId("bergwork-mail-m1");
    await openTapped();
    expect(hash).toBe("#/personal/mail?item=m1");
    hash = "#/personal/tasks";
    await openTapped();
    expect(hash).toBe("#/personal/tasks");
  });

  it("unbekannte Kennung: nachgerechnetes Ziel oder bleibt, wo es ist; Fehler: bleibt", async () => {
    platform.notifications = { permission: async () => "granted", show: async () => undefined, schedule: async () => 0, take: async () => 42 };
    await openTapped();
    expect(hash).toBe("");
    await openTapped((id) => (id === 42 ? "#/personal/tasks?item=t1" : null));
    expect(hash).toBe("#/personal/tasks?item=t1");
    hash = "";
    platform.notifications.take = async () => Promise.reject(new Error("weg"));
    await openTapped();
    expect(hash).toBe("");
  });

  it("Windows: Klick auf einen Toast springt zum Ziel und steht im Protokoll, ohne Ziel auch (Q 27.11.)", () => {
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    rememberTargets([{ id: 77, href: "#/personal/tasks" }]);
    openTarget(77);
    openTarget(78);
    off();
    expect(hash).toBe("#/personal/tasks");
    expect(lines.filter((l) => l.includes("[meldung]"))).toEqual(["[meldung] Meldung 77 geklickt, Ziel gefunden", "[meldung] Meldung 78 geklickt, Ziel unbekannt"]);
  });
});
