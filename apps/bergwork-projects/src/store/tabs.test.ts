// Tabs rechts neben der Hauptansicht (store/tabs.ts, interne Notiz fenster-tabs-konzept): Öffnen, Schließen,
// Wiederöffnen, Ordnen, eigene Navigation je Tab, Neustart (localStorage je Gerät), Aufräumen gelöschter Projekte.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = new Map<string, string>();
const fakeStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) };

let loaded: typeof import("./tabs") | null = null;
async function load() {
  // Schreiben des vorigen Moduls (Verzögerung 200 ms) nicht in den nächsten Test tragen
  loaded?.flushTabs();
  vi.resetModules();
  vi.stubGlobal("localStorage", fakeStorage);
  // Hauptansicht navigiert über die Adresse: im Test genügt ein Verlauf ohne Wirkung
  vi.stubGlobal("location", { hash: "#/personal/mail", pathname: "/" });
  vi.stubGlobal("history", { state: null, pushState: () => undefined, replaceState: () => undefined, back: () => undefined });
  const nav = await import("./nav");
  const tabs = await import("./tabs");
  loaded = tabs;
  return { nav, tabs };
}

beforeEach(() => storage.clear());
afterEach(() => {
  loaded?.flushTabs();
  loaded = null;
  vi.unstubAllGlobals();
});

describe("Tabs öffnen und schließen", () => {
  it("„In neuem Tab öffnen“ bei geladenem Tab-Modul: der Tab steht im selben Takt da (nicht erst nach import())", async () => {
    const { nav, tabs } = await load();
    void nav.openInTab({ scope: "personal", projectId: "p-a" });
    void nav.openInTab({ scope: "company", projectId: null });
    // ohne await: wer gleich nach dem Klick in die Leiste greift (Ziehen, Rechtsklick), findet beide
    expect(tabs.getTabs().tabs.map((t) => t.nav.projectId ?? t.nav.scope)).toEqual(["p-a", "company"]);
  });

  it("ganzer Ort höchstens einmal: nochmals öffnen holt den Tab nach vorn, mit dem gewünschten Reiter", async () => {
    const { nav, tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" }, { tab: "mail" });
    const b = tabs.openTab({ scope: "company", projectId: null });
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual([a, b]);
    expect(tabs.getTabs().active).toBe(b);
    // Fokus nach rechts (Menü, Knopf, Kürzel)
    expect(nav.getActivePane()?.id).toBe(b);
    const again = tabs.openTab({ scope: "personal", projectId: "p-a" }, { tab: "files" });
    expect(again).toBe(a);
    expect(tabs.getTabs().tabs).toHaveLength(2);
    expect(tabs.getTabs().active).toBe(a);
    expect(tabs.paneOf(a).get().tab).toBe("files");
  });

  it("Ordner-Tab ist immer neu, auch neben dem Tab seines Orts; Reiter Dateien, Auswahl = Ordner", async () => {
    const { tabs } = await load();
    tabs.openTab({ scope: "personal", projectId: "p-a" });
    const f1 = tabs.openTab({ scope: "personal", projectId: "p-a" }, { folder: true, item: "f-1" });
    const f2 = tabs.openTab({ scope: "personal", projectId: "p-a" }, { folder: true, item: "f-1" });
    expect(f1).not.toBe(f2);
    const t = tabs.getTabs().tabs.find((x) => x.id === f1)!;
    expect(t.kind).toBe("folder");
    expect(t.nav).toMatchObject({ projectId: "p-a", tab: "files", item: "f-1" });
  });

  it("Mittelklick (ohne Fokus): Tab kommt ans Ende, der aktive bleibt, der Fokus bleibt links", async () => {
    const { nav, tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" }, { focus: false });
    // erster Tab: wird aktiv (sonst gäbe es keinen), Fokus bleibt in der Hauptansicht
    expect(tabs.getTabs().active).toBe(a);
    expect(nav.getActivePane()).toBeNull();
    const b = tabs.openTab({ scope: "personal", projectId: "p-b" }, { focus: false });
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual([a, b]);
    expect(tabs.getTabs().active).toBe(a);
    expect(nav.getActivePane()).toBeNull();
  });

  it("Schließen: Nachbar wird aktiv; letzter Tab zu → Fokus links; Strg Umschalt T bzw. Rückgängig holen ihn an seine Stelle", async () => {
    const { nav, tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" });
    const b = tabs.openTab({ scope: "personal", projectId: "p-b" });
    const c = tabs.openTab({ scope: "personal", projectId: "p-c" });
    tabs.activateTab(b);
    tabs.closeTab(b);
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual([a, c]);
    expect(tabs.getTabs().active).toBe(c);
    expect(nav.getActivePane()?.id).toBe(c);
    expect(tabs.reopenClosedTab(b)).toBe(b);
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual([a, b, c]);
    expect(tabs.getTabs().active).toBe(b);
    for (const id of [a, b, c]) tabs.closeTab(id);
    expect(tabs.getTabs().tabs).toEqual([]);
    expect(nav.getActivePane()).toBeNull();
    expect(tabs.reopenClosedTab()).toBe(c);
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual([c]);
  });

  it("Umordnen, nächster/voriger, Strg 1 … 9", async () => {
    const { tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" });
    const b = tabs.openTab({ scope: "personal", projectId: "p-b" });
    const c = tabs.openTab({ scope: "personal", projectId: "p-c" });
    tabs.moveTab(c, 0);
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual([c, a, b]);
    tabs.activateTab(b);
    tabs.cycleTab(1);
    expect(tabs.getTabs().active).toBe(c);
    tabs.cycleTab(-1);
    expect(tabs.getTabs().active).toBe(b);
    tabs.nthTab(2);
    expect(tabs.getTabs().active).toBe(a);
    tabs.nthTab(9);
    expect(tabs.getTabs().active).toBe(b);
  });
});

describe("Eigene Navigation je Tab (ein Store, zwei Seiten)", () => {
  it("Auswahl und Reiter gehen an die Seite mit Fokus; die Hauptansicht bleibt, wo sie war", async () => {
    const { nav, tabs } = await load();
    const before = nav.getMainNav();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" }, { tab: "files", item: null });
    nav.selectItem("datei-1");
    expect(tabs.paneOf(a).get().item).toBe("datei-1");
    expect(nav.getNav().item).toBe("datei-1");
    nav.navigate({ tab: "mail" });
    expect(tabs.paneOf(a).get().tab).toBe("mail");
    expect(nav.getMainNav()).toEqual(before);
    // Maustaste Zurück: Verlauf des Tabs
    expect(tabs.tabBack(a)).toBe(true);
    expect(tabs.paneOf(a).get()).toMatchObject({ tab: "files", item: "datei-1" });
    expect(tabs.tabBack(a, true)).toBe(true);
    expect(tabs.paneOf(a).get().tab).toBe("mail");
  });

  it("ein Tab bleibt bei seinem Ort: ein anderes Projekt öffnet die Hauptansicht, der Fokus geht nach links", async () => {
    const { nav, tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" }, { tab: "files" });
    nav.navigate({ projectId: "p-b", tab: "tasks" });
    expect(tabs.paneOf(a).get().projectId).toBe("p-a");
    expect(nav.getActivePane()).toBeNull();
    expect(nav.getMainNav()).toMatchObject({ projectId: "p-b", tab: "tasks" });
  });

  it("ausdrücklich an die eigene Seite (Effekte einer Ansicht), auch wenn die andere den Fokus hat", async () => {
    const { nav, tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" }, { tab: "files", item: null });
    nav.setActivePane(null);
    nav.navigate({ item: "ordner-2" }, { replace: true, pane: tabs.paneOf(a) });
    expect(tabs.paneOf(a).get().item).toBe("ordner-2");
    expect(nav.getMainNav().item).not.toBe("ordner-2");
  });
});

describe("Neustart und Aufräumen", () => {
  it("Tabs, Reihenfolge, aktiver Tab und Breite bleiben nach einem Neustart (localStorage je Gerät)", async () => {
    let { nav, tabs } = await load();
    const a = tabs.openTab({ scope: "personal", projectId: "p-a" }, { tab: "mail" });
    const f = tabs.openTab({ scope: "personal", projectId: null }, { folder: true, item: "dieser-pc" });
    tabs.activateTab(a);
    tabs.setTabsRatio(0.62);
    // schmales Fenster: gerade die Hauptansicht gezeigt
    tabs.showSide("main");
    tabs.flushTabs();
    expect(storage.get(nav.TABS_KEY)).toContain('"tabs":[{');
    ({ nav, tabs } = await load());
    const st = tabs.getTabs();
    expect(st.tabs.map((t) => t.id)).toEqual([a, f]);
    expect(st.tabs[1]).toMatchObject({ kind: "folder", nav: { scope: "personal", projectId: null, tab: "files", item: "dieser-pc" } });
    expect(st.active).toBe(a);
    expect(st.ratio).toBeCloseTo(0.62);
    expect(st.shown).toBe("main");
    // der Merker im Startpfad weiß ohne store/tabs.ts, dass es Tabs gibt
    expect(nav.TABS_KEY).toBe("bergwork-projects:fenster-tabs");
  });

  it("kaputter Eintrag: leer statt Absturz; Breite begrenzt", async () => {
    storage.set("bergwork-projects:fenster-tabs", '{"tabs":[{"id":1},{"id":"x","kind":"place","nav":{"tab":"mail"}}],"ratio":7}');
    const { tabs } = await load();
    expect(tabs.getTabs().tabs.map((t) => t.id)).toEqual(["x"]);
    expect(tabs.getTabs().tabs[0]!.nav).toEqual({ scope: "personal", projectId: null, tab: "mail", item: null });
    expect(tabs.getTabs().ratio).toBe(0.8);
  });

  it("Projekt gelöscht bzw. Zugriff weg: sein Tab schließt (Bereiche bleiben)", async () => {
    const { tabs } = await load();
    tabs.openTab({ scope: "personal", projectId: "p-a" });
    const gone = tabs.openTab({ scope: "personal", projectId: "p-weg" });
    const me = tabs.openTab({ scope: "personal", projectId: null });
    const closed = tabs.pruneTabs(new Set(["p-a"]));
    expect(closed.map((t) => t.id)).toEqual([gone]);
    expect(tabs.getTabs().tabs.map((t) => t.id)).toContain(me);
    expect(tabs.getTabs().tabs).toHaveLength(2);
  });
});
