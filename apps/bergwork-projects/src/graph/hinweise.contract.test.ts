// Aufträge, die Microsoft 365 ablehnt, melden sich als gemeinsamer Hinweis (graph/auftrag-hinweis.ts) statt still als
// Marke am Eintrag (Rückmeldung 23.11.2026: die App muss es selbst mitteilen, eine Erklärung außerhalb der App hilft
// niemandem).

import { afterEach, describe, expect, it } from "vitest";
import { ausblenden, getHinweise, resetHinweise } from "../platform/hinweise";
import { hinweiseNachStart, resetAuftragHinweise } from "./auftrag-hinweis";
import { harness } from "./testing";

afterEach(() => {
  resetHinweise();
  resetAuftragHinweise();
});

describe("Hinweise aus der Warteschlange", () => {
  it("Outlook verweigert eine Terminänderung (403): geparkt statt verworfen, Hinweis mit Auswegen, Erneut holt nach", async () => {
    const h = await harness();
    const ev = h.store.getState().events.find((x) => x.graph?.id && x.ownerId === h.store.getState().me && !x.attendeeIds.length && !x.external?.length)!;
    h.mock.inject({ method: "PATCH", path: /\/events\//, status: 403 });
    await h.change((d) => void (d.events.find((x) => x.id === ev.id)!.title = "Wartet auf Freigabe"));
    const [hw] = getHinweise();
    expect(hw).toMatchObject({ key: "auftrag:kalender:zugriff", bereich: "kalender", wer: "it", vonSelbst: true, refs: [ev.id], ziel: { art: "termin" } });
    expect(hw!.aktionen?.map((a) => a.id ?? a.label)).toEqual(["zugriff", "Änderung verwerfen"]);
    // nicht verworfen: wartet, Marke am Termin, lokaler Stand bleibt
    expect(h.sync.queue.ops).toHaveLength(1);
    expect(h.sync.queue.ops[0]).toMatchObject({ paused: "denied" });
    expect(h.store.getState().events.find((x) => x.id === ev.id)!.graph?.conflict?.text).toContain("wartet auf Freigabe");
    // Abrufe holen ihn nicht alle paar Sekunden erneut
    await h.pull();
    expect(h.sync.queue.ops).toHaveLength(1);
    // „Erneut versuchen“ (z. B. nach der Freigabe): geht durch, Hinweis und Marke weg
    await hw!.erneut!();
    expect(h.sync.queue.size).toBe(0);
    expect(getHinweise()).toEqual([]);
    expect(h.store.getState().events.find((x) => x.id === ev.id)!.graph?.conflict).toBeUndefined();
    expect(h.mock.mailbox(h.store.getState().people.find((p) => p.id === h.store.getState().me)!.email).events.get(ev.graph!.id)!.subject).toBe("Wartet auf Freigabe");
  });

  it("„Änderung verwerfen“ nimmt den geparkten Auftrag heraus, der nächste Abruf holt den Stand aus Outlook", async () => {
    const h = await harness();
    const ev = h.store.getState().events.find((x) => x.graph?.id && x.ownerId === h.store.getState().me && !x.attendeeIds.length && !x.external?.length)!;
    h.mock.inject({ method: "PATCH", path: /\/events\//, status: 403, times: 10 });
    await h.change((d) => void (d.events.find((x) => x.id === ev.id)!.title = "Verwerfen"));
    const hw = getHinweise()[0]!;
    await hw.aktionen!.find((a) => a.label === "Änderung verwerfen")!.run!();
    expect(h.sync.queue.size).toBe(0);
    expect(getHinweise()).toEqual([]);
    await h.pull();
    expect(h.store.getState().events.find((x) => x.id === ev.id)!.title).toBe(ev.title);
  });

  it("endgültig abgelehnt (400) bleibt nach einem Neustart sichtbar, mit „Erneut versuchen“ (Gerätespeicher)", async () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const had = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
    try {
      const h = await harness();
      const ev = h.store.getState().events.find((x) => x.graph?.id && x.ownerId === h.store.getState().me && !x.attendeeIds.length && !x.external?.length)!;
      h.mock.inject({ method: "PATCH", path: /\/events\//, status: 400 });
      await h.change((d) => void (d.events.find((x) => x.id === ev.id)!.title = "Weg"));
      expect(getHinweise().map((x) => x.key)).toEqual(["auftrag:kalender:rejected"]);
      expect(mem.get("bw.hinweise.auftraege")).toContain("auftrag:kalender:rejected");
      // Neustart: Hinweise im Speicher weg, aus dem Gerätespeicher wieder da – mit Ausweg
      // (erst das Gemerkte im Speicher vergessen, dann die Liste leeren – sonst räumt der Zuhörer den Gerätespeicher)
      resetAuftragHinweise();
      resetHinweise();
      hinweiseNachStart(h.store.getState(), h.sync.queue);
      const back = getHinweise().find((x) => x.key === "auftrag:kalender:rejected")!;
      expect(back).toMatchObject({ refs: [ev.id], anzahl: 1 });
      expect(back.erneut).toBeTypeOf("function");
      // ausgeblendet: nicht mehr gemerkt
      ausblenden(back.id);
      expect(mem.get("bw.hinweise.auftraege") ?? "").not.toContain("auftrag:kalender:rejected");
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: had, configurable: true, writable: true });
    }
  });

  it("Microsoft gestört: Warnung „wartet“ nach vielen Versuchen, verschwindet, sobald es durchgeht", async () => {
    // Netz dieses Geräts: Planner antwortet 500, solange `down` gilt (500 wiederholt der HTTP-Client bei Änderungen nicht selbst)
    const net = { down: false };
    const h = await harness({
      wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        if (net.down && req.method === "PATCH" && /\/planner\/tasks\//.test(req.url)) return new Response(JSON.stringify({ error: { code: "generalException" } }), { status: 500, headers: { "content-type": "application/json" } });
        return f(input, init);
      }) as typeof fetch,
    });
    const task = h.store.getState().tasks.find((x) => x.graph?.id)!;
    net.down = true;
    await h.change((d) => void (d.tasks.find((x) => x.id === task.id)!.title = "Wartet"));
    const waiting = () => getHinweise().filter((x) => x.key === "auftrag:warten:aufgaben");
    for (let i = 0; i < 20 && !waiting().length; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(waiting()).toHaveLength(1);
    expect(waiting()[0]).toMatchObject({ wer: "microsoft", vonSelbst: true, schwere: "warnung" });
    expect(h.sync.queue.size).toBe(1);
    // Microsoft wieder da
    net.down = false;
    for (let i = 0; i < 60 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
    expect(h.sync.queue.size).toBe(0);
    expect(waiting()).toEqual([]);
  });
});
