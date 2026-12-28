// Android: localStorage in Dateien spiegeln und beim Start daraus herstellen (durable.ts). Storage wird nachgebaut,
// die Methoden hängen wie in der Webview am Prototyp.

import { describe, expect, it } from "vitest";
import { installDurable, MIRRORED, type DurableApi } from "./durable";

class FakeStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

function setup(files: Record<string, string>, delay = 0) {
  // je Test eine eigene Klasse, damit das Ersetzen der Prototyp-Methoden nicht durchschlägt
  class S extends FakeStorage {}
  const storage = new S();
  const disk = new Map(Object.entries(files));
  const writes: [string, string | null][] = [];
  const api: DurableApi = {
    all: async () => Object.fromEntries(disk),
    put: async (k, v) => {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      writes.push([k, v]);
      v === null ? disk.delete(k) : disk.set(k, v);
    },
  };
  return { storage: storage as unknown as Storage, proto: S.prototype as unknown as Storage, disk, writes, api };
}

const idle = () => new Promise((r) => setTimeout(r, 30));

describe("dauerhafter Speicher (Android)", () => {
  it("erster Start: übernimmt den Webview-Speicher in die Dateien, ändert nichts", async () => {
    const t = setup({});
    t.storage.setItem("bergwork-graph:queue", '[{"id":"op-1"}]');
    t.storage.setItem("bergwork-projects:prefs", "{}");
    expect(await installDurable(t.storage, t.proto, t.api)).toEqual([]);
    await idle();
    expect(Object.fromEntries(t.disk)).toEqual({ "bergwork-graph:queue": '[{"id":"op-1"}]', "bergwork-projects:prefs": "{}", [MIRRORED]: "1" });
  });

  it("nach dem Beenden: die Dateien gelten – verlorene Änderung kommt zurück", async () => {
    const t = setup({ [MIRRORED]: "1", "bergwork-graph:queue": '[{"id":"op-2"}]', "bergwork-projects:notify-targets": '[[1,"#/x"]]' });
    // Webview hat die letzte Änderung verloren (älterer Stand, ein Eintrag fehlt)
    t.storage.setItem("bergwork-graph:queue", "[]");
    expect((await installDurable(t.storage, t.proto, t.api)).sort()).toEqual(["bergwork-graph:queue", "bergwork-projects:notify-targets"]);
    expect(t.storage.getItem("bergwork-graph:queue")).toBe('[{"id":"op-2"}]');
    expect(t.storage.getItem("bergwork-projects:notify-targets")).toBe('[[1,"#/x"]]');
    expect(t.storage.getItem(MIRRORED)).toBeNull();
    // Herstellen schreibt nicht zurück
    await idle();
    expect(t.writes).toEqual([]);
  });

  it("gleicher Stand: keine Änderung (kein Neuladen)", async () => {
    const t = setup({ [MIRRORED]: "1", a: "1" });
    t.storage.setItem("a", "1");
    expect(await installDurable(t.storage, t.proto, t.api)).toEqual([]);
  });

  it("spiegelt setItem, removeItem und clear; schnelle Folgen: nur der letzte Wert, in Reihenfolge", async () => {
    const t = setup({ [MIRRORED]: "1" }, 5);
    await installDurable(t.storage, t.proto, t.api);
    for (let i = 1; i <= 5; i += 1) t.storage.setItem("bergwork-graph:queue", `[${i}]`);
    t.storage.setItem("b", "x");
    t.storage.removeItem("b");
    await idle();
    expect(t.disk.get("bergwork-graph:queue")).toBe("[5]");
    expect(t.disk.has("b")).toBe(false);
    // erster Wert sofort, danach nur noch der letzte (dazwischen zusammengefasst)
    expect(t.writes.filter(([k]) => k === "bergwork-graph:queue").map(([, v]) => v)).toEqual(["[1]", "[5]"]);
    t.storage.setItem("c", "1");
    t.storage.clear();
    await idle();
    expect([...t.disk.keys()]).toEqual([MIRRORED]);
  });

  it("andere Storage-Instanzen (sessionStorage) werden nicht gespiegelt; Schreibfehler halten nichts auf", async () => {
    const t = setup({ [MIRRORED]: "1" });
    const errors: unknown[] = [];
    t.api.put = async () => Promise.reject(new Error("voll"));
    await installDurable(t.storage, t.proto, t.api, (e) => errors.push(e));
    const other = Object.create(t.proto) as Storage & FakeStorage;
    (other as FakeStorage).map = new Map();
    other.setItem("s", "1");
    t.storage.setItem("a", "1");
    await idle();
    expect(t.storage.getItem("a")).toBe("1");
    expect(errors).toHaveLength(1);
  });
});
