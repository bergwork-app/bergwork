// Zahl am Projekt nach dem Update (#267): Florian sprang von 0.1.44 auf 0.1.52, danach fehlten die Zahlen. Nach einem
// Update gilt der Startauszug nicht (domain/digest.ts, andere App-Fassung), die Mails stehen noch als Text aus
// (platform/sections.ts) – die Zahlen kommen dann aus den Selektoren. Hier der Weg der Desktop-App: Schnappschuss mit
// großem Mail-Bereich unter Fassung A speichern, unter Fassung B neu starten, Zahlen beim ersten Bild, nach einem
// Abgleich und nach dem Einlesen der Mails gegen eine frische Rechnung.

import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { StateJournal } from "../platform/types";
import type { State } from "../domain/types";

const mem = vi.hoisted(() => ({ snap: null as string | null, lines: [] as string[], bootRaw: null as string | null, bootLines: null as string[] | null }));

vi.mock("../platform", async (original) => {
  const actual = await original<typeof import("../platform")>();
  const journal: StateJournal = {
    loadSnapshot: async () => mem.snap,
    load: async () => [...mem.lines],
    append: async (ls) => void mem.lines.push(...ls),
    snapshot: async (parts, seq) => {
      mem.snap = parts.join("");
      mem.lines = mem.lines.filter((l) => (JSON.parse(l) as { seq: number }).seq > seq);
    },
    clear: async () => {
      mem.snap = null;
      mem.lines = [];
    },
  };
  const platform = { ...actual.platform, kind: "tauri" as const, caps: { localFiles: false, windowControls: false, reveal: false, mobile: false }, journal, loadState: async () => null, saveState: async () => undefined, files: undefined };
  return {
    ...actual,
    platform,
    takeBootState: () => {
      const raw = mem.bootRaw;
      mem.bootRaw = null;
      return raw;
    },
    takeBootJournal: () => {
      const lines = mem.bootLines;
      mem.bootLines = null;
      return lines;
    },
  };
});

const version = (v: string) => void ((globalThis as { __bergworkAppVersion?: string }).__bergworkAppVersion = v);
const boot = async () => ({ store: await import("./store"), sel: await import("../domain/selectors"), sections: await import("../platform/sections") });
version("0.1.44");
const first = await boot();

const counts = (sel: typeof first.sel, s: State) => Object.fromEntries(s.projects.map((p) => [p.id, sel.openCountOf(s, p.id, "personal").total]));

describe("Zahl am Projekt nach dem Update", () => {
  it("andere App-Fassung, Mails noch nicht gelesen: Zahlen beim ersten Bild, nach Abgleich und nach dem Einlesen wie frisch gerechnet", async () => {
    let { store, sel, sections } = first;
    await store.startDemo();
    // großer Mail-Bereich (ab 500 Einträgen eigene Zeile, beim Start erst bei Bedarf gelesen)
    const big = JSON.parse(JSON.stringify(store.getState())) as State;
    const m = big.mails[0]!;
    for (let i = 0; i < 600; i++) big.mails.push({ ...m, id: `alt${i}`, conversationId: `alt${i}`, done: true });
    store.startReal(big);
    await store.flush();
    const before = counts(sel, store.getState());
    expect(Object.values(before).some((n) => n > 0)).toBe(true);

    mem.bootRaw = mem.snap;
    mem.bootLines = [...mem.lines];
    vi.resetModules();
    version("0.1.52");
    ({ store, sel, sections } = await boot());
    const s1 = store.getState();
    expect(sections.isPending(s1, "mails")).toBe(true);
    const fresh = (s: State) => counts(sel, JSON.parse(JSON.stringify(s)) as State);
    expect(counts(sel, s1)).toEqual(before);
    expect(counts(sel, s1)).toEqual(fresh(s1));
    // Abgleich: Aufgaben, Status und Personen kommen als neue Objekte mit gleichem Inhalt
    store.applyExternal((d) => {
      d.tasks = JSON.parse(JSON.stringify(d.tasks)) as State["tasks"];
      d.buckets = JSON.parse(JSON.stringify(d.buckets)) as State["buckets"];
      d.people = JSON.parse(JSON.stringify(d.people)) as State["people"];
    });
    expect(counts(sel, store.getState())).toEqual(before);
    store.startHydration();
    await store.whenHydrated();
    expect(counts(sel, store.getState())).toEqual(before);
    expect(counts(sel, store.getState())).toEqual(fresh(store.getState()));
  }, 60_000);
});
