// #318 (Windows-Abnahme U, 0.1.72): Ablage auf diesem Gerät nicht synchronisiert, Projektdateien kommen direkt aus
// Microsoft 365. Beim ersten Abgleich (erste Anmeldung, Neubeginn) gibt es die Projekt-Ablagen noch nicht – sie entstehen
// erst aus seinem Ergebnis, gelesen wurden ihre Dateien bisher erst im nächsten Abgleich (Minutentakt, 1,5–3 min später;
// so lange war der Projektordner leer). Jetzt liest die App direkt nach dem Durchgang nur die Dateien dieser Ablagen
// nach (Rückmeldung 04.12.: kein zweiter voller Durchgang; Pausen und Drosselung wie im Abgleich; Gesamtfrist; erst nach
// dem Durchgang, damit Mails, Termine und Aufgaben nicht warten).

import { afterEach, describe, expect, it } from "vitest";
import { harness } from "./testing";
import { onAppLog } from "../platform/applog";
import { resetThrottle } from "./throttle";
import { getSyncProgress } from "./progress";
import { getActivities } from "../platform/activity";

type H = Awaited<ReturnType<typeof harness>>;
const projektAblagen = (st: { fileRoots: { id: string; kind: string; storage?: unknown }[] }) => new Set(st.fileRoots.filter((r) => r.kind === "project" && r.storage).map((r) => r.id));

/** Alle Anfragen am Mock, Teilanfragen eines $batch einzeln */
function anfragen(h: H): string[] {
  return h.mock.allRequests().flatMap((r) => {
    const teile = (r.body as { requests?: { method: string; url: string }[] } | null)?.requests;
    return /\$batch/.test(r.path) && Array.isArray(teile) ? teile.map((q) => `${q.method} /${q.url.replace(/^\//, "")}`) : [`${r.method} ${r.path}`];
  });
}
/** Ort einer Ablage auflösen (Site, Laufwerke der Site, Ordner per Pfad; graph/pull.ts `resolveStorage`) */
const istOrtAufloesen = (a: string) => /^GET \/sites\/[^/]+:\/sites\/|^GET \/sites\/[^/]+\/drives(\?|$)|^GET \/drives\/[^/]+\/root:\//.test(a);
/** Nachlese der Dateien einer Ablage: Ort auflösen und Ordner auflisten */
const istDateiNachlese = (a: string) => istOrtAufloesen(a) || /^GET \/drives\/[^/]+\/(items\/[^/?]+(\/children)?|root)(\?|$)/.test(a);
const ablagenMitDateien = (h: H) => {
  const s = h.store.getState();
  return [...projektAblagen(s)].filter((id) => s.files.some((f) => f.rootId === id && f.kind === "file" && f.graph?.id));
};
/** $batch mit Ordnerlisten (Teilanfragen …/children) */
const istOrdnerBatch = (url: string, init?: RequestInit) => /\$batch/.test(url) && typeof init?.body === "string" && /\/children/.test(init.body);
/** Protokoll-Abos eines Tests (am Ende abgemeldet) */
const abos: (() => void)[] = [];
/**
 * Netz ab dem Beginn der Nachlese verändern (Zeile „Online-Ablagen neu“). Bis 0.1.73 begann sie erst nach dem Durchgang,
 * jetzt gleich nach der Übernahme neben dessen Schreibaufträgen; `status` zählt nur noch für die Tests, die mitschreiben.
 */
function nachDemDurchgang(): { status: (st: { syncing?: boolean }) => void; fertig: () => boolean } {
  let fertig = false;
  abos.push(onAppLog((_l, text) => void (/\[abgleich\] \d+ Online-Ablagen neu/.test(text) && (fertig = true))));
  return { status: () => undefined, fertig: () => fertig };
}

afterEach(() => {
  resetThrottle();
  for (const off of abos.splice(0)) off();
});

describe("#318 Online-Ablagen: Dateien gleich nach dem ersten Abgleich", () => {
  it("erster Abgleich legt die Projekt-Ablagen an, ihre Dateien sind gleich danach da (ohne auf den nächsten Takt zu warten)", async () => {
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void (text.startsWith("[abgleich]") && lines.push(text)));
    // harness: genau ein Aufruf von syncNow (erster Abgleich der Sitzung)
    const h = await harness({ validate: undefined, onlineRoots: projektAblagen });
    await h.sync.nachleseFertig?.();
    off();
    expect(projektAblagen(h.store.getState()).size).toBeGreaterThan(0);
    expect(ablagenMitDateien(h).length).toBeGreaterThan(0);
    expect(lines.some((l) => /files:root:/.test(l))).toBe(true);
  });

  it("Reihenfolge: die Nachlese beginnt nach der Übernahme (Mails, Termine, Aufgaben warten nicht), aber nicht erst nach den Schreibaufträgen danach", async () => {
    // Windows-Abnahme 0.1.73: die Nachlese begann 146 s nach der Übernahme, so lange liefen 14 Schreibaufträge
    // (Verweise, Einrichtung an neuen Ort, Einstellungen). Hier dauert jeder Schreibauftrag nach der Übernahme 150 ms.
    const folge: string[] = [];
    let uebernommen = false;
    let geschrieben = 0;
    const off = onAppLog((_l, text) => {
      if (/\[abgleich\] erster Abgleich übernommen/.test(text)) ((uebernommen = true), folge.push("übernahme"));
      if (/Online-Ablagen neu/.test(text)) folge.push(/\d+ ms nach der Übernahme/.test(text) ? "nachlese+zeit" : "nachlese");
    });
    // nur der Wechsel „läuft“ → „fertig“ zählt (vor dem ersten Durchgang meldet der Status schon `syncing: false`)
    let lief = false;
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      onStatus: (st) => void (st.syncing ? (lief = true) : lief && ((lief = false), folge.push("durchgang-fertig"))),
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        if (uebernommen && method !== "GET" && !/\$batch/.test(url)) {
          geschrieben += 1;
          await new Promise((r) => setTimeout(r, 150));
        }
        return f(input, init);
      },
    });
    await h.sync.nachleseFertig?.();
    off();
    console.info(`[#318] Reihenfolge: ${folge.join(" → ")}, ${geschrieben} Schreibaufträge nach der Übernahme`);
    expect(geschrieben).toBeGreaterThan(0);
    expect(folge.indexOf("übernahme")).toBeGreaterThanOrEqual(0);
    // Protokoll: wie lange nach der Übernahme, mit Grund
    expect(folge.indexOf("nachlese+zeit")).toBeGreaterThan(folge.indexOf("übernahme"));
    expect(folge.indexOf("nachlese+zeit")).toBeLessThan(folge.indexOf("durchgang-fertig"));
    expect(ablagenMitDateien(h).length).toBeGreaterThan(0);
  });

  it("nur die Dateien der neuen Ablagen kommen dazu: sonst dieselben Anfragen wie ohne Online-Ablagen", async () => {
    const ohne = await harness({ validate: undefined });
    const mit = await harness({ validate: undefined, onlineRoots: projektAblagen });
    await mit.sync.nachleseFertig?.();
    const a = anfragen(ohne);
    const b = anfragen(mit);
    const rest = (xs: string[]) => xs.filter((x) => !istDateiNachlese(x)).length;
    const nachlese = b.filter(istDateiNachlese).length - a.filter(istDateiNachlese).length;
    // eigener Nachweis für den Bericht: vorher/nachher
    console.info(`[#318] Anfragen ohne Online-Ablagen ${a.length}, mit ${b.length}; Nachlese ${nachlese}, übrige ${rest(a)} → ${rest(b)}`);
    expect(nachlese).toBeGreaterThan(0);
    expect(rest(b)).toBe(rest(a));
    // Ort je neuer Ablage höchstens dreimal aufgelöst (Site, Laufwerke, Ordner)
    expect(b.filter(istOrtAufloesen).length - a.filter(istOrtAufloesen).length).toBeLessThanOrEqual(3 * projektAblagen(mit.store.getState()).size);
  });

  it("429 während der Nachlese: Pause statt Ablage für Ablage weiterfragen, Teilstand nicht übernommen", async () => {
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void (text.startsWith("[abgleich]") && lines.push(text)));
    const phase = nachDemDurchgang();
    let gedrosselt = 0;
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      onStatus: phase.status,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (phase.fertig() && istOrdnerBatch(url, init)) {
          gedrosselt += 1;
          return new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "throttled" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "600" } });
        }
        return f(input, init);
      },
    });
    await h.sync.nachleseFertig?.();
    off();
    expect(gedrosselt).toBe(1);
    expect(ablagenMitDateien(h)).toEqual([]);
    expect(lines.some((l) => /Nachlese: \d+ Ablagen im nächsten Takt \(gedrosselt\)/.test(l))).toBe(true);
  }, 20_000);

  it("Gesamtfrist: was danach offen ist, liest der nächste Takt (die Nachlese hält nichts offen)", async () => {
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void (text.startsWith("[abgleich]") && lines.push(text)));
    const phase = nachDemDurchgang();
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      onStatus: phase.status,
      nachleseFristMs: 40,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (phase.fertig() && istOrdnerBatch(url, init)) await new Promise((r) => setTimeout(r, 80));
        return f(input, init);
      },
    });
    const t0 = Date.now();
    await h.sync.nachleseFertig?.();
    off();
    const alle = projektAblagen(h.store.getState()).size;
    const nachFrist = ablagenMitDateien(h).length;
    expect(lines.some((l) => /Nachlese: \d+ Ablagen im nächsten Takt \(Frist\)/.test(l))).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5_000);
    // der nächste Takt liest alle (so viele wie ohne Frist; Ablagen ohne Dateien zählen nicht)
    const ohneFrist = await harness({ validate: undefined, onlineRoots: projektAblagen });
    await ohneFrist.sync.nachleseFertig?.();
    await h.pull();
    console.info(`[#318] Frist: nach der Frist ${nachFrist}, nach dem nächsten Takt ${ablagenMitDateien(h).length}, ohne Frist ${ablagenMitDateien(ohneFrist).length}, Ablagen ${alle}`);
    expect(nachFrist).toBeLessThan(ablagenMitDateien(ohneFrist).length);
    expect(ablagenMitDateien(h)).toEqual(ablagenMitDateien(ohneFrist));
  }, 20_000);

  it("neuer Durchgang während der Nachlese: sie bricht ab und fragt nichts mehr, die Dateien sind trotzdem da", async () => {
    const phase = nachDemDurchgang();
    let zaehlen = false;
    let ordner = 0;
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      onStatus: phase.status,
      nachleseAbwarten: false,
      // Nachlese langsam, damit der nächste Durchgang sicher dazwischenkommt; ab `zaehlen` jede Ordnerliste zählen
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (istOrdnerBatch(url, init)) {
          if (zaehlen) ordner += (String(init!.body).match(/\/children/g) ?? []).length;
          if (phase.fertig()) await new Promise((r) => setTimeout(r, 40));
        }
        return f(input, init);
      },
    });
    // der nächste Durchgang beginnt, während die Nachlese läuft
    zaehlen = true;
    await h.pull();
    await h.sync.nachleseFertig?.();
    const mitUeberschneidung = ordner;
    // Vergleich: derselbe zweite Durchgang, nachdem die Nachlese ganz durchlief
    let vergleich = 0;
    let zaehlen2 = false;
    const v = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (zaehlen2 && istOrdnerBatch(url, init)) vergleich += (String(init!.body).match(/\/children/g) ?? []).length;
        return f(input, init);
      },
    });
    zaehlen2 = true;
    await v.pull();
    console.info(`[#318] Überschneidung: Ordnerlisten ab dem neuen Durchgang ${mitUeberschneidung}, ohne Überschneidung ${vergleich}`);
    expect(vergleich).toBeGreaterThan(0);
    expect(mitUeberschneidung).toBe(vergleich);
    expect(ablagenMitDateien(h)).toEqual(ablagenMitDateien(v));
    // der Abbruch pausiert keine Ablage (alle haben ihre Dateien, kein „ausgelassen“)
    expect(ablagenMitDateien(h).length).toBeGreaterThan(0);
  }, 30_000);

  it("Abbruch nach 2 Ablagen: deren Dateien sind sofort da (vor dem neuen Durchgang), der Rest im nächsten Takt", async () => {
    const phase = nachDemDurchgang();
    let h!: H;
    let fertig = 0;
    let beimStart: string[] | null = null;
    const lines: string[] = [];
    const off = onAppLog((_l, text) => {
      if (!text.startsWith("[abgleich]")) return;
      lines.push(text);
      // die Nachlese hat die zweite Ablage fertig gelesen: jetzt kommt der nächste Durchgang (wie `personenSoon`)
      if (h && /files:root:\S+: \d+ Einträge/.test(text) && (fertig += 1) === 2) void h.sync.syncNow();
    });
    let laeuft = false;
    h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      nachleseAbwarten: false,
      onStatus: (st) => {
        phase.status(st);
        // Stand beim Beginn des zweiten Durchgangs
        if (st.syncing && !laeuft && phase.fertig() && beimStart === null) beimStart = ablagenMitDateien(h);
        laeuft = !!st.syncing;
      },
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (phase.fertig() && istOrdnerBatch(url, init)) await new Promise((r) => setTimeout(r, 60));
        return f(input, init);
      },
    });
    await h.sync.nachleseFertig?.();
    await h.sync.syncNow();
    off();
    expect(fertig).toBeGreaterThanOrEqual(2);
    // die 2 fertigen Ablagen (mit Dateien bzw. leer) stehen schon vor dem zweiten Durchgang im Store
    expect(beimStart).not.toBeNull();
    expect(beimStart!.length).toBeGreaterThan(0);
    expect(lines.some((l) => /Nachlese abgebrochen: 2 Ablagen übernommen, \d+ im nächsten Takt/.test(l))).toBe(true);
  }, 30_000);

  it("2 Ablagen fertig, die 3. hängt über 2 s: die Dateien der ersten 2 sind im Store, der neue Durchgang beginnt in < 3 s", async () => {
    const phase = nachDemDurchgang();
    let fertig = 0;
    let haengt = false;
    let loesen: () => void = () => undefined;
    let zweiterStart = 0;
    let beimStart: string[] = [];
    let laeuft = false;
    let h!: H;
    const off = onAppLog((_l, text) => void (h && /\[abgleich\] files:root:\S+: \d+ Einträge/.test(text) && (fertig += 1)));
    h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      nachleseAbwarten: false,
      onStatus: (st) => {
        phase.status(st);
        if (st.syncing && !laeuft && phase.fertig() && !zweiterStart) ((zweiterStart = Date.now()), (beimStart = ablagenMitDateien(h)));
        laeuft = !!st.syncing;
      },
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        // nach zwei fertigen Ablagen hängt die nächste Ordnerliste, bis der Test sie löst
        if (phase.fertig() && fertig >= 2 && !haengt && istOrdnerBatch(url, init)) {
          haengt = true;
          await new Promise<void>((r) => (loesen = r));
        }
        return f(input, init);
      },
    });
    for (let i = 0; i < 200 && !haengt; i += 1) await new Promise((r) => setTimeout(r, 20));
    expect(haengt).toBe(true);
    const t0 = Date.now();
    const sync = h.sync.syncNow();
    try {
      for (let i = 0; i < 250 && !zweiterStart; i += 1) await new Promise((r) => setTimeout(r, 20));
      expect(zweiterStart - t0).toBeLessThan(3000);
      expect(zweiterStart).toBeGreaterThan(0);
      // die zwei fertigen Ablagen (beide mit Dateien) standen schon vor dem neuen Durchgang im Store
      expect(beimStart.length).toBeGreaterThanOrEqual(2);
    } finally {
      off();
      loesen();
      await sync;
    }
  }, 30_000);

  it("hängende Anfrage der Nachlese: der neue Durchgang beginnt trotzdem nach höchstens etwa 2 s", async () => {
    const phase = nachDemDurchgang();
    let loesen: () => void = () => undefined;
    let haengt = false;
    let zweiterStart = 0;
    let laeuft = false;
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      nachleseAbwarten: false,
      onStatus: (st) => {
        phase.status(st);
        if (st.syncing && !laeuft && phase.fertig() && !zweiterStart) zweiterStart = Date.now();
        laeuft = !!st.syncing;
      },
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (phase.fertig() && !haengt && istOrdnerBatch(url, init)) {
          haengt = true;
          await new Promise<void>((r) => (loesen = r));
        }
        return f(input, init);
      },
    });
    for (let i = 0; i < 100 && !haengt; i += 1) await new Promise((r) => setTimeout(r, 20));
    expect(haengt).toBe(true);
    const t0 = Date.now();
    const sync = h.sync.syncNow();
    try {
      for (let i = 0; i < 250 && !zweiterStart; i += 1) await new Promise((r) => setTimeout(r, 20));
      expect(zweiterStart).toBeGreaterThan(0);
      expect(zweiterStart - t0).toBeLessThan(3000);
    } finally {
      loesen();
      await sync;
    }
  }, 30_000);

  it("nach der Nachlese steht kein Fortschritt „Dateien …“ mehr", async () => {
    const h = await harness({ validate: undefined, onlineRoots: projektAblagen });
    await h.sync.nachleseFertig?.();
    expect(ablagenMitDateien(h).length).toBeGreaterThan(0);
    expect(getSyncProgress().step ?? null).toBeNull();
  });

  it("Minutentakt (60 s, 30 s Pause) während einer langen Nachlese: sie läuft durch, alle Projekt-Ablagen sind vor dem nächsten Durchgang da", async () => {
    // Windows-Abnahme 0.1.73: der Takt brach die Nachlese nach knapp 1 min ab, 1 von 12 Ablagen gelesen, die Datei im
    // Projektordner fehlte noch nach 7 min. Hier maßstäblich: Takt 60 ms, Pause 30 ms, jede Ordnerliste der Nachlese 40 ms.
    const ziel = await harness({ validate: undefined, onlineRoots: projektAblagen });
    await ziel.sync.nachleseFertig?.();
    const erwartet = ablagenMitDateien(ziel);
    expect(erwartet.length).toBeGreaterThan(0);
    const phase = nachDemDurchgang();
    let zweiterStart = 0;
    let beimStart: string[] = [];
    let laeuft = false;
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void (text.startsWith("[abgleich]") && lines.push(text)));
    let h!: H;
    h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      nachleseAbwarten: false,
      takt: { ms: 60, pauseMs: 30 },
      onStatus: (st) => {
        phase.status(st);
        if (st.syncing && !laeuft && phase.fertig() && !zweiterStart) ((zweiterStart = Date.now()), (beimStart = ablagenMitDateien(h)));
        laeuft = !!st.syncing;
      },
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (phase.fertig() && istOrdnerBatch(url, init)) await new Promise((r) => setTimeout(r, 40));
        return f(input, init);
      },
    });
    try {
      for (let i = 0; i < 500 && !zweiterStart; i += 1) await new Promise((r) => setTimeout(r, 20));
      console.info(`[#318] Takt: Projekt-Ablagen mit Dateien beim nächsten Durchgang ${beimStart.length} von ${erwartet.length}`);
      // der Takt kommt wieder, sobald die Nachlese steht
      expect(zweiterStart).toBeGreaterThan(0);
      expect(lines.some((l) => /Nachlese abgebrochen/.test(l))).toBe(false);
      expect(beimStart).toEqual(erwartet);
    } finally {
      off();
      h.sync.stop();
      await h.sync.nachleseFertig?.();
    }
  }, 30_000);

  it("Projekt-Ablagen zuerst, Haupt- und persönliche Ablagen danach – ohne einen Ordner zweimal aufzulisten", async () => {
    const folge: string[] = [];
    let nachlese = false;
    const off = onAppLog((_l, text) => {
      if (/\[abgleich\] \d+ Online-Ablagen neu/.test(text)) nachlese = true;
      const m = nachlese && /\[abgleich\] files:(\S+): \d+ Einträge/.exec(text);
      if (m) folge.push(m[1]);
    });
    // alle Ablagen mit Ort online (wie am Handy): die Hauptablage enthält die Projektordner
    const alle = (st: { fileRoots: { id: string; storage?: unknown }[] }) => new Set(st.fileRoots.filter((r) => r.storage).map((r) => r.id));
    const ordner = new Map<string, number>();
    const h = await harness({
      validate: undefined,
      onlineRoots: alle,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (nachlese && istOrdnerBatch(url, init)) for (const m of String(init!.body).matchAll(/items\/([^/"]+)\/children/g)) ordner.set(m[1], (ordner.get(m[1]) ?? 0) + 1);
        return f(input, init);
      },
    });
    off();
    const s = h.store.getState();
    const art = (id: string) => s.fileRoots.find((r) => r.id === id)?.kind;
    console.info(`[#318] Nachlese-Folge: ${folge.map(art).join(", ")}`);
    const projekte = folge.filter((id) => art(id) === "project");
    expect(projekte.length).toBeGreaterThan(0);
    expect(folge.length).toBeGreaterThan(projekte.length);
    expect(folge.slice(0, projekte.length)).toEqual(projekte);
    expect([...ordner].filter(([, n]) => n > 1)).toEqual([]);
    // dieselben Dateien wie in der Reihenfolge nach Tiefe (Hauptablage zuerst, Projekte herausgeschnitten)
    const v = await harness({ validate: undefined, onlineRoots: alle });
    await v.pull();
    const dateien = (x: H) => x.store.getState().files.filter((f) => f.kind === "file" && f.graph?.id).map((f) => `${f.rootId}:${f.graph!.id}`).sort();
    expect(dateien(h)).toEqual(dateien(v));
  }, 30_000);

  it("ohne neue Online-Ablagen bleibt es bei einem Abgleich ohne Nachlese", async () => {
    const h = await harness({ validate: undefined });
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void (text.startsWith("[abgleich]") && lines.push(text)));
    await h.pull();
    await h.sync.nachleseFertig?.();
    off();
    expect(lines.filter((l) => /\[abgleich\] Start:/.test(l))).toHaveLength(1);
    expect(lines.some((l) => /Online-Ablagen neu/.test(l))).toBe(false);
  });
});

// Windows-Abnahme 0.1.73 (06.12.): nach dem Ende der Nachlese liefen die Schreibaufträge des ersten Abgleichs weiter
// (je 5–11 s, teils PUT 502 mit Wiederholung); die Wache maß ab dem letzten Schritt der Nachlese und meldete „sync ohne
// Fortschritt seit 121 s“, der Aktivitäten-Knopf wurde rot. Maßstäblich: Schreibauftrag 400 ms statt 5–11 s, die Wache
// (2 min) entspricht 1 s.
const WACHE_MS = 1000;
const istSchreiben = (url: string, init?: RequestInit) => (init?.method ?? "GET").toUpperCase() !== "GET" && !/\$batch/.test(url);
/** seit wann der laufende Abgleich ohne Fortschritt ist (Wache, platform/activity.ts) */
const ohneFortschritt = (key = "sync") => {
  const a = getActivities().find((x) => x.key === key && x.state === "running");
  return a ? Date.now() - a.progressAt : 0;
};

describe("#318 Wache und Neustart während der Nachlese (Windows-Abnahme 0.1.73)", () => {
  it("langsame Schreibaufträge mit PUT 502 nach dem Ende der Nachlese: kein „ohne Fortschritt“", async () => {
    const phase = nachDemDurchgang();
    const luecken: number[] = [];
    const versucht = new Set<string>();
    let fehler502 = 0;
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (!phase.fertig() || !istSchreiben(url, init)) return f(input, init);
        luecken.push(ohneFortschritt());
        await new Promise((r) => setTimeout(r, 400));
        // erster Versuch je Adresse: 502 (die Warteschlange wiederholt ihn später)
        if (!versucht.has(url)) {
          versucht.add(url);
          fehler502 += 1;
          return new Response(JSON.stringify({ error: { code: "BadGateway", message: "bad gateway" } }), { status: 502, headers: { "content-type": "application/json" } });
        }
        return f(input, init);
      },
    });
    await h.sync.nachleseFertig?.();
    console.info(`[#318] Wache: ${luecken.length} Schreibaufträge nach der Übernahme (${fehler502}× 502), längste Zeit ohne Fortschritt ${Math.max(...luecken)} ms (Wache maßstäblich ${WACHE_MS} ms)`);
    expect(luecken.length).toBeGreaterThanOrEqual(4);
    expect(fehler502).toBeGreaterThan(0);
    expect(Math.max(...luecken)).toBeLessThan(WACHE_MS);
    expect(ablagenMitDateien(h).length).toBeGreaterThan(0);
  }, 30_000);

  it("ein Schreibauftrag hängt wirklich: die Wache sieht keinen Fortschritt (Meldung bleibt)", async () => {
    const phase = nachDemDurchgang();
    let schreiben = 0;
    let beimHaenger = -1;
    await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (!phase.fertig() || !istSchreiben(url, init)) return f(input, init);
        schreiben += 1;
        if (schreiben === 2) {
          await new Promise((r) => setTimeout(r, 1500));
          beimHaenger = ohneFortschritt();
        }
        return f(input, init);
      },
    });
    console.info(`[#318] Wache: hängender Schreibauftrag, ohne Fortschritt ${beimHaenger} ms`);
    expect(beimHaenger).toBeGreaterThanOrEqual(WACHE_MS);
  }, 30_000);

  it("Neuladen mitten in der Nachlese: die offenen Ablagen kommen beim nächsten Start gleich, nicht erst mit dem vollen Abgleich – kein Ordner doppelt", async () => {
    const ziel = await harness({ validate: undefined, onlineRoots: projektAblagen });
    await ziel.sync.nachleseFertig?.();
    const erwartet = ablagenMitDateien(ziel);
    expect(erwartet.length).toBeGreaterThan(2);
    // erste Sitzung: die Nachlese liest langsam, nach 2 Ablagen wird die App beendet (Netz weg, nichts antwortet mehr)
    const phase = nachDemDurchgang();
    let beendet = false;
    const a = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      nachleseAbwarten: false,
      nachleseFristMs: 3000,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (beendet) throw new TypeError("Failed to fetch");
        if (phase.fertig() && istOrdnerBatch(url, init)) await new Promise((r) => setTimeout(r, 60));
        return f(input, init);
      },
    });
    for (let i = 0; i < 500 && ablagenMitDateien(a).length < 2; i += 1) await new Promise((r) => setTimeout(r, 5));
    const gespeichert = structuredClone(a.store.getState());
    beendet = true;
    a.sync.stop();
    const offen = erwartet.filter((id) => !gespeichert.files.some((f) => f.rootId === id && f.kind === "file" && f.graph?.id));
    expect(offen.length).toBeGreaterThan(0);
    // nächster Start: der volle Abgleich liest Mails vor den Dateien (hier 1 s); die offenen Ablagen sind schon vorher da
    let beiMails = null as string[] | null;
    const ordner = new Map<string, number>();
    // gelesene Ablagen im neuen Start (Protokoll „files:<Ablage>: N Einträge“)
    const gelesen: string[] = [];
    let neu = false;
    abos.push(onAppLog((_l, text) => {
      const m = neu && /\[abgleich\] files:(\S+): \d+ Einträge/.exec(text);
      if (m) gelesen.push(m[1]);
    }));
    neu = true;
    const b = await harness({
      validate: undefined,
      mock: a.mock,
      kv: a.kv,
      initial: gespeichert,
      onlineRoots: projektAblagen,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (istOrdnerBatch(url, init)) for (const m of String(init!.body).matchAll(/items\/([^/"]+)\/children/g)) ordner.set(m[1], (ordner.get(m[1]) ?? 0) + 1);
        if (beiMails === null && /\/me\/mailFolders\?/.test(decodeURIComponent(url))) {
          await new Promise((r) => setTimeout(r, 1000));
          beiMails = [...gelesen];
        }
        return f(input, init);
      },
    });
    const da = beiMails ?? [];
    console.info(`[#318] Neustart: offen ${offen.length}, davon vor den Mails des vollen Abgleichs da ${offen.filter((id) => da.includes(id)).length}`);
    expect(beiMails).not.toBeNull();
    expect(offen.filter((id) => !da.includes(id))).toEqual([]);
    expect(ablagenMitDateien(b)).toEqual(erwartet);
    expect([...ordner].filter(([, n]) => n > 1)).toEqual([]);
  }, 30_000);
});
