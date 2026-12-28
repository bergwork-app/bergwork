// Florian (Rückmeldung 22.11.2026): Auslöser verlieren nichts, auch nicht nach einem Absturz. Ereignisse laufen im
// Leerlauf (Mail zuordnen bleibt schnell), stehen aber sofort im Journal: Absturz in dieser Sekunde → beim Neustart
// nachgeholt, genau einmal. Plattform mit Journal im Speicher (wie platform/persist.test.ts), Neustart = Module frisch,
// Start aus Schnappschuss + Journal.

import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { StateJournal } from "../../platform/types";

const mem = vi.hoisted(() => ({ snap: null as string | null, lines: [] as string[], bootRaw: null as string | null, bootLines: null as string[] | null }));

vi.mock("../../platform", async (original) => {
  const actual = await original<typeof import("../../platform")>();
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
  // wie die Desktop-App: großer Zustand im Journal (Schnappschuss + Einträge), kein lokaler Dateiabgleich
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

const boot = async () => ({ store: await import("../../store/store"), engine: await import("./engine"), mail: await import("../../domain/mail"), ws: await import("../../domain/workspace") });

// Erster Start beim Sammeln der Datei, nicht im Test: Den ganzen Modulgraphen kalt zu laden ist fast die ganze Laufzeit
// (gedrosselt auf 15 % CPU 19,5 von 24 s, der Rest – Absturz, Neustart, Abarbeiten – 5 s) und lief unter Last auf
// Oracle in den 30-s-Timeout (23.11., fünfmal). Im Test bleibt nur der Neustart (Module schon übersetzt).
const first = await boot();

describe("Auslöser überstehen einen Absturz", () => {
  it("Mail zugeordnet, Absturz vor dem Lauf im Leerlauf → beim Neustart nachgeholt, genau einmal", async () => {
    let { store, engine, mail: mails, ws } = first;
    // Beispieldaten kommen nach frischem Modulstart asynchron: abwarten, sonst liest der Test ggf. den leeren Zustand
    await store.startDemo();
    engine.__test.reset();
    expect(await engine.adoptLegacyRules()).toBe(true);
    const s0 = store.getState();
    const m = s0.mails.find((x) => x.direction === "in" && x.attachments.length > 0 && !x.isDraft && !x.shared && !x.archivedFolderId)!;
    store.mutate("frei", (d) => void (d.conversations[m.conversationId] = undefined as unknown as string));
    await store.flush();

    // Der Leerlauf kommt nie: die App stürzt vorher ab (keine Takte mehr, auch kein reguläres Speichern)
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const off = store.onStateChange(engine.__test.onChange);
      store.mutate("Zuordnen", (d) => mails.assignConversation(d, m.conversationId, "p-sonnenhain"));
      for (let i = 0; i < 300; i++) await null;
      off();
      // sofort eingetragen und im Journal – ohne dass der Lauf schon war
      expect(store.getState().automationQueue).toHaveLength(1);
      expect(store.getState().files.some((f) => f.sourceMailId === m.id)).toBe(false);
      expect(mem.lines.some((l) => l.includes("automationQueue"))).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }

    // Neustart: frische Module, Zustand aus Schnappschuss + Journal. Vorher den Nachlade-Import der alten Engine
    // (engine.ts lädt beim Modulstart `graph/boot` nach) fertig werden lassen: läuft er beim Zurücksetzen noch,
    // blockiert er sich im Modul-Runner mit dem Neu-Import von store – der hing unter Last für immer (24.11.: 11 von 96
    // Läufen, 8 Kopien parallel + Last; jedes Mal war `graph/boot` beim Absturz noch unterwegs). Nur Testumgebung:
    // die App setzt keine Module zurück.
    await import("../../graph/boot");
    mem.bootRaw = mem.snap;
    mem.bootLines = [...mem.lines];
    vi.resetModules();
    ({ store, engine, mail: mails, ws } = await boot());
    const s1 = store.getState();
    expect(s1.conversations[m.conversationId]).toBe("p-sonnenhain");
    expect(s1.automationQueue).toHaveLength(1);
    engine.__test.reset();

    await engine.drainQueue();
    const filed = () => store.getState().files.filter((f) => f.kind === "file" && f.sourceMailId === m.id && !f.trashedAt);
    const runs = () => (store.getState().automationRuns ?? []).filter((r) => r.automationId === ws.ATTACHMENTS_AUTOMATION);
    expect(filed().length).toBeGreaterThan(0);
    expect(runs()).toHaveLength(1);
    expect(runs()[0]!.status, runs()[0]!.error).toBe("ok");
    expect(store.getState().automationQueue ?? []).toEqual([]);
    // genau einmal: nochmal abarbeiten ändert nichts
    const count = filed().length;
    await engine.drainQueue();
    expect(filed()).toHaveLength(count);
    expect(runs()).toHaveLength(1);
  });
});
