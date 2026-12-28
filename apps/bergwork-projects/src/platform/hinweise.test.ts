import { afterEach, describe, expect, it } from "vitest";
import { ausblenden, behoben, getHinweise, grundAusFehler, grundAusStatus, melde, resetHinweise } from "./hinweise";

afterEach(resetHinweise);

describe("gemeinsamer Hinweis-Typ", () => {
  it("gleicher Schlüssel ersetzt und zählt mit, behoben lässt ihn verschwinden", () => {
    melde({ key: "abgleich:aufgaben:denied", bereich: "aufgaben", was: "Aufgabe nicht gespeichert", wer: "it" });
    const h = melde({ key: "abgleich:aufgaben:denied", bereich: "aufgaben", was: "Aufgabe nicht gespeichert", wer: "it" });
    expect(getHinweise()).toHaveLength(1);
    expect(h.anzahl).toBe(2);
    melde({ key: "abgleich:mail:gone", bereich: "mail", was: "Mail" });
    behoben("abgleich:aufgaben:*");
    expect(getHinweise().map((x) => x.key)).toEqual(["abgleich:mail:gone"]);
    ausblenden(getHinweise()[0]!.id);
    expect(getHinweise()).toEqual([]);
  });

  it("Gründe aus HTTP-Status und Systemfehlern", () => {
    expect(grundAusStatus(403)).toMatchObject({ grund: "denied", wer: "it" });
    expect(grundAusStatus(423)).toMatchObject({ grund: "locked", vonSelbst: true });
    expect(grundAusStatus(503)).toMatchObject({ grund: "busy", wer: "microsoft" });
    expect(grundAusStatus(0)).toMatchObject({ grund: "offline" });
    expect(grundAusFehler(new Error("Das Laufwerk ist voll (os error 112)"))).toMatchObject({ grund: "diskFull", wer: "du" });
    expect(grundAusFehler(new Error("being used by another process"))).toMatchObject({ grund: "inUse" });
    expect(grundAusFehler({ status: 404 })).toMatchObject({ grund: "gone" });
    expect(grundAusFehler(new TypeError("Failed to fetch"))).toMatchObject({ grund: "offline" });
    expect(grundAusFehler(new Error("x is not a function"))).toMatchObject({ grund: "unknown", wer: "app" });
    // Chromium beim Lesen einer Datei, die es nicht (mehr) gibt bzw. eines eingefügten Ordners (Rückmeldung 24.11.2026: stand als
    // „unerwarteter Fehler … bitte an den Verwalter senden“ da)
    expect(grundAusFehler(new DOMException("A requested file or directory could not be found at the time an operation was processed.", "NotFoundError"))).toMatchObject({ grund: "notFound", wer: "du" });
  });
});
