import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceText, deviceValue, mergeRefs, rememberScroll, rememberedScroll, setDeviceText, setDeviceValue } from "./remember";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});


// Rückmeldung 20.11.2026: Scrollposition und Aufklappen immer merken
describe("gemerkte Scrollstellen", () => {
  it("je Schlüssel, 0 löscht, gemerkt werden die jüngsten 300; das Fenster behält seine eigenen (24.11.)", async () => {
    const disk = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, String(v)), removeItem: (k: string) => void disk.delete(k) });
    vi.useFakeTimers();
    vi.resetModules();
    const win = await import("./remember");
    win.rememberScroll("mail:list:me:inbox", 812.4);
    win.rememberScroll("sidebar:list", 140);
    expect(win.rememberedScroll("mail:list:me:inbox")).toBe(812);
    expect(win.rememberedScroll("sidebar:list")).toBe(140);
    win.rememberScroll("sidebar:list", 0);
    expect(win.rememberedScroll("sidebar:list")).toBe(0);
    for (let i = 0; i < 320; i += 1) win.rememberScroll(`k${i}`, i + 1);
    // dieses Fenster behält seine Stelle (ui/ansicht.ts) …
    expect(win.rememberedScroll("mail:list:me:inbox")).toBe(812);
    vi.advanceTimersByTime(1000);
    // … gemerkt (nächster Start, neues Fenster) sind nur die jüngsten 300
    vi.resetModules();
    const next = await import("./remember");
    expect(next.rememberedScroll("mail:list:me:inbox")).toBe(0);
    expect(next.rememberedScroll("k319")).toBe(320);
    expect(next.rememberedScroll("k10")).toBe(0);
  });

  it("mergeRefs setzt Funktions- und Objekt-Refs", () => {
    const seen: (string | null)[] = [];
    const obj = { current: null as string | null };
    mergeRefs<string>((el) => seen.push(el), obj, null)("x");
    expect(seen).toEqual(["x"]);
    expect(obj.current).toBe("x");
  });
});

// Ein Helfer für allen Gerätespeicher der Oberfläche (Wahrheitsquellen-Plan Schritt 12)
describe("Gerätespeicher", () => {
  it("JSON-Wert: gleicher Stand → dasselbe Objekt; kaputt → Vorgabe; undefined vergisst", () => {
    setDeviceValue("test:a", { x: 1 });
    expect(deviceValue("test:a", null)).toEqual({ x: 1 });
    expect(deviceValue("test:a", null)).toBe(deviceValue("test:a", null));
    setDeviceText("test:a", "{kaputt");
    expect(deviceValue("test:a", "vorgabe")).toBe("vorgabe");
    setDeviceValue("test:a", undefined);
    expect(deviceText("test:a")).toBeNull();
  });

  it("ohne Speicher (privat, voll): gilt für diese Sitzung, alte Schlüssel bleiben lesbar", () => {
    const real = globalThis.localStorage;
    const store = new Map<string, string>([["pane:alt", "312"]]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    try {
      expect(deviceText("pane:alt")).toBe("312");
      setDeviceText("pane:alt", "400");
      expect(deviceText("pane:alt")).toBe("400");
      setDeviceText("pane:alt", null);
      expect(deviceText("pane:alt")).toBeNull();
    } finally {
      vi.stubGlobal("localStorage", real);
    }
  });
});
