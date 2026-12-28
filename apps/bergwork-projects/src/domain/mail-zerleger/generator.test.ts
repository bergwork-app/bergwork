// Messung am synthetischen Generator (pruef/generator.ts): je Programm Trennstelle, Signatur, Kopffelder, Kette.
// Die Grenzwerte sind die erreichten Werte mit kleinem Puffer – ein Rückschritt fällt auf.

import { describe, expect, it } from "vitest";
import { CLIENTS, erzeuge, type ClientId } from "./pruef/generator";
import { messeFall, neuerZaehler, quote, tabelle, type Fehler, type Zaehler } from "./pruef/messen";

const SEED = 20261127;

describe("Generator", () => {
  it("je Programm: Trennstelle, Kopf, Kette", () => {
    const je = new Map<string, Zaehler>();
    const gesamt = neuerZaehler();
    const fehler: Fehler[] = [];
    for (const c of Object.keys(CLIENTS) as ClientId[]) {
      for (const f of erzeuge(SEED + c.length * 7919 + c.charCodeAt(0), 150, { clients: [c] })) {
        const key = `${c}/${f.format}`;
        if (!je.has(key)) je.set(key, neuerZaehler());
        messeFall(f, je.get(key)!, fehler);
        messeFall(f, gesamt);
      }
    }
    console.log(tabelle(je));
    console.log(tabelle(new Map([["gesamt", gesamt]])));
    for (const f of fehler.slice(0, 40)) console.log(`${f.id} ${f.was}\n  ist:  ${JSON.stringify(f.ist)}\n  soll: ${JSON.stringify(f.soll)}`);
    expect(gesamt.verlust).toBe(0);
    expect(quote(gesamt.trenn, gesamt.n)).toBeGreaterThan(50);
  });
});
