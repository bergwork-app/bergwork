// @vitest-environment happy-dom
// #400: Nach dem Neuerzeugen der Android-Activity lief die alte Seite weiter und schrieb ihre überholte Warteschlange
// zurück (`durable_put`); nach dem nächsten Start gingen Aufträge doppelt hinaus. Hier Seiten eines Fensters gegen eine
// Rust-Seite, die wie src-tauri/src/seite.rs urteilt (dort eigene Tests der Regel): Rust vergibt beim Ausliefern der
// Seite eine fortlaufende Nummer, eine ältere Seite löst eine jüngere nie ab.
//
// `invoke` ist hier so angelegt wie in Tauri (scripts/core.js: `Object.defineProperty(__TAURI_INTERNALS__, 'invoke',
// { value })` – nicht beschreibbar, nicht neu definierbar). 4bc3e612a überschrieb es zur Laufzeit und startete deshalb nicht.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Erholung } from "./seite";

type Aufruf = { cmd: string; args?: unknown; headers: Record<string, string> };
type Optionen = { headers?: unknown };

/** Wie Tauri: `invoke` schreibgeschützt; die Optionen gehen wie unter Android über `postMessage` als JSON */
function internalsWieTauri(invoke: (cmd: string, args?: unknown, options?: Optionen) => Promise<unknown>) {
  const internals = {};
  Object.defineProperty(internals, "invoke", {
    value: (cmd: string, args?: unknown, options?: Optionen) => {
      // ipc-protocol.js → processIpcMessage: JSON.stringify; Rust liest options.headers als Zuordnung von Zeichenketten
      const ueberDraht = JSON.parse(JSON.stringify({ options: options ?? {} })) as { options: Optionen };
      return invoke(cmd, args, ueberDraht.options);
    },
  });
  return internals as { invoke: (cmd: string, args?: unknown, options?: Optionen) => Promise<unknown> };
}

/** Rust-Seite im Speicher */
function rustSeite() {
  let naechste = 1;
  const aktuell = new Map<string, number>();
  const ausgefuehrt: Aufruf[] = [];
  const abgewiesen: Aufruf[] = [];
  const ausliefern = (label: string) => {
    const n = naechste++;
    aktuell.set(label, Math.max(aktuell.get(label) ?? 0, n));
    return String(n);
  };
  const fenster = (label: string) =>
    internalsWieTauri(async (cmd, args, options) => {
      const roh = options?.headers;
      // wie tauri `HeaderMap`: nur eine Zuordnung von Zeichenketten
      if (roh !== undefined && (typeof roh !== "object" || roh === null || Array.isArray(roh) || Object.values(roh).some((v) => typeof v !== "string"))) throw new Error("invalid header");
      const headers = Object.fromEntries(Object.entries((roh ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      const n = Number(headers["x-bergwork-seite"]);
      const a = aktuell.get(label);
      if (Number.isFinite(n) && n > 0) {
        if (a !== undefined && n < a) {
          abgewiesen.push({ cmd, args, headers });
          throw "bergwork:seite-abgeloest";
        }
        aktuell.set(label, Math.max(a ?? 0, n));
      }
      ausgefuehrt.push({ cmd, args, headers });
      return null;
    });
  return { ausliefern, fenster, ausgefuehrt, abgewiesen };
}

function erholung(sichtbar: boolean, selbstNeuLaden = true) {
  const e = { sichtbar, selbstNeuLaden, uhr: 1_000_000, neuGeladen: null as number | null, neuLaden: vi.fn(), hinweis: vi.fn(), beimSichtbarwerden: [] as (() => void)[] };
  const api: Erholung = {
    sichtbar: () => e.sichtbar,
    selbstNeuLaden: () => e.selbstNeuLaden,
    wennSichtbar: (f) => void e.beimSichtbarwerden.push(f),
    neuLaden: e.neuLaden,
    hinweis: e.hinweis,
    jetzt: () => e.uhr,
    zuletztNeuGeladen: () => e.neuGeladen,
    merkeNeuGeladen: (at) => void (e.neuGeladen = at),
  };
  return { e, api };
}

/** Eine Seite = frische Module (wie ein neues Laden der WebView), mit ihrem Fenster */
async function seite(fenster: ReturnType<ReturnType<typeof rustSeite>["fenster"]>, nummer: string | null, opts: { erholung?: Erholung } = {}) {
  vi.resetModules();
  const s = await import("./seite");
  s.seiteKennzeichnen({ nummer, erholung: opts.erholung ?? erholung(true).api });
  const t = s.tauriAufruf(fenster)!;
  return { s, invoke: t.invoke, sichern: (m: string) => s.seiteSichern(m, fenster) };
}

afterEach(() => {
  vi.resetModules();
  delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("Nummer je Seite (#400)", () => {
  it("Rotprobe 4bc3e612a: Tauris invoke lässt sich nicht überschreiben – der Aufrufweg startet trotzdem", async () => {
    const rust = rustSeite();
    const main = rust.fenster("main");
    expect(() => {
      "use strict";
      (main as { invoke: unknown }).invoke = () => undefined;
    }).toThrow(TypeError);
    const { s, invoke } = await seite(main, rust.ausliefern("main"));
    await invoke("app_info");
    expect(rust.ausgefuehrt[0].headers["x-bergwork-seite"]).toBe("1");
    expect(s.seiteAbgeloest()).toBe(false);
  });

  it("Kopfzeile kommt über postMessage (JSON) an, auch aus Headers und Paaren; vorhandene bleiben", async () => {
    const rust = rustSeite();
    const main = rust.fenster("main");
    const { invoke } = await seite(main, rust.ausliefern("main"));
    await invoke("a");
    await invoke("b", {}, { headers: { "x-bergwork-seq": "4" } });
    await invoke("c", {}, { headers: new Headers({ "content-type": "application/octet-stream" }) });
    await invoke("d", {}, { headers: [["x-y", "1"]] });
    await invoke("e", {}, { headers: { "X-Bergwork-Seite": "99" } });
    expect(rust.ausgefuehrt.map((a) => a.headers["x-bergwork-seite"])).toEqual(["1", "1", "1", "1", "1"]);
    expect(rust.ausgefuehrt[1].headers["x-bergwork-seq"]).toBe("4");
    expect(rust.ausgefuehrt[2].headers["content-type"]).toBe("application/octet-stream");
    expect(rust.ausgefuehrt[3].headers["x-y"]).toBe("1");
  });

  it("Befund 0.1.100: die alte Seite kann ihre überholte Warteschlange nicht mehr zurückschreiben, und schweigt danach", async () => {
    const rust = rustSeite();
    const altF = rust.fenster("main");
    const altE = erholung(false);
    const alt = await seite(altF, rust.ausliefern("main"), { erholung: altE.api });
    await alt.invoke("durable_put", { key: "bergwork-graph:queue", value: "[2 Aufträge]" });
    const neuF = rust.fenster("main");
    const neu = await seite(neuF, rust.ausliefern("main"));
    await neu.invoke("durable_put", { key: "bergwork-graph:queue", value: "[]" });
    await expect(alt.invoke("durable_put", { key: "bergwork-graph:queue", value: "[2 Aufträge]" })).rejects.toBe("bergwork:seite-abgeloest");
    expect(alt.s.seiteAbgeloest()).toBe(true);
    await expect(alt.invoke("state_append")).rejects.toBe("bergwork:seite-abgeloest");
    expect(rust.abgewiesen.map((a) => a.cmd)).toEqual(["durable_put"]);
    expect(rust.ausgefuehrt.filter((a) => a.cmd === "durable_put").at(-1)?.args).toEqual({ key: "bergwork-graph:queue", value: "[]" });
    expect(altE.e.neuLaden).not.toHaveBeenCalled();
    expect(altE.e.hinweis).not.toHaveBeenCalled();
    expect(neu.s.seiteAbgeloest()).toBe(false);
    await neu.invoke("state_append");
    expect(rust.ausgefuehrt.at(-1)?.cmd).toBe("state_append");
  });

  it("Rotprobe Neuaufbau mitten im Start: ruft die alte Seite erst nach der neuen zum ersten Mal auf, sperrt sie die neue nicht aus", async () => {
    const rust = rustSeite();
    const alt = await seite(rust.fenster("main"), rust.ausliefern("main"), { erholung: erholung(false).api });
    const neu = await seite(rust.fenster("main"), rust.ausliefern("main"));
    await neu.invoke("state_load");
    await expect(alt.invoke("state_load")).rejects.toBe("bergwork:seite-abgeloest");
    await neu.invoke("durable_put");
    expect(neu.s.seiteAbgeloest()).toBe(false);
    expect(rust.abgewiesen.map((a) => a.headers["x-bergwork-seite"])).toEqual(["1"]);
  });

  it("Fenster-Tabs am Desktop sperren sich nicht gegenseitig", async () => {
    const rust = rustSeite();
    const a = await seite(rust.fenster("main"), rust.ausliefern("main"));
    const b = await seite(rust.fenster("projekt-1"), rust.ausliefern("projekt-1"));
    await a.invoke("durable_put");
    await b.invoke("durable_put");
    await a.invoke("state_append");
    expect(rust.abgewiesen).toEqual([]);
  });

  it("sichtbare Seite irrtümlich abgelöst: einmal von selbst neu laden, danach Hinweis – nie stumm", async () => {
    const rust = rustSeite();
    const main = rust.fenster("main");
    const { e, api } = erholung(true);
    const s1 = await seite(main, rust.ausliefern("main"), { erholung: api });
    rust.ausliefern("main");
    await expect(s1.invoke("durable_put")).rejects.toBe("bergwork:seite-abgeloest");
    expect(e.neuLaden).toHaveBeenCalledTimes(1);
    expect(e.hinweis).not.toHaveBeenCalled();
    const z = erholung(true);
    z.e.neuGeladen = e.neuGeladen;
    z.e.uhr = e.uhr + 5_000;
    const s2 = await seite(main, "1", { erholung: z.api });
    await expect(s2.invoke("state_append")).rejects.toBe("bergwork:seite-abgeloest");
    expect(z.e.neuLaden).not.toHaveBeenCalled();
    expect(z.e.hinweis).toHaveBeenCalledTimes(1);
    await expect(s2.invoke("state_append")).rejects.toBe("bergwork:seite-abgeloest");
    expect(z.e.hinweis).toHaveBeenCalledTimes(1);
    z.e.uhr += 31_000;
    await expect(s2.invoke("state_append")).rejects.toBe("bergwork:seite-abgeloest");
    expect(z.e.hinweis).toHaveBeenCalledTimes(2);
  });

  it("Android: nie von selbst neu laden, auch wenn die alte WebView „visible“ meldet – nur der Hinweis", async () => {
    const rust = rustSeite();
    const a = erholung(true, false);
    const alt = await seite(rust.fenster("main"), rust.ausliefern("main"), { erholung: a.api });
    const n = erholung(true, false);
    const neu = await seite(rust.fenster("main"), rust.ausliefern("main"), { erholung: n.api });
    await expect(alt.invoke("durable_put")).rejects.toBe("bergwork:seite-abgeloest");
    expect(a.e.neuLaden).not.toHaveBeenCalled();
    expect(a.e.hinweis).toHaveBeenCalledTimes(1);
    await neu.invoke("durable_put");
    expect(n.e.neuLaden).not.toHaveBeenCalled();
    expect(n.e.hinweis).not.toHaveBeenCalled();
  });

  it("verdeckte Seite: erholt sich erst, wenn sie sichtbar wird", async () => {
    const rust = rustSeite();
    const { e, api } = erholung(false);
    const s = await seite(rust.fenster("main"), rust.ausliefern("main"), { erholung: api });
    rust.ausliefern("main");
    await expect(s.invoke("durable_put")).rejects.toBe("bergwork:seite-abgeloest");
    expect(e.neuLaden).not.toHaveBeenCalled();
    expect(e.beimSichtbarwerden).toHaveLength(1);
    e.sichtbar = true;
    e.beimSichtbarwerden[0]();
    expect(e.neuLaden).toHaveBeenCalledTimes(1);
  });

  it("eine abgelöste Seite sendet nichts an Graph, auch kein Schreiben", async () => {
    const rust = rustSeite();
    const alt = await seite(rust.fenster("main"), rust.ausliefern("main"), { erholung: erholung(false).api });
    const neu = await seite(rust.fenster("main"), rust.ausliefern("main"));
    await expect(alt.sichern("POST")).rejects.toThrow("bergwork:seite-abgeloest");
    await expect(alt.sichern("GET")).rejects.toThrow("bergwork:seite-abgeloest");
    await expect(neu.sichern("PATCH")).resolves.toBeUndefined();
    await expect(neu.sichern("GET")).resolves.toBeUndefined();
  });

  it("Graph-Transport: nach der Abweisung geht keine Anfrage mehr hinaus", async () => {
    const rust = rustSeite();
    const altF = rust.fenster("main");
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = altF;
    const alt = await seite(altF, rust.ausliefern("main"), { erholung: erholung(false).api });
    rust.ausliefern("main");
    const { createGraphHttp } = await import("../graph/http");
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 201 }));
    const http = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "t", fetch: fetchSpy as unknown as typeof fetch, sleep: async () => undefined, maxRetries: 0 });
    await http.request({ method: "POST", path: "/me/sendMail", body: {} }).catch(() => undefined);
    await http.request({ method: "GET", path: "/me" }).catch(() => undefined);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(alt.s.seiteAbgeloest()).toBe(true);
  });

  it("@tauri-apps/api/core über den Shim: invoke trägt die Nummer (beim Bauen umgeleitet, scripts/vite-tauri-core.ts)", async () => {
    const rust = rustSeite();
    const main = rust.fenster("main");
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = main;
    await seite(main, rust.ausliefern("main"));
    const kern = await import("./tauri-core");
    await kern.invoke("plugin:event|listen", { event: "x" });
    expect(rust.ausgefuehrt.at(-1)?.headers["x-bergwork-seite"]).toBe("1");
    // alles andere kommt unverändert aus dem Original
    expect(typeof kern.transformCallback).toBe("function");
    expect(typeof kern.Channel).toBe("function");
  });

  it("ohne Nummer (Entwicklungsserver, Web, Tests) unverändert durchgereicht; ohne Tauri kein Aufrufweg", async () => {
    const rust = rustSeite();
    const main = rust.fenster("main");
    const { invoke, s } = await seite(main, null);
    await invoke("a", {}, { headers: { "x-bergwork-seq": "2" } });
    expect(rust.ausgefuehrt[0].headers).toEqual({ "x-bergwork-seq": "2" });
    expect(s.tauriAufruf(undefined)).toBeUndefined();
    await expect(s.seiteSichern("POST", undefined)).resolves.toBeUndefined();
  });

  it("Desktop (keine Nummer, mehrere Fenster): Argumente und Fehler gehen unverändert durch, nie abgewiesen", async () => {
    // Rotprobe f7095a598 unter Linux: der Handler des Hauptfensters vergab die Nummer des Projektfensters unter `main`
    const rust = rustSeite();
    const main = rust.fenster("main");
    const projekt = rust.fenster("projekt-1");
    const altRust = rustSeite();
    const hauptMit = await seite(altRust.fenster("main"), altRust.ausliefern("main"), { erholung: erholung(true).api });
    altRust.ausliefern("main"); // Projektfenster, unter `main` vermerkt
    await expect(hauptMit.invoke("state_save")).rejects.toBe("bergwork:seite-abgeloest");
    // jetzt am Desktop: keine Nummer
    const a = await seite(main, null);
    const b = await seite(projekt, null);
    await a.invoke("state_save", { x: 1 });
    await b.invoke("durable_put", { key: "k", value: "v" });
    await a.invoke("state_append");
    expect(rust.abgewiesen).toEqual([]);
    expect(rust.ausgefuehrt.map((x) => [x.cmd, x.args, x.headers])).toEqual([
      ["state_save", { x: 1 }, {}],
      ["durable_put", { key: "k", value: "v" }, {}],
      ["state_append", undefined, {}],
    ]);
    expect(a.s.seiteAbgeloest() || b.s.seiteAbgeloest()).toBe(false);
    // Fehler der Rust-Seite kommen unverändert an, auch die Antwort einer Sperre markiert nichts
    const kaputt = internalsWieTauri(async () => {
      throw "Datei gesperrt";
    });
    const k = await seite(kaputt, null);
    await expect(k.invoke("state_save")).rejects.toBe("Datei gesperrt");
    const gesperrt = internalsWieTauri(async () => {
      throw "bergwork:seite-abgeloest";
    });
    const g = await seite(gesperrt, null);
    await expect(g.invoke("state_save")).rejects.toBe("bergwork:seite-abgeloest");
    expect(g.s.seiteAbgeloest()).toBe(false);
  });

  it("Nummer kommt aus der ausgelieferten Seite; Kennzeichnen scheitert nie am Start", async () => {
    document.head.insertAdjacentHTML("afterbegin", '<meta name="bergwork-seite" content="17">');
    try {
      vi.resetModules();
      const s = await import("./seite");
      s.seiteKennzeichnen();
      expect(s.seitenNummer()).toBe("17");
    } finally {
      document.querySelector('meta[name="bergwork-seite"]')?.remove();
    }
    vi.resetModules();
    const s = await import("./seite");
    const qs = vi.spyOn(document, "querySelector").mockImplementation(() => {
      throw new Error("kaputt");
    });
    expect(() => s.seiteKennzeichnen()).not.toThrow();
    qs.mockRestore();
    expect(s.seitenNummer()).toBeNull();
    expect(s.kennzeichnenFehlerAbholen()).toBe("kaputt");
  });
});
