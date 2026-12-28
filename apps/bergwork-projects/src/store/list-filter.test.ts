// „Meine/Alle“ der Projektleiste ist ein Filter und gilt je Gerät (Rückmeldung 24.11.2026: am Handy oft „Meine“, am PC
// „Alle“). Der frühere Kontowert gilt, bis das Gerät selbst wählt, und bleibt unangetastet.

import { describe, expect, it, vi } from "vitest";
import { accountPrefs } from "../domain/account-prefs";
import { getListFilter, setListFilter } from "./nav";
import { deviceText, setDeviceText, uiKey } from "../ui/remember";

describe("Filter der Projektleiste je Gerät", () => {
  it("früherer Kontowert gilt bis zur eigenen Wahl; danach ändert ein anderes Gerät (Konto) nichts mehr", () => {
    setDeviceText(uiKey("list-filter"), null);
    accountPrefs().set("bergwork:list-filter", "company");
    expect(getListFilter()).toBe("company");
    setListFilter("personal");
    expect(getListFilter()).toBe("personal");
    expect(deviceText(uiKey("list-filter"))).toBe("personal");
    // Kontowert bleibt stehen (ältere Fassungen lesen ihn), wirkt hier aber nicht mehr
    expect(accountPrefs().get("bergwork:list-filter")).toBe("company");
    accountPrefs().set("bergwork:list-filter", "company");
    expect(getListFilter()).toBe("personal");
  });

  it("gleiche Wahl wie der Kontowert: wird trotzdem fürs Gerät gemerkt", () => {
    setDeviceText(uiKey("list-filter"), null);
    accountPrefs().set("bergwork:list-filter", "company");
    setListFilter("company");
    expect(deviceText(uiKey("list-filter"))).toBe("company");
    accountPrefs().set("bergwork:list-filter", "personal");
    expect(getListFilter()).toBe("company");
  });
});

describe("Personenwahl des zweiten Elements (Rückmeldung 24.11.2026)", () => {
  it("Wahl schaltet das zweite Element ein; nach einem Neustart steht es wieder auf „Alle“, der Filter bleibt je Gerät", async () => {
    setDeviceText(uiKey("list-filter"), "personal");
    const nav = await import("./nav");
    nav.showListOf("p-anna");
    expect(nav.currentListPerson()).toBe("p-anna");
    expect(getListFilter()).toBe("company");
    expect(deviceText(uiKey("list-filter"))).toBe("company");
    // Neustart: Module neu laden – die gewählte Person ist weg (der Filter je Gerät: Tests oben)
    vi.resetModules();
    const fresh = await import("./nav");
    expect(fresh.currentListPerson()).toBeNull();
  });
});
