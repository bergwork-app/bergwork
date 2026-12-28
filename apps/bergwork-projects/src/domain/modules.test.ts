// Verallgemeinerung Paket 7: Programme (Module) des Unternehmens und ausgeblendete Reiter einer Person.
// Nicht genutzte Module: kein Reiter, keine Verknüpfung neuer Projekte, keine Suche, keine Stempeluhr.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import type { State } from "./types";
import { hiddenTabs, moduleOn, modulesFromCaps, setModule, setTabHidden, tabEnabled, tabVisible, withModules } from "./modules";
import { instantiate } from "./templates";
import { linksFor } from "./workspace";
import { timeTrackingEnabled } from "./onboarding";
import { searchAll } from "./search";
import { migrateState } from "./status";
import { allTabsFor, setTabFilter, tabsFor } from "../store/nav";

describe("Module des Unternehmens", () => {
  it("ohne Entscheidung: an; Vorschlag aus der Lizenz; eigene Entscheidung gewinnt; null = wieder Vorschlag", () => {
    const s = seed();
    expect(["tasks", "chat", "notes", "time", "insights"].every((m) => moduleOn(s, m as "tasks"))).toBe(true);
    s.graph = { pending: 0, available: modulesFromCaps({ tasks: null, teams: false, chats: false, onenote: false }) };
    expect([moduleOn(s, "tasks"), moduleOn(s, "chat"), moduleOn(s, "notes"), moduleOn(s, "time")]).toEqual([false, false, false, true]);
    setModule(s, "notes", true);
    expect(moduleOn(s, "notes")).toBe(true);
    setModule(s, "notes", null);
    expect(moduleOn(s, "notes")).toBe(false);
    expect(s.setup!.modules).toBeUndefined();
  });

  it("Notes aus: kein Reiter, keine OneNote-Verknüpfung neuer Projekte (auch wenn verlangt), keine Notizen in der Suche", () => {
    const s = seed();
    setModule(s, "notes", false);
    expect(tabEnabled(s, "notes")).toBe(false);
    expect(linksFor(s, null).notes).toBe("none");
    expect(withModules(s, { outlook: "owner", sharedMailbox: false, channel: true, notes: "notebook" }).notes).toBe("none");
    const before = s.notebooks.length;
    const id = instantiate(s, { templateId: "tpl-verm", name: "Ohne OneNote", number: "26-050", ownerId: s.me, links: { outlook: "owner", sharedMailbox: false, channel: true, notes: "notebook" } });
    expect(s.notebooks).toHaveLength(before);
    expect(s.projects.find((p) => p.id === id)!.notebookId).toBe("");
    expect(searchAll(s, "a", { kinds: ["note"] })).toEqual([]);
  });

  it("Chat aus: kein Kanal; Stempeluhr aus: keine Zeitleiste für niemanden", () => {
    const s = seed();
    setModule(s, "chat", false);
    setModule(s, "time", false);
    const id = instantiate(s, { templateId: null, name: "Ohne Teams", number: "26-051", ownerId: s.me, links: { outlook: "none", sharedMailbox: false, channel: true, notes: "none" } });
    expect(s.channels.some((c) => c.projectId === id)).toBe(false);
    expect(timeTrackingEnabled(s)).toBe(false);
  });

  it("Reiter je Bereich passen sich an (Projekt, Persönlich, Unternehmen), nie leer", () => {
    const s = seed();
    setModule(s, "notes", false);
    setModule(s, "insights", false);
    setTabFilter((t) => tabVisible(s, t));
    try {
      expect(tabsFor({ scope: "personal", projectId: "p-sonnenhain" })).toEqual(allTabsFor({ scope: "personal", projectId: "p" }).filter((t) => t !== "notes" && t !== "insights"));
      expect(tabsFor({ scope: "company", projectId: null })).not.toContain("notes");
      setTabFilter(() => false);
      expect(tabsFor({ scope: "company", projectId: null }).length).toBeGreaterThan(0);
    } finally {
      setTabFilter(() => true);
    }
  });
});

describe("Reiter einer Person", () => {
  it("ausblenden und wieder einblenden; Dateien bleibt immer; ohne eigene Einrichtung bleibt die Stempeluhr an", () => {
    const s = seed();
    delete s.personalSetup?.[s.me];
    expect(timeTrackingEnabled(s)).toBe(true);
    setTabHidden(s, "contacts", true);
    setTabHidden(s, "files", true);
    expect(hiddenTabs(s)).toEqual(["contacts"]);
    expect(tabVisible(s, "contacts")).toBe(false);
    expect(tabVisible(s, "files")).toBe(true);
    expect(timeTrackingEnabled(s)).toBe(true);
    // nur für diese Person
    expect(hiddenTabs(s, "u-jana")).toEqual([]);
    setTabHidden(s, "contacts", false);
    expect(s.personalSetup![s.me]!.hiddenTabs).toBeUndefined();
  });
});

describe("Agentur-Mandant und Migration", () => {
  it("Agentur nutzt kein OneNote: kein Notes-Reiter", () => {
    const a = seedAgentur();
    expect(moduleOn(a, "notes")).toBe(false);
    expect(tabVisible(a, "notes")).toBe(false);
    expect(tabVisible(a, "chat")).toBe(true);
  });

  it("älterer Stand ohne Module/Benennung lädt unverändert (alles an, keine Felder erfunden)", () => {
    const old = seed() as State;
    delete old.setup!.modules;
    const s = migrateState(structuredClone(old));
    expect(s.setup!.modules).toBeUndefined();
    expect(["tasks", "chat", "notes", "time", "insights"].every((m) => moduleOn(s, m as "tasks"))).toBe(true);
  });
});
