// Sichtbarkeit der App über alle Fenster (platform/app-visible.ts): Hauptfenster verborgen, ein Projektfenster sichtbar
// → sichtbar; das letzte sichtbare Fenster geht → verborgen; wieder eins sichtbar → Zuhörer (sofort pulsen).

import { afterEach, describe, expect, it, vi } from "vitest";
import { appVisible, noteWindowVisible, onAppShown, recheck, resetAppVisible } from "./app-visible";

let state: "visible" | "hidden" = "hidden";
vi.stubGlobal("document", { get visibilityState() { return state; }, addEventListener() {} });
afterEach(() => resetAppVisible());

describe("App sichtbar", () => {
  it("Hauptfenster verborgen: sichtbar, solange ein Projektfenster sichtbar ist", async () => {
    state = "hidden";
    expect(await appVisible()).toBe(false);
    noteWindowVisible("projekt-1", true);
    expect(await appVisible()).toBe(true);
    noteWindowVisible("projekt-1", false);
    expect(await appVisible()).toBe(false);
  });

  it("wieder sichtbar (Projektfenster oder Hauptfenster): Zuhörer einmal, nicht bei jedem Nachsehen", async () => {
    state = "hidden";
    const shown = vi.fn();
    const off = onAppShown(shown);
    await recheck();
    noteWindowVisible("projekt-1", true);
    await recheck();
    await recheck();
    expect(shown).toHaveBeenCalledTimes(1);
    noteWindowVisible("projekt-1", false);
    await recheck();
    state = "visible";
    await recheck();
    expect(shown).toHaveBeenCalledTimes(2);
    off();
    state = "hidden";
    await recheck();
    state = "visible";
    await recheck();
    expect(shown).toHaveBeenCalledTimes(2);
  });
});
