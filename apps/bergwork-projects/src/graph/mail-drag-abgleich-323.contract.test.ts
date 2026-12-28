// #323 (Windows-Abnahme 0.1.73, Schritt A): Zwei Mails aus einer Verlauf-Zeile in den Explorer gezogen, der Ordner
// blieb leer. app.log: die Nachlese endete, der wartende Abgleich („wieder sichtbar“) begann, im selben Augenblick
// `phase=prepare`; 6 s später `released-or-canceled`. In 0.1.72 (Abgleich ruhig) war das Vorbereiten nach unter 4 s
// fertig. Das Vorbereiten (Original-MIME je Mail, `GET …/messages/{id}/$value`) teilt sich mit einem gleichzeitig
// beginnenden Abgleich die Leitung, die Outlook-Ampel (vier Plätze je Postfach, der Reihe nach) und den einen JS-Thread,
// der jede Antwort des Abgleichs verarbeitet. Windows bekommt das Ziehen erst nach dem Vorbereiten; dauert es länger, als
// die Maus gedrückt ist, ist das Ziehen verloren.
//
// Modell hier: jede Antwort an den Abgleich kostet den JS-Thread `VERARBEITUNG_MS` (langsamer Bürorechner, großer
// Bestand), die Leitung hat Ping. Ein Abgleich, der von selbst beginnt, wartet jetzt auf das Ende des Ziehens.

import { afterEach, describe, expect, it } from "vitest";
import { harness } from "./testing";
import { resetThrottle } from "./throttle";
import { createMailboxGate } from "./mailbox-gate";
import { onAppLog } from "../platform/applog";
import { exportMailPaths } from "../features/mail/dragOut";
import { ziehenBeginnt, ziehenLaeuft } from "../platform/hinausziehen-vorrang";
import { readableShareSource } from "../domain/mail-share";
import type { State } from "../domain/types";

const abos: (() => void)[] = [];
afterEach(() => {
  resetThrottle();
  for (const off of abos.splice(0)) off();
});

/** Ping der Abnahme (55 ms) */
const PING_MS = 55;
/** JS-Thread je Antwort an den Abgleich (Verarbeiten, Übernehmen) */
const VERARBEITUNG_MS = 60;

const urlOf = (input: RequestInfo | URL) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const istOriginal = (url: string) => /\/messages\/[^/?]+\/\$value/.test(url);
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** warten, bis `cond` gilt, höchstens `ms` (nach Uhr, nicht nach Durchläufen: der JS-Thread ist zeitweise belegt) */
async function bis(cond: () => boolean, ms: number) {
  const ende = Date.now() + ms;
  while (!cond() && Date.now() < ende) await warte(5);
}
const besetzt = (ms: number) => {
  const bis = Date.now() + ms;
  while (Date.now() < bis) {
    /* JS-Thread belegt */
  }
};

/** Netz mit Ping; Antworten an den Abgleich belegen danach den JS-Thread */
function langsamesNetz(an: () => boolean) {
  return (f: typeof fetch): typeof fetch =>
    async (input, init) => {
      if (!an()) return f(input, init);
      await warte(PING_MS);
      const res = await f(input, init);
      if (!istOriginal(urlOf(input))) besetzt(VERARBEITUNG_MS);
      return res;
    };
}

function zweiMails(s: State) {
  const mails = s.mails.filter((m) => m.graph?.id && !m.isDraft && readableShareSource(s, m)).slice(0, 2);
  expect(mails.length).toBe(2);
  return mails;
}

/** Protokoll mitlesen */
function protokoll(): string[] {
  const zeilen: string[] = [];
  abos.push(onAppLog((_l, text) => void zeilen.push(text)));
  return zeilen;
}

describe("#323 Mails hinausziehen, während ein Abgleich von selbst beginnt", () => {
  // Die Dauer steht als Messwert im Testprotokoll: im Node-Modell schwankt sie mit der Nacharbeit des vorigen Durchgangs
  // (Anhänge, Warteschlange) stärker als der Unterschied; geprüft wird, dass während des Ziehens kein Abgleich beginnt
  it("Takt während des Ziehens: der Abgleich beginnt erst nach dem Ziehen", async () => {
    let netz = false;
    let lief = false;
    const h = await harness({ validate: undefined, takt: { ms: 20, pauseMs: 0 }, wrapFetch: langsamesNetz(() => netz), onStatus: (st) => void (st.syncing && ziehenLaeuft() && (lief = true)) });
    const zeilen = protokoll();
    try {
      // Takt-Abgleiche laufen: in einer Pause zwischen zwei Durchgängen beginnt das Ziehen, ab da mit Ping und Last
      await bis(() => h.sync.status().syncing, 1000);
      await bis(() => !h.sync.status().syncing, 2000);
      expect(h.sync.status().syncing).toBe(false);
      netz = true;
      const ende = ziehenBeginnt();
      const t0 = Date.now();
      const s = h.store.getState();
      const paths = await exportMailPaths(s, zweiMails(s), h.sync.transport, async (name) => `C:\\temp\\${name}`, () => false);
      const dauer = Date.now() - t0;
      // die Maus ist noch gedrückt (Windows zieht), der Takt kommt weiter
      await warte(100);
      const waehrend = lief;
      netz = false;
      ende();
      console.info(`[#323] Vorbereiten von 2 Mails bei laufendem Takt: ${dauer} ms, Abgleich während des Ziehens: ${waehrend ? "ja" : "nein"}`);
      expect(paths.length).toBe(2);
      expect(waehrend).toBe(false);
      expect(zeilen.some((z) => /Abgleich \(Takt\) wartet auf das Ziehen/.test(z))).toBe(true);
      // nach dem Ziehen beginnt er
      await bis(() => h.sync.status().syncing, 2000);
      expect(h.sync.status().syncing).toBe(true);
    } finally {
      h.sync.stop();
      await bis(() => !h.sync.status().syncing, 4000);
    }
  }, 30_000);

  it("Abgleich, der auf die Nachlese wartet (wie „wieder sichtbar“): endet die Nachlese während des Ziehens, beginnt er erst danach", async () => {
    let langsam = false;
    let lief = false;
    const projektAblagen = (st: State) => new Set(st.fileRoots.filter((r) => r.kind === "project" && r.storage).map((r) => r.id));
    const zeilen = protokoll();
    const h = await harness({
      validate: undefined,
      onlineRoots: projektAblagen,
      nachleseAbwarten: false,
      takt: { ms: 20, pauseMs: 0 },
      onStatus: (st) => void (st.syncing && ziehenLaeuft() && (lief = true)),
      // Nachlese: Ordnerlisten brauchen etwas, damit der Takt auf sie wartet
      wrapFetch: (f) => async (input, init) => {
        if (langsam && /\$batch/.test(urlOf(input)) && typeof init?.body === "string" && /\/children/.test(init.body)) await warte(80);
        return f(input, init);
      },
    });
    let ende: (() => void) | undefined;
    try {
      langsam = true;
      await bis(() => zeilen.some((z) => /wartet auf die Nachlese/.test(z)), 3000);
      expect(zeilen.some((z) => /Abgleich \(Takt\) wartet auf die Nachlese/.test(z))).toBe(true);
      expect(h.sync.status().syncing).toBe(false);
      // Ziehen beginnt, während die Nachlese noch liest; sie endet währenddessen
      ende = ziehenBeginnt();
      const s = h.store.getState();
      const t0 = Date.now();
      await exportMailPaths(s, zweiMails(s), h.sync.transport, async (name) => `C:\\temp\\${name}`, () => false);
      const dauer = Date.now() - t0;
      await h.sync.nachleseFertig?.();
      await warte(50);
      const waehrend = lief;
      ende();
      ende = undefined;
      console.info(`[#323] Nachlese endet während des Ziehens: Vorbereiten ${dauer} ms, Abgleich während des Ziehens: ${waehrend ? "ja" : "nein"}`);
      expect(waehrend).toBe(false);
      expect(zeilen.some((z) => /Abgleich \(Takt\) wartet auf das Ziehen/.test(z))).toBe(true);
      expect(zeilen.some((z) => /Nachlese fertig: Abgleich \(Takt\) beginnt/.test(z))).toBe(false);
      await bis(() => h.sync.status().syncing, 2000);
      expect(h.sync.status().syncing).toBe(true);
    } finally {
      ende?.();
      h.sync.stop();
      await bis(() => !h.sync.status().syncing, 4000);
      await h.sync.nachleseFertig?.();
    }
  }, 30_000);

  it("Outlook-Ampel: das Original für das Ziehen wartet nicht hinter den Anfragen des Abgleichs", async () => {
    const gate = createMailboxGate(4);
    const box = new Map([["u:ich@firma.example", 1]]);
    const belegt = await Promise.all([1, 2, 3, 4].map(() => gate.enter(box)));
    const folge: string[] = [];
    const abgleich = [1, 2, 3, 4, 5, 6].map((n) => gate.enter(box).then((frei) => (folge.push(`abgleich${n}`), frei)));
    const ziehen = gate.enter(box, { vorrang: true }).then((frei) => (folge.push("ziehen"), frei));
    // ein Platz wird frei: das Ziehen ist als Erstes dran
    belegt[0]!();
    await warte(0);
    const zuerst = folge[0];
    for (const frei of belegt.slice(1)) frei();
    for (const a of [...abgleich, ziehen]) (await a)();
    expect(zuerst).toBe("ziehen");
    expect(gate.inUse("u:ich@firma.example")).toBe(0);
  });
});
