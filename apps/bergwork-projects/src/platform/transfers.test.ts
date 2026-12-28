// Übertragungen (Rückmeldung 20.11.: beim Herunterladen ist nirgends zu sehen, wie weit die Datei ist):
// Zustand der Liste, Fortschritt gedrosselt, Fehlergrund, Gesamtring, gestreamter Fortschritt aus Graph.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelTransfer, clearFinished, fraction, getTransfers, isCanceled, isUnseenDone, markTransfersSeen, onTransferStart, opensList, removeTransfer, resetTransfers, startTransfer, tracked, TransferCanceled } from "./transfers";
import { createGraphHttp } from "../graph/http";
import { attachmentContent } from "../graph/pull";

beforeEach(() => resetTransfers());
afterEach(() => vi.useRealTimers());

describe("Übertragungsliste", () => {
  it("neueste oben, Fortschritt, fertig mit Pfad und Name aus dem Download-Ordner", () => {
    const a = startTransfer({ name: "Plan.pdf", kind: "download", total: 1000, nodeId: "f1" });
    startTransfer({ name: "Anhang.zip", kind: "attachment" });
    a.progress(250);
    a.done({ path: "C:\\Users\\x\\Downloads\\Plan (2).pdf", name: "Plan (2).pdf" });
    const [second, first] = getTransfers();
    expect(second!.name).toBe("Anhang.zip");
    expect(fraction(second!)).toBeNull();
    expect(first).toMatchObject({ name: "Plan (2).pdf", state: "done", loaded: 1000, path: "C:\\Users\\x\\Downloads\\Plan (2).pdf", nodeId: "f1" });
    expect(fraction(first!)).toBe(1);
  });

  it("Liste klappt nur bei echten Downloads und Uploads auf, nicht beim Laden für eine Vorschau oder bei OneDrive", () => {
    expect(opensList({ kind: "download" })).toBe(true);
    expect(opensList({ kind: "upload" })).toBe(true);
    expect(opensList({ kind: "attachment" })).toBe(true);
    expect(opensList({ kind: "attachment", quiet: true })).toBe(false);
    expect(opensList({ kind: "cloud" })).toBe(false);
    const quiet = startTransfer({ name: "foto.jpg", kind: "attachment", quiet: true });
    expect(getTransfers()[0]).toMatchObject({ id: quiet.id, quiet: true, state: "running" });
    expect(startTransfer({ name: "plan.pdf", kind: "download" })).toBeDefined();
    expect(getTransfers()[0]!.quiet).toBeUndefined();
  });

  it("Fehler mit Grund, danach keine Meldungen mehr", () => {
    const a = startTransfer({ name: "x.pdf", kind: "cloud", total: 10 });
    a.fail(new Error("Error: Netzwerk weg"));
    a.progress(5);
    a.done();
    expect(getTransfers()[0]).toMatchObject({ state: "error", error: "Netzwerk weg", loaded: 0 });
  });

  it("Fortschritt wird gesammelt gemeldet (nicht bei jedem Stück neu zeichnen)", () => {
    vi.useFakeTimers();
    const a = startTransfer({ name: "gross.bin", kind: "download", total: 100 });
    const before = getTransfers();
    for (let i = 1; i <= 50; i++) a.progress(i);
    expect(getTransfers()).toBe(before);
    vi.advanceTimersByTime(150);
    expect(getTransfers()[0]!.loaded).toBe(50);
  });

  it("Start meldet sich (Liste klappt wie im Browser auf); Aufräumen lässt Laufendes stehen", () => {
    const seen: string[] = [];
    const off = onTransferStart((x) => seen.push(x.kind));
    const run = startTransfer({ name: "läuft", kind: "upload" });
    const done = startTransfer({ name: "fertig", kind: "download" });
    done.done();
    off();
    startTransfer({ name: "später", kind: "download" }).fail("x");
    expect(seen).toEqual(["upload", "download"]);
    removeTransfer(run.id);
    expect(getTransfers().some((x) => x.id === run.id)).toBe(true);
    clearFinished();
    expect(getTransfers().map((x) => x.name)).toEqual(["läuft"]);
  });

  it("tracked: Ende und Fehler automatisch", async () => {
    const ok = startTransfer({ name: "a", kind: "download" });
    await tracked(ok, async () => "C:/d/a", (path) => ({ path }));
    const bad = startTransfer({ name: "b", kind: "download" });
    await expect(tracked(bad, async () => { throw new Error("voll"); })).rejects.toThrow("voll");
    expect(getTransfers().map((x) => [x.name, x.state, x.path ?? x.error])).toEqual([["b", "error", "voll"], ["a", "done", "C:/d/a"]]);
  });

  it("behält nur die letzten 30 fertigen", () => {
    for (let i = 0; i < 40; i++) startTransfer({ name: `d${i}`, kind: "download" }).done();
    expect(getTransfers()).toHaveLength(30);
    expect(getTransfers()[0]!.name).toBe("d39");
  });
});

describe("Mail-Anhang aus Graph: Fortschritt beim Empfangen", () => {
  it("meldet Bytes und Gesamtgröße laut content-length, Inhalt unverändert", async () => {
    const bytes = new Uint8Array(3000).map((_, i) => i % 251);
    const fetchFn = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < 3; i++) c.enqueue(bytes.subarray(i * 1000, (i + 1) * 1000));
          c.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-length": "3000", "content-type": "application/pdf" } });
    }) as typeof fetch;
    const http = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", fetch: fetchFn });
    const seen: [number, number | undefined][] = [];
    const b64 = await attachmentContent(http, "me", "m1", "a1", (loaded, total) => seen.push([loaded, total]));
    expect(seen).toEqual([[0, 3000], [1000, 3000], [2000, 3000], [3000, 3000]]);
    expect(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))).toEqual(bytes);
  });
});

describe("Abbrechen", () => {
  beforeEach(() => resetTransfers());

  it("nur mit Abbruch-Weg abbrechbar; danach bleibt der Zustand „abgebrochen“, auch wenn die Arbeit noch fertig meldet", () => {
    let stopped = 0;
    const h = startTransfer({ name: "Plan.pdf", kind: "copy", total: 100, cancel: () => (stopped += 1) });
    const plain = startTransfer({ name: "x", kind: "download" });
    expect(getTransfers().find((t) => t.id === plain.id)!.cancelable).toBeUndefined();
    expect(getTransfers().find((t) => t.id === h.id)!.cancelable).toBe(true);
    cancelTransfer(h.id);
    cancelTransfer(h.id);
    expect(stopped).toBe(1);
    expect(h.canceled).toBe(true);
    h.done();
    h.fail(new Error("spät"));
    const t = getTransfers().find((x) => x.id === h.id)!;
    expect(t.state).toBe("canceled");
    expect(t.cancelable).toBe(false);
    expect(isCanceled(new TransferCanceled())).toBe(true);
  });

  it("fertige Übertragungen lassen sich nicht mehr abbrechen", () => {
    let stopped = 0;
    const h = startTransfer({ name: "a", kind: "download", cancel: () => (stopped += 1) });
    h.done();
    cancelTransfer(h.id);
    expect(stopped).toBe(0);
    expect(getTransfers().find((x) => x.id === h.id)!.state).toBe("done");
  });
});

describe("Übertragungen zwischen Fenstern", () => {
  it("Kopieren/Verschieben gibt das Hauptfenster weiter, gespiegelte Einträge ersetzen sich und klappen die Liste auf", async () => {
    const { setMirrored, sharedTransfers } = await import("./transfers");
    const copy = startTransfer({ name: "Plan.pdf", kind: "copy", total: 100 });
    startTransfer({ name: "Bild.jpg", kind: "download" });
    expect(sharedTransfers().map((t) => t.name)).toEqual(["Plan.pdf"]);
    copy.progress(40);
    const shared = sharedTransfers();
    resetTransfers();
    // im anderen Fenster
    const opened: string[] = [];
    const off = onTransferStart((t) => opened.push(t.name));
    startTransfer({ name: "Eigen.zip", kind: "download" });
    setMirrored(shared);
    expect(getTransfers().map((t) => t.name).sort()).toEqual(["Eigen.zip", "Plan.pdf"]);
    expect(getTransfers().find((t) => t.name === "Plan.pdf")).toMatchObject({ mirrored: true, loaded: 40, total: 100 });
    // nächster Stand: ersetzt, klappt nicht noch einmal auf
    setMirrored(shared.map((t) => ({ ...t, state: "done" as const, loaded: 100 })));
    expect(getTransfers().filter((t) => t.name === "Plan.pdf")).toHaveLength(1);
    expect(opened.filter((n) => n === "Plan.pdf")).toHaveLength(1);
    // gespiegelte Einträge gibt dieses Fenster nicht weiter
    expect(sharedTransfers()).toEqual([]);
    // hier entfernt: kommt mit dem nächsten Stand nicht wieder
    const id = getTransfers().find((t) => t.name === "Plan.pdf")!.id;
    removeTransfer(id);
    setMirrored(shared.map((t) => ({ ...t, state: "done" as const })));
    expect(getTransfers().map((t) => t.name)).toEqual(["Eigen.zip"]);
    expect(opensList({ kind: "copy" })).toBe(true);
    expect(opensList({ kind: "move", quiet: true })).toBe(false);
    off();
  });
});

// #304: „neu fertig“ merkt sich das Modul, nicht der erst bei Bedarf nachgeladene Knopf – ein langsames Nachladen
// (> 3 s nach dem Fertigwerden) verschluckte sonst den Punkt (Vergleichsbild vorher, kalter Start)
describe("Neu fertig (Punkt am Aktivitäten-Knopf)", () => {
  beforeEach(() => {
    resetTransfers();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("bleibt neu, egal wann die Anzeige geladen wird, bis die Liste offen war", () => {
    const h = startTransfer({ name: "2 .eml", kind: "download", outbound: true });
    vi.advanceTimersByTime(1000);
    h.done();
    vi.advanceTimersByTime(60_000); // Knopf erst eine Minute später eingehängt
    expect(getTransfers().filter(isUnseenDone).map((t) => t.name)).toEqual(["2 .eml"]);
    markTransfersSeen();
    expect(getTransfers().some(isUnseenDone)).toBe(false);
    vi.advanceTimersByTime(1000);
    const k = startTransfer({ name: "Plan.pdf", kind: "copy" });
    vi.advanceTimersByTime(1000);
    k.done();
    expect(getTransfers().filter(isUnseenDone).map((t) => t.name)).toEqual(["Plan.pdf"]);
  });

  it("still Mitlaufendes (Vorschau, OneDrive) und Abgebrochenes zählen nicht", () => {
    startTransfer({ name: "vorschau.pdf", kind: "attachment", quiet: true }).done();
    const c = startTransfer({ name: "weg.zip", kind: "download", cancel: () => undefined });
    cancelTransfer(c.id);
    expect(getTransfers().some(isUnseenDone)).toBe(false);
  });
});

